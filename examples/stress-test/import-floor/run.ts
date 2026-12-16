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
import { parseCompletion, summarize, type CapacityCompletion } from '../capacity/measurements.js'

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

// `named` is how most apps import Zod; it keeps the whole `z` namespace, locales included.
const zodImport = (from: string) => options.get('zod-import') === 'named' ? `import { z } from '${from}'` : `import * as z from '${from}'`

const noop = (name: string, top: string, body = '') => `import { mutationGeneric } from 'convex/server'
import { v } from 'convex/values'
${top}
export const ${name} = mutationGeneric({
  args: { marker: v.string() },
  handler: async (_ctx, args) => { ${body}console.log(args.marker); return null },
})
`
const zodvexNoop = (graph: string, zod = 'zod') => `${zodImport(zod)}
import { zm } from '${graph}'
export const run = zm({
  args: { marker: z.string() },
  handler: async (_ctx: unknown, args: { marker: string }) => { console.log(args.marker); return null },
})
`
const init = (entry: string, imports: string, tables: string) => `import * as server from './_generated/server'
import { initZodvex } from '${entry}'
${imports}
export const { zm } = initZodvex(${tables} as never, server as never) as any
`
const fields = `
  name: z.string(), count: z.number(), active: z.boolean(), createdAt: zx.date(),
  updatedAt: zx.date().optional(), status: z.enum(['a', 'b', 'c']), tags: z.array(z.string()),
  note: z.string().nullable(), checkpoint: z.object({ at: zx.date(), label: z.string() }), ref: zx.id('t0'),
`
const models = (form: 'object' | 'slim' | 'function') => `${zodImport('zod')}
import { defineZodModel, zx } from 'zodvex/core'
${Array.from({ length: modelCount }, (_, i) => form === 'function'
    ? `export const m${i} = defineZodModel('t${i}', () => ({${fields}}))`
    : `export const m${i} = defineZodModel('t${i}', {${fields}}${form === 'slim' ? ', { schemaHelpers: false }' : ''})`).join('\n')}
`
const tableMap = `{ ${Array.from({ length: modelCount }, (_, i) => `t${i}: m.m${i}`).join(', ')} }`
const graph = (form: 'object' | 'slim' | 'function', define: 'defineZodSchema' | 'defineZodTables') => ({
  'models.ts': models(form),
  'functions.ts': init('zodvex/server', `import { ${define} } from 'zodvex/server'\nimport * as m from './models'`, `${define}(${tableMap})`),
  'probe.ts': zodvexNoop('./functions'),
})
const schemaLine = `export const s = z.object({ a: z.string() })`
const lazyZod = `import * as z from 'zod'\n${schemaLine}\n`

// Undocumented, experimental Convex export: an isolate may keep this module's evaluated context.
const reuse = (files: Record<string, string>, modules = 1) => {
  const { 'probe.ts': probe, ...rest } = files
  const source = `export const experimental_reuseContext = true\n${probe}`
  return { ...rest, 'probe.ts': source, ...Object.fromEntries(Array.from({ length: modules - 1 }, (_, i) => [`probe${i + 1}.ts`, source])) }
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
  reuse_object_schema: reuse(graph('object', 'defineZodSchema')),
  reuse_function_tables: reuse(graph('function', 'defineZodTables')),
  // Eight modules called in rotation: each isolate saves one module's context.
  reuse_object_schema_8_modules: reuse(graph('object', 'defineZodSchema'), 8),
}
if (!readFileSync(join(root, 'node_modules/zodvex/dist/server/index.js'), 'utf8').includes('defineZodTables')) {
  for (const name of Object.keys(variants)) if (name.endsWith('_tables')) delete variants[name]
}
const only = options.get('only')?.split(',')
const names = Object.keys(variants).filter(name => !only || only.includes(name))

const run = randomUUID()
const output = resolve(options.get('output') || join(root, 'results/local', `import-floor-${run}`))
mkdirSync(output, { recursive: true })
const version = (name: string) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version
writeFileSync(join(output, 'manifest.json'), JSON.stringify({
  run, deployment, calls, zodImport: options.get('zod-import') || 'namespace', rounds, modelCount, startedAt: new Date().toISOString(), platform: `${process.platform} ${process.arch}`,
  versions: Object.fromEntries(['convex', 'convex-helpers', 'zod', 'zodvex'].map(name => [name, version(name)])), variants,
}, null, 2))

