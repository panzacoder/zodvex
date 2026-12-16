# Per-call cost of a mutation's import graph: 2026-12-16

Hosted Convex, dedicated development deployment `dutiful-llama-148`. Every variant is the
same no-op mutation; only its module top level differs. Each was pushed alone with a plain
control, in two rounds (second round in reverse order), after three discarded warm-up calls
per role. Calls were sequential and alternated with the control. Times are `executionTime`
from the server's Completion records.

Zodvex was built from [#175](https://github.com/panzacoder/zodvex/pull/175) at `3e1e492`, so
the object and function model forms run on one build. Zod 4.6.5, Convex CLI 1.32.0. Model
variants have 32 ten-field models.

| Variant | p50 ms [Q1, Q3] | plain control p50 | n |
|---|---|---|---|
| `import * as z from 'zod'`, one schema | 5.5 [5.2, 6.0] | 3.5 | 60 |
| `import { z } from 'zod'`, one schema | 8.8 [8.4, 12.2] | 3.6 | 60 |
| `import * as z from 'zod/mini'`, one schema | 3.8 [3.7, 4.3] | 3.5 | 60 |
| Zod behind a lazy `require()`, not called | 3.8 [3.7, 4.1] | 3.4 | 60 |
| Zod behind a lazy `require()`, called | 5.8 [5.4, 6.8] | 3.5 | 60 |
| zodvex, no models | 9.0 [8.7, 10.6] | 3.5 | 60 |
| zodvex mini, no models | 7.7 [7.2, 10.9] | 3.4 | 60 |
| Object form + `defineZodSchema` | 24.9 [20.0, 26.2] | 3.5 | 60 |
| Object form + `defineZodTables` | 21.8 [18.1, 24.1] | 3.5 | 60 |
| Slim object form + `defineZodTables` | 20.2 [16.2, 21.3] | 3.5 | 60 |
| Function form + `defineZodTables` | 12.5 [9.5, 14.8] | 3.5 | 60 |

The same build with `import { z }` changed to `import * as z` in zodvex's `dist`:

| Variant | p50 ms [Q1, Q3] | plain control p50 | n |
|---|---|---|---|
| zodvex, no models | 5.9 [5.6, 6.4] | 3.5 | 60 |
| zodvex mini, no models | 4.2 [4.1, 4.6] | 3.4 | 60 |
| Object form + `defineZodSchema` | 19.8 [16.9, 22.3] | 3.4 | 60 |
| Slim object form + `defineZodTables` | 13.2 [12.5, 13.8] | 3.6 | 60 |
| Function form + `defineZodTables` | 7.5 [6.9, 7.7] | 3.5 | 60 |
| zodvex, no models; **app** uses `import { z }` | 9.0 [8.6, 12.7] | 3.5 | 60 |
| Function form; **app** uses `import { z }` | 12.9 [9.5, 14.6] | 3.4 | 60 |

Unpatched build, entry module exports `experimental_reuseContext = true`:

| Variant | p50 ms [Q1, Q3] | plain control p50 (no reuse) | n |
|---|---|---|---|
| Object form + `defineZodSchema` | 2.6 [2.5, 2.7] | 3.5 | 80 |
| Function form + `defineZodTables` | 2.6 [2.5, 2.7] | 3.5 | 80 |
| Object form, 8 modules in rotation | 2.7 [2.6, 2.8] | 3.5 | 80 |

In the rotation run, 6 of 80 counted calls took over 8 ms: five first calls to a module at
48–51 ms, and one at 13 ms. The warm-up covered only three of the eight modules.

## Reproduce

Replaces the named deployment's functions and schema. Use only a dedicated benchmark
deployment. From the repository root of a build that has `defineZodTables`:

```bash
bun install --frozen-lockfile && bun run build && cd examples/stress-test
```

```bash
bun run import-floor/run.ts --deployment=<dedicated-dev> --calls=30 --rounds=2
```

For the second table, rewrite the built import, then rerun with
`--only=zodvex_empty,zodvex_mini_empty,models_object_schema,models_slim_tables,models_function_tables`,
and again with `--zod-import=named --only=zodvex_empty,models_function_tables`:

```bash
find ../../packages/zodvex/dist -name '*.js' | xargs perl -pi -e "s/^import \{ z \} from '(zod(\/mini)?)';/import * as z from '\$1';/"
```

For the third, rebuild and run with `--calls=40` and `--only=reuse_object_schema,reuse_function_tables,reuse_object_schema_8_modules`.

## Limits

- Sequential calls from one client, minutes after a push. No concurrency, no idle gaps, no
  error traffic. This says nothing about the reuse hit rate under production load.
- Synthetic models. No database reads, no registry.
- The plain control is 3.5 ms here and 1.8 ms in hotpot's measurements. Compare differences
  within this study, not absolute numbers across studies.
- The hosted backend revision is not observable.

`evidence.tar.gz` holds each run's manifest (including every variant's source), samples and
summary. The other JSON files are the summaries.
