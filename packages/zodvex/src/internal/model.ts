/**
 * defineZodModel — Client-safe model definitions with type-safe indexes
 *
 * This module is the client-safe spiritual successor to zodTable().
 * It produces Zod schemas for codec decode/encode and type-safe index
 * definitions via z.input<T> field path extraction.
 *
 * Exported from zodvex (no server imports).
 */

import { z } from 'zod'
import { attachMeta, type ZodvexModelDefinitionSource } from './meta'
import {
  createObjectSchemaBundle,
  createSchemaBundle,
  type RuntimeModelSchemaBundle
} from './modelSchemaBundle'
import type { AddSystemFieldsToUnion } from './schemaHelpers'
import { $ZodArray, type $ZodShape, $ZodType, type input as zinput } from './zod-core'
import type { ZxId } from './zx'

/**
 * Build the user-facing validator for a model. For raw-shape input we build
 * `z.object(fields)` lazily on first access; the bundle's `.insert` already
 * holds an equivalent for full models, but we want a stable identity that's
 * keyed on the model itself (so chained `.index()` calls don't reallocate).
 */
function lazyValidator(fields: $ZodShape, userSchema: $ZodType | null): { get: () => $ZodType } {
  let cached: $ZodType | undefined
  return {
    get: () => {
      if (cached) return cached
      cached = userSchema ?? z.object(fields)
      return cached
    }
  }
}

/**
 * The six index records a model carries.
 *
 * `indexes` / `searchIndexes` / `vectorIndexes` hold only the entries Convex can
 * query today. Staged entries live in their own records and are pushed into
 * Convex's `stagedDbIndexes` / `stagedSearchIndexes` / `stagedVectorIndexes`,
 * which stay invisible to the data model. Keeping the buckets apart is what
 * keeps a staged index out of `withIndex` — no type-level filtering needed.
 */
type ModelIndexState = {
  indexes: Record<string, readonly string[]>
  stagedIndexes: Record<string, readonly string[]>
  searchIndexes: Record<string, SearchIndexConfig>
  stagedSearchIndexes: Record<string, SearchIndexConfig>
  vectorIndexes: Record<string, VectorIndexConfig>
  stagedVectorIndexes: Record<string, VectorIndexConfig>
}

function emptyIndexState(): ModelIndexState {
  return {
    indexes: {},
    stagedIndexes: {},
    searchIndexes: {},
    stagedSearchIndexes: {},
    vectorIndexes: {},
    stagedVectorIndexes: {}
  }
}

/**
 * The field list of an `.index()` call, in either the positional form
 * (`index(name, fields, options)`) or Convex's object form
 * (`index(name, { fields, staged })`).
 */
type IndexFieldsArg<First extends string, Rest extends string[]> =
  | readonly [First, ...Rest]
  | ({ fields: readonly [First, ...Rest] } & StagedOrUnstagedIndexOptions)

/**
 * `staged` is read for truthiness by the model factories, exactly as Convex's
 * own builder reads it, so an untyped caller gets the same index placement
 * zodvex would hand Convex.
 */
function normalizeIndexArg(
  arg: IndexFieldsArg<string, string[]>,
  options?: StagedOrUnstagedIndexOptions
): { fields: readonly string[]; staged: boolean } {
  if ('fields' in arg) return { fields: arg.fields, staged: !!arg.staged }
  return { fields: arg, staged: !!options?.staged }
}

/** The live and staged records each kind of index is filed under. */
const INDEX_RECORDS = {
  indexes: { live: 'indexes', staged: 'stagedIndexes' },
  searchIndexes: { live: 'searchIndexes', staged: 'stagedSearchIndexes' },
  vectorIndexes: { live: 'vectorIndexes', staged: 'stagedVectorIndexes' }
} as const

type IndexKind = keyof typeof INDEX_RECORDS

/**
 * Add one index entry to the live or staged record for its kind. Re-declaring a
 * name replaces the earlier entry in the same record; declaring it in the other
 * record as well is left to `convex deploy` to reject, which is what Convex's
 * own builder produces for the same pair of calls.
 */
function withIndexEntry<K extends IndexKind>(
  indexState: ModelIndexState,
  kind: K,
  indexName: string,
  value: ModelIndexState[K][string],
  staged: boolean
): ModelIndexState {
  const record = staged ? INDEX_RECORDS[kind].staged : INDEX_RECORDS[kind].live
  return { ...indexState, [record]: { ...indexState[record], [indexName]: value } }
}

