// Makes wire values that fit a schema, and broken variations of them.

type Any = any

export function random(seed: number) {
  let state = seed || 1
  const next = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return (state >>> 8) % n
  }
  return { next, pick: <T>(items: readonly T[]): T => items[next(items.length)] as T }
}
export type Random = ReturnType<typeof random>

const STRINGS = [
  'a',
  'abc',
  'me@example.com',
  'https://example.com/a',
  '+15555550100',
  '2024-01-02',
  '2024-01-02T03:04:05.000Z',
  '123e4567-e89b-12d3-a456-426614174000',
  'a'.repeat(32),
  '0123456789abcdef0123456789abcdef',
  '12:30',
  'Ab3x9'
]

/** A value the schema's input side should accept. Refinements may still reject it. */
export function wireSample(schema: Any, r: Random, depth = 0): Any {
  const def = schema._zod.def
  const checks = (def.checks ?? []).map((c: Any) => c._zod.def)
  const go = (s: Any) => wireSample(s, r, depth + 1)
  switch (def.type) {
    case 'string': {
      const patterns = [def, ...checks].map((c: Any) => c.pattern).filter(Boolean)
      const fits = STRINGS.filter(s => patterns.every((p: RegExp) => new RegExp(p.source).test(s)))
      const min = Math.max(0, ...checks.map((c: Any) => c.minimum ?? c.length ?? 0))
      return r.pick(fits.length ? fits : STRINGS).padEnd(min, 'q')
    }
    case 'number': {
      const at = (kind: string) => checks.filter((c: Any) => c.check === kind)
      const low = Math.max(-1e6, ...at('greater_than').map((c: Any) => c.value + (c.inclusive ? 0 : 1)))
      const high = Math.min(2e12, ...at('less_than').map((c: Any) => c.value - (c.inclusive ? 0 : 1)))
      return r.pick([low, high, Math.min(high, Math.max(low, r.pick([0, 1, 7, 1_700_000_000_000])))])
    }
    case 'boolean':
      return r.next(2) === 0
    case 'bigint':
      return 5n
    case 'null':
      return null
    case 'undefined':
    case 'void':
      return undefined
    case 'date':
      return new Date(1_700_000_000_000)
    case 'literal':
      return r.pick(def.values)
    case 'enum':
      return r.pick(Object.values(def.entries))
    case 'array':
      return depth > 8 ? [] : Array.from({ length: r.next(3) }, () => go(def.element))
    case 'object': {
      const out: Any = {}
      for (const [key, field] of Object.entries(def.shape) as [string, Any][]) {
        if (field._zod.optin !== undefined && r.next(3) === 0) continue
        out[key] = go(field)
      }
      return out
    }
    case 'record': {
      const keys = def.keyType._zod.values
      const names = keys ? [...keys] : [go(def.keyType), go(def.keyType)]
      return Object.fromEntries(names.map(k => [k, go(def.valueType)]))
    }
    case 'tuple':
      return def.items.map(go)
    case 'union':
      return go(r.pick(def.options))
    case 'optional':
      return r.next(4) === 0 ? undefined : go(def.innerType)
    case 'nullable':
      return r.next(4) === 0 ? null : go(def.innerType)
    case 'pipe':
      return def.in._zod.def.type === 'transform' ? go(def.out) : go(def.in)
    case 'lazy':
      return go(schema._zod.innerType ?? def.getter())
    case 'any':
    case 'unknown':
    case 'custom':
      return r.pick<Any>(['abc', 'abc', { a: 1 }, ['a'], 3, null])
    default:
      if (def.innerType) return go(def.innerType)
      throw new Error(`No samples for ${def.type}`)
  }
}

const JUNK: Any[] = [undefined, null, 'junk', -1, 1.5, Number.NaN, true, {}, [], ['x'], { a: 1 }]

/** Copies a value with one thing wrong with it. */
export function broken(value: Any, r: Random): Any {
  if (r.next(6) === 0 || value === null || typeof value !== 'object' || value instanceof Date)
    return r.pick(JUNK)
  if (Array.isArray(value)) {
    const copy = [...value]
    if (copy.length === 0 || r.next(4) === 0) return [...copy, r.pick(JUNK)]
    const i = r.next(copy.length)
    copy[i] = broken(copy[i], r)
    return copy
  }
  const copy = Object.assign(Object.create(Object.getPrototypeOf(value)), value)
  const keys = Object.keys(copy)
  const action = r.next(5)
  if (keys.length === 0 || action === 0) copy[`extra${r.next(3)}`] = r.pick(JUNK)
  else {
    const key = r.pick(keys)
    if (action === 1) delete copy[key]
    else copy[key] = broken(copy[key], r)
  }
  return copy
}
