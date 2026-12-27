import type {
  ActionBuilder,
  FunctionVisibility,
  GenericActionCtx,
  GenericDatabaseReader,
  GenericDatabaseWriter,
  GenericDataModel,
  GenericMutationCtx,
  GenericQueryCtx,
  MutationBuilder,
  QueryBuilder
} from 'convex/server'
import { NoOp } from 'convex-helpers/server/customFunctions'
import type * as z from 'zod'
import { createCodecCallOverrides } from '../actionCtx'
import { createZodvexCustomization, type ZodvexUnderlyingDb } from '../customization'
import type { ZodvexDatabaseReader, ZodvexDatabaseWriter } from '../db'
import type { ZodValidator } from '../mapping'
import type { ZodTableMap } from '../schema'
import type { AnyRegistry, ExtractCtx, Overwrite } from '../types'
import type { $ZodObject } from '../zod-core'
import { applyCustomizationResult, type MergePatch } from './contracts'
import type { CustomBuilder } from './customFunctions'
import { zCustomAction, zCustomMutation, zCustomQuery } from './customFunctions'

/**
 * The context type received by query handlers when wrapDb: true.
 * Replaces ctx.db with ZodvexDatabaseReader while preserving auth, storage, etc.
 */
export type ZodvexQueryCtx<
  DM extends GenericDataModel,
  DD extends Record<string, any> = Record<string, any>
> = Overwrite<GenericQueryCtx<DM>, { db: ZodvexDatabaseReader<DM, DD> }>

/**
 * The context type received by mutation handlers when wrapDb: true.
 * Replaces ctx.db with ZodvexDatabaseWriter while preserving auth, storage, etc.
 */
export type ZodvexMutationCtx<
  DM extends GenericDataModel,
  DD extends Record<string, any> = Record<string, any>
> = Overwrite<GenericMutationCtx<DM>, { db: ZodvexDatabaseWriter<DM, DD> }>

/**
 * The context type received by action handlers.
 * Currently identical to GenericActionCtx (actions don't have ctx.db),
 * but exported for API symmetry and forward compatibility.
 */
export type ZodvexActionCtx<DM extends GenericDataModel> = GenericActionCtx<DM>

/**
 * Empty codec context — used when the codec layer adds nothing to ctx (e.g. actions, wrapDb:false).
 *
 * MUST be {} not Record<string, never>. Record<string, never> has keyof = string (index signature),
 * causing MergePatch<Ctx, Record<string, never>> to strip all properties via Omit<Ctx, string>.
 * The {} type has keyof = never, so MergePatch passes through correctly.
 */
// biome-ignore lint/complexity/noBannedTypes: {} is semantically correct here — see comment above
type NoCodecCtx = {}

type InternalCustomization<
  Ctx extends object = Record<string, unknown>,
  Patch extends Record<string, unknown> = Record<string, unknown>,
  Extra extends Record<string, unknown> = Record<string, unknown>
> = {
  args: Record<string, never>
  input: (
    ctx: Ctx,
    args: Record<string, never>,
    extra?: Extra
  ) => MaybePromise<{
    ctx: Patch
    args: Record<string, never>
  }>
}

type InitServerBuilders<DM extends GenericDataModel> = {
  query: QueryBuilder<DM, 'public'>
  mutation: MutationBuilder<DM, 'public'>
  action: ActionBuilder<DM, 'public'>
  internalQuery: QueryBuilder<DM, 'internal'>
  internalMutation: MutationBuilder<DM, 'internal'>
  internalAction: ActionBuilder<DM, 'internal'>
}

type MaybePromise<T> = T | Promise<T>

/**
 * The runtime type of a customization's declared args (`z.output`), with one
 * correction for the **empty** case: `z.output<$ZodObject<{}>>` widens to
 * `{ [x: string]: unknown }`, which is wrong (an args-less customization receives
 * no args) and breaks standalone customizations whose `input` params are
 * hand-annotated narrower than that wide index signature (the #72-fallout
 * regression). `{} extends ZArgs` catches both `{}` and the `Record<string, never>`
 * default while staying false for real declared args.
 */
