# What compiling Zod away could win, and how much of an app it covers: 2026-12-16

Companion to the [import-floor study](../import-floor-2026-12-16/README.md): same deployment,
method and fixture (32 models, ten fields each). Zodvex is the #175 build (`3e1e492`) with its
Zod imports patched to `import * as z`.

## Ceiling on hosted Convex

`compiled` is hand-built, not compiler output. It has generated decode/encode functions for all
32 tables, a minimal `ctx.db` wrapper and native validators. The real Zod models stay in the
bundle behind a lazy `require()`.

p50 ms [Q1, Q3], 60 samples each. `touch` inserts, reads back and deletes one document.

| Variant | No-op | `touch` |
|---|---|---|
| Plain Convex control | 3.5 | 4.1 |
| Compiled | 4.1 [4.0, 4.4] | 4.9 [4.7, 6.4] |
| zod/mini, function form | 5.2 [5.0, 5.7] | 7.0 [6.7, 7.9] |
| Zod, function form | 7.5 [7.0, 7.9] | 10.4 [9.4, 12.2] |
| zod/mini, object form | 13.4 [13.0, 17.5] | 14.8 [14.1, 18.0] |
| Zod, object form | 21.7 [16.9, 22.6] | 22.9 [18.4, 23.5] |
| Compiled + context reuse | – | 3.0 [3.0, 3.2] |
| Zod, object form + context reuse | – | 3.1 [3.1, 3.3] |

With an invalid document, `compiled` fell back to Zod inside the mutation and raised a real
`ZodError`: 9.6 ms [8.7, 11.6], 30 samples.

The `compiled` wrapper leaves out rules, audit, the registry, index-value encoding and Zod
argument parsing (its one argument is a string). A real version would cost somewhat more.

## Census of real schemas

`compile-census/census.mjs` walks every live schema in an app and prints counts only. A
"schema" here is one function's args or returns, or one table's document or insert schema.

| App | Schemas | Structure only | Built-in features | App-written closures |
|---|---:|---:|---:|---:|
| Hotpot (166 functions, 21 tables) | 374 | 185 | 132 | 57 |
| task-manager (45 functions, 7 tables) | 93 | 21 | 50 | 22 |

131 of hotpot's 166 functions, and 30 of task-manager's 45, have no app-written closure in their
args or returns. Distinct app-written functions: 11 in hotpot, 4 in task-manager.

Running Zod 4.6's own compiler over the same schemas, decode direction only:

| App | Compiles with no live schema | With `zx.id`'s `describe` check removed |
|---|---:|---:|
| Hotpot | 196 of 374 | **374 of 374** |
| task-manager | 29 of 93 | **93 of 93** |

The second column is an in-memory simulation. "No live schema" means none of the constants the
generated code needs is a schema; some are Zod helper functions or app closures. Generated
output was not compared with Zod's here, only whether it could be generated.

## Reproduce

```bash
node compile-census/census.mjs <convex-dir> --without-describe
```

```bash
bun run import-floor/run.ts --deployment=<dedicated-dev> --work=touch --only=compiled,models_function_tables,mini_function_tables,mini_object_schema,models_object_schema,reuse_object_schema,reuse_compiled
```

Drop `--work=touch` for the no-op column, or use `--work=invalid --only=compiled` for the
fallback. Patch the built imports first, as the import-floor study describes.
`import-floor/emit.test.ts` checks the probe's generated functions against live Zod.