function createModel<Name extends string>(
  name: Name,
  fields: $ZodShape,
  schema: RuntimeModelSchemaBundle,
  definitionSource: ZodvexModelDefinitionSource,
  indexState: ModelIndexState = emptyIndexState(),
  // The user-supplied schema for overload-2 (definitionSource === 'schema').
  // Passing it through preserves identity across chained .index() calls; for
  // shape-input it's null and the lazy getter builds z.object(fields).
  userSchema: $ZodType | null = null
): any {
  const validatorCache = lazyValidator(fields, userSchema)
  const model: any = {
    name,
    fields,
    schema,
    indexes: indexState.indexes,
    stagedIndexes: indexState.stagedIndexes,
    searchIndexes: indexState.searchIndexes,
    stagedSearchIndexes: indexState.stagedSearchIndexes,
    vectorIndexes: indexState.vectorIndexes,
    stagedVectorIndexes: indexState.stagedVectorIndexes,
    get validator() {
      return validatorCache.get()
    },
    index(
      indexName: string,
      indexFieldsOrConfig: IndexFieldsArg<string, string[]>,
      options?: StagedOrUnstagedIndexOptions
    ) {
      const { fields: requested, staged } = normalizeIndexArg(indexFieldsOrConfig, options)
      // _creationTime is appended so the stored record mirrors Convex's index
      // shape; tableFromModel() strips it again before calling defineTable().
      const next = withIndexEntry(
        indexState,
        'indexes',
        indexName,
        [...requested, '_creationTime'],
        staged
      )
      return createModel(name, fields, schema, definitionSource, next, userSchema)
    },
    searchIndex(indexName: string, config: SearchIndexConfig & StagedOrUnstagedIndexOptions) {
      const next = withIndexEntry(indexState, 'searchIndexes', indexName, config, !!config.staged)
      return createModel(name, fields, schema, definitionSource, next, userSchema)
    },
    vectorIndex(indexName: string, config: VectorIndexConfig & StagedOrUnstagedIndexOptions) {
      const next = withIndexEntry(indexState, 'vectorIndexes', indexName, config, !!config.staged)
      return createModel(name, fields, schema, definitionSource, next, userSchema)
    }
  }

  attachMeta(model, { type: 'model', tableName: name, definitionSource, schemas: schema })
  return model
}

/**
 * Factory for slim models (schemaHelpers: false).
 *
 * Object slim (definitionSource: 'shape'): `userSchema` is null. The model
 * carries only `{ name, fields, indexes, ... }` with no pre-built Zod schemas.
 * Consumers derive schemas on demand via cached zx helpers.
 *
 * Union slim (definitionSource: 'schema'): `userSchema` is the user-supplied
 * union/discriminated union. It can't be recreated from `fields`, so it must
 * be retained on the model. `fields` is `{}` in this case.
 */
function createSlimModel<Name extends string>(
  name: Name,
  fields: $ZodShape,
  userSchema: $ZodType | null,
  definitionSource: ZodvexModelDefinitionSource,
  indexState: ModelIndexState = emptyIndexState()
): any {
  const validatorCache = lazyValidator(fields, userSchema)
  const model: any = {
    name,
    fields,
    indexes: indexState.indexes,
    stagedIndexes: indexState.stagedIndexes,
    searchIndexes: indexState.searchIndexes,
    stagedSearchIndexes: indexState.stagedSearchIndexes,
    vectorIndexes: indexState.vectorIndexes,
    stagedVectorIndexes: indexState.stagedVectorIndexes,
    get validator() {
      return validatorCache.get()
    },
    index(
      indexName: string,
      indexFieldsOrConfig: IndexFieldsArg<string, string[]>,
      options?: StagedOrUnstagedIndexOptions
    ) {
      const { fields: requested, staged } = normalizeIndexArg(indexFieldsOrConfig, options)
      const next = withIndexEntry(
        indexState,
        'indexes',
        indexName,
        [...requested, '_creationTime'],
        staged
      )
      return createSlimModel(name, fields, userSchema, definitionSource, next)
    },
    searchIndex(indexName: string, config: SearchIndexConfig & StagedOrUnstagedIndexOptions) {
      const next = withIndexEntry(indexState, 'searchIndexes', indexName, config, !!config.staged)
      return createSlimModel(name, fields, userSchema, definitionSource, next)
    },
    vectorIndex(indexName: string, config: VectorIndexConfig & StagedOrUnstagedIndexOptions) {
      const next = withIndexEntry(indexState, 'vectorIndexes', indexName, config, !!config.staged)
      return createSlimModel(name, fields, userSchema, definitionSource, next)
    }
  }

  if (userSchema !== null) model.schema = userSchema

  attachMeta(model, { type: 'model', tableName: name, definitionSource })
  return model
}

