/**
 * Per-call cost of a Convex mutation's import graph.
 *
 * Every variant is the same no-op mutation; only its module top level differs.
 * Each variant is pushed alone with a plain control, because esbuild tree-shakes
 * and splits chunks across all entry points of a push: a second variant in the
 * same push could keep Zod code alive in the first one's chunks.
 *
 * Replaces the functions and schema of the named dedicated benchmark deployment.
 * `_tables` variants need a zodvex with `defineZodTables`
 * (PR #175); they are skipped when the installed build lacks it.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConvexHttpClient } from 'convex/browser'
import { makeFunctionReference } from 'convex/server'
import * as z from 'zod'
import { defineZodModel, zx } from 'zodvex/core'
import { parseCompletion, summarize, type CapacityCompletion } from '../capacity/measurements.js'
import { compile, graph as bundleGraph } from '../no-zod/compile.js'
import { prebundle } from '../no-zod/lite/alias.js'
import { appSource } from '../no-zod/source.js'
import { emit } from './emit.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const project = join(root, '_deploy')
const convexDirectory = join(project, 'convex')
const cli = realpathSync(join(root, 'node_modules/.bin/convex'))
const options = new Map(process.argv.slice(2).map(arg => {
  const [key, ...value] = arg.replace(/^--/, '').split('=')
  return [key, value.join('=')]
}))
const deployment = options.get('deployment')
if (!deployment || !/^[a-z]+-[a-z]+-\d+$/.test(deployment)) throw new Error('An explicit dedicated --deployment=<slug> is required')
for (const key of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY']) {
  if (process.env[key]) throw new Error(`Unset ${key}; it can override the explicit deployment selection`)
}
// The CLI wants a configured project even though --deployment-name decides the target.
const cliEnv = { ...process.env, CONVEX_DEPLOYMENT: `dev:${deployment}` }
const calls = Number(options.get('calls') || 30)
const rounds = Number(options.get('rounds') || 2)
const modelCount = Number(options.get('models') || 32)
// `touch` inserts, reads back and deletes one document in the same transaction.
const touch = options.get('work') === 'touch'
// `read` takes `--rows` seeded documents from t0; warm reuse variants then show per-document cost.
const rowCount = options.get('work') === 'read' ? Number(options.get('rows') || 100) : 0
const asDate = (ms: number) => `new Date(${ms})`
const stored = (date: (ms: number) => string) => `{ name: 'n', count: 1, active: true, createdAt: ${date(1)}, updatedAt: ${date(2)}, status: 'a', tags: ['x', 'y'], note: null, checkpoint: { at: ${date(3)}, label: 'l' }, ref: 'r' }`
const created = (row: string, date: unknown) => `${row}.createdAt${date === asDate ? '.getTime()' : ''}`
const work = (date: (ms: number) => string, db = 'ctx.db') => touch
  ? `const id = await ${db}.insert('t0', ${stored(date)}); const row = await ${db}.get(id); if (${created('row', date)} !== 1) throw new Error('mismatch'); await ${db}.delete(id); `
  : rowCount
    ? `const rows = await ${db}.query('t0').take(${rowCount}); if (rows.length !== ${rowCount} || ${created(`rows[${rowCount - 1}]`, date)} !== 1) throw new Error('mismatch'); `
    : ''
// A thrown error makes Convex discard a reusable context, so the next call must load again.
const boom = `if (args.marker === 'boom') throw new Error('boom'); `

// `named` is how most apps import Zod; it keeps the whole `z` namespace, locales included.
const zodImport = (from: string) => options.get('zod-import') === 'named' ? `import { z } from '${from}'` : `import * as z from '${from}'`

const noop = (name: string, top: string, body = '') => `import { mutationGeneric } from 'convex/server'
import { v } from 'convex/values'
${top}
export const ${name} = mutationGeneric({
  args: { marker: v.string() },
  handler: async (ctx: any, args) => { ${boom}${body}console.log(args.marker); return null },
})
`
const zodvexNoop = (graph: string, zod = 'zod') => `${zodImport(zod)}
import { zm } from '${graph}'
export const run = zm({
  args: { marker: z.string() },
  handler: async (ctx: any, args: { marker: string }) => { ${boom}${work(asDate)}console.log(args.marker); return null },
})
`
const init = (entry: string, imports: string, tables: string) => `import * as server from './_generated/server'
import { initZodvex } from '${entry}'
${imports}
export const { zm } = initZodvex(${tables} as never, server as never) as any
`
const fields = `
  name: z.string(), count: z.number(), active: z.boolean(), createdAt: zx.date(),
  updatedAt: z.optional(zx.date()), status: z.enum(['a', 'b', 'c']), tags: z.array(z.string()),
  note: z.nullable(z.string()), checkpoint: z.object({ at: zx.date(), label: z.string() }), ref: zx.id('t0'),
`
const models = (form: 'object' | 'slim' | 'function', mini = false) => `${zodImport(mini ? 'zod/mini' : 'zod')}
import { defineZodModel, zx } from 'zodvex/${mini ? 'mini' : 'core'}'
${Array.from({ length: modelCount }, (_, i) => form === 'function'
    ? `export const m${i} = defineZodModel('t${i}', () => ({${fields}}))`
    : `export const m${i} = defineZodModel('t${i}', {${fields}}${form === 'slim' ? ', { schemaHelpers: false }' : ''})`).join('\n')}
`
const tableMap = `{ ${Array.from({ length: modelCount }, (_, i) => `t${i}: m.m${i}`).join(', ')} }`
const graph = (form: 'object' | 'slim' | 'function', define: 'defineZodSchema' | 'defineZodTables', mini = false) => ({
  'models.ts': models(form, mini),
  'functions.ts': init(mini ? 'zodvex/mini/server' : 'zodvex/server', `import { ${define} } from '${mini ? 'zodvex/mini/server' : 'zodvex/server'}'\nimport * as m from './models'`, `${define}(${tableMap})`),
  'probe.ts': zodvexNoop('./functions', mini ? 'zod/mini' : 'zod'),
})
/**
 * What a compiler could emit for the same models: generated decode/encode functions and a small
 * codec-aware db. The original Zod models stay in the bundle behind a synchronous lazy `require`,
 * evaluated only when generated code refuses a value, so errors still come from Zod.
 */
