import {
  type DefaultFunctionArgs,
  type RegisteredAction,
  type RegisteredMutation,
  type RegisteredQuery
} from 'convex/server'
import { z } from 'zod'

export type InferArgs<A> = A extends z.ZodObject<infer S>
  ? z.infer<z.ZodObject<S>>
  : A extends Record<string, z.ZodTypeAny>
    ? { [K in keyof A]: z.infer<A[K]> }
    : A extends z.ZodTypeAny
      ? z.infer<A>
      : Record<string, never>

export type InferReturns<R> = R extends z.ZodTypeAny ? z.output<R> : R extends undefined ? any : R

// For handler authoring: what the handler returns before wrapper validation/encoding
export type InferHandlerReturns<R> = R extends z.ZodTypeAny ? z.input<R> : any

export type ExtractCtx<Builder> = Builder extends {
  (fn: { handler: (ctx: infer Ctx, ...args: any[]) => any }): any
}
  ? Ctx
  : never

// Flattens mapped/conditional types for better readability and sometimes helps instantiation
type Simplify<T> = { [K in keyof T]: T[K] } & {}

// Remap only Args/Returns on an already-registered function type
type WithArgsAndReturns<F, ArgsType, ReturnsType> = F extends RegisteredQuery<infer V, any, any>
  ? RegisteredQuery<
      V,
      ArgsType extends DefaultFunctionArgs ? ArgsType : DefaultFunctionArgs,
      ReturnsType
    >
  : F extends RegisteredMutation<infer V, any, any>
    ? RegisteredMutation<
        V,
        ArgsType extends DefaultFunctionArgs ? ArgsType : DefaultFunctionArgs,
        ReturnsType
      >
    : F extends RegisteredAction<infer V, any, any>
      ? RegisteredAction<
          V,
          ArgsType extends DefaultFunctionArgs ? ArgsType : DefaultFunctionArgs,
          ReturnsType
        >
      : never

// Base on the actual registered type returned by the builder and only swap args/returns.
// Note: no Promise wrapper here; Convex codegen will await-normalize on the client side.
export type PreserveReturnType<
  Builder extends (...args: any) => any,
  ArgsType,
  ReturnsType
> = WithArgsAndReturns<ReturnType<Builder>, ArgsType, ReturnsType>

// Preserve precise argument types for better client API types.
// Fall back to empty object when no args.
// Mark a Zod schema as "loose" to opt-out of deep type instantiation.
export type Loose<T extends z.ZodTypeAny> = T & { _zodvexLooseBrand?: true }

export type ZodToConvexArgs<A> = Simplify<
  A extends z.ZodObject<any>
    ? (A extends { _zodvexLooseBrand?: true }
        ? Record<string, unknown>
        : z.infer<A>)
    : A extends Record<string, z.ZodTypeAny>
      ? { [K in keyof A]: z.infer<A[K]> }
      : A extends z.ZodTypeAny
        ? { value: z.infer<A> }
        : Record<string, never>
>

// ---------- Type-level Zod -> Convex mappings (for precise DataModel typing) ----------

// Optionality for object fields (Convex validator optional flag)
export type ZodOptionality<T extends z.ZodTypeAny> = T extends z.ZodDefault<any>
  ? 'optional'
  : T extends z.ZodOptional<any>
    ? 'optional'
    : 'required'

// Value type Convex validators should represent for a given Zod type
export type ZodToConvexTs<T extends z.ZodTypeAny> =
  // Strip wrappers first
  T extends z.ZodDefault<infer U extends z.ZodTypeAny> ? ZodToConvexTs<U>
  : T extends z.ZodOptional<infer U extends z.ZodTypeAny> ? ZodToConvexTs<U>
  : T extends z.ZodNullable<infer U extends z.ZodTypeAny> ? ZodToConvexTs<U> | null
  // Base shapes
  : T extends z.ZodString ? string
  : T extends z.ZodNumber ? number
  : T extends z.ZodBigInt ? bigint
  : T extends z.ZodBoolean ? boolean
  : T extends z.ZodDate ? number
  : T extends z.ZodNull ? null
  : T extends z.ZodLiteral<infer L> ? L
  : T extends z.ZodEnum<any> ? z.infer<T>
  : T extends z.ZodArray<infer El extends z.ZodTypeAny> ? ZodToConvexTs<El>[]
  : T extends z.ZodRecord<any, infer V extends z.ZodTypeAny> ? Record<string, ZodToConvexTs<V>>
  : T extends z.ZodObject<infer S extends Record<string, z.ZodTypeAny>> ? { [K in keyof S]: ZodToConvexTs<S[K]> }
  : T extends z.ZodUnion<infer Members> ? (Members extends readonly z.ZodTypeAny[] ? ZodToConvexTs<Members[number]> : any)
  // Fallback to Zod's inferred type when specific cases above don't match
  : z.infer<T>

// Resolve a ZodObject raw shape from various accepted inputs
export type InferZodRawShape<ShapeOrObject> = ShapeOrObject extends z.ZodObject<infer S>
  ? S
  : ShapeOrObject extends z.ZodRawShape
    ? ShapeOrObject
    : ShapeOrObject extends Record<string, z.ZodTypeAny>
      ? ShapeOrObject
      : never

// Build a Convex PropertyValidators map from a Zod shape
import type { Validator } from 'convex/values'
export type ZodShapeToPropertyValidators<Shape extends Record<string, any>> = {
  [K in keyof Shape]: Shape[K] extends z.ZodTypeAny
    ? Validator<ZodToConvexTs<Shape[K]>, ZodOptionality<Shape[K]>, any>
    : Validator<any, any, any>
}