/**
 * A model definition given as a function. The function runs once, on the
 * first read of anything schema-bearing (`fields`, `schema`, `validator`, the
 * table map, `zx.*`), and every `.index()` chain step shares that one result.
 */
type LazyDefinition = {
  resolve: () => {
    fields: $ZodShape
    schema: $ZodType | undefined
    source: ZodvexModelDefinitionSource
  }
  validator: () => $ZodType
}

function lazyDefinition(name: string, build: () => $ZodShape | $ZodType): LazyDefinition {
  let resolved: ReturnType<LazyDefinition['resolve']> | undefined
  let validator: $ZodType | undefined
  const resolve = () => {
    if (resolved) return resolved
    const out: unknown = build()
    if (out instanceof $ZodType) {
      resolved = { fields: {}, schema: out, source: 'schema' }
    } else if (out !== null && typeof out === 'object' && !Array.isArray(out)) {
      resolved = { fields: out as $ZodShape, schema: undefined, source: 'shape' }
    } else {
      throw new Error(
        `[zodvex] defineZodModel('${name}', () => ...) must return a Zod shape or schema`
      )
    }
    return resolved
  }
  return {
    resolve,
    validator: () => {
      if (validator) return validator
      const { fields, schema } = resolve()
      validator = schema ?? z.object(fields)
      return validator
    }
  }
}

/**
 * Factory for models defined with a function. These are slim models: no
 * pre-built schema bundle, with `fields` / `schema` resolved on first read and
 * derived schemas built on demand through the cached `zx.*` helpers.
 */
function createLazyModel<Name extends string>(
  name: Name,
  definition: LazyDefinition,
  indexState: ModelIndexState = emptyIndexState()
): any {
  const model: any = {
    name,
    get fields() {
      return definition.resolve().fields
    },
    get schema() {
      return definition.resolve().schema
    },
    indexes: indexState.indexes,
    stagedIndexes: indexState.stagedIndexes,
    searchIndexes: indexState.searchIndexes,
    stagedSearchIndexes: indexState.stagedSearchIndexes,
    vectorIndexes: indexState.vectorIndexes,
    stagedVectorIndexes: indexState.stagedVectorIndexes,
    get validator() {
      return definition.validator()
    },
    index(
      indexName: string,
      indexFieldsOrConfig: IndexFieldsArg<string, string[]>,
      options?: StagedOrUnstagedIndexOptions
    ) {
      const { fields: requested, staged } = normalizeIndexArg(indexFieldsOrConfig, options)
      const next = withIndexEntry(
        indexState,
        'indexes',
        indexName,
        [...requested, '_creationTime'],
        staged
      )
      return createLazyModel(name, definition, next)
    },
    searchIndex(indexName: string, config: SearchIndexConfig & StagedOrUnstagedIndexOptions) {
      const next = withIndexEntry(indexState, 'searchIndexes', indexName, config, !!config.staged)
      return createLazyModel(name, definition, next)
    },
    vectorIndex(indexName: string, config: VectorIndexConfig & StagedOrUnstagedIndexOptions) {
      const next = withIndexEntry(indexState, 'vectorIndexes', indexName, config, !!config.staged)
      return createLazyModel(name, definition, next)
    }
  }

  attachMeta(model, {
    type: 'model',
    tableName: name,
    get definitionSource() {
      return definition.resolve().source
    }
  })
  return model
}

// ============================================================================
// Field Path Types
// ============================================================================

/**
 * Extract all valid field paths from a TypeScript object type.
 * Mirrors Convex's ExtractFieldPaths but operates on plain TS types
 * inferred from z.input<T> (wire format).
 *
 * - Recurses into nested objects to produce dotted paths ("address.city")
 * - Distributes over unions (T extends T trick)
 * - Excludes arrays (can't index into array elements)
 * - Unwraps nullable/optional via NonNullable before recursing
 */
export type FieldPaths<T> = T extends any[]
  ? never
  : T extends Record<string, any>
    ? T extends T // distribute over unions
      ? {
          [K in keyof T & string]:
            | K
            | (NonNullable<T[K]> extends any[]
                ? never
                : NonNullable<T[K]> extends Record<string, any>
                  ? `${K}.${FieldPaths<NonNullable<T[K]>>}`
                  : never)
        }[keyof T & string]
      : never
    : never

