import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineZodModel, zx } from 'zodvex/core'
import { emit } from './emit.js'

const INVALID = Symbol('invalid')
const compile = (schema: z.ZodType, direction: 'decode' | 'encode') =>
  new Function('INVALID', `return ${emit(schema as never, direction)}`)(INVALID) as (input: unknown) => unknown

const model = defineZodModel('t0', {
  name: z.string(), count: z.number(), active: z.boolean(), createdAt: zx.date(),
  updatedAt: z.optional(zx.date()), status: z.enum(['a', 'b', 'c']), tags: z.array(z.string()),
  note: z.nullable(z.string()), checkpoint: z.object({ at: zx.date(), label: z.string() }), ref: zx.id('t0'),
})
const schema = z.object(model.fields)
const wire = { name: 'n', count: 1, active: true, createdAt: 5, status: 'a', tags: ['x'], note: null, checkpoint: { at: 7, label: 'l' }, ref: 'id' }
const variants: Record<string, unknown>[] = [wire, { ...wire, updatedAt: 9 }, { ...wire, updatedAt: undefined }, { ...wire, extra: 1 }, { ...wire, note: 'text', tags: [] }]
for (const key of Object.keys(wire)) {
  for (const bad of [undefined, null, 1, '', 'zzz', Number.NaN, Number.POSITIVE_INFINITY, 8.64e15 + 1, [], [1], {}, true]) variants.push({ ...wire, [key]: bad })
  const missing: Record<string, unknown> = { ...wire }
  delete missing[key]
  variants.push(missing)
}

describe('probe emitter agrees with Zod on the fixture', () => {
  it('decodes, or refuses, the same wire values', () => {
    const decode = compile(schema, 'decode')
    for (const value of [...variants, null, 'x', []]) {
      const expected = schema.safeParse(value)
      const actual = decode(value)
      if (expected.success) expect(actual, JSON.stringify(value)).toStrictEqual(expected.data)
      else expect(actual, JSON.stringify(value)).toBe(INVALID)
    }
  })
  it('encodes, or refuses, the same runtime values', () => {
    const encode = compile(schema, 'encode')
    const runtime = schema.parse({ ...wire, updatedAt: 9 })
    const values: unknown[] = [runtime, { ...runtime, createdAt: 5 }, { ...runtime, createdAt: new Date(Number.NaN) }, { ...runtime, checkpoint: { at: 1, label: 'l' } }, { ...runtime, status: 'd' }, { ...runtime, ref: '' }, { ...runtime, extra: 1 }, {}]
    for (const value of values) {
      const expected = z.safeEncode(schema, value as never)
      const actual = encode(value)
      if (expected.success) expect(actual).toStrictEqual(expected.data)
      else expect(actual).toBe(INVALID)
    }
  })
})
