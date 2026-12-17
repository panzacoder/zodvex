// Compares one schema built by Zod with the same schema built by the stand-in.
import { isDeepStrictEqual } from 'node:util'

type Any = any

const shared = new Date(1_700_000_000_000)
/** Values chosen to hit each kind's accept, reject and absent paths, as runtime and wire. */
export const VALUES: unknown[] = [
  undefined,
  null,
  true,
  false,
  0,
  -0,
  1,
  7,
  -3,
  1.5,
  0.3,
  100,
  2 ** 53,
  -(2 ** 60),
  Number.NaN,
  Number.POSITIVE_INFINITY,
  5n,
  Symbol('s'),
  -5n,
  '',
  'a',
  'x',
  'ab',
  'abc',
  'abcd',
  'green',
  '  ab ',
  '👍👍👍',
  'me@example.com',
  ' https://example.com/a b',
  'http://other.org',
  '123e4567-e89b-12d3-a456-426614174000',
  [],
  ['a'],
  ['a', 1],
  ['a', undefined],
  ['a', 'b', 'c'],
  ['ab', 1, 2, 3],
  [{ t: 'x', v: 'q' }],
  [[1], ['a']],
  {},
  { a: 'a' },
  { a: 'a', b: 1 },
  { a: 'a', b: undefined },
  { a: undefined },
  { a: null, b: null },
  { a: 1, b: 'x', c: true },
  { a: 'a', b: 1, extra: 2 },
  { a: { b: [{ a: 'q' }, { a: 1 }] } },
  { a: { b: 'x' } },
  { a: shared, b: shared },
  { a: 5, b: null },
  { b: [{ a: 1 }, { b: [] }, 3] },
  { b: 3 },
  { 1: 'a', 2: 'b' },
  { t: 'x', v: 'q' },
  { t: 'x', v: 3 },
  { t: 'y', v: 12 },
  { t: 'y', v: '1' },
  { t: 'y', v: shared },
  { t: 'y2', v: '3' },
  { t: 'nope' },
  { t: 'x' },
  JSON.parse('{"a":"a","__proto__":{"b":1}}'),
  shared,
  new Date(1),
  new Date(Number.NaN),
  new Map<unknown, unknown>([['a', 1]]),
  new Map<unknown, unknown>([
    [{ a: 1 }, 1],
    [{ a: 'a' }, 'x'],
    ['k', 9]
  ]),
  new Set(['a']),
  new Set([1, 2]),
  new Set(),
  Object.create(null),
  new (class Thing {
    a = 'a'
  })(),
  () => 1
]

/** Everything a caller can observe from one call. */
export async function outcome(run: () => Any): Promise<unknown> {
  try {
    return observe(await run())
  } catch (e) {
    return { threw: (e as Error).name, message: (e as Error).message }
  }
}
export function outcomeSync(run: () => Any): unknown {
  try {
    return observe(run())
  } catch (e) {
    return { threw: (e as Error).name, message: (e as Error).message }
  }
}
const observe = (r: Any) =>
  r.success
    ? { data: describe(r.data) }
    : { name: r.error.name, issues: r.error.message, raw: describe(r.error.issues) }

/**
 * A value as plain data, keeping what `===` would lose between two builds of one app: a class
 * or a private symbol is a different object in each, so they compare by name. Keeps key order,
 * prototypes and frozenness, which a caller can also observe.
 */
export function describe(v: Any, seen: object[] = []): Any {
  if (typeof v === 'symbol') return { symbol: v.description }
  if (typeof v === 'function') return { function: v.name }
  if (v === null || typeof v !== 'object') return v
  if (seen.includes(v)) return { cycle: seen.indexOf(v) }
  const at = [...seen, v]
  const proto = Object.getPrototypeOf(v)
  return {
    class: proto?.constructor?.name ?? null,
    frozen: Object.isFrozen(v),
    ...(v instanceof Date ? { time: v.getTime() } : {}),
    ...(v instanceof RegExp ? { regexp: String(v) } : {}),
    ...(v instanceof Map || v instanceof Set ? { items: [...v].map(x => describe(x, at)) } : {}),
    own: Reflect.ownKeys(v).map(k => [
      typeof k === 'symbol' ? `@@${k.description}` : k,
      describe(v[k], at)
    ])
  }
}

/** Throws on the first value and direction where the two differ. `theirs` is what `b` gets. */
export function compare(a: Any, b: Any, values: unknown[], theirs: unknown[] = values): number {
  values.forEach((value, i) => {
    for (const direction of ['safeParse', 'safeEncode']) {
      const expected = outcomeSync(() => a[direction](value))
      const actual = outcomeSync(() => b[direction](theirs[i]))
      if (!isDeepStrictEqual(actual, expected))
        throw new Error(
          `${direction}(${show(value)})\n  zod:      ${show(expected)}\n  stand-in: ${show(actual)}`
        )
    }
  })
  return values.length * 2
}
const show = (v: unknown) => {
  try {
    return JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? `${x}n` : x === undefined ? '∅' : typeof x === 'symbol' ? String(x) : x))
  } catch {
    return String(v)
  }
}
