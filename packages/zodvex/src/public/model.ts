import { z } from 'zod'
import {
  defineZodModel as _defineZodModel,
  type AnyZodModelBase,
  type DefineZodModelOptions,
  type SlimObjectModel,
  type SlimUnionModel,
  type ZodModelBase
} from '../internal/model'
import type { AddSystemFieldsToUnion } from '../internal/schemaHelpers'
import { $ZodArray, type $ZodShape, $ZodType, type input as zinput } from '../internal/zod-core'
import type { ZxId } from './zx'

export type FieldPaths<T> = T extends any[]
  ? never
  : T extends Record<string, any>
    ? T extends T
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

export type ModelFieldPaths<InsertSchema extends $ZodType> =
  | FieldPaths<zinput<InsertSchema>>
  | '_creationTime'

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
 * staged index, so the model's index records are left unchanged and the name
 * never reaches `withIndex`. Drop `staged` in a later deploy to enable it.
 */
export type StagedIndexOptions = { staged: true }

/** `{ staged?: false }` — the default: the index is queryable right away. */
export type UnstagedIndexOptions = { staged?: false }

export type ModelSchemas = {
  readonly doc: $ZodType
  readonly base: $ZodType
  readonly insert: $ZodType
  readonly update: $ZodType
  readonly docArray: $ZodType
  readonly paginatedDoc: $ZodType
}

export type UnionModelSchemas<Name extends string, Schema extends $ZodType> = {
  readonly doc: AddSystemFieldsToUnion<Name, Schema>
  readonly base: Schema
  readonly insert: Schema
  readonly update: $ZodType
  readonly docArray: $ZodArray<AddSystemFieldsToUnion<Name, Schema>>
  readonly paginatedDoc: $ZodType
}

type FullUpdateShape<Name extends string, Fields extends $ZodShape> = {
  _id: ZxId<Name>
  _creationTime: z.ZodOptional<z.ZodNumber>
} & { [K in keyof Fields]: z.ZodOptional<Fields[K]> }

type FullDocShape<Name extends string, Fields extends $ZodShape> = Fields & {
  _id: ZxId<Name>
  _creationTime: z.ZodNumber
}

type FullPaginatedShape<Name extends string, Fields extends $ZodShape> = {
  page: z.ZodArray<z.ZodObject<FullDocShape<Name, Fields>>>
  isDone: z.ZodBoolean
  continueCursor: z.ZodString
  splitCursor: z.ZodOptional<z.ZodNullable<z.ZodString>>
  pageStatus: z.ZodOptional<z.ZodNullable<z.ZodEnum>>
}

export type FullZodModelSchemas<Name extends string, Fields extends $ZodShape> = {
  readonly doc: z.ZodObject<FullDocShape<Name, Fields>>
  readonly base: z.ZodObject<Fields>
  readonly insert: z.ZodObject<Fields>
  readonly update: z.ZodObject<FullUpdateShape<Name, Fields>>
  readonly docArray: z.ZodArray<z.ZodObject<FullDocShape<Name, Fields>>>
  readonly paginatedDoc: z.ZodObject<FullPaginatedShape<Name, Fields>>
}

type DefaultFullModelSchemas<
  Name extends string,
  Fields extends $ZodShape,
  InsertSchema extends $ZodType
> =
  InsertSchema extends z.ZodObject<Fields>
    ? FullZodModelSchemas<Name, Fields>
    : UnionModelSchemas<Name, InsertSchema>

export type ZodModel<
  Name extends string = string,
  Fields extends $ZodShape = $ZodShape,
  InsertSchema extends $ZodType = z.ZodObject<Fields>,
  Schemas extends ModelSchemas = DefaultFullModelSchemas<Name, Fields, InsertSchema>,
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
   * The user-facing, parseable validator for the model. For raw-shape input
   * this is `z.object(model.fields)`; for pre-built schema input this is the
   * exact schema the caller passed, refinements / checks preserved. See #56.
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

// Overload: schema built by a function → built on first read
export function defineZodModel<Name extends string, Schema extends $ZodType>(
  name: Name,
  schema: () => Schema
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimUnionModel<Name, Schema, {}, {}, {}>

// Overload: shape built by a function → built on first read
export function defineZodModel<Name extends string, Fields extends $ZodShape>(
  name: Name,
  fields: () => Fields
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimObjectModel<Name, Fields, z.ZodObject<Fields>, {}, {}, {}>

// Overload: raw shape with schemaHelpers: false → SlimObjectModel
export function defineZodModel<Name extends string, Fields extends $ZodShape>(
  name: Name,
  fields: Fields,
  options: { schemaHelpers: false }
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimObjectModel<Name, Fields, z.ZodObject<Fields>, {}, {}, {}>

// Overload: pre-built schema with schemaHelpers: false → SlimUnionModel
export function defineZodModel<Name extends string, Schema extends $ZodType>(
  name: Name,
  schema: Schema,
  options: { schemaHelpers: false }
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional
): SlimUnionModel<Name, Schema, {}, {}, {}>

export function defineZodModel<Name extends string, Fields extends $ZodShape>(
  name: Name,
  fields: Fields
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional — represents zero indexes/searchIndexes/vectorIndexes
): ZodModel<Name, Fields, z.ZodObject<Fields>, FullZodModelSchemas<Name, Fields>, {}, {}, {}>

export function defineZodModel<Name extends string, Schema extends $ZodType>(
  name: Name,
  schema: Schema
  // biome-ignore lint/complexity/noBannedTypes: {} is intentional — represents zero indexes/searchIndexes/vectorIndexes
): ZodModel<Name, $ZodShape, Schema, UnionModelSchemas<Name, Schema>, {}, {}, {}>

export function defineZodModel<Name extends string>(
  name: Name,
  fieldsOrSchema: $ZodShape | $ZodType | (() => $ZodShape | $ZodType),
  options?: DefineZodModelOptions
): any {
  if (fieldsOrSchema instanceof $ZodType) {
    return (_defineZodModel as any)(name, fieldsOrSchema, options)
  }
  return (_defineZodModel as any)(name, fieldsOrSchema, options)
}

export type {
  AnyZodModelBase,
  DefineZodModelOptions,
  SlimObjectModel,
  SlimUnionModel,
  ZodModelBase
}
