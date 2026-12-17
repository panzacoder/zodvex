// Checks that a Convex backend running the stand-in and a client running Zod agree on the
// wire, for every schema in a real app.
//
//   bun no-zod/lite/wire.ts <app>/convex [--env=file]
//
// Both builds of the backend are loaded side by side. The Zod build doubles as the client:
// a zodvex client encodes arguments and decodes results with the same schemas.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { bundleApp } from './app'
import { compare, describe } from './compare'
import { broken, random, wireSample } from './samples'

type Any = any

const readMeta = (v: Any) => v?.__zodvexMeta

async function load(dir: string, entries: string[]) {
  const found = new Map<string, Any>()
  const functions = new Map<string, Any>()
  const seen = new Set<object>()
  const visit = (key: string, value: Any, depth: number) => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return
    // Convex's `components` answer any property with another proxy.
    if (value.__notAProperty !== undefined) return
    if (typeof value._zod?.def?.type === 'string') {
      found.set(key, value)
      return
    }
    if (seen.has(value)) return
    seen.add(value)
    const meta = readMeta(value)
    if (meta?.zodArgs) found.set(`${key} args`, meta.zodArgs)
    if (meta?.zodReturns) found.set(`${key} returns`, meta.zodReturns)
    for (const [name, schema] of Object.entries(meta?.schemas ?? {})) visit(`${key} ${name}`, schema, 0)
    if (depth > 0) for (const k of Object.keys(value)) visit(`${key}.${k}`, value[k], depth - 1)
  }
  let schema: string | undefined
  for (const file of entries) {
    const module = await import(pathToFileURL(join(dir, file)).href)
    for (const [name, value] of Object.entries(module) as [string, Any][]) {
      const key = `${file}:${name}`
      if (typeof value?.exportArgs === 'function')
        functions.set(key, [
          value.exportArgs(),
          value.exportReturns(),
          ...['isPublic', 'isInternal', 'isQuery', 'isMutation', 'isAction', 'isHttp'].map(k => value[k])
        ])
      if (key === 'schema.js:default') schema = value.export()
      else visit(key, value, 3)
    }
  }
  return { found, functions, schema }
}

export async function checkWire(convexDir: string, samples = 12) {
  const dir = mkdtempSync(join(tmpdir(), 'zod-wire-'))
  try {
    const { entries } = await bundleApp(convexDir, join(dir, 'zod'), false)
    const built = await bundleApp(convexDir, join(dir, 'lite'), true)
    const client = await load(join(dir, 'zod'), entries)
    const server = await load(join(dir, 'lite'), entries)
    const problems: string[] = []
    const note = (what: string) => problems.push(what)

    if (built.zodFiles.length) note(`Zod is still bundled: ${built.zodFiles[0]}`)
    if (client.schema !== server.schema) note('The database schema differs')
    if (!isDeepStrictEqual(client.functions, server.functions)) note('Function validators differ')
    if (!isDeepStrictEqual([...client.found.keys()], [...server.found.keys()]))
      note('The builds expose different schemas')

    const tally = { schemas: 0, withAcceptedWire: 0, withRoundTrip: 0, comparisons: 0, roundTrips: 0 }
    const uncovered: string[] = []
    let seed = 1
    for (const [key, zod] of client.found) {
      const lite = server.found.get(key)
      const r = random(seed * 7919)
      // Decoded values belong to the build that made them (classes, private symbols), so each
      // side decodes its own and only wire data crosses, as in production.
      const values: Any[] = [undefined, null, {}, [], 'abc', 1]
      const theirs: Any[] = [...values]
      let accepted = 0
      let trips = 0
      try {
        for (let i = 0; i < samples; i++) {
          const wire = wireSample(zod, r)
          values.push(wire)
          theirs.push(wire)
          const onClient = zod.safeParse(wire)
          const onServer = lite.safeParse(wire)
          if (onClient.success !== onServer.success) throw new Error('only one side decoded')
          if (!onClient.success) continue
          accepted++
          values.push(onClient.data)
          theirs.push(onServer.data)
          const fromClient = tryEncode(zod, onClient.data)
          const fromServer = tryEncode(lite, onServer.data)
          if (fromClient?.success !== fromServer?.success) throw new Error('only one side encoded')
          if (!fromClient?.success) continue
          if (!isDeepStrictEqual(fromServer.data, fromClient.data))
            throw new Error(`server wrote ${JSON.stringify(fromServer.data)}`)
          // Each side reads what the other wrote.
          if (!isDeepStrictEqual(describe(zod.parse(fromServer.data)), describe(zod.parse(fromClient.data))))
            throw new Error('client read the server value differently')
          if (!isDeepStrictEqual(describe(lite.parse(fromClient.data)), describe(zod.parse(fromClient.data))))
            throw new Error('server read the client value differently')
          trips++
        }
        const [left, right] = [random(seed), random(seed)]
        const fits = values.length
        for (let i = 6; i < fits; i++)
          for (let n = 0; n < 4; n++) {
            values.push(broken(values[i], left))
            theirs.push(broken(theirs[i], right))
          }
        tally.comparisons += compare(zod, lite, values, theirs)
      } catch (e) {
        note(`${key}: ${(e as Error).message.slice(0, 600)}`)
      }
      seed++
      tally.schemas++
      if (accepted) tally.withAcceptedWire++
      if (trips) tally.withRoundTrip++
      if (!trips) uncovered.push(key)
      tally.roundTrips += trips
    }
    return {
      modules: entries.length,
      functions: client.functions.size,
      ...tally,
      uncovered,
      problems
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
/** A schema with a one-way transform cannot encode; both builds must then fail alike. */
const tryEncode = (schema: Any, value: Any) => {
  try {
    return schema.safeEncode(value)
  } catch {
    return undefined
  }
}

if (import.meta.main) {
  const [convexDir, ...flags] = process.argv.slice(2)
  const env = flags.find(f => f.startsWith('--env='))?.slice(6)
  if (env && existsSync(env))
    for (const line of readFileSync(env, 'utf8').split('\n')) {
      const m = line.match(/^([A-Z_0-9]+)=(.*)$/)
      if (m) process.env[m[1] as string] = (m[2] as string).replace(/^"|"$/g, '')
    }
  const result = await checkWire(resolve(convexDir as string))
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.problems.length ? 1 : 0)
}
