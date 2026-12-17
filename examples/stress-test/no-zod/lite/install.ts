// Replaces the installed `zod` in a throwaway copy of an app, so everything in it that
// imports Zod gets the stand-in. Used to run an app's own tests without Zod.
//
//   bun no-zod/lite/install.ts <app copy>
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const app = resolve(process.argv[2] as string)
// Bun links one real directory into every package that depends on Zod; replace that one.
const target = realpathSync(join(app, 'node_modules/zod'))
const { version } = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
renameSync(target, `${target}-real`)
mkdirSync(target)
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url))
// One build with shared chunks: `zod` and `zod/v4/core` must hand out the same classes.
for (const format of ['esm', 'cjs'] as const)
  await build({
    entryPoints: { index: here('./index.ts'), core: here('./core.ts') },
    outdir: target,
    outExtension: { '.js': format === 'esm' ? '.mjs' : '.cjs' },
    bundle: true,
    splitting: format === 'esm',
    format
  })
const entry = (name: string) => ({ import: `./${name}.mjs`, default: `./${name}.mjs` })
writeFileSync(
  join(target, 'package.json'),
  JSON.stringify({
    name: 'zod',
    version,
    type: 'module',
    exports: {
      '.': entry('index'),
      './v4': entry('index'),
      './v4/core': entry('core'),
      './package.json': './package.json'
    }
  })
)
console.log(`Replaced zod ${version} at ${target}`)