type ResolvedCustomArgs<ZArgs extends ZodValidator> =
  // biome-ignore lint/complexity/noBannedTypes: {} is the empty-object probe, intentional
  {} extends ZArgs ? Record<string, never> : z.output<$ZodObject<ZArgs>>

/**
 * A `.withContext()` customization for zodvex builders. Unlike convex-helpers'
 * `Customization` (which types `args` as Convex `PropertyValidators`), the
 * declared `args` are **zod** — they run through the same zod→Convex + codec
 * pipeline as consumer args, so `input` receives the **decoded runtime** values
 * and the resulting function registers the wire validator. See #72.
 *
 * For a reusable, standalone customization, author it with {@link defineContext}
 * (full inference, zero annotations) — a bare object literal has no contextual
 * type, so its `input` params would otherwise need hand-annotations that drift
 * from this type.
 */
export type ZodvexCustomization<
  InputCtx,
  ZArgs extends ZodValidator,
  CustomCtx extends Record<string, any>,
  CustomMadeArgs extends Record<string, any>,
  ExtraArgs extends Record<string, any>
> = {
  args?: ZArgs
  input?: (
    ctx: InputCtx,
    args: ResolvedCustomArgs<ZArgs>,
    extra?: ExtraArgs
  ) => MaybePromise<{
    ctx: CustomCtx
    args?: CustomMadeArgs
    onSuccess?: (params: { ctx: unknown; args: unknown; result: unknown }) => unknown
  }>
}

/**
 * A zodvex builder: callable CustomBuilder + .withContext() for composing
 * user customizations on top of the codec layer.
 *
 * .withContext() is NOT chainable — returns a plain CustomBuilder.
 * To compose multiple customizations, compose them before passing to .withContext().
 */
export type ZodvexBuilder<
  FuncType extends 'query' | 'mutation' | 'action',
  CodecCtx extends Record<string, any>,
  InputCtx extends Record<string, any>,
  Visibility extends FunctionVisibility
> = CustomBuilder<
  FuncType,
  Record<string, never>,
  CodecCtx,
  Record<string, never>,
  InputCtx,
  Visibility,
  Record<string, any>
> & {
  withContext: <
    ZArgs extends ZodValidator = Record<string, never>,
    CustomCtx extends Record<string, any> = Record<string, never>,
    CustomMadeArgs extends Record<string, any> = Record<string, never>,
    ExtraArgs extends Record<string, any> = Record<string, any>
  >(
    customization: ZodvexCustomization<
      MergePatch<InputCtx, CodecCtx>,
      ZArgs,
      CustomCtx,
      CustomMadeArgs,
      ExtraArgs
    >
  ) => CustomBuilder<
    FuncType,
    ResolvedCustomArgs<ZArgs>,
    MergePatch<CodecCtx, CustomCtx>,
    CustomMadeArgs,
    InputCtx,
    Visibility,
    ExtraArgs
  >
}

type AnyZodvexBuilder = ZodvexBuilder<any, any, any, any>

/**
 * The input ctx a builder's `.withContext()` expects (the codec-wrapped ctx).
 * Same-kind builders share it — `zm`/`zim`, `za`/`zia`, `zq`/`ziq` differ only in
 * visibility — so a customization typed against it is reusable across both.
 */
type InputCtxOf<B extends AnyZodvexBuilder> =
  B extends ZodvexBuilder<any, infer CodecCtx, infer InputCtx, any>
    ? MergePatch<InputCtx, CodecCtx>
    : never