const compiled = () => {
  const model = defineZodModel('t0', {
    name: z.string(), count: z.number(), active: z.boolean(), createdAt: zx.date(),
    updatedAt: z.optional(zx.date()), status: z.enum(['a', 'b', 'c']), tags: z.array(z.string()),
    note: z.nullable(z.string()), checkpoint: z.object({ at: zx.date(), label: z.string() }), ref: zx.id('t0'),
  })
  const insert = z.object(model.fields)
  const stored = z.object({ ...model.fields, _id: zx.id('t0'), _creationTime: z.number() })
  const table = `{ decode: ${emit(stored as never, 'decode')}, encode: ${emit(insert as never, 'encode')} }`
  return {
    'deferred/models.ts': models('function'),
    'compiled.ts': `const INVALID = Symbol.for('zod.compile.invalid')
export const tables: Record<string, { decode: (input: any) => any; encode: (input: any) => any }> = {
${Array.from({ length: modelCount }, (_, i) => `t${i}: ${table}`).join(',\n')}
}
const run = (table: string, side: 'decode' | 'encode', value: unknown) => {
  const out = tables[table][side](value)
  if (out !== INVALID) return out
  const { zx } = require('zodvex/core')
  const model = require('./deferred/models')['m' + table.slice(1)]
  return (side === 'decode' ? zx.doc(model) : zx.base(model))[side](value)
}
export const wrap = (db: any) => ({
  insert: (table: string, value: unknown) => db.insert(table, run(table, 'encode', value)),
  delete: (id: string) => db.delete(id),
  query: (table: string) => ({ take: async (n: number) => (await db.query(table).take(n)).map((row: unknown) => run(table, 'decode', row)) }),
  get: async (id: string) => {
    const row = await db.get(id)
    if (row === null) return null
    for (const table of Object.keys(tables)) if (db.normalizeId(table, id)) return run(table, 'decode', row)
    return row
  },
})
`,
    'probe.ts': noop('run', `import { wrap } from './compiled'`, `const db = wrap(ctx.db); ${options.get('work') === 'invalid' ? `try { await db.insert('t0', { name: 1 }); throw new Error('accepted') } catch (error: any) { if (error.name !== 'ZodError' && error.constructor?.name !== 'ZodError') throw error } ` : work(asDate, 'db')}`),
  }
}
const schemaLine = `export const s = z.object({ a: z.string() })`
const lazyZod = `import * as z from 'zod'\n${schemaLine}\n`

const copies = (files: Record<string, string>, modules: number) => ({
  ...files, ...Object.fromEntries(Array.from({ length: modules - 1 }, (_, i) => [`probe${i + 1}.ts`, files['probe.ts']])),
})
// Undocumented, experimental Convex export: an isolate may keep this module's evaluated context.
const reuse = (files: Record<string, string>, modules = 1) => {
  const { 'probe.ts': probe, ...rest } = files
  const source = `export const experimental_reuseContext = true\n${probe}`
  return copies({ ...rest, 'probe.ts': source }, modules)
}

