// Bundles a whole Convex app the way the Convex CLI does, with Zod or with the stand-in.
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { build } from 'esbuild'
import { zodStandIn } from './alias'

const TEST = /\.(test|spec)\./

/** The modules the Convex CLI would deploy from `convex/`. */
export function entryPoints(convexDir: string): string[] {
  const files = readdirSync(convexDir, { recursive: true, withFileTypes: true })
  return files
    .filter(f => f.isFile() && /\.(ts|js|tsx)$/.test(f.name) && !/\.d\.ts$/.test(f.name))
    .map(f => join(f.parentPath, f.name))
    .filter(f => !TEST.test(f) && !relative(convexDir, f).startsWith('_generated'))
    .filter(f => !/(^|\/)(_deps|node_modules|convex\.config\.ts|auth\.config\.ts)/.test(relative(convexDir, f)))
    .sort()
}

export async function bundleApp(convexDir: string, outdir: string, standIn: boolean) {
  const entries = entryPoints(convexDir)
  const result = await build({
    entryPoints: entries,
    outdir,
    outbase: convexDir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'esnext',
    conditions: ['convex', 'module'],
    define: { 'process.env.NODE_ENV': '"production"' },
    metafile: true,
    logLevel: 'error',
    plugins: standIn ? [zodStandIn] : []
  })
  const inputs = Object.keys(result.metafile.inputs)
  return {
    entries: entries.map(f => relative(convexDir, f).replace(/\.tsx?$/, '.js')),
    zodFiles: inputs.filter(f => /node_modules\/(\.bun\/[^/]+\/node_modules\/)?zod\//.test(f)),
    bytes: Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0)
  }
}

if (import.meta.main) {
  const [convexDir, outdir, kind] = process.argv.slice(2) as [string, string, string]
  const result = await bundleApp(convexDir, outdir, kind === 'stand-in')
  console.log(kind, {
    modules: result.entries.length,
    zodFiles: result.zodFiles.length,
    kb: Math.round(result.bytes / 1024)
  })
}