/**
 * Author a reusable `.withContext()` customization with full type inference.
 *
 * A standalone customization object has no contextual type, so its `input` params
 * trip `noImplicitAny` and must be hand-annotated — and that hand annotation drifts
 * from zodvex's internal type (the #72-fallout break). `defineContext` is an
 * **identity at runtime** (`(_builder, c) => c`); its sole purpose is to be an
 * inference site:
 *
 * - the `builder` argument pins the input ctx, so `input`'s `ctx` and `args` are
 *   inferred (zero annotations);
 * - the output generics (`CustomCtx` / `CustomMadeArgs` / `ExtraArgs`) are inferred
 *   from your `input`'s return, so the handler downstream still sees the precise
 *   merged ctx (which a standalone type annotation cannot do — only inference from
 *   the value, via this function, preserves it).
 *
 * The result carries no visibility, so it feeds **both** same-kind builders — pass
 * either (`zm`/`zim`, `za`/`zia`, `zq`/`ziq` share the input ctx):
 *
 * ```ts
 * const authed = defineContext(zm, {
 *   args: {},
 *   input: async (ctx, _args, extra?: { required?: Entitlement[] }) => ({
 *     ctx: { ...ctx, identity: await resolveIdentity(ctx) },
 *     args: {},
 *   }),
 * })
 * export const appMutation         = zm.withContext(authed)
 * export const appInternalMutation = zim.withContext(authed)
 * ```
 */
export function defineContext<
  B extends AnyZodvexBuilder,
  ZArgs extends ZodValidator = Record<string, never>,
  CustomCtx extends Record<string, any> = Record<string, never>,
  CustomMadeArgs extends Record<string, any> = Record<string, never>,
  ExtraArgs extends Record<string, any> = Record<string, any>
>(
  _builder: B,
  customization: ZodvexCustomization<InputCtxOf<B>, ZArgs, CustomCtx, CustomMadeArgs, ExtraArgs>
): ZodvexCustomization<InputCtxOf<B>, ZArgs, CustomCtx, CustomMadeArgs, ExtraArgs> {
  return customization
}

// Overload 1: wrapDb: false — no codec DB wrapping
export function initZodvex<DM extends GenericDataModel>(
  schema: { __zodTableMap: ZodTableMap },
  server: {
    query: QueryBuilder<DM, 'public'>
    mutation: MutationBuilder<DM, 'public'>
    action: ActionBuilder<DM, 'public'>
    internalQuery: QueryBuilder<DM, 'internal'>
    internalMutation: MutationBuilder<DM, 'internal'>
    internalAction: ActionBuilder<DM, 'internal'>
  },
  options: { wrapDb: false; registry?: () => AnyRegistry }
): {
  zq: ZodvexBuilder<'query', NoCodecCtx, GenericQueryCtx<DM>, 'public'>
  zm: ZodvexBuilder<'mutation', NoCodecCtx, GenericMutationCtx<DM>, 'public'>
  za: ZodvexBuilder<'action', NoCodecCtx, GenericActionCtx<DM>, 'public'>
  ziq: ZodvexBuilder<'query', NoCodecCtx, GenericQueryCtx<DM>, 'internal'>
  zim: ZodvexBuilder<'mutation', NoCodecCtx, GenericMutationCtx<DM>, 'internal'>
  zia: ZodvexBuilder<'action', NoCodecCtx, GenericActionCtx<DM>, 'internal'>
}

// Overload 2: wrapDb: true (default) — codec DB wrapping with decoded types
// DD (DecodedDocs) is inferred from schema.__decodedDocs, carrying the decoded
// document types computed by DecodedDocFor<T> in defineZodSchema.
export function initZodvex<
  DM extends GenericDataModel,
  DD extends Record<string, any> = Record<string, any>
