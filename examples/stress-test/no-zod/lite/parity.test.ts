// The stand-in is only useful if it cannot be told apart from Zod. Every case here builds the
// same schema with both and compares them on the same values, in both directions: accepted or
// not, the output, and the whole serialized error. `zod-target` pins the Zod release being
// matched: patch releases differ in which issues they report.
import * as realCore from 'zod-target/v4/core'
import { describe, expect, it } from 'vitest'
import { z as real } from 'zod-target'
import * as liteCore from './core'
import { z as lite } from './index'
import { compare, outcome, VALUES } from './compare'

type Any = any
type Build = (z: Any) => Any

enum Colour {
  Red,
  Green = 'green'
}

const date = (z: Any) =>
  z.codec(z.number(), z.date(), {
    decode: (n: number) => new Date(n),
    encode: (d: Date) => d.getTime()
  })
const tagged = (z: Any) =>
  z.codec(z.object({ t: z.literal('x'), v: z.string() }), z.string(), {
    decode: (w: Any) => w.v,
    encode: (v: string) => ({ t: 'x', v })
  })

const cases: Record<string, Build> = {
  string: z => z.string(),
  'string error': z => z.string('nope'),
  'string error fn': z => z.string({ error: (i: Any) => `bad ${i.code}` }),
  'string min max': z => z.string().min(2).max(4),
  'string message': z => z.string().min(2, 'short').max(3, { message: 'long' }),
  'string length': z => z.string().length(3),
  'string nonempty': z => z.string().nonempty(),
  'string trim': z => z.string().trim().min(1),
  'string case': z => z.string().toLowerCase().toUpperCase(),
  'string affixes': z => z.string().startsWith('a').endsWith('c').includes('b'),
  regex: z => z.string().regex(/^a+$/, 'only a'),
  'regex global': z => z.string().regex(/a/g),
  email: z => z.string().email(),
  'email top': z => z.email('bad mail'),
  url: z => z.string().url(),
  'url top': z => z.url({ protocol: /^https$/, hostname: /example/ }),
  'url normalize': z => z.url({ normalize: true }),
  uuid: z => z.string().uuid(),
  number: z => z.number(),
  'number range': z => z.number().min(0).max(10),
  'number gt lt': z => z.number().gt(0).lt(10, 'too much'),
  'number int': z => z.number().int(),
  'number int nonneg': z => z.number().int().nonnegative(),
  'number int message': z => z.number().int('whole').positive('pos'),
  'number neg': z => z.number().negative(),
  'number nonpositive': z => z.number().nonpositive(),
  'number step': z => z.number().multipleOf(0.1),
  int: z => z.int(),
  bigint: z => z.bigint().min(0n),
  boolean: z => z.boolean(),
  null: z => z.null(),
  symbol: z => z.symbol(),
  undefined: z => z.undefined(),
  void: z => z.void(),
  any: z => z.any(),
  unknown: z => z.unknown(),
  never: z => z.never(),
  nan: z => z.nan(),
  date: z => z.date(),
  'date min': z => z.date().min(new Date(1000)),
  'coerce number': z => z.coerce.number(),
  'coerce string': z => z.coerce.string(),
  'coerce boolean': z => z.coerce.boolean(),
  'coerce date': z => z.coerce.date(),
  literal: z => z.literal('a'),
  'literal many': z => z.literal(['a', 1, null, true]),
  enum: z => z.enum(['a', 'b']),
  'enum native': z => z.enum(Colour),
  'enum extract': z => z.enum(['a', 'b', 'c']).extract(['a', 'b']).exclude(['b']),
  array: z => z.array(z.string()),
  'array bounds': z => z.array(z.string().min(2)).min(1).max(2),
  'array then refine': z =>
    z
      .array(z.any())
      .max(1)
      .refine(() => false, 'never'),
  'array length': z => z.array(z.any()).length(2, 'two'),
  tuple: z => z.tuple([z.string(), z.number()]),
  'tuple optional': z => z.tuple([z.string(), z.number().optional()]),
  'tuple default': z => z.tuple([z.string(), z.number().default(3)]),
  'tuple rest': z => z.tuple([z.string()], z.number()),
  object: z => z.object({ a: z.string(), b: z.number().optional() }),
  'object error': z => z.object({ a: z.string() }, 'not an object'),
  'object strict': z => z.strictObject({ a: z.string() }),
  'object .strict': z => z.object({ a: z.string() }).strict(),
  'object loose': z => z.object({ a: z.string() }).loose(),
  'object catchall': z => z.object({ a: z.string() }).catchall(z.number()),
  'object nullish': z => z.object({ a: z.string().nullish(), b: z.null() }),
  'object default': z => z.object({ a: z.string().default('d'), b: z.number() }),
  'object default optional': z => z.object({ a: z.string().default('d').optional() }),
  'object optional default': z => z.object({ a: z.string().optional().default('d') }),
  'object undefined': z => z.object({ a: z.undefined(), b: z.any(), c: z.unknown() }),
  'object transform': z => z.object({ a: z.any().transform((v: Any) => typeof v) }),
  'object catch': z => z.object({ a: z.string().catch('c') }),
  'object extend': z => z.object({ a: z.string() }).extend({ b: z.number(), a: z.number() }),
  'object omit': z => z.object({ a: z.string(), b: z.number() }).omit({ b: true }),
  'object pick': z => z.object({ a: z.string(), b: z.number() }).pick({ b: true }),
  'object partial': z => z.object({ a: z.string(), b: z.number() }).partial(),
  'object partial one': z => z.object({ a: z.string(), b: z.number() }).partial({ a: true }),
  'object exactPartial': z => z.object({ a: z.string() }).exactPartial(),
  'object required': z => z.object({ a: z.string().optional() }).required(),
  'object merge': z => z.object({ a: z.string() }).merge(z.strictObject({ b: z.number() })),
  'object keyof': z => z.object({ a: z.string(), b: z.number() }).keyof(),
  'object refine': z =>
    z
      .object({ a: z.string() })
      .refine((v: Any) => v.a === 'a', { message: 'must be a', path: ['a'], params: { x: 1 } })
      .refine((v: Any) => v.a.length > 0),
  'object refine when': z =>
    z.object({ a: z.string(), b: z.string() }).refine((v: Any) => v.a === v.b, {
      path: ['b'],
      when: (p: Any) => typeof p.value?.a === 'string'
    }),
  nested: z => z.object({ a: z.object({ b: z.array(z.object({ a: z.string() })) }) }),
  recursive: z => {
    const Node: Any = z.object({
      a: z.any(),
      get b() {
        return z.array(Node).optional()
      }
    })
    return Node
  },
  lazy: z => {
    const Node: Any = z.lazy(() => z.object({ b: z.array(Node).optional() }))
    return Node
  },
  union: z => z.union([z.string(), z.number().min(5)]),
  'union one': z => z.union([z.string()]),
  'union error': z => z.union([z.string(), z.number()], 'neither'),
  'union refine': z => z.union([z.string().min(5), z.number()]),
  'union objects': z =>
    z.union([z.object({ a: z.string() }), z.object({ b: z.number() }), z.null()]),
  'union optional': z => z.object({ a: z.union([z.string(), z.undefined()]) }),
  'union codecs': z => z.union([date(z), z.string()]),
  discriminated: z =>
    z.discriminatedUnion('t', [
      z.object({ t: z.literal('x'), v: z.string() }),
      z.object({ t: z.enum(['y', 'z']), v: date(z) })
    ]),
  'discriminated nested': z =>
    z.discriminatedUnion('t', [
      z.object({ t: z.literal('x'), v: z.string() }),
      z.discriminatedUnion('v', [
        z.object({ t: z.literal('y'), v: z.literal('1') }),
        z.object({ t: z.literal('y2'), v: z.literal('2') })
      ])
    ]),
  'discriminated optional': z =>
    z.discriminatedUnion('t', [
      z.object({ t: z.literal('x').optional() }),
      z.object({ t: z.literal('y'), v: z.string() })
    ]),
  intersection: z => z.object({ a: z.string() }).and(z.object({ b: z.number() })),
  'intersection strict': z =>
    z.intersection(z.strictObject({ a: z.string() }), z.strictObject({ b: z.number() })),
  record: z => z.record(z.string(), z.number()),
  'record keys': z => z.record(z.string().regex(/^[ab]$/), z.any()),
  'record enum': z => z.record(z.enum(['a', 'b']), z.any()),
  'record partial': z => z.partialRecord(z.enum(['a', 'b']), z.any()),
  'record number': z => z.record(z.number(), z.any()),
  'record loose': z => z.looseRecord(z.string().regex(/^a$/), z.string()),
  map: z => z.map(z.string(), z.number()),
  'map object keys': z => z.map(z.object({ a: z.string() }), z.number().min(5)).max(3),
  set: z => z.set(z.string()).min(1),
  optional: z => z.string().optional(),
  nullable: z => z.string().nullable(),
  nonoptional: z => z.string().optional().nonoptional(),
  default: z => z.string().default('d'),
  'default fn': z => z.array(z.string()).default(() => ['x']),
  prefault: z => z.string().min(3).prefault('d'),
  catch: z => z.number().catch((c: Any) => c.error.issues.length + 100),
  readonly: z => z.object({ a: z.string() }).readonly(),
  transform: z => z.string().transform((v: string) => v.length),
  'transform issue': z =>
    z.string().transform((v: string, ctx: Any) => {
      if (v.length > 1) ctx.addIssue({ code: 'custom', message: 'long', path: ['q'] })
      if (v.length > 2) ctx.addIssue('plain')
      return v.length
    }),
  'transform issues.push': z =>
    z.any().transform((v: Any, ctx: Any) => {
      ctx.issues.push({ code: 'custom', message: 'm', input: v })
      return v
    }),
  pipe: z =>
    z
      .string()
      .transform((v: string) => v.length)
      .pipe(z.number().min(2)),
  preprocess: z => z.preprocess((v: Any) => (typeof v === 'number' ? String(v) : v), z.string()),
  'preprocess optional': z =>
    z.object({ a: z.preprocess((v: Any) => (v === null ? undefined : v), z.string().optional()) }),
  codec: z => date(z),
  'codec tagged': z => tagged(z),
  'codec optional': z => z.object({ a: date(z).optional(), b: date(z).nullable() }),
  'codec refine': z => date(z).refine((d: Any) => d.getTime() > 5, 'early'),
  'codec issue': z =>
    z.codec(z.any(), z.any(), {
      decode: (v: Any, ctx: Any) => {
        ctx.issues.push({ code: 'custom', message: 'dec', input: v })
        return v
      },
      encode: (v: Any, ctx: Any) => {
        ctx.issues.push({ code: 'custom', message: 'enc', input: v })
        return v
      }
    }),
  'codec array': z => z.array(tagged(z)),
  'codec record': z => z.record(z.string(), date(z)),
  'codec default': z => z.object({ a: date(z).default(() => new Date(7)) }),
  custom: z => z.custom((v: Any) => typeof v === 'string'),
  'custom any': z => z.custom(),
  'custom message': z => z.custom((v: Any) => v === 1, { message: 'one', path: ['k'] }),
  instanceof: z => z.instanceof(Date),
  superRefine: z =>
    z.string().superRefine((v: string, ctx: Any) => {
      if (v.length > 1) ctx.addIssue({ code: 'custom', message: 'one', path: ['x'] })
      if (v.length > 2) ctx.addIssue({ code: 'custom', message: 'two', fatal: true })
      if (v.length > 3) ctx.addIssue('three')
    }),
  'superRefine then refine': z =>
    z
      .string()
      .superRefine((v: string, ctx: Any) => {
        if (v.length > 2) ctx.addIssue({ code: 'custom', message: 'stop', fatal: true })
        else if (v.length > 1) ctx.addIssue({ code: 'custom', message: 'go on' })
      })
      .refine(() => false, 'after'),
  'refine abort': z =>
    z
      .any()
      .refine((v: Any) => v !== 'a', { abort: true })
      .refine((v: Any) => v !== 'a', 'second'),
  'check fn': z =>
    z.any().check((ctx: Any) => {
      if (ctx.value === 'a') ctx.issues.push({ code: 'custom', input: ctx.value, message: 'a!' })
    }),
  'refine throws': z =>
    z.any().refine(() => {
      throw new TypeError('boom')
    }),
  brand: z => z.string().brand(),
  described: z => z.string().describe('d').min(2),
  nullishChain: z => z.object({ a: z.object({ b: z.string() }).nullable().optional() })
}

