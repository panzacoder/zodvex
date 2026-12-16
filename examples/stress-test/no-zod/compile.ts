/**
 * Prototype, not a compiler: turns one zodvex app (see source.ts) into Convex modules whose graph
 * never imports Zod or zodvex. It loads the real schemas at build time, emits native validators and
 * decode/encode functions, and rewrites the function file around the untouched handler text.
 *
 * It throws on any schema kind `emit` doesn't know and on any Zod import that would survive.
 * Known gap: a refused value raises a ConvexError without Zod's per-field issues.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import ts from 'typescript'
import { readFnArgs, readFnReturns, zx } from 'zodvex/core'
import { emit } from '../import-floor/emit.js'

const here = dirname(fileURLToPath(import.meta.url))
const FORBIDDEN = /^(zod|zodvex)(\/|$)/

/** Bundle and import source files with Node resolution, so schemas are the app's own live ones. */
export async function load(files: Record<string, string>, entry: string): Promise<any> {
  const dir = mkdtempSync(join(here, '.build-'))
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    const outfile = join(dir, 'out.mjs')
    await esbuild.build({ entryPoints: [join(dir, entry)], bundle: true, packages: 'external', format: 'esm', platform: 'node', outfile, logLevel: 'error' })
    return await import(pathToFileURL(outfile).href)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

/** Convex validator JSON, as a registered function exports it, back to `v.*` source. */
function validator(json: any): string {
  switch (json.type) {
    case 'null': case 'number': case 'bigint': case 'boolean': case 'string': case 'bytes': case 'any': return `v.${json.type === 'bigint' ? 'int64' : json.type}()`
    case 'literal': return `v.literal(${JSON.stringify(json.value)})`
    case 'id': return `v.id(${JSON.stringify(json.tableName)})`
    case 'array': return `v.array(${validator(json.value)})`
    case 'union': return `v.union(${json.value.map(validator).join(', ')})`
    case 'object': return `v.object({ ${Object.entries<any>(json.value).map(([key, field]) => `${JSON.stringify(key)}: ${field.optional ? `v.optional(${validator(field.fieldType)})` : validator(field.fieldType)}`).join(', ')} })`
    default: throw new Error(`prototype: validator ${json.type}`)
  }
}

/** Keeps the handler and everything else; replaces schemas and the builder, then drops unused imports. */
function rewrite(source: string, schemas: { args: string; returns: string }): string {
  const file = ts.createSourceFile('probe.ts', source, ts.ScriptTarget.Latest, true)
  const edits: { from: number; to: number; text: string }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'zm') {
      edits.push({ from: node.expression.getStart(), to: node.expression.end, text: 'compiledMutation' })
      for (const property of (node.arguments[0] as ts.ObjectLiteralExpression).properties) {
        const name = property.name?.getText()
        if (name === 'args' || name === 'returns') edits.push({ from: property.getStart(), to: property.end, text: schemas[name] })
      }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  let text = source
  for (const edit of edits.sort((a, b) => b.from - a.from)) text = text.slice(0, edit.from) + edit.text + text.slice(edit.to)
  const after = ts.createSourceFile('probe.ts', text, ts.ScriptTarget.Latest, true)
  const used = new Set<string>()
  const collect = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) return
    if (ts.isIdentifier(node)) used.add(node.text)
    ts.forEachChild(node, collect)
  }
  collect(after)
  const kept = after.statements.filter(statement => {
    if (!ts.isImportDeclaration(statement)) return true
    const clause = statement.importClause
    const bindings = clause?.namedBindings
    const names = [clause?.name?.text, ...(bindings ? ts.isNamespaceImport(bindings) ? [bindings.name.text] : bindings.elements.map(e => e.name.text) : [])]
    const live = names.some(name => name && used.has(name))
    const from = (statement.moduleSpecifier as ts.StringLiteral).text
    if (live && (FORBIDDEN.test(from) || from === './models' || from === './functions')) throw new Error(`The handler still needs '${from}'`)
    return live
  })
  return `import { v } from 'convex/values'\nimport { INVALID, compiledMutation } from './runtime'\n${kept.map(s => s.getText()).join('\n')}\n`
}

const runtime = (tables: string) => `import { mutationGeneric } from 'convex/server'
import { ConvexError } from 'convex/values'
export const INVALID = Symbol('invalid')
type Codec = (input: any) => any
const tables: Record<string, { decode: Codec; encode: Codec }> = {
${tables}
}
const run = (codec: Codec, value: unknown, where: string) => {
  const out = codec(value)
  if (out === INVALID) throw new ConvexError({ error: 'ZodValidationError', context: where })
  return out
}
const wrap = (db: any) => ({
  insert: (table: string, value: unknown) => db.insert(table, run(tables[table].encode, value, 'codec')),
  delete: (id: string) => db.delete(id),
  get: async (id: string) => {
    const row = await db.get(id)
    if (row === null) return null
    for (const table of Object.keys(tables)) if (db.normalizeId(table, id)) return run(tables[table].decode, row, 'codec')
    return row
  },
})
export const compiledMutation = ({ args, returns, decodeArgs, encodeReturns, handler }: any) => mutationGeneric({
  args, returns,
  handler: async (ctx: any, input: any) => run(encodeReturns, await handler({ ...ctx, db: wrap(ctx.db) }, run(decodeArgs, input, 'args')), 'returns'),
} as any)
`

export async function compile(files: Record<string, string>): Promise<Record<string, string>> {
  const app = await load({ ...files, 'all.ts': `export * as probe from './probe'\nexport * as models from './models'` }, 'all.ts')
  const fn = app.probe.run
  const args = readFnArgs(fn), returns = readFnReturns(fn)
  const fields = JSON.parse(fn.exportArgs())
  const argsSource = validator(fields).replace(/^v\.object\(/, '').replace(/\)$/, '')
  const tables = Object.values<any>(app.models).map(model => `  ${model.name}: { decode: ${emit(zx.doc(model) as never, 'decode')}, encode: ${emit(zx.base(model) as never, 'encode')} },`).join('\n')
  return {
    'runtime.ts': runtime(tables),
    'probe.ts': rewrite(files['probe.ts'], {
      args: `args: ${argsSource},\n  decodeArgs: ${emit(args, 'decode')}`,
      returns: `returns: ${validator(JSON.parse(fn.exportReturns()))},\n  encodeReturns: ${emit(returns, 'encode')}`,
    }),
  }
}

/** Every package file in the probe's bundled graph, using the same resolution options as the Convex CLI. */
export async function graph(files: Record<string, string>): Promise<{ bytes: number; zod: string[]; zodvex: string[] }> {
  const dir = mkdtempSync(join(here, '.build-'))
  try {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text)
    const { metafile } = await esbuild.build({ entryPoints: [join(dir, 'probe.ts')], bundle: true, format: 'esm', platform: 'browser', conditions: ['convex', 'module'], metafile: true, write: false, outdir: dir, logLevel: 'error' })
    const inputs = Object.keys(metafile.inputs)
    return {
      bytes: Object.values(metafile.outputs).reduce((sum, out) => sum + out.bytes, 0),
      zod: inputs.filter(path => /node_modules\/(.*\/)?zod\//.test(path)),
      zodvex: inputs.filter(path => /(packages|node_modules)\/zodvex\//.test(path)),
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