>(
  schema: { __zodTableMap: ZodTableMap; __decodedDocs: DD },
  server: {
    query: QueryBuilder<DM, 'public'>
    mutation: MutationBuilder<DM, 'public'>
    action: ActionBuilder<DM, 'public'>
    internalQuery: QueryBuilder<DM, 'internal'>
    internalMutation: MutationBuilder<DM, 'internal'>
    internalAction: ActionBuilder<DM, 'internal'>
  },
  options?: {
    wrapDb?: true
    registry?: () => AnyRegistry
    /**
     * Resolve the database the codec wrapper delegates to, instead of `ctx.db`.
     * Lets native-shape layers (e.g. convex-helpers triggers) sit under the
     * codec layer — codec on top → triggers → real db. See #92.
     *
     * ```ts
     * const triggers = new Triggers<DataModel>()
     * initZodvex(schema, server, {
     *   underlyingDb: { mutation: (ctx) => triggers.wrapDB(ctx).db }
     * })
     * ```
     */
    underlyingDb?: ZodvexUnderlyingDb<
      GenericQueryCtx<DM>,
      GenericMutationCtx<DM>,
      GenericDatabaseReader<DM>,
      GenericDatabaseWriter<DM>
    >
  }
): {
  zq: ZodvexBuilder<'query', { db: ZodvexDatabaseReader<DM, DD> }, GenericQueryCtx<DM>, 'public'>
  zm: ZodvexBuilder<
    'mutation',
    { db: ZodvexDatabaseWriter<DM, DD> },
    GenericMutationCtx<DM>,
    'public'
  >
  za: ZodvexBuilder<'action', NoCodecCtx, GenericActionCtx<DM>, 'public'>
  ziq: ZodvexBuilder<'query', { db: ZodvexDatabaseReader<DM, DD> }, GenericQueryCtx<DM>, 'internal'>
  zim: ZodvexBuilder<
    'mutation',
    { db: ZodvexDatabaseWriter<DM, DD> },
    GenericMutationCtx<DM>,
    'internal'
  >
  zia: ZodvexBuilder<'action', NoCodecCtx, GenericActionCtx<DM>, 'internal'>
}

// Implementation
export function initZodvex<DM extends GenericDataModel, DD extends Record<string, unknown>>(
  schema: { __zodTableMap: ZodTableMap; __decodedDocs?: DD },
  server: InitServerBuilders<DM>,
  options?: {
    wrapDb?: boolean
    registry?: () => AnyRegistry
    underlyingDb?: ZodvexUnderlyingDb<
      GenericQueryCtx<DM>,
      GenericMutationCtx<DM>,
      GenericDatabaseReader<DM>,
      GenericDatabaseWriter<DM>
    >
  }
) {
  const wrap = options?.wrapDb !== false
  if (!wrap && options?.underlyingDb) {
    throw new Error(
      '[zodvex] initZodvex: `underlyingDb` requires the codec db wrapper — ' +
        'remove `wrapDb: false` or drop `underlyingDb`.'
    )
  }
  const codec = createZodvexCustomization<DM, DD>(schema.__zodTableMap, {
    underlyingDb: options?.underlyingDb
  })
  const noOp = createNoOpCustomization()

  const registryThunk = options?.registry
  const actionCust = createActionCustomization<DM>(registryThunk, noOp)
  function createBuilders<
    QueryPatch extends Record<string, unknown>,
    MutationPatch extends Record<string, unknown>
  >(
    queryCust: InternalCustomization<GenericQueryCtx<DM>, QueryPatch>,
    mutationDbCust: InternalCustomization<GenericMutationCtx<DM>, MutationPatch>
  ) {
    const mutationCust = createMutationCustomization(mutationDbCust, registryThunk)
    return {
      zq: createZodvexBuilder(server.query, queryCust, zCustomQuery),
      zm: createZodvexBuilder(server.mutation, mutationCust, zCustomMutation),
      za: createZodvexBuilder(server.action, actionCust, zCustomAction),
      ziq: createZodvexBuilder(server.internalQuery, queryCust, zCustomQuery),
      zim: createZodvexBuilder(server.internalMutation, mutationCust, zCustomMutation),
      zia: createZodvexBuilder(server.internalAction, actionCust, zCustomAction)
    }
  }
  return wrap ? createBuilders(codec.query, codec.mutation) : createBuilders(noOp, noOp)
}

