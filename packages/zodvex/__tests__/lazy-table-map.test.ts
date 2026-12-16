/**
 * defineZodTables: the table map `initZodvex` needs, without Convex's
 * defineSchema. Every table name is listed up front; each table's
 * `{ doc, insert }` schemas are built on first read and memoized.
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { defineZodModel } from '../src/internal/model'
import { defineZodSchema, defineZodTables } from '../src/internal/schema'
import { zx } from '../src/internal/zx'

/** Wraps a model so reads of its schema-bearing properties are counted. */
function countingModel<T extends object>(model: T) {
  const counter = { reads: 0 }
  const proxy = new Proxy(model, {
    get(target, key, receiver) {
      if (key === 'fields' || key === 'schema') counter.reads++
      return Reflect.get(target, key, receiver)
    }
  })
  return { model: proxy as T, counter }
}

describe('defineZodTables', () => {
  const users = () =>
    defineZodModel('users', { name: z.string(), joined: zx.date() }, { schemaHelpers: false })
  const tasks = () =>
    defineZodModel('tasks', { title: z.string() }, { schemaHelpers: false }).index('byTitle', [
      'title'
    ])

  it('lists every table without building any table schema', () => {
    const u = countingModel(users())
    const t = countingModel(tasks())

    const tables = defineZodTables({ users: u.model, tasks: t.model })

    expect(Object.keys(tables.__zodTableMap)).toEqual(['users', 'tasks'])
    expect(u.counter.reads).toBe(0)
    expect(t.counter.reads).toBe(0)
  })

  it('builds a table on first read, memoizes it, and leaves other tables alone', () => {
    const u = countingModel(users())
    const t = countingModel(tasks())
    const tables = defineZodTables({ users: u.model, tasks: t.model })

    const first = tables.__zodTableMap.users
    expect(u.counter.reads).toBeGreaterThan(0)
    expect(t.counter.reads).toBe(0)

    const readsAfterFirst = u.counter.reads
    expect(tables.__zodTableMap.users).toBe(first)
    expect(u.counter.reads).toBe(readsAfterFirst)
  })

  it('produces the same doc/insert schemas defineZodSchema does', () => {
    const model = users()
    const tables = defineZodTables({ users: model })
    const schema = defineZodSchema({ users: model })

    expect(tables.__zodTableMap.users.doc).toBe(schema.__zodTableMap.users.doc)
    expect(tables.__zodTableMap.users.insert).toBe(schema.__zodTableMap.users.insert)
  })

  it('aliases a full model bundle without rebuilding it', () => {
    const model = defineZodModel('notes', { body: z.string() })
    const tables = defineZodTables({ notes: model })

    expect(tables.__zodTableMap.notes.doc).toBe(model.schema.doc)
    expect(tables.__zodTableMap.notes.insert).toBe(model.schema.insert)
  })

  it('rejects a model whose name does not match its key, without building it', () => {
    const u = countingModel(users())
    expect(() => defineZodTables({ people: u.model })).toThrow(
      "Model name 'users' does not match key 'people'"
    )
    expect(u.counter.reads).toBe(0)
  })

  it('is spreadable and enumerable like a plain record', () => {
    const tables = defineZodTables({ users: users(), tasks: tasks() })
    const entries = Object.entries(tables.__zodTableMap)
    expect(entries.map(([name]) => name)).toEqual(['users', 'tasks'])
    for (const [, schemas] of entries) {
      expect(schemas.doc).toBeDefined()
      expect(schemas.insert).toBeDefined()
    }
  })

  it('defineZodSchema exposes the same lazy table map', () => {
    const schema = defineZodSchema({ users: users(), tasks: tasks() })
    const descriptor = Object.getOwnPropertyDescriptor(schema.__zodTableMap, 'users')
    expect(typeof descriptor?.get).toBe('function')
    expect(descriptor?.enumerable).toBe(true)
  })
})