/**
 * Field paths valid for index definitions on a model.
 * Uses z.input<T> to get wire-format paths, plus _creationTime system field.
 */
export type ModelFieldPaths<InsertSchema extends $ZodType> =
  | FieldPaths<zinput<InsertSchema>>
  | '_creationTime'

// ============================================================================
// Index Config Types
// ============================================================================

export type SearchIndexConfig = {
  searchField: string
  filterFields?: string[]
}

export type VectorIndexConfig = {
  vectorField: string
  dimensions: number
  filterFields?: string[]
}

/**
 * `{ staged: true }` — the index is pushed to Convex's staged bucket, so the
 * deploy does not block on its backfill. Convex will not let a query use a
 * staged index, so the model's `Indexes` record is left unchanged and the name
 * never reaches `withIndex`. Drop `staged` in a later deploy to enable it.
 */
export type StagedIndexOptions = { staged: true }

/** `{ staged?: false }` — the default: the index is queryable right away. */
export type UnstagedIndexOptions = { staged?: false }

/** Runtime-facing union of the two, for the model factories. */
type StagedOrUnstagedIndexOptions = StagedIndexOptions | UnstagedIndexOptions

// ============================================================================
// ZodModel Type
// ============================================================================

/**
 * Constraint for the schema bundle carried by ZodModel.
 * Concrete types (FullZodModelSchemas, MiniModelSchemas) satisfy this.
 */
export type ModelSchemas = {
  readonly doc: $ZodType
  readonly base: $ZodType
  readonly insert: $ZodType
  readonly update: $ZodType
  readonly docArray: $ZodType
  readonly paginatedDoc: $ZodType
}

/**
 * Schema types for union/discriminated union models.
 * Preserves the specific Schema type so ConvexTableFor can compute
 * validators from the union, and consumers get typed schema.doc access.
 */
export type UnionModelSchemas<Name extends string, Schema extends $ZodType> = {
  readonly doc: AddSystemFieldsToUnion<Name, Schema>
  readonly base: Schema
  readonly insert: Schema
  readonly update: $ZodType
  readonly docArray: $ZodArray<AddSystemFieldsToUnion<Name, Schema>>
  readonly paginatedDoc: $ZodType
}

/** @internal Update shape for FullZodModelSchemas — full-zod types only. */ // zod-ok
type FullUpdateShape<Name extends string, Fields extends $ZodShape> = {
  // zod-ok
  _id: ZxId<Name> // zod-ok
  _creationTime: z.ZodOptional<z.ZodNumber> // zod-ok
} & { [K in keyof Fields]: z.ZodOptional<Fields[K]> } // zod-ok

/** @internal Doc shape used by docArray and paginatedDoc. */ // zod-ok
type FullDocShape<Name extends string, Fields extends $ZodShape> = Fields & {
  // zod-ok
  _id: ZxId<Name> // zod-ok
  _creationTime: z.ZodNumber // zod-ok
} // zod-ok

/** @internal PaginatedDoc shape for FullZodModelSchemas. */ // zod-ok
type FullPaginatedShape<Name extends string, Fields extends $ZodShape> = {
  // zod-ok
  page: z.ZodArray<z.ZodObject<FullDocShape<Name, Fields>>> // zod-ok
  isDone: z.ZodBoolean // zod-ok
  continueCursor: z.ZodOptional<z.ZodNullable<z.ZodString>> // zod-ok
} // zod-ok

/**
 * Full-zod schema types — the default for `zodvex` consumers.
 * Each property uses z.ZodObject / z.ZodArray etc. from full zod, // zod-ok
 * providing method chaining (.parse(), .shape, .nullable(), etc.).
 */
export type FullZodModelSchemas<Name extends string, Fields extends $ZodShape> = {
  readonly doc: z.ZodObject<FullDocShape<Name, Fields>> // zod-ok
  readonly base: z.ZodObject<Fields> // zod-ok
  readonly insert: z.ZodObject<Fields> // zod-ok
  readonly update: z.ZodObject<FullUpdateShape<Name, Fields>> // zod-ok
  readonly docArray: z.ZodArray<z.ZodObject<FullDocShape<Name, Fields>>> // zod-ok
  readonly paginatedDoc: z.ZodObject<FullPaginatedShape<Name, Fields>> // zod-ok
}