const variants: Record<string, Record<string, string>> = {
  zod_namespace: { 'probe.ts': noop('run', `import * as z from 'zod'\n${schemaLine}`) },
  zod_named: { 'probe.ts': noop('run', `import { z } from 'zod'\n${schemaLine}`) },
  zod_mini: { 'probe.ts': noop('run', `import * as z from 'zod/mini'\n${schemaLine}`) },
  // esbuild turns require() of a bundled ES module into a synchronous lazy initializer.
  zod_deferred_unused: { 'deferred/zod.ts': lazyZod, 'probe.ts': noop('run', `const load = () => require('./deferred/zod')`, `if (args.marker === 'never') load(); `) },
  zod_deferred_used: { 'deferred/zod.ts': lazyZod, 'probe.ts': noop('run', `const load = () => require('./deferred/zod')`, `load().s.parse({ a: 'x' }); `) },
  zodvex_empty: { 'functions.ts': init('zodvex/server', '', '{ __zodTableMap: {} }'), 'probe.ts': zodvexNoop('./functions') },
  zodvex_mini_empty: { 'functions.ts': init('zodvex/mini/server', '', '{ __zodTableMap: {} }'), 'probe.ts': zodvexNoop('./functions', 'zod/mini') },
  models_object_schema: graph('object', 'defineZodSchema'),
  models_object_tables: graph('object', 'defineZodTables'),
  models_slim_tables: graph('slim', 'defineZodTables'),
  models_function_tables: graph('function', 'defineZodTables'),
  mini_object_schema: graph('object', 'defineZodSchema', true),
  mini_function_tables: graph('function', 'defineZodTables', true),
  plain_module: { 'probe.ts': noop('run', '', work(String)) },
  reuse_plain: reuse({ 'probe.ts': noop('run', '', work(String)) }),
  compiled: compiled(),
  reuse_compiled: reuse(compiled()),
  reuse_object_schema: reuse(graph('object', 'defineZodSchema')),
  reuse_function_tables: reuse(graph('function', 'defineZodTables')),
  // Eight modules called in rotation: each isolate saves one module's context.
  reuse_object_schema_8_modules: reuse(graph('object', 'defineZodSchema'), 8),
}
// One zodvex app and the same app compiled so that its graph never imports Zod (see ../no-zod).
const zodvexBuild = readFileSync(join(root, 'node_modules/zodvex/dist/server/index.js'), 'utf8')
const zodStyle = options.get('zod-import') === 'named' ? 'named' : 'namespace'
for (const count of [1, 32]) {
  variants[`zm_${count}_object`] = appSource(count, 'object', zodStyle)
  variants[`zm_${count}_function_tables`] = appSource(count, 'function', zodStyle)
  // The same app and zodvex, with Zod swapped for the stand-in runtime.
  variants[`stand_in_${count}_object`] = await prebundle(appSource(count, 'object', zodStyle))
  if (zodvexBuild.includes('defineZodTables')) variants[`stand_in_${count}_function_tables`] = await prebundle(appSource(count, 'function', zodStyle))
  variants[`no_zod_${count}`] = await compile(appSource(count, 'object', zodStyle))
}
if (!zodvexBuild.includes('defineZodTables')) {
  for (const name of Object.keys(variants)) if (name.endsWith('_tables')) delete variants[name]
}
const only = options.get('only')?.split(',')
const names = Object.keys(variants).filter(name => !only || only.includes(name))

const run = randomUUID()
const output = resolve(options.get('output') || join(root, 'results/local', `import-floor-${run}`))
mkdirSync(output, { recursive: true })
const version = (name: string) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version
writeFileSync(join(output, 'manifest.json'), JSON.stringify({
  run, deployment, calls, zodImport: options.get('zod-import') || 'namespace', rounds, modelCount, work: options.get('work') || 'noop', rowCount, mode: options.get('mode') || 'interleaved', startedAt: new Date().toISOString(), platform: `${process.platform} ${process.arch}`,
  graphs: Object.fromEntries(await Promise.all(names.filter(name => /^(zm|no_zod|stand_in)_/.test(name)).map(async name => {
    const { bytes, zod, zodvex } = await bundleGraph(variants[name])
    return [name, { bytes, zodFiles: zod.length, zodvexFiles: zodvex.length }]
  }))),
  versions: Object.fromEntries(['convex', 'convex-helpers', 'zod', 'zodvex'].map(name => [name, version(name)])), variants,
}, null, 2))

