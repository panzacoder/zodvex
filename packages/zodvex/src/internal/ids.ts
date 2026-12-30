/**
 * IDs + registry for Convex + Zod v4
 */

import type { GenericId } from 'convex/values'
import * as z from 'zod'
import type { $ZodType } from './zod-core'

// Stored on the schema itself: each entrypoint bundles its own copy of this
// module, so a module-level map would miss ids created by another bundle.
const METADATA = Symbol.for('zodvex.metadata')

export const registryHelpers = {
  getMetadata: (type: $ZodType) => (type as any)?.[METADATA],
  setMetadata: (type: $ZodType, meta: any) =>
    Object.defineProperty(type, METADATA, {
      value: meta,
      enumerable: false,
      writable: true,
      configurable: true
    })
}

/**
 * Create a Zod validator for a Convex Id
 *
 * Compatible with AI SDK and other tools that don't support transforms.
 * Uses type-level branding instead of runtime transforms for GenericId<T> compatibility.
 *
 * @deprecated Use `zx.id()` instead for consistent naming with other zodvex helpers.
 * ```typescript
 * import { zx } from 'zodvex'
 * zx.id('users')  // instead of zid('users')
 * ```
 *
 * @param tableName - The Convex table name for this ID
 * @returns A Zod string validator typed as GenericId<TableName>
 */
export function zid<TableName extends string>(
  tableName: TableName
): $ZodType<GenericId<TableName>> & { _tableName: TableName } {
  // Create base string validator with refinement (no transform or brand)
  const baseSchema = z.string().check(
    z.refine(val => typeof val === 'string' && val.length > 0, {
      message: `Invalid ID for table "${tableName}"`
    }),
    // Add a human-readable marker for client-side introspection utilities
    // used in apps/native (e.g., to detect relationship fields in dynamic forms).
    z.describe(`convexId:${tableName}`)
  )

  // Store metadata for registry lookup so mapping can convert to v.id(tableName)
  registryHelpers.setMetadata(baseSchema, {
    isConvexId: true,
    tableName
  })

  // Add the tableName property for type-level detection
  const branded = baseSchema as any
  branded._tableName = tableName

  // Type assertion provides GenericId<TableName> typing without runtime transform
  // This maintains type safety while being compatible with AI SDK and similar tools
  return branded as $ZodType<GenericId<TableName>> & { _tableName: TableName }
}

export type Zid<TableName extends string> = ReturnType<typeof zid<TableName>>
