import { beforeAll, describe, expect, it } from 'vitest'
import { compile, graph, load } from './compile.js'
import { appSource } from './source.js'

const source = appSource(1, 'object', 'namespace')
let live: any, compiled: any, output: Record<string, string>
beforeAll(async () => {
  output = await compile(source)
  live = (await load(source, 'probe.ts')).run
  compiled = (await load(output, 'probe.ts')).run
})

/** A one-table in-memory db that records what reaches storage. */
const call = async (fn: any, args: unknown) => {
  const stored: unknown[] = []
  let row: any = null
  const db = {
    insert: async (_: string, value: any) => { stored.push(value); row = { ...JSON.parse(JSON.stringify(value)), _id: 'id0', _creationTime: 1 }; return 'id0' },
    get: async () => row, delete: async () => { row = null }, normalizeId: (table: string, id: string) => table === 't0' ? id : null,
    query: () => { throw new Error('unused') }, system: {},
  }
  const log = console.log
  console.log = () => {}
  try { return { result: JSON.parse(JSON.stringify(await fn._handler({ db }, args))), stored: JSON.parse(JSON.stringify(stored)) } }
  catch (error: any) { return { refused: error.data?.error ?? error.name } }
  finally { console.log = log }
}
const doc = { name: 'n', count: 1, active: true, createdAt: 5, status: 'a', tags: ['x'], note: null, checkpoint: { at: 7, label: 'l' }, ref: 'r' }

describe('one model and one function, compiled', () => {
  it('has no Zod or zodvex in its graph, while the source does', async () => {
    const after = await graph(output)
    expect(after.zod).toEqual([])
    expect(after.zodvex).toEqual([])
    expect((await graph(source)).zod.length).toBeGreaterThan(0)
  })
  it('registers the same native validators', () => {
    expect(JSON.parse(compiled.exportArgs())).toEqual(JSON.parse(live.exportArgs()))
    expect(JSON.parse(compiled.exportReturns())).toEqual(JSON.parse(live.exportReturns()))
  })
  it('returns and stores the same values as zodvex', async () => {
    for (const args of [{ marker: 'm' }, { marker: 'm', doc }, { marker: 'm', doc: { ...doc, updatedAt: 9, note: 'x', tags: [] } }]) {
      const expected = await call(live, args)
      expect(expected).toHaveProperty('result')
      expect(await call(compiled, args)).toEqual(expected)
    }
  })
  it('refuses exactly what zodvex refuses', async () => {
    let refused = 0
    for (const key of Object.keys(doc)) for (const bad of [undefined, null, 1, '', 'zzz', -0.5, Number.NaN, [], [1], {}, true]) {
      const args = { marker: 'm', doc: { ...doc, [key]: bad } }
      const expected = await call(live, args), actual = await call(compiled, args)
      if ('refused' in expected) refused++
      expect('refused' in actual, `${key}=${String(bad)}`).toBe('refused' in expected)
      if (!('refused' in expected)) expect(actual).toEqual(expected)
    }
    expect(refused).toBeGreaterThan(50)
  })
})