function push(files: Record<string, string>) {
  for (const name of readdirSync(convexDirectory)) {
    if (!['_generated', 'convex.config.ts'].includes(name)) rmSync(join(convexDirectory, name), { recursive: true, force: true })
  }
  for (const [path, text] of Object.entries({ ...files, 'plain.ts': noop('run', '') })) {
    mkdirSync(dirname(join(convexDirectory, path)), { recursive: true })
    writeFileSync(join(convexDirectory, path), text)
  }
  const result = spawnSync(cli, ['run', '--push', '--typecheck', 'disable', '--deployment-name', deployment!, 'plain:run', JSON.stringify({ marker: 'setup' })], { cwd: project, env: cliEnv, encoding: 'utf8', timeout: 180000 })
  if (result.status !== 0) throw new Error(`Push failed: ${result.stderr}\n${result.stdout}`)
}

type Row = { variant: string; round: number; role: 'plain' | 'probe'; completion: CapacityCompletion }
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
const reference = (module: string) => makeFunctionReference<'mutation', { marker: string }, null>(`${module}:run`)
const rows: Row[] = []
try {
  for (let round = 0; round < rounds; round++) {
    // Reverse the push order on alternate rounds so drift does not favor one end.
    for (const variant of round % 2 ? [...names].reverse() : names) {
      push(variants[variant])
      const probes = Object.keys(variants[variant]).filter(name => /^probe\d*\.ts$/.test(name)).map(name => name.slice(0, -3))
      const expected: { id: string; role: 'plain' | 'probe' }[] = []
      for (let call = -3; call < calls; call++) {
        for (const role of call % 2 ? ['plain', 'probe'] as const : ['probe', 'plain'] as const) {
          const id = `${variant}/${round}/${role}/${call}`
          await client.mutation(reference(role === 'plain' ? 'plain' : probes[(call + 3) % probes.length]), { marker: `ZODVEX_CAPACITY ${JSON.stringify({ run, sample: id, limit: 0 })}` })
          if (call >= 0) expected.push({ id, role })
        }
      }
      const deadline = Date.now() + 15000
      while (expected.some(({ id }) => !completions.has(id)) && Date.now() < deadline) await new Promise(done => setTimeout(done, 200))
      for (const { id, role } of expected) {
        const completion = completions.get(id)
        if (!completion || completion.error || completion.executionMs === null) throw new Error(`Missing or failed completion for ${id}`)
        rows.push({ variant, round, role, completion })
      }
      const ms = (role: string) => summarize(rows.filter(r => r.variant === variant && r.round === round && r.role === role).map(r => r.completion.executionMs!)).median!.toFixed(2)
      console.log(`round ${round + 1} ${variant}: plain ${ms('plain')} ms, probe ${ms('probe')} ms`)
    }
  }
} finally {
  logs.kill('SIGTERM')
}
const summary = names.map(variant => {
  const pick = (role: string, key: 'executionMs' | 'userExecutionMs') => summarize(rows.filter(r => r.variant === variant && r.role === role).flatMap(r => r.completion[key] ?? []))
  return { variant, probe: pick('probe', 'executionMs'), plain: pick('plain', 'executionMs'), probeUser: pick('probe', 'userExecutionMs'), plainUser: pick('plain', 'userExecutionMs') }
})
writeFileSync(join(output, 'samples.json'), JSON.stringify(rows.map(({ completion, ...row }) => ({ ...row, executionMs: completion.executionMs, userExecutionMs: completion.userExecutionMs })), null, 1))
writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(`\n| Variant | p50 ms [Q1, Q3] | plain control p50 | n |\n|---|---|---|---|`)
for (const row of summary) console.log(`| ${row.variant} | ${row.probe.median!.toFixed(1)} [${row.probe.q1!.toFixed(1)}, ${row.probe.q3!.toFixed(1)}] | ${row.plain.median!.toFixed(1)} | ${row.probe.count} |`)
console.log(`\nWrote ${output}`)
