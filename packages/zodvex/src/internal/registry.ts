import * as z from 'zod'
import { $ZodCodec, $ZodDate, $ZodType, globalRegistry } from './zod-core'
import { isZxDateCodec } from './zxDateBrand'

// ============================================================================
// JSON Schema Override Support
// ============================================================================
// Zod's toJSONSchema doesn't support transforms, brands, and other "unrepresentable"
// types by default. This module provides overrides for zodvex-managed types
// so they can be used with AI SDKs and other JSON Schema-based tools.

/**
 * Checks if a schema is a zid (Convex ID) schema by looking at its description.
 * zid schemas are marked with "convexId:{tableName}" in their description.
 */
export function isZidSchema(schema: $ZodType): boolean {
  const description = globalRegistry.get(schema)?.description
  return typeof description === 'string' && description.startsWith('convexId:')
}

/**
 * Extracts the table name from a zid schema's description.
 * Returns undefined if not a zid schema.
 */
export function getZidTableName(schema: $ZodType): string | undefined {
  const description = globalRegistry.get(schema)?.description
  if (typeof description === 'string' && description.startsWith('convexId:')) {
    return description.slice('convexId:'.length)
  }
  return undefined
}

/**
 * Context object passed to the JSON Schema override function.
 * Uses 'any' types for compatibility with Zod's internal types.
 */
export interface JSONSchemaOverrideContext {
  zodSchema: any // Zod's internal $ZodTypes
  jsonSchema: any // Zod's JSONSchema.BaseSchema
}

/**
 * Override function for z.toJSONSchema that handles zodvex-managed types.
 *
 * Handles:
 * - zx.id() schemas: Converts to { type: "string" } with convexId format
 * - zx.date(): Converts to { type: "string", format: "date-time" }
 *
 * @example
 * ```ts
 * import * as z from 'zod'
 * import { zx, zodvexJSONSchemaOverride } from 'zodvex'
 *
 * const schema = z.object({
 *   userId: zx.id('users'),
 *   name: z.string()
 * })
 *
 * const jsonSchema = z.toJSONSchema(schema, {
 *   unrepresentable: 'any',
 *   override: zodvexJSONSchemaOverride
 * })
 * // => { type: "object", properties: { userId: { type: "string" }, name: { type: "string" } } }
 * ```
 */
export function zodvexJSONSchemaOverride(ctx: JSONSchemaOverrideContext): void {
  const { zodSchema, jsonSchema } = ctx

  // Handle zid schemas (transforms with convexId description)
  if (isZidSchema(zodSchema)) {
    const tableName = getZidTableName(zodSchema)
    // Set our properties - don't clear existing ones set by user overrides
    // When unrepresentable: 'any', Zod already gives us {} so no clearing needed
    jsonSchema.type = 'string'
    if (tableName) {
      jsonSchema.format = `convex-id:${tableName}`
    }
    // Preserve the description from .describe() - this is what the LLM sees
    // Use globalRegistry for mini compatibility (zod/mini lacks the .description getter)
    const schemaDescription = globalRegistry.get(zodSchema)?.description
    if (schemaDescription) {
      jsonSchema.description = schemaDescription
    }
    return
  }

  // Handle z.date() - convert to ISO 8601 string format
  // Zod v4 passes real schema instances here (ZodDate has `type === 'date'`).
  if (zodSchema instanceof $ZodDate || zodSchema._zod.def.type === 'date') {
    jsonSchema.type = 'string'
    jsonSchema.format = 'date-time'
    return
  }

  // Handle zx.date() — detected by its runtime brand, not by shape: a user
  // codec with the same wire/runtime shape (number → custom) must NOT be
  // treated as a date (#100). Its runtime side is a Date, so it gets the same
  // JSON Schema as native z.date(). Without this, the codec is
  // "unrepresentable" and comes out as an unconstrained {} (issue #91).
  //
  // NOTE: the emitted schema (ISO date-time string) describes the RUNTIME
  // value; zx.date()'s wire side is an epoch-ms number. Consumers producing
  // values against this schema must convert before wire validation — see the
  // AI SDK guide.
  if (isZxDateCodec(zodSchema)) {
    jsonSchema.type = 'string'
    jsonSchema.format = 'date-time'
    const description = globalRegistry.get(zodSchema)?.description
    if (description) {
      jsonSchema.description = description
    }
    return
  }

  // Generic codecs (zx.codec / z.codec) — represent them by their WIRE (input)
  // side. JSON Schema describes serialized JSON, and a codec's wire side is by
  // definition its JSON shape: a value matching it round-trips through the
  // codec's decode. (zx.date is special-cased above for LLM friendliness and
  // parity with native z.date().) Consumers needing a different shape for a
  // custom codec can compose their own override ahead of this one.
  if (zodSchema instanceof $ZodCodec) {
    const wire = zodSchema._zod.def.in
    const wireJsonSchema = z.toJSONSchema(wire as any, {
      unrepresentable: 'any',
      override: zodvexJSONSchemaOverride
    }) as Record<string, any>
    delete wireJsonSchema.$schema
    Object.assign(jsonSchema, wireJsonSchema)
    const description = globalRegistry.get(zodSchema)?.description
    if (description) {
      jsonSchema.description = description
    }
    return
  }
}