function createNoOpCustomization(): InternalCustomization<object, NoCodecCtx> {
  return { args: {} as Record<string, never>, input: NoOp.input }
}

function createActionCustomization<DM extends GenericDataModel>(
  registryThunk: (() => AnyRegistry) | undefined,
  noOp: InternalCustomization<object, NoCodecCtx>
): InternalCustomization<GenericActionCtx<DM>, NoCodecCtx> {
  if (!registryThunk) {
    return noOp
  }

  return {
    args: {} as Record<string, never>,
    input: async (ctx: GenericActionCtx<DM>) => ({
      // Auto-encode codec args at outbound call sites: runQuery/runMutation
      // (encode args, decode result) and scheduler.runAfter/runAt (encode args).
      ctx: createCodecCallOverrides(registryThunk(), ctx),
      args: {}
    })
  }
}

/**
 * Composes the codec DB customization with outbound codec-arg encoding for the
 * mutation builders. Mutations expose `ctx.scheduler` (runAfter/runAt), so when
 * a registry is provided those calls auto-encode decoded codec args to wire —
 * symmetric with the inbound decode the receiving function already performs.
 *
 * Without a registry, the DB customization is returned unchanged.
 */
function createMutationCustomization<
  DM extends GenericDataModel,
  Patch extends Record<string, unknown>
>(
  dbCust: InternalCustomization<GenericMutationCtx<DM>, Patch>,
  registryThunk: (() => AnyRegistry) | undefined
): InternalCustomization<GenericMutationCtx<DM>, Patch> {
  if (!registryThunk) {
    return dbCust
  }

  return {
    args: {} as Record<string, never>,
    input: async (
      ctx: GenericMutationCtx<DM>,
      _args: Record<string, never>,
      extra?: Record<string, unknown>
    ) => {
      const dbResult = await dbCust.input(ctx, {}, extra)
      const callOverrides = createCodecCallOverrides(registryThunk(), ctx)
      return {
        ctx: { ...dbResult.ctx, ...callOverrides },
        args: {}
      }
    }
  }
}

/**
 * Composes a codec customization with a user customization.
 * Codec input runs first (wraps ctx.db), user input runs second
 * (sees codec-wrapped ctx.db).
 *
 * Propagates onSuccess from the user's customization through the composed
 * return value so customFnBuilder can find it.
 *
 * @internal Exported for testing only -- not part of the public API.
 */
export function composeCustomizations<
  Ctx extends object,
  CodecCtx extends Record<string, unknown>,
  ZArgs extends ZodValidator = Record<string, never>,
  CustomCtx extends Record<string, unknown> = Record<string, never>,
  MadeArgs extends Record<string, unknown> = Record<string, never>,
  Extra extends Record<string, unknown> = Record<string, unknown>
>(
  codecCust: InternalCustomization<Ctx, CodecCtx, Extra>,
  userCust: ZodvexCustomization<MergePatch<Ctx, CodecCtx>, ZArgs, CustomCtx, MadeArgs, Extra>
) {
  return {
    args: userCust.args ?? {},
    input: async (ctx: Ctx, args: ResolvedCustomArgs<ZArgs>, extra?: Extra) => {
      // 1. Codec layer: wrap ctx.db
      const codecResult = await codecCust.input(ctx, {}, extra)
      // The public builder contract models context patches with MergePatch.
      // Generic object spread otherwise infers an incompatible intersection.
      const codecCtx = { ...ctx, ...codecResult.ctx } as MergePatch<Ctx, CodecCtx>

      // 2. User layer: sees codec-wrapped ctx.db
      if (!userCust.input) {
        return { ctx: codecResult.ctx, args: {} }
      }
      const userResult = await userCust.input(codecCtx, args, extra)

      // 3. Merge ctx/args; pass through user's onSuccess (convex-helpers convention)
      const merged = applyCustomizationResult(codecResult.ctx, {}, userResult)
      return {
        ctx: merged.finalCtx,
        args: merged.finalArgs,
        ...(userResult.onSuccess && { onSuccess: userResult.onSuccess })
      }
    }
  }
}