const seedFunctions = `
export const count = mutationGeneric({ args: {}, handler: async (ctx: any) => (await ctx.db.query('t0').take(${rowCount + 1})).length })
export const seed = mutationGeneric({ args: { n: v.number() }, handler: async (ctx: any, { n }) => { for (let i = 0; i < n; i++) await ctx.db.insert('t0', ${stored(String)}) } })
export const clear = mutationGeneric({ args: {}, handler: async (ctx: any) => { const rows = await ctx.db.query('t0').take(1000); for (const row of rows) await ctx.db.delete(row._id); return rows.length } })
`
const idFunction = `
export const id = mutationGeneric({ args: {}, handler: async (ctx: any) => { const id = await ctx.db.insert('t0', ${stored(String)}); await ctx.db.delete(id); return id } })
`
function push(files: Record<string, string>) {
  for (const name of readdirSync(convexDirectory)) {
    if (!['_generated', 'convex.config.ts'].includes(name)) rmSync(join(convexDirectory, name), { recursive: true, force: true })
  }
  for (const [path, text] of Object.entries({ ...files, 'plain.ts': noop('run', '', work(String)) + (rowCount ? seedFunctions : '') + idFunction })) {
    mkdirSync(dirname(join(convexDirectory, path)), { recursive: true })
    writeFileSync(join(convexDirectory, path), text)
  }
  const result = spawnSync(cli, ['run', '--push', '--typecheck', 'disable', '--deployment-name', deployment!, rowCount ? 'plain:count' : 'plain:run', JSON.stringify(rowCount ? {} : { marker: 'setup' })], { cwd: project, env: cliEnv, encoding: 'utf8', timeout: 180000 })
  if (result.status !== 0) throw new Error(`Push failed: ${result.stderr}\n${result.stdout}`)
}

type Role = 'plain' | 'probe' | 'first' | 'after-error'
type Row = { variant: string; round: number; role: Role; completion: CapacityCompletion }
const completions = new Map<string, CapacityCompletion>()
const logs = spawn(cli, ['logs', '--jsonl', '--history', '0', '--deployment-name', deployment], { cwd: project, env: cliEnv, stdio: ['ignore', 'pipe', 'inherit'] })
let pending = ''
logs.stdout.on('data', data => {
  pending += data.toString()
  const lines = pending.split('\n')
  pending = lines.pop() ?? ''
  for (const line of lines) {
    try {
      const event = parseCompletion(JSON.parse(line))
      if (event?.run === run) completions.set(event.sample, event)
    } catch { /* CLI status line */ }
  }
})

const client = new ConvexHttpClient(`https://${deployment}.convex.cloud`, { logger: false })
// `ref` is filled with a real id, since Convex checks the argument's id format.
const wireDoc = { name: 'n', count: 1, active: true, createdAt: 1, updatedAt: 2, status: 'a', tags: ['x', 'y'], note: null, checkpoint: { at: 3, label: 'l' }, ref: 'r' }
const reference = (module: string) => makeFunctionReference<'mutation', { marker: string; doc?: unknown }, unknown>(`${module}:run`)
const rows: Row[] = []
const collect = async (variant: string, round: number, expected: { id: string; role: Role }[]) => {
  const deadline = Date.now() + 15000
  while (expected.some(({ id }) => !completions.has(id)) && Date.now() < deadline) await new Promise(done => setTimeout(done, 200))
  for (const { id, role } of expected) {
    const completion = completions.get(id)
    if (!completion || completion.error || completion.executionMs === null) throw new Error(`Missing or failed completion for ${id}`)
    rows.push({ variant, round, role, completion })
  }
}
const marker = (id: string) => `ZODVEX_CAPACITY ${JSON.stringify({ run, sample: id, limit: 0 })}`
const admin = (name: string) => makeFunctionReference<'mutation', Record<string, unknown>, number>(`plain:${name}`)