describe('schemas', () => {
  it.each(Object.keys(cases))('%s', name => {
    const build = cases[name] as Build
    compare(build(real), build(lite), VALUES)
  })

  it('agrees asynchronously', async () => {
    const build: Build = z =>
      z.object({
        a: z.string().refine(async (v: string) => v.length > 1, 'async'),
        b: z.array(z.any().transform(async (v: Any) => [v])).optional(),
        t: z.union([z.string().refine(async () => false), z.literal('x')]).optional()
      })
    const [a, b] = [build(real), build(lite)]
    for (const value of VALUES) {
      const expected = await outcome(() => a.safeParseAsync(value))
      expect(await outcome(() => b.safeParseAsync(value))).toEqual(expected)
      expect(await outcome(() => b.safeParse(value))).toEqual(
        // Zod's generated-code path misreports a stray promise as a TypeError
        await outcome(() => a.safeParse(value, { jitless: true }))
      )
    }
  })
})

/** A seeded generator of nested schemas, to reach combinations nobody would list. */
function generate(seed: number): Build {
  let state = seed
  const next = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return (state >>> 8) % n
  }
  const go = (depth: number): Build => {
    const leaf: Build[] = [
      z => z.string(),
      z => z.string().min(2),
      z => z.number(),
      z => z.number().int().max(5),
      z => z.boolean(),
      z => z.null(),
      z => z.literal('x'),
      z => z.enum(['a', 'b']),
      z => z.any(),
      z => z.undefined(),
      date,
      tagged
    ]
    if (depth === 0) return leaf[next(leaf.length)] as Build
    const a = go(depth - 1)
    const b = go(depth - 1)
    const all: Build[] = [
      z => z.object({ a: a(z), b: b(z) }),
      z => z.strictObject({ a: a(z), t: b(z) }),
      z => z.object({ v: a(z) }).catchall(b(z)),
      z => z.object({ a: a(z), b: b(z) }).partial(),
      z => z.array(a(z)).max(3),
      z => z.union([a(z), b(z)]),
      z => a(z).optional(),
      z => a(z).nullable(),
      z => z.record(z.string(), a(z)),
      z => a(z).default('x'),
      z => a(z).catch('x'),
      z => a(z).refine((v: Any) => v !== 'x' && v !== null, 'no x'),
      z => a(z).pipe(b(z)),
      z => z.tuple([a(z), b(z)]),
      z => a(z).readonly(),
      z => a(z).nonoptional(),
      z => a(z).prefault('a'),
      z => z.preprocess((v: Any) => (v === 1 ? 'a' : v), a(z)),
      z => a(z).transform((v: Any) => [v]),
      z =>
        z.discriminatedUnion('t', [
          z.object({ t: z.literal('x'), v: a(z) }),
          z.object({ t: z.literal('y'), v: b(z) })
        ])
    ]
    return all[next(all.length)] as Build
  }
  return go(1 + (seed % 4))
}