/**
 * Composes multiple JSON Schema override functions into one.
 * Overrides run in order - first override runs first.
 *
 * Order matters: overrides mutate `jsonSchema` in place, so the LAST one to
 * touch a property wins. `zodvexJSONSchemaOverride` writes codec/zid/date
 * output unconditionally — to customize those, put your override AFTER it
 * (this matches the `toJSONSchema` wrapper, which runs the user override last).
 *
 * @example
 * ```ts
 * import { composeOverrides, zodvexJSONSchemaOverride } from 'zodvex'
 *
 * const myOverride = (ctx) => {
 *   if (ctx.zodSchema.description?.startsWith('myType:')) {
 *     ctx.jsonSchema.type = 'string'
 *     ctx.jsonSchema.format = 'my-format'
 *   }
 * }
 *
 * // zodvex's override runs first; yours runs last and wins on conflicts
 * z.toJSONSchema(schema, {
 *   unrepresentable: 'any',
 *   override: composeOverrides(zodvexJSONSchemaOverride, myOverride)
 * })
 * ```
 */
export function composeOverrides(
  ...overrides: Array<((ctx: JSONSchemaOverrideContext) => void) | undefined>
): (ctx: JSONSchemaOverrideContext) => void {
  return (ctx: JSONSchemaOverrideContext) => {
    for (const override of overrides) {
      override?.(ctx)
    }
  }
}

/**
 * Options for toJSONSchema, matching Zod's interface.
 */
export interface ToJSONSchemaOptions {
  target?: 'draft-4' | 'draft-7' | 'draft-2020-12' | 'openapi-3.0'
  unrepresentable?: 'throw' | 'any'
  cycles?: 'ref' | 'throw'
  reused?: 'ref' | 'inline'
  io?: 'input' | 'output'
  override?: (ctx: JSONSchemaOverrideContext) => void
}

/**
 * Converts a Zod schema to JSON Schema with zodvex-aware overrides.
 *
 * This is a convenience wrapper around z.toJSONSchema that automatically
 * handles zodvex-managed types like zx.id() and zx.date().
 *
 * @example
 * ```ts
 * import { zx, toJSONSchema } from 'zodvex'
 *
 * const schema = z.object({
 *   userId: zx.id('users'),
 *   createdAt: zx.date(),
 *   name: z.string()
 * })
 *
 * const jsonSchema = toJSONSchema(schema)
 * // Works with AI SDK's generateObject, etc.
 * ```
 */
export function toJSONSchema<T extends $ZodType>(
  schema: T,
  options?: ToJSONSchemaOptions
): Record<string, any> {
  const userOverride = options?.override

  return z.toJSONSchema(schema, {
    ...options,
    // Default to 'any' so transforms don't throw
    unrepresentable: options?.unrepresentable ?? 'any',
    // Chain our override with user's override
    override: ctx => {
      zodvexJSONSchemaOverride(ctx)
      userOverride?.(ctx)
    }
  })
}