/**
 * Creates a zodvex-enhanced builder: a CustomBuilder callable with
 * a .withContext() method for composing user customizations.
 *
 * .withContext() is NOT chainable — returns a plain CustomBuilder.
 * To compose multiple customizations, compose them before passing
 * to .withContext().
 *
 * @internal Exported for testing only -- not part of the public API.
 */
type BuilderCtx<B> = ExtractCtx<B> extends object ? ExtractCtx<B> : never
type FactoryFor<B extends (definition: never) => object> =
  ReturnType<B> extends { isQuery: true }
    ? typeof zCustomQuery
    : ReturnType<B> extends { isMutation: true }
      ? typeof zCustomMutation
      : typeof zCustomAction

// Keep the factory aligned with the public contract as conditional patch types
// flow through initZodvex overloads. The implementation is checked against it.
export function createZodvexBuilder<
  Builder extends (definition: never) => object,
  CodecCtx extends Record<string, unknown>
>(
  rawBuilder: Builder,
  codecCust: InternalCustomization<BuilderCtx<Builder>, CodecCtx>,
  customFn: FactoryFor<NoInfer<Builder>>
): ZodvexBuilder<
  ReturnType<Builder> extends { isQuery: true }
    ? 'query'
    : ReturnType<Builder> extends { isMutation: true }
      ? 'mutation'
      : 'action',
  CodecCtx,
  BuilderCtx<Builder>,
  ReturnType<Builder> extends { isInternal: true } ? 'internal' : 'public'
> {
  type Ctx = BuilderCtx<Builder>
  type Kind =
    ReturnType<Builder> extends { isQuery: true }
      ? 'query'
      : ReturnType<Builder> extends { isMutation: true }
        ? 'mutation'
        : 'action'
  type Visibility = ReturnType<Builder> extends { isInternal: true } ? 'internal' : 'public'
  // These legacy entry points type declared args as Convex validators even
  // though their shared implementation also accepts Zod shapes. Retain their
  // known registration contract at this one schema-language boundary.
  const registerBase = customFn as unknown as (
    builder: Builder,
    customization: InternalCustomization<Ctx, CodecCtx>
  ) => CustomBuilder<
    Kind,
    Record<string, never>,
    CodecCtx,
    Record<string, never>,
    Ctx,
    Visibility,
    Record<string, unknown>
  >
  const base = registerBase(rawBuilder, codecCust)

  const withContext = <
    ZArgs extends ZodValidator = Record<string, never>,
    CustomCtx extends Record<string, unknown> = Record<string, never>,
    MadeArgs extends Record<string, unknown> = Record<string, never>,
    Extra extends Record<string, unknown> = Record<string, unknown>
  >(
    userCust: ZodvexCustomization<MergePatch<Ctx, CodecCtx>, ZArgs, CustomCtx, MadeArgs, Extra>
  ) => {
    const composed = composeCustomizations(codecCust, userCust)
    // zCustom* still expose Convex-only customization declarations for legacy
    // callers. Their runtime also handles Zod declarations; this adapter keeps
    // that schema-language boundary local while retaining decoded argument types.
    const register = customFn as unknown as (
      builder: Builder,
      customization: typeof composed
    ) => CustomBuilder<
      Kind,
      ResolvedCustomArgs<ZArgs>,
      MergePatch<CodecCtx, CustomCtx>,
      MadeArgs,
      Ctx,
      Visibility,
      Extra
    >
    return register(rawBuilder, composed)
  }

  return Object.assign(base, { withContext })
}