/**
 * A client-safe model definition with type-safe schemas and index metadata.
 *
 * Produced by defineZodModel(). Chainable via .index(), .searchIndex(), .vectorIndex().
 * Each chain call returns a new immutable model with accumulated metadata.
 *
 * The `Schemas` parameter carries the concrete schema types — full-zod types
 * from `zodvex`, mini types from `zodvex/mini`. Chain methods preserve `Schemas`
 * unchanged since they only modify index metadata.
 *
 * Downstream consumers wrap this to add domain metadata (e.g., security rules).
 */
export type ZodModel<
  Name extends string = string,
  Fields extends $ZodShape = $ZodShape,
  InsertSchema extends $ZodType = $ZodType,
  Schemas extends ModelSchemas = ModelSchemas,
  Indexes extends Record<string, readonly string[]> = Record<string, readonly string[]>,
  SearchIndexes extends Record<string, SearchIndexConfig> = Record<string, SearchIndexConfig>,
  VectorIndexes extends Record<string, VectorIndexConfig> = Record<string, VectorIndexConfig>
> = {
  readonly name: Name
  readonly fields: Fields
  readonly schema: Schemas
  readonly indexes: Indexes
  readonly searchIndexes: SearchIndexes
  readonly vectorIndexes: VectorIndexes
  /**
   * Indexes declared with `staged: true`. They are pushed to Convex's staged
   * bucket so the deploy does not block on backfill, and Convex will not let a
   * query use them until `staged` is dropped in a later deploy. They are held
   * apart from `indexes` so that exclusion needs no type-level filtering.
   */
  readonly stagedIndexes: Record<string, readonly string[]>
  /** Search indexes declared with `staged: true` — see `stagedIndexes`. */
  readonly stagedSearchIndexes: Record<string, SearchIndexConfig>
  /** Vector indexes declared with `staged: true` — see `stagedIndexes`. */
  readonly stagedVectorIndexes: Record<string, VectorIndexConfig>
  /**
   * The user-facing, parseable validator for the model — see ZodModelBase
   * for the contract. Same `InsertSchema` type so refinements survive when
   * the model was constructed from a pre-built schema (#56).
   */
  readonly validator: InsertSchema

  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    fields: readonly [First, ...Rest],
    options?: UnstagedIndexOptions
  ): ZodModel<
    Name,
    Fields,
    InsertSchema,
    Schemas,
    Indexes & Record<IndexName, readonly [First, ...Rest, '_creationTime']>,
    SearchIndexes,
    VectorIndexes
  >

  /**
   * Stage an index: it is pushed to Convex's `stagedDbIndexes` and cannot be
   * queried until `staged` is dropped in a later deploy, so `Indexes` — and
   * therefore `withIndex` — is left unchanged. See `StagedIndexOptions`.
   */
  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    fields: readonly [First, ...Rest],
    options: StagedIndexOptions
  ): ZodModel<Name, Fields, InsertSchema, Schemas, Indexes, SearchIndexes, VectorIndexes>

  /** Convex's object form of `.index()`. */
  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    indexConfig: { fields: readonly [First, ...Rest] } & UnstagedIndexOptions
  ): ZodModel<
    Name,
    Fields,
    InsertSchema,
    Schemas,
    Indexes & Record<IndexName, readonly [First, ...Rest, '_creationTime']>,
    SearchIndexes,
    VectorIndexes
  >

  /** Convex's object form of a staged `.index()`. */
  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    indexConfig: { fields: readonly [First, ...Rest] } & StagedIndexOptions
  ): ZodModel<Name, Fields, InsertSchema, Schemas, Indexes, SearchIndexes, VectorIndexes>

  searchIndex<IndexName extends string>(
    name: IndexName,
    config: SearchIndexConfig & UnstagedIndexOptions
  ): ZodModel<
    Name,
    Fields,
    InsertSchema,
    Schemas,
    Indexes,
    SearchIndexes & Record<IndexName, SearchIndexConfig>,
    VectorIndexes
  >

  /**
   * Stage a search index. Convex will not let a query use it until `staged` is
   * dropped, so `SearchIndexes` — and therefore `withSearchIndex` — is left
   * unchanged. See `StagedIndexOptions`.
   */
  searchIndex<IndexName extends string>(
    name: IndexName,
    config: SearchIndexConfig & StagedIndexOptions
  ): ZodModel<Name, Fields, InsertSchema, Schemas, Indexes, SearchIndexes, VectorIndexes>

  vectorIndex<IndexName extends string>(
    name: IndexName,
    config: VectorIndexConfig & UnstagedIndexOptions
  ): ZodModel<
    Name,
    Fields,
    InsertSchema,
    Schemas,
    Indexes,
    SearchIndexes,
    VectorIndexes & Record<IndexName, VectorIndexConfig>
  >

  /**
   * Stage a vector index. Convex will not let a query use it until `staged` is
   * dropped, so `VectorIndexes` — and therefore `withVectorIndex` — is left
   * unchanged. See `StagedIndexOptions`.
   */
  vectorIndex<IndexName extends string>(
    name: IndexName,
    config: VectorIndexConfig & StagedIndexOptions
  ): ZodModel<Name, Fields, InsertSchema, Schemas, Indexes, SearchIndexes, VectorIndexes>
}

