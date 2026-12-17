// The seven behaviours that made #63's compiler incompatible, run on the stand-in.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { convexToJson } from 'convex/values'
import { build } from 'esbuild'
import { expect, test } from 'vitest'
import { zodStandIn } from './alias'

type Any = any

const root = fileURLToPath(new URL('../..', import.meta.url))
const expected = JSON.parse(
  readFileSync(join(root, 'results/compile-experiment-2026-09-09/current-foundation.json'), 'utf8')
)
const inputs: Record<string, object> = {
  plain: { value: 'control' },
  dateArg: { value: 1000 },
  classArg: { value: 'ticket-1' },
  dateReturn: {},
  classReturn: {},
  refineArg: { value: 'invalid' },
  defaultArg: {}
}

async function observe(endpoints: Any) {
  const out = []
  for (const [name, args] of Object.entries(inputs))
    try {
      const value = await endpoints[name]._handler({}, args)
      const type = value.constructor.name
      out.push({ name, status: 'returned', type, value, wire: convexToJson(value) })
    } catch (error) {
      out.push({ name, status: 'threw', error: String(error) })
    }
  return out
}

test.each(['zod', 'stand-in'])('keeps all seven behaviours with %s', async kind => {
  const dir = mkdtempSync(join(root, 'no-zod/.build-'))
  try {
    const fixture = (name: string) =>
      readFileSync(join(root, `consumer-compile-audit/fixtures/${name}.ts.template`), 'utf8')
    for (const name of ['endpoints', 'functions', 'values', 'server'])
      writeFileSync(
        join(dir, `${name}.ts`),
        fixture(name).replace('./_generated/server', './server')
      )
    const { metafile } = await build({
      entryPoints: [join(dir, 'endpoints.ts')],
      outfile: join(dir, 'out.mjs'),
      bundle: true,
      format: 'esm',
      platform: 'browser',
      conditions: ['convex', 'module'],
      external: ['convex/*'],
      metafile: true,
      plugins: kind === 'stand-in' ? [zodStandIn] : []
    })
    const zodFiles = Object.keys(metafile.inputs).filter(f => f.includes('node_modules/zod/'))
    expect(zodFiles.length === 0).toBe(kind === 'stand-in')
    const endpoints = await import(/* @vite-ignore */ pathToFileURL(join(dir, 'out.mjs')).href)
    expect(await observe(endpoints)).toEqual(expected)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