/** Calls that cannot find a warm context: each module's first call, then each call after a thrown error. */
async function misses() {
  const modules = Number(options.get('modules') || 24)
  for (let round = 0; round < rounds; round++) {
    for (const variant of round % 2 ? [...names].reverse() : names) {
      push(copies(variants[variant], modules))
      const expected: { id: string; role: Role }[] = []
      const call = async (module: string, role: Role, i: number) => {
        const id = `${variant}/${round}/${role}/${i}`
        await client.mutation(reference(module), { marker: marker(id) })
        expected.push({ id, role })
      }
      for (let i = 0; i < modules; i++) await call(i ? `probe${i}` : 'probe', 'first', i)
      for (let i = 0; i < calls; i++) {
        const failed = await client.mutation(reference('probe'), { marker: 'boom' }).then(() => false, () => true)
        if (!failed) throw new Error('The forced error did not fail')
        await call('probe', 'after-error', i)
      }
      await collect(variant, round, expected)
      const ms = (role: Role) => summarize(rows.filter(r => r.variant === variant && r.round === round && r.role === role).map(r => r.completion.executionMs!)).median!.toFixed(2)
      console.log(`round ${round + 1} ${variant}: first ${ms('first')} ms, after error ${ms('after-error')} ms`)
    }
  }
  console.log(`\n| Variant | Phase | p50 [Q1, Q3] | min | max | n |\n|---|---|---|---|---|---|`)
  const table = names.flatMap(variant => (['first', 'after-error'] as const).map(role => ({ variant, role, ...summarize(rows.filter(r => r.variant === variant && r.role === role).map(r => r.completion.executionMs!)) })))
  for (const t of table) console.log(`| ${t.variant} | ${t.role} | ${t.median!.toFixed(1)} [${t.q1!.toFixed(1)}, ${t.q3!.toFixed(1)}] | ${t.min!.toFixed(1)} | ${t.max!.toFixed(1)} | ${t.count} |`)
  writeFileSync(join(output, 'summary.json'), JSON.stringify(table, null, 2))
  writeFileSync(join(output, 'samples.json'), JSON.stringify(rows.map(({ completion, ...row }) => ({ ...row, executionMs: completion.executionMs })), null, 1))
}
if (options.get('mode') === 'misses') {
  try { await misses() } finally { logs.kill('SIGTERM') }
  process.exit(0)
}
let seeded = false
try {
  for (let round = 0; round < rounds; round++) {
    // Reverse the push order on alternate rounds so drift does not favor one end.
    for (const variant of round % 2 ? [...names].reverse() : names) {
      push(variants[variant])
      if (rowCount && !seeded) {
        if (await client.mutation(admin('count'), {}) !== 0) throw new Error('t0 already holds documents; refusing to mix with or delete them')
        seeded = true
        for (let left = rowCount; left > 0; left -= 500) await client.mutation(admin('seed'), { n: Math.min(left, 500) })
      }
      if (touch) wireDoc.ref = await client.mutation(admin('id'), {}) as never
      const probes = Object.keys(variants[variant]).filter(name => /^probe\d*\.ts$/.test(name)).map(name => name.slice(0, -3))
      const expected: { id: string; role: Role }[] = []
      for (let call = -3; call < calls; call++) {
        for (const role of call % 2 ? ['plain', 'probe'] as const : ['probe', 'plain'] as const) {
          const id = `${variant}/${round}/${role}/${call}`
          await client.mutation(reference(role === 'plain' ? 'plain' : probes[(call + 3) % probes.length]), { marker: marker(id), ...(role === 'probe' && touch && /^(zm|no_zod|stand_in)_/.test(variant) ? { doc: wireDoc } : {}) })
          if (call >= 0) expected.push({ id, role })
        }
      }
      await collect(variant, round, expected)
      const ms = (role: string) => summarize(rows.filter(r => r.variant === variant && r.round === round && r.role === role).map(r => r.completion.executionMs!)).median!.toFixed(2)
      console.log(`round ${round + 1} ${variant}: plain ${ms('plain')} ms, probe ${ms('probe')} ms`)
    }
  }
} finally {
  if (seeded) while (await client.mutation(admin('clear'), {}) > 0);
  logs.kill('SIGTERM')
}
const summary = names.map(variant => {
  const pick = (role: string, key: 'executionMs' | 'userExecutionMs') => summarize(rows.filter(r => r.variant === variant && r.role === role).flatMap(r => r.completion[key] ?? []))
  return { variant, probe: pick('probe', 'executionMs'), plain: pick('plain', 'executionMs'), probeUser: pick('probe', 'userExecutionMs'), plainUser: pick('plain', 'userExecutionMs') }
})
writeFileSync(join(output, 'samples.json'), JSON.stringify(rows.map(({ completion, ...row }) => ({ ...row, executionMs: completion.executionMs, userExecutionMs: completion.userExecutionMs })), null, 1))
writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(`\n| Variant | p50 ms [Q1, Q3] | plain control p50 | user p50 | plain user p50 | n |\n|---|---|---|---|---|---|`)
for (const row of summary) console.log(`| ${row.variant} | ${row.probe.median!.toFixed(1)} [${row.probe.q1!.toFixed(1)}, ${row.probe.q3!.toFixed(1)}] | ${row.plain.median!.toFixed(1)} | ${row.probeUser.median?.toFixed(1)} | ${row.plainUser.median?.toFixed(1)} | ${row.probe.count} |`)
console.log(`\nWrote ${output}`)