export type AnyZodModel = ZodModel<string, $ZodShape, $ZodType, ModelSchemas>

// ============================================================================
// ZodModelBase — internal constraint type (no schema bundle)
// ============================================================================

/**
 * Base model type — the contract that all zodvex internals constrain against.
 *
 * Deliberately excludes `schema` so that internal code (defineZodSchema,
 * tableFromModel, DB wrapper) cannot depend on the schema bundle shape.
 * This guarantees both full and slim models work with all internals.
 */
export type ZodModelBase<
  Name extends string = string,
  Fields extends $ZodShape = $ZodShape,
  InsertSchema extends $ZodType = $ZodType,
  Indexes extends Record<string, readonly string[]> = Record<string, readonly string[]>,
  SearchIndexes extends Record<string, SearchIndexConfig> = Record<string, SearchIndexConfig>,
  VectorIndexes extends Record<string, VectorIndexConfig> = Record<string, VectorIndexConfig>
> = {
  readonly name: Name
  readonly fields: Fields
  readonly indexes: Indexes
  readonly searchIndexes: SearchIndexes
  readonly vectorIndexes: VectorIndexes
  /**
   * Indexes declared with `staged: true`. They are pushed to Convex's staged
   * bucket so the deploy does not block on backfill, and Convex will not let a
   * query use them until `staged` is dropped in a later deploy. They are held
   * apart from `indexes` so that exclusion needs no type-level filtering.
   */
  readonly stagedIndexes: Record<string, readonly string[]>
  /** Search indexes declared with `staged: true` — see `stagedIndexes`. */
  readonly stagedSearchIndexes: Record<string, SearchIndexConfig>
  /** Vector indexes declared with `staged: true` — see `stagedIndexes`. */
  readonly stagedVectorIndexes: Record<string, VectorIndexConfig>
  /**
   * The user-facing, parseable schema for the model — typed as exactly the
   * input the caller passed to `defineZodModel`:
   *
   * - For raw-shape input (overload 1): `z.object(model.fields)`, built
   *   lazily on first access and cached. Equivalent to calling
   *   `z.object(model.fields)` yourself, but typed precisely and shared.
   * - For pre-built schema input (overload 2): the exact schema you passed,
   *   refinements / checks / wrappers preserved. Avoids the trap of
   *   round-tripping through `fields` and dropping `.refine()` constraints.
   *
   * Designed for client-side validation use cases (TanStack Form, RHF,
   * standalone `.safeParse(...)`). See #56.
   */
  readonly validator: InsertSchema

  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    fields: readonly [First, ...Rest],
    options?: UnstagedIndexOptions
  ): ZodModelBase<
    Name,
    Fields,
    InsertSchema,
    Indexes & Record<IndexName, readonly [First, ...Rest, '_creationTime']>,
    SearchIndexes,
    VectorIndexes
  >

  /**
   * Stage an index: it is pushed to Convex's `stagedDbIndexes` and cannot be
   * queried until `staged` is dropped in a later deploy, so `Indexes` — and
   * therefore `withIndex` — is left unchanged. See `StagedIndexOptions`.
   */
  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    fields: readonly [First, ...Rest],
    options: StagedIndexOptions
  ): ZodModelBase<Name, Fields, InsertSchema, Indexes, SearchIndexes, VectorIndexes>

  /** Convex's object form of `.index()`. */
  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    indexConfig: { fields: readonly [First, ...Rest] } & UnstagedIndexOptions
  ): ZodModelBase<
    Name,
    Fields,
    InsertSchema,
    Indexes & Record<IndexName, readonly [First, ...Rest, '_creationTime']>,
    SearchIndexes,
    VectorIndexes
  >

  /** Convex's object form of a staged `.index()`. */
  index<
    IndexName extends string,
    First extends ModelFieldPaths<InsertSchema>,
    Rest extends ModelFieldPaths<InsertSchema>[]
  >(
    name: IndexName,
    indexConfig: { fields: readonly [First, ...Rest] } & StagedIndexOptions
  ): ZodModelBase<Name, Fields, InsertSchema, Indexes, SearchIndexes, VectorIndexes>

  searchIndex<IndexName extends string>(
    name: IndexName,
    config: SearchIndexConfig & UnstagedIndexOptions
  ): ZodModelBase<
    Name,
    Fields,
    InsertSchema,
    Indexes,
    SearchIndexes & Record<IndexName, SearchIndexConfig>,
    VectorIndexes
  >

  /**
   * Stage a search index. Convex will not let a query use it until `staged` is
   * dropped, so `SearchIndexes` — and therefore `withSearchIndex` — is left
   * unchanged. See `StagedIndexOptions`.
   */
  searchIndex<IndexName extends string>(
    name: IndexName,
    config: SearchIndexConfig & StagedIndexOptions
  ): ZodModelBase<Name, Fields, InsertSchema, Indexes, SearchIndexes, VectorIndexes>

  vectorIndex<IndexName extends string>(
    name: IndexName,
    config: VectorIndexConfig & UnstagedIndexOptions
  ): ZodModelBase<
    Name,
    Fields,
    InsertSchema,
    Indexes,
    SearchIndexes,
    VectorIndexes & Record<IndexName, VectorIndexConfig>
  >

  /**
   * Stage a vector index. Convex will not let a query use it until `staged` is
   * dropped, so `VectorIndexes` — and therefore `withVectorIndex` — is left
   * unchanged. See `StagedIndexOptions`.
   */
  vectorIndex<IndexName extends string>(
    name: IndexName,
    config: VectorIndexConfig & StagedIndexOptions
  ): ZodModelBase<Name, Fields, InsertSchema, Indexes, SearchIndexes, VectorIndexes>
}

