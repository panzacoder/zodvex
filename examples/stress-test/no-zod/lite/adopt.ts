// Sets up a throwaway copy of an app the way a release would: schemas are imported from
// `zodvex/z`, which is Zod to TypeScript and to clients, and the stand-in to Convex.
//
//   bun no-zod/lite/adopt.ts <app copy> [other folders to rewrite, such as tests]
//
// Convex bundles functions with the `convex` export condition, so no build step is needed:
// the package's `exports` decide. Types come from Zod in both cases.
import { readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const app = resolve(process.argv[2] as string)
const zodvex = realpathSync(join(app, 'node_modules/zodvex'))
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url))

await build({
  entryPoints: { index: here('./index.ts'), core: here('./core.ts') },
  outdir: join(zodvex, 'dist/z/convex'),
  bundle: true,
  splitting: true,
  format: 'esm'
})
for (const [name, source] of [
  ['index', 'zod'],
  ['core', 'zod/v4/core']
]) {
  const text = `export * from '${source}'\n`
  writeFileSync(join(zodvex, `dist/z/${name}.js`), text)
  writeFileSync(join(zodvex, `dist/z/${name}.d.ts`), text)
}

const manifest = JSON.parse(readFileSync(join(zodvex, 'package.json'), 'utf8'))
for (const [path, name] of [
  ['./z', 'index'],
  ['./z/core', 'core']
] as const)
  manifest.exports[path] = {
    types: `./dist/z/${name}.d.ts`,
    convex: `./dist/z/convex/${name}.js`,
    default: `./dist/z/${name}.js`
  }
writeFileSync(join(zodvex, 'package.json'), JSON.stringify(manifest, null, 2))

/** Points runtime imports at the new entry. Declarations keep naming Zod. */
function rewrite(dir: string, extension: RegExp) {
  let count = 0
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile() || !extension.test(f.name) || /\.d\.ts$/.test(f.name)) continue
    if (f.parentPath.includes('/dist/z') || f.parentPath.includes('_generated')) continue
    const path = join(f.parentPath, f.name)
    const before = readFileSync(path, 'utf8')
    const after = before
      .replace(/(\bfrom\s*)(['"])zod\2/g, '$1$2zodvex/z$2')
      .replace(/(\bfrom\s*)(['"])zod\/v4\/core\2/g, '$1$2zodvex/z/core$2')
      // The import that `zodvex generate` writes, or regenerating would bring Zod back.
      .replace(/(['"])zod\/mini\1 : (['"])zod\2/g, '$1zod/mini$1 : $2zodvex/z$2')
    if (after === before) continue
    writeFileSync(path, after)
    count++
  }
  return count
}
console.log({
  zodvexFiles: rewrite(join(zodvex, 'dist'), /\.js$/),
  appFiles: ['convex', ...process.argv.slice(3)].reduce(
    (sum, dir) => sum + rewrite(join(app, dir), /\.(ts|tsx|js)$/),
    0
  )
})