it('agrees on generated schemas', () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const build = generate(seed * 7919)
    try {
      compare(build(real), build(lite), VALUES)
    } catch (error) {
      throw new Error(`seed ${seed}: ${(error as Error).message}`)
    }
  }
}, 60_000)

describe('around schemas', () => {
  it('rejects the same misuse', () => {
    const misuse: Build[] = [
      z =>
        z
          .object({ a: z.string() })
          .refine(() => true)
          .omit({ a: true }),
      z =>
        z
          .object({ a: z.string() })
          .refine(() => true)
          .extend({ a: z.number() }),
      z => z.object({ a: z.string() }).pick({ nope: true }),
      z => z.object({ a: z.string() }).partial({ nope: true }),
      z => z.object({ a: 1 }).parse({}),
      z => z.discriminatedUnion('t', [z.object({ a: z.string() })]),
      z =>
        z
          .discriminatedUnion('t', [
            z.object({ t: z.literal('a') }),
            z.object({ t: z.literal('a') })
          ])
          .parse({ t: 'a' }),
      z => z.string({ message: 'a', error: 'b' }),
      z => z.encode(z.string().transform(String), 'a'),
      z => z.literal(['a', 'b']).value
    ]
    for (const build of misuse) {
      const message = (z: Any) => {
        try {
          build(z)
          return undefined
        } catch (e) {
          return `${(e as Error).name}: ${(e as Error).message}`
        }
      }
      expect(message(real)).toBeDefined()
      expect(message(lite)).toBe(message(real))
    }
  })

  it('gives errors the same shape', () => {
    const build: Build = z =>
      z.object({ a: z.string().min(2), b: z.array(z.union([z.number(), z.null()])) })
    const caught = (run: () => unknown): Any => {
      try {
        run()
      } catch (e) {
        return e
      }
    }
    const bad = { a: 'x', b: ['q'] }
    for (const name of ['parse', 'encode', 'decode'] as const) {
      const a = caught(() => build(real)[name](bad))
      const b = caught(() => build(lite)[name](bad))
      expect(b.name).toBe(a.name)
      expect(b.message).toBe(a.message)
      expect(String(b)).toBe(String(a))
      expect(b.stack.split('\n    at ')[0]).toBe(a.stack.split('\n    at ')[0])
      expect(b.flatten()).toEqual(a.flatten())
      expect(b.format()).toEqual(a.format())
      expect(Object.keys(b)).toEqual(Object.keys(a))
      expect(b instanceof Error && b instanceof lite.ZodError).toBe(true)
    }
    const a = caught(() => realCore.parse(build(real), bad))
    const b = caught(() => liteCore.parse(build(lite), bad))
    expect(b.name).toBe(a.name)
    expect(b instanceof lite.ZodError).toBe(a instanceof real.ZodError)
    expect(b instanceof liteCore.$ZodError).toBe(a instanceof realCore.$ZodError)
  })

  it('answers instanceof the same way', () => {
    const names = Object.keys(real).filter(
      k => /^Zod[A-Z]/.test(k) && k in lite && typeof (real as Any)[k] === 'function'
    )
    expect(names.length).toBeGreaterThan(35)
    for (const [name, build] of Object.entries(cases)) {
      if (name === 'object keyof') continue
      const [a, b] = [build(real), build(lite)]
      for (const k of names) {
        expect(`${k} ${b instanceof (lite as Any)[k]}`).toBe(`${k} ${a instanceof (real as Any)[k]}`)
        const core = `$${k}`
        if (core in liteCore && core in realCore)
          expect(`${core} ${b instanceof (liteCore as Any)[core]}`).toBe(
            `${core} ${a instanceof (realCore as Any)[core]}`
          )
      }
      for (const trait of b._zod.traits)
        if (trait in realCore || trait in real) expect([...a._zod.traits]).toContain(trait)
    }
  })

  it('exposes the same introspection', () => {
    const strip = (v: Any, depth = 0): Any => {
      if (typeof v === 'function') return 'fn'
      if (v?._zod) return depth > 4 ? '...' : { type: v._zod.def.type, def: strip(v._zod.def, depth + 1) }
      if (v instanceof RegExp) return String(v)
      if (Array.isArray(v)) return v.map(x => strip(x, depth))
      if (v && typeof v === 'object' && !(v instanceof Date))
        return Object.fromEntries(
          Object.entries(v)
            .filter(([, x]) => x !== undefined)
            .map(([k, x]) => [k, strip(x, depth)])
        )
      return v
    }
    for (const [name, build] of Object.entries(cases)) {
      if (name === 'instanceof') continue
      const [a, b] = [build(real), build(lite)]
      expect.soft(strip(b._zod.def), name).toEqual(strip(a._zod.def))
      for (const key of ['optin', 'optout', 'values', 'propValues'])
        expect.soft(b._zod[key], `${name} ${key}`).toEqual(a._zod[key])
      for (const key of ['type', 'description', 'options', 'enum'])
        if (key !== 'options' || typeof a.options !== 'object' || !a.options[0]?._zod)
          expect.soft(strip(b[key]), `${name} ${key}`).toEqual(strip(a[key]))
    }
  })

  it('keeps metadata across copies', () => {
    const run = (z: Any) => {
      const s = z.string().meta({ id: 'one', title: 't' })
      return [
        s.meta(),
        s.min(1).meta(),
        s.describe('d').meta(),
        s.optional().meta(),
        z.string().describe('q').description,
        s.refine(() => true).meta(),
        z.string().check(z.describe('via check')).description
      ]
    }
    expect(run(lite)).toEqual(run(real))
  })

  it('supports detached parse functions and standard schema', async () => {
    const { parse, safeParse } = lite.string() as Any
    expect(parse('a')).toBe('a')
    expect(safeParse(1).success).toBe(false)
    const std = (z: Any) => z.string().min(2)['~standard']
    expect(await std(lite).validate('a')).toEqual(await std(real).validate('a'))
    expect(std(lite).validate('abc')).toEqual({ value: 'abc' })
  })

  it('matches Zod on template literals, alone and as keys', () => {
    const parts: ((z: Any) => Any[])[] = [
      z => ['user-', z.string()],
      z => [z.number(), 'px'],
      z => [z.int(), '.', z.number().int(), z.null(), undefined, 5n, true],
      z => [z.string().min(1).max(2), '-', z.string().length(3)],
      z => [z.string().min(3).max(1)],
      z => [z.enum(['a', 'b.c']), '/', z.literal(['x', 1, null]), z.boolean()],
      z => [z.union([z.string().max(1), z.number().int()]), '!'],
      z => [z.string().max(2).optional(), '|', z.number().int().nullable()],
      z => [z.email(), z.string().regex(/^z+$/), z.bigint()],
      z => [z.lazy(() => z.string().max(1)), z.templateLiteral(['(', z.number(), ')'])],
      z => [z.object({})],
      z => [z.date()],
      () => [() => 1]
    ]
    const values = ['user-', 'user-1', '5px', '-1.5px', '1.2nullundefined5true', '1.5.2', 'a-abc',
      'abc-abc', 'a/xtrue', 'b.c/1false', 'bxc/nulltrue', 'a!', '12!', '1.2!', 'ab|1', '|null', 'abc|1',
      'a@b.cozz5', 'a(1)', 'ab(1)', '', 'user-\n', 1, null, undefined, {}] // prettier-ignore
    for (const build of parts) {
      let theirs: Any, error: unknown
      try {
        theirs = real.templateLiteral(build(real) as Any)
      } catch (e) {
        error = e
      }
      if (error) {
        expect(() => lite.templateLiteral(build(lite))).toThrow((error as Error).message)
        continue
      }
      const ours = lite.templateLiteral(build(lite))
      expect(ours._zod.pattern.source).toBe(theirs._zod.pattern.source)
      expect(Object.keys(ours._zod.def)).toEqual(Object.keys(theirs._zod.def))
      compare(theirs, ours, values)
      const keyed = (z: Any, key: Any) => [z.map(key, z.number()), z.record(key, z.number())]
      const [m1, r1] = keyed(real, theirs)
      const [m2, r2] = keyed(lite, ours)
      const keys = values.filter(v => typeof v === 'string') as string[]
      compare(m1, m2, keys.map(k => new Map([[k, 1]])))
      compare(r1, r2, keys.map(k => ({ [k]: 1 })))
    }
    expect(lite.templateLiteral(['a'])).toBeInstanceOf(lite.ZodTemplateLiteral)
  })

  it('refuses what it does not support', () => {
    expect(() => lite.toJSONSchema()).toThrow(/not supported/)
    expect(() => new lite.ZodFile()).toThrow(/not supported/)
  })
})
