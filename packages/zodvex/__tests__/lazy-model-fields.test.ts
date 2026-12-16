/**
 * defineZodModel(name, () => fieldsOrSchema): the model's Zod schemas are not
 * constructed until something reads them, so importing a model file is cheap.
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { decodeDoc } from '../src/internal/codec'
import { defineZodModel } from '../src/internal/model'
import { defineZodSchema, defineZodTables } from '../src/internal/schema'
import { zx } from '../src/internal/zx'

function lazyUsers() {
  let calls = 0
  const model = defineZodModel('users', () => {
    calls++
    return { name: z.string(), joined: zx.date(), teamId: zx.id('teams') }
  })
    .index('byName', ['name'])
    .index('byTeam', ['teamId'])
  return { model, calls: () => calls }
}

describe('defineZodModel with fields as a function', () => {
  it('builds nothing at definition, through .index() chains, or in defineZodTables', () => {
    const { model, calls } = lazyUsers()
    const tables = defineZodTables({ users: model })

    expect(calls()).toBe(0)
    expect(Object.keys(tables.__zodTableMap)).toEqual(['users'])
    expect(model.indexes).toEqual({
      byName: ['name', '_creationTime'],
      byTeam: ['teamId', '_creationTime']
    })
    expect(calls()).toBe(0)
  })

  it('builds once on the first table read and decodes codecs', () => {
    const { model, calls } = lazyUsers()
    const tables = defineZodTables({ users: model })

    const { doc } = tables.__zodTableMap.users
    expect(calls()).toBe(1)

    const decoded = decodeDoc(doc, {
      _id: 'u1',
      _creationTime: 1,
      name: 'Ada',
      joined: 0,
      teamId: 't1'
    }) as { joined: Date; name: string }
    expect(decoded.joined).toBeInstanceOf(Date)
    expect(decoded.name).toBe('Ada')

    // Later reads reuse the same build
    void model.fields
    void zx.base(model)
    expect(calls()).toBe(1)
  })

  it('shares one build and one schema identity across .index() chain steps', () => {
    let calls = 0
    const root = defineZodModel('notes', () => {
      calls++
      return { body: z.string() }
    })
    const indexed = root.index('byBody', ['body'])

    expect(indexed.fields).toBe(root.fields)
    expect(zx.doc(indexed)).toBe(zx.doc(root))
    expect(indexed.validator).toBe(root.validator)
    expect(calls).toBe(1)
  })

  it('maps to the same Convex table as the eager form', () => {
    const shape = () => ({ title: z.string(), due: zx.date().optional() })
    const lazy = defineZodModel('tasks', shape).index('byTitle', ['title'])
    const eager = defineZodModel('tasks', shape(), { schemaHelpers: false }).index('byTitle', [
      'title'
    ])

    const lazySchema = defineZodSchema({ tasks: lazy })
    const eagerSchema = defineZodSchema({ tasks: eager })
    expect(JSON.stringify((lazySchema as any).tables.tasks.export())).toBe(
      JSON.stringify((eagerSchema as any).tables.tasks.export())
    )
  })

  it('accepts a function returning a discriminated union', () => {
    let calls = 0
    const visits = defineZodModel('visits', () => {
      calls++
      return z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('phone'), minutes: z.number() }),
        z.object({ kind: z.literal('office'), room: z.string() })
      ])
    }).index('byKind', ['kind'])
    expect(calls).toBe(0)

    const schema = defineZodSchema({ visits })
    expect(calls).toBe(1)
    const doc = schema.__zodTableMap.visits.doc as z.ZodType
    expect(doc.safeParse({ _id: 'v1', _creationTime: 1, kind: 'office', room: '2B' }).success).toBe(
      true
    )
    expect(doc.safeParse({ _id: 'v1', _creationTime: 1, kind: 'office' }).success).toBe(false)
  })

  it('reports a function that returns neither a shape nor a schema on first use', () => {
    const broken = defineZodModel('broken', (() => 42) as unknown as () => { a: z.ZodString })
    const tables = defineZodTables({ broken })
    expect(() => tables.__zodTableMap.broken).toThrow(
      "defineZodModel('broken', () => ...) must return a Zod shape or schema"
    )
  })
})
