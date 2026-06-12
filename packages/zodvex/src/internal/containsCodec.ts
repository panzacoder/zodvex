import type { ZodTableMap } from './schema'
import { $ZodCodec, $ZodType } from './zod-core'

/**
 * Recursively checks whether a Zod schema tree contains a codec ($ZodCodec)
 * anywhere — including zx.date(), zx.codec(), and zodvexCodec() instances.
 *
 * Walks generically over `_zod.def`: any def slot that is a schema, an array
 * of schemas (union options, tuple items), or a record of schemas (object
 * shape) is recursed into. Lazy schemas (`def.getter` is a function) are not
 * resolved — a codec hidden behind z.lazy() is missed, which only makes the
 * check conservative (no false positives).
 */
function schemaContainsCodec(schema: $ZodType, visited: Set<$ZodType>): boolean {
  if (visited.has(schema)) return false
  visited.add(schema)

  if (schema instanceof $ZodCodec) return true

  const def = (schema as any)._zod?.def
  if (!def) return false

  for (const value of Object.values(def)) {
    if (value instanceof $ZodType) {
      if (schemaContainsCodec(value, visited)) return true
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (item instanceof $ZodType && schemaContainsCodec(item, visited)) return true
      }
    } else if (value && typeof value === 'object') {
      for (const item of Object.values(value)) {
        if (item instanceof $ZodType && schemaContainsCodec(item, visited)) return true
      }
    }
  }
  return false
}

/**
 * Whether any table in the map uses a codec in its doc or insert schema.
 * Used by initZodvex to detect the missing-`registry` footgun at init time.
 */
export function tableMapContainsCodecs(tableMap: ZodTableMap): boolean {
  const visited = new Set<$ZodType>()
  for (const schemas of Object.values(tableMap)) {
    if (schemaContainsCodec(schemas.doc, visited)) return true
    if (schemaContainsCodec(schemas.insert, visited)) return true
  }
  return false
}
