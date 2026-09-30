import { $ZodCodec, $ZodType } from '../../internal/zod-core'
import { schemaShapeSource } from './schemaShapeSource'

/**
 * Produces a structural fingerprint for a ZodCodec, so two factory-created
 * instances built with the same arguments match even though their identities
 * differ. Returns '' when the codec cannot be fingerprinted, which leaves it
 * resolvable only by identity or brand.
 *
 * The fingerprint covers the whole wire (in) and runtime (out) schema trees,
 * including checks on nested fields: `sensitive(z.string().max(100))` keeps its
 * bound on the wire object's `value` field, not at the top level, and must not
 * collide with `sensitive(z.string().max(4000))`.
 *
 * Functions (transforms, default `when` guards, z.custom() predicates) are
 * compared by `.toString()`; a residual gap remains for identical source with
 * different captured closure config. Refinements (`.refine()`, `.superRefine()`,
 * `.check()`) are the exception: their predicates routinely close over config
 * (limits, allow-lists), so a codec carrying one is never matched by structure.
 */
export function fingerprintCodec(schema: $ZodType): string {
  if (!(schema instanceof $ZodCodec)) return ''
  const def = schema._zod.def as {
    in: $ZodType
    out: $ZodType
    transform?: unknown
    reverseTransform?: unknown
  }
  const wire = fingerprintTree(def.in)
  const runtime = fingerprintTree(def.out)
  if (wire === null || runtime === null) return ''
  const transform = typeof def.transform === 'function' ? def.transform.toString() : ''
  const reverse = typeof def.reverseTransform === 'function' ? def.reverseTransform.toString() : ''
  return `${schemaShapeSource(def.in)}#${wire}|${schemaShapeSource(def.out)}#${runtime}|${transform}|${reverse}`
}

/** Thrown inside the tree walk when a schema cannot be compared by structure. */
const UNCOMPARABLE = Symbol('zodvex.fingerprint.uncomparable')

/** Serializes a schema tree for fingerprinting; null when it cannot be compared. */
function fingerprintTree(schema: $ZodType): string | null {
  try {
    return serializeSchema(schema, new Set())
  } catch (error) {
    if (error === UNCOMPARABLE) return null
    throw error
  }
}

// Error messages never change what a schema accepts.
const IGNORED_DEF_KEYS = new Set(['error', 'message'])

function serializeSchema(schema: $ZodType, path: Set<$ZodType>): string {
  // A cycle or z.lazy() hides the subtree behind a getter we cannot compare.
  if (path.has(schema)) throw UNCOMPARABLE
  const def = schema._zod.def as unknown as Record<string, unknown>
  if (def.type === 'lazy') throw UNCOMPARABLE
  path.add(schema)
  const parts: string[] = []
  for (const key of Object.keys(def).sort()) {
    if (IGNORED_DEF_KEYS.has(key)) continue
    const value =
      key === 'checks' ? serializeChecks(def.checks, path) : serializeValue(def[key], path)
    parts.push(`${key}=${value}`)
  }
  path.delete(schema)
  return `{${parts.join(',')}}`
}

/** Checks in declaration order, since an overwrite (`.trim()`) before or after a bound differs. */
function serializeChecks(checks: unknown, path: Set<$ZodType>): string {
  if (!Array.isArray(checks)) return '[]'
  const parts = checks.map(check => {
    const def = (check as any)?._zod?.def as Record<string, unknown> | undefined
    if (!def) return '?'
    if (def.check === 'custom') throw UNCOMPARABLE
    const fields = Object.keys(def)
      .sort()
      .filter(key => !IGNORED_DEF_KEYS.has(key))
      .map(key => `${key}=${serializeValue(def[key], path)}`)
    return `(${fields.join(',')})`
  })
  return `[${parts.join('&')}]`
}

function serializeValue(value: unknown, path: Set<$ZodType>): string {
  if (value instanceof $ZodType) return serializeSchema(value, path)
  if (typeof value === 'function') return `fn:${value.toString()}`
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'symbol') return value.toString()
  if (value === undefined) return 'undefined'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (value instanceof RegExp) return `re:/${value.source}/${value.flags}`
  if (value instanceof Date) return `date:${value.toISOString()}`
  if (Array.isArray(value)) return `[${value.map(v => serializeValue(v, path)).join(',')}]`
  const proto = Object.getPrototypeOf(value)
  // Class instances (Set, Map, user classes) carry state we cannot read generically.
  if (proto !== Object.prototype && proto !== null) throw UNCOMPARABLE
  const entries = Object.keys(value)
    .sort()
    .map(
      key =>
        `${JSON.stringify(key)}:${serializeValue((value as Record<string, unknown>)[key], path)}`
    )
  return `{${entries.join(',')}}`
}
