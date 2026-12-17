// Swaps Zod for the stand-in while bundling.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const TARGETS: Record<string, string> = {
  zod: here('./index.ts'),
  'zod/v4': here('./index.ts'),
  'zod/v4/core': here('./core.ts')
}

export const zodStandIn: Plugin = {
  name: 'zod-stand-in',
  setup(build) {
    build.onResolve({ filter: /^zod(\/.*)?$/ }, args => {
      const path = TARGETS[args.path]
      return path
        ? { path }
        : { errors: [{ text: `The stand-in has no ${args.path} (from ${args.importer})` }] }
    })
  }
}

/** One module with its zodvex app and the stand-in already bundled in, for the hosted benchmark. */
export async function prebundle(files: Record<string, string>): Promise<Record<string, string>> {
  const dir = mkdtempSync(here('./.build-'))
  try {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text)
    const built = await build({
      entryPoints: [join(dir, 'probe.ts')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      conditions: ['convex', 'module'],
      external: ['convex/*'],
      plugins: [zodStandIn],
      write: false,
      logLevel: 'error'
    })
    return { 'probe.ts': built.outputFiles[0].text }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
