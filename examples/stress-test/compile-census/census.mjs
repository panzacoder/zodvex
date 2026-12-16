/**
 * How much of an app's Zod could be compiled away? Aggregate counts only: no names, values or source.
 *
 *   node compile-census/census.mjs <convex-dir>
 *
 * Bundles `schema.ts` and the generated `_zodvex/api.js` to a temp directory, imports the
 * bundle, and walks every live schema. Writes nothing into the app. Importing runs the app's
 * module top-level code, as `zodvex generate` does.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const convexDir = resolve(process.argv[2])
const { build } = createRequire(createRequire(join(convexDir, 'schema.ts')).resolve('convex/package.json'))('esbuild')
const temp = mkdtempSync(join(tmpdir(), 'zodvex-census-'))
const outfile = join(temp, 'app.mjs')
await build({
  stdin: { contents: `export { default as schema } from './schema'\nexport { zodvexRegistry } from './_zodvex/api.js'\nexport { zx } from 'zodvex'\nexport * as core from 'zod/v4/core'`, resolveDir: convexDir, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'error',
  banner: { js: `import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);` },
})
const { schema, zodvexRegistry, core, zx } = await import(pathToFileURL(outfile).href)
rmSync(temp, { recursive: true, force: true })

// What the interpreter does at a node, grouped by what a compiler would need to reproduce it.
//   structural: expressible as v.* and a plain copy
//   builtin:    a library-owned check, default or codec; needs generated JS, no user code
//   closure:    runs a function the app wrote; the compiler must import it
const DATE_BRAND = Symbol.for('zodvex.zxDate')
const userFunctions = new Set() // distinct sources: how many functions a compiler must import
const libraryFn = fn => /^\(?input\)? => input\.(trim|toLowerCase|toUpperCase)\(\)$/.test(String(fn).trim())

function classify(root) {
  const found = { closure: new Set(), builtin: new Set(), unknown: new Set() }
  const seen = new Set()
  const visit = node => {
    if (!node?._zod || seen.has(node)) return
    seen.add(node)
    const def = node._zod.def
    // Library-owned schemas are built from a refinement or codec internally; brands tell them apart.
    if (node._tableName) { found.builtin.add('zx.id'); return }
    if (def[DATE_BRAND]) { found.builtin.add('zx.date'); return }
    const closure = (name, fn) => { found.closure.add(name); userFunctions.add(String(fn)) }
    for (const check of def.checks ?? []) {
      const kind = check._zod?.def?.check
      if (kind === 'custom') closure('refine', check._zod.def.fn)
      else if (kind === 'overwrite') { if (libraryFn(check._zod.def.tx)) found.builtin.add('trim/case'); else closure('overwrite', check._zod.def.tx) }
      else if (kind === 'describe' || kind === 'meta') continue // no runtime effect
      else if (kind) found.builtin.add(`check:${kind}`)
      else closure('superRefine', check._zod?.check)
    }
    if (def.check === 'string_format' || def.check === 'number_format') found.builtin.add(`format:${def.format}`)
    switch (def.type) {
      case 'object': for (const key of Object.keys(def.shape)) visit(def.shape[key]); if (def.catchall) { found.builtin.add(`catchall:${def.catchall._zod.def.type}`); visit(def.catchall) } break
      case 'array': visit(def.element); break
      case 'record': visit(def.keyType); visit(def.valueType); break
      case 'union': def.options.forEach(visit); break
      case 'tuple': def.items.forEach(visit); if (def.rest) visit(def.rest); break
      case 'optional': case 'nullable': case 'readonly': case 'nonoptional': visit(def.innerType); break
      case 'default': case 'prefault': found.builtin.add('default'); visit(def.innerType); break
      case 'catch': found.builtin.add('catch'); visit(def.innerType); break
      case 'lazy': found.builtin.add('lazy'); visit(def.getter()); break
      case 'pipe':
        if (def.transform) { closure('codec', def.transform); closure('codec', def.reverseTransform) }
        visit(def.in); visit(def.out); break
      case 'transform': closure('transform', def.transform); break
      case 'custom':
        closure('custom/instanceof', def.fn)
        break
      case 'string': case 'number': case 'boolean': case 'bigint': case 'null': case 'undefined': case 'any': case 'unknown': case 'literal': case 'enum': case 'date': case 'void': case 'never': break
      default: found.unknown.add(def.type)
    }
  }
  visit(root)
  return found
}

const rows = []
for (const [path, entry] of Object.entries(Object.getOwnPropertyDescriptors(zodvexRegistry))) {
  const value = entry.get ? zodvexRegistry[path] : entry.value
  for (const side of ['args', 'returns']) if (value[side]) rows.push({ group: side, owner: path, schema: value[side] })
}
for (const [name, table] of Object.entries(schema.__zodTableMap)) {
  rows.push({ group: 'table doc', owner: name, schema: table.doc }, { group: 'table insert', owner: name, schema: table.insert })
}

// Does Zod's own compiler (decode direction only) accept it, and is the result free of live schemas?
// `compileFn` hoists constants into `new Function(...)`; capture them to see what the code needs.
const NativeFunction = globalThis.Function
const refusals = {}
function zodCompile(schema) {
  let constants = []
  globalThis.Function = function (...args) {
    const factory = new NativeFunction(...args)
    return (...values) => { constants = values; return factory(...values) }
  }
  try { core.compileFn(schema) } catch (error) {
    const reason = String(error.message).replace(/"[^"]*"/g, '"…"')
    refusals[reason] = (refusals[reason] ?? 0) + 1
    return 'refused'
  } finally { globalThis.Function = NativeFunction }
  return constants.some(value => value?._zod || value?.name === 'runtimeRun') ? 'needsRuntime' : 'zodFree'
}
function dropDescribe(root, seen = new Set()) {
  if (!root || typeof root !== 'object' || seen.has(root)) return
  seen.add(root)
  const def = root._zod?.def
  if (!def) return
  if (def.checks) def.checks = def.checks.filter(check => !['describe', 'meta'].includes(check._zod?.def?.check))
  for (const child of [def.innerType, def.element, def.in, def.out, def.keyType, def.valueType, def.rest, def.catchall, ...(def.options ?? []), ...(def.items ?? []), ...Object.values(def.shape ?? {})]) dropDescribe(child, seen)
}
const table = {}, features = {}
for (const row of rows) {
  const found = classify(row.schema)
  row.level = found.unknown.size ? 'unknown' : found.closure.size ? 'closure' : found.builtin.size ? 'builtin' : 'structural'
  const cell = (table[row.group] ??= { total: 0, structural: 0, builtin: 0, closure: 0, unknown: 0, zodFree: 0, needsRuntime: 0, refused: 0 })
  cell.total++
  // `--without-describe`: in-memory simulation of zx.id storing its description without a check.
  if (process.argv.includes('--without-describe')) dropDescribe(row.schema)
   cell[row.level]++; cell[zodCompile(row.schema)]++
  for (const kind of ['closure', 'builtin', 'unknown']) for (const name of found[kind]) ((features[`${kind} ${name}`] ??= { roots: 0 }).roots++)
}
const functions = new Map()
for (const row of rows) if (row.group === 'args' || row.group === 'returns') functions.set(row.owner, (functions.get(row.owner) ?? false) || row.level === 'closure' || row.level === 'unknown')
console.log(JSON.stringify({
  table, refusals, functions: { total: functions.size, withoutUserClosures: [...functions.values()].filter(v => !v).length },
  distinctUserFunctions: userFunctions.size,
  features: Object.fromEntries(Object.entries(features).sort((a, b) => b[1].roots - a[1].roots).map(([k, v]) => [k, v.roots])),
}, null, 2))
process.exit(0)