/** Widened base type for internal constraints. */
export type AnyZodModelBase = ZodModelBase<string, $ZodShape, $ZodType>

/** Options for defineZodModel. */
export type DefineZodModelOptions = {
  /**
   * When `true` (default), the model carries a full schema bundle with
   * `doc`, `base`, `insert`, `update`, `docArray`, `paginatedDoc`.
   *
   * When `false`, the model carries only `schema` (the base) and `doc`.
   * Use `zx.update(model)`, `zx.docArray(model)`, `zx.paginationResult(model.doc)`
   * to derive schemas on demand.
   *
   * @default true
   */
  schemaHelpers?: boolean
}

/**
 * Slim model for object shapes — produced when `schemaHelpers: false` with a raw shape.
 *
 * Carries only table name, fields, and index metadata — no pre-built Zod schemas.
 * Derive schemas on demand via cached `zx.*` helpers:
 *   - `zx.doc(model)` — doc with system fields
 *   - `zx.base(model)` — base object (user fields only)
 *   - `zx.update(model)` — partial update schema
 *   - `zx.docArray(model)` — array of docs
 *   - `zx.paginationResult(zx.doc(model))` — paginated doc
 */
export type SlimObjectModel<
  Name extends string = string,
  Fields extends $ZodShape = $ZodShape,
  InsertSchema extends $ZodType = $ZodType,
  Indexes extends Record<string, readonly string[]> = Record<string, readonly string[]>,
  SearchIndexes extends Record<string, SearchIndexConfig> = Record<string, SearchIndexConfig>,
  VectorIndexes extends Record<string, VectorIndexConfig> = Record<string, VectorIndexConfig>
> = ZodModelBase<Name, Fields, InsertSchema, Indexes, SearchIndexes, VectorIndexes>

/**
 * Slim model for union/discriminated union schemas — produced when `schemaHelpers: false`
 * with a pre-built schema.
 *
 * Retains the user-supplied `schema` since it can't be reconstructed from fields.
 * All other schemas derived on demand via `zx.*`.
 */
export type SlimUnionModel<
  Name extends string = string,
  Schema extends $ZodType = $ZodType,
  Indexes extends Record<string, readonly string[]> = Record<string, readonly string[]>,
  SearchIndexes extends Record<string, SearchIndexConfig> = Record<string, SearchIndexConfig>,
  VectorIndexes extends Record<string, VectorIndexConfig> = Record<string, VectorIndexConfig>
> = ZodModelBase<Name, $ZodShape, Schema, Indexes, SearchIndexes, VectorIndexes> & {
  readonly schema: Schema
}

// ============================================================================
// defineZodModel
// ============================================================================

/**
 * Define a client-safe model with Zod schemas and type-safe index definitions.
 *
 * Accepts either a raw Zod shape (object mapping field names to Zod types) or
 * a pre-built Zod schema (union, discriminated union, or object).
 *
 * @param name - The table name (literal string type preserved)
 * @param fieldsOrSchema - Raw Zod shape or pre-built Zod schema
 * @returns A ZodModel with schemas, chainable index methods
 *
 * @example Raw shape (most common)
 * ```ts
 * const patients = defineZodModel('patients', {
 *   clinicId: z.string(),
 *   email: z.string().email().optional(),
 *   createdAt: zx.date(),
 * })
 *   .index('byClinic', ['clinicId'])
 *   .index('byCreation', ['_creationTime'])
 * ```
 *
 * @example Discriminated union
 * ```ts
 * const visits = defineZodModel('visits', z.discriminatedUnion('type', [
 *   z.object({ type: z.literal('phone'), duration: z.number() }),
 *   z.object({ type: z.literal('in-person'), roomId: z.string() }),
 * ]))
 *   .index('byType', ['type'])
 * ```
 *
 * @example Staged index on a large table
 * ```ts
 * // Backfill runs in the background, so the deploy is not blocked on it.
 * // The name is absent from `withIndex` until `staged` is dropped and the
 * // index is pushed for real in a later deploy.
 * const events = defineZodModel('events', {
 *   channel: z.string(),
 *   payload: z.string()
 * })
 *   .index('byChannel', ['channel'], { staged: true })
 * ```
 */
// Overload: schema built by a function → SlimUnionModel, built on first read
export function defineZodModel<Name extends string, Schema extends $ZodType>(
  name: Name,
  schema: () => Schema
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimUnionModel<Name, Schema, {}, {}, {}>

// Overload: shape built by a function → SlimObjectModel, built on first read
export function defineZodModel<Name extends string, Fields extends $ZodShape>(
  name: Name,
  fields: () => Fields
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimObjectModel<Name, Fields, z.ZodObject<Fields>, {}, {}, {}> // zod-ok

// Overload: raw shape with schemaHelpers: false → SlimObjectModel
export function defineZodModel<Name extends string, Fields extends $ZodShape>(
  name: Name,
  fields: Fields,
  options: { schemaHelpers: false }
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimObjectModel<Name, Fields, z.ZodObject<Fields>, {}, {}, {}> // zod-ok

// Overload: pre-built schema with schemaHelpers: false → SlimUnionModel
export function defineZodModel<Name extends string, Schema extends $ZodType>(
  name: Name,
  schema: Schema,
  options: { schemaHelpers: false }
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimUnionModel<Name, Schema, {}, {}, {}>

// Overload: raw shape (existing behavior)
export function defineZodModel<Name extends string, Fields extends $ZodShape>(
  name: Name,
  fields: Fields
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional — represents zero indexes/searchIndexes/vectorIndexes
): ZodModel<Name, Fields, z.ZodObject<Fields>, FullZodModelSchemas<Name, Fields>, {}, {}, {}> // zod-ok

// Overload: pre-built schema (union or object)
export function defineZodModel<Name extends string, Schema extends $ZodType>(
  name: Name,
  schema: Schema
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional — represents zero indexes/searchIndexes/vectorIndexes
): ZodModel<Name, $ZodShape, Schema, UnionModelSchemas<Name, Schema>, {}, {}, {}>

// Implementation
export function defineZodModel<Name extends string>(
  name: Name,
  fieldsOrSchema: $ZodShape | $ZodType | (() => $ZodShape | $ZodType),
  options?: DefineZodModelOptions
): any {
  if (typeof fieldsOrSchema === 'function') {
    return createLazyModel(name, lazyDefinition(name, fieldsOrSchema))
  }

  const slim = options?.schemaHelpers === false

  // Detect if input is a pre-built Zod schema (union, object, etc.) vs raw shape
  if (fieldsOrSchema instanceof $ZodType) {
    if (slim) {
      return createSlimModel(name, {}, fieldsOrSchema as $ZodType, 'schema')
    }
    return createModel(
      name,
      {},
      createSchemaBundle(name, fieldsOrSchema as $ZodType),
      'schema',
      undefined,
      fieldsOrSchema as $ZodType
    )
  }

  const fields = fieldsOrSchema as $ZodShape
  if (slim) {
    // Object slim — no base schema retained; reconstructed from fields on demand.
    return createSlimModel(name, fields, null, 'shape')
  }
  return createModel(name, fields, createObjectSchemaBundle(name, fields), 'shape')
}
