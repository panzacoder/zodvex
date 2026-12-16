# One model and one function with no Zod in the graph: 2026-12-16

**Gate: continue if the compiled function has no `zod` in its bundled graph and its no-op lands near a
plain mutation (about 2 ms). It passed: 1.6 ms against 1.4 ms.**

[`no-zod/compile.ts`](../../no-zod/compile.ts) loads a normal zodvex app at build time and writes out
native validators, decode/encode functions and a small codec-aware `ctx.db`. It keeps the handler
text unchanged, and throws if any Zod or zodvex import would survive. Unlike the earlier
[compiled ceiling](../compile-ceiling-2026-12-16/README.md), Zod isn't kept behind a lazy `require()`
either.

## Results

Dedicated Convex Cloud dev deployment, p50 `userExecutionTime` in ms [Q1, Q3]. 80 calls per cell
over four rounds, in alternating order, with a plain call beside every probe call. Both `zm` forms
use the #175 build (`3e1e492`).

| No-op | As built, `import { z }` | Import fix simulated, `import * as z` |
|---|---:|---:|
| Plain mutation | 1.4 to 1.5 | 1.4 to 1.5 |
| **Compiled, 1 model** | **1.6 [1.5, 1.7]** | **1.6 [1.5, 1.7]** |
| **Compiled, 32 models** | **1.7 [1.6, 1.8]** | **1.7 [1.6, 1.8]** |
| Zod and one schema, no zodvex | 6.5 [6.0, 9.8] | 3.2 [3.0, 3.9] |
| `zm`, 1 model | 9.5 [8.7, 11.1] | 6.6 [6.1, 7.9] |
| `zm`, 32 models, function form | 10.2 [9.0, 14.1] | 7.2 [6.3, 8.3] |
| `zm`, 32 models, object form | 22.9 [18.0, 24.3] | 19.2 [14.9, 20.0] |

| Insert, read, delete and return one document | p50 |
|---|---:|
| Plain mutation (returns nothing) | 1.6 to 1.8 |
| **Compiled, 1 model / 32 models** | **2.0 / 2.1** |
| `zm`, 1 model | 10.4 |
| `zm`, 32 models, function form | 10.8 |
| `zm`, 32 models, object form | 24.4 |

Total `executionTime` is about 2 ms higher in every row.

| Bundled probe, unminified | Bytes | Zod files | zodvex files |
|---|---:|---:|---:|
| `zm`, 1 model, as built | 926,645 | 95 | 2 |
| `zm`, 1 model, import fix | 373,233 | 95 | 2 |
| Compiled, 1 model | 80,802 | 0 | 0 |
| Compiled, 32 models | 208,048 | 0 | 0 |

## Where the `zm` time goes

Zod's own startup is about 5 ms with `import { z }` and 2 ms with `import * as z`. In the function
form with 32 models, zodvex and the schemas one call builds add about 4 ms more. The object form adds
about another 12 ms by building every model.

## Behaviour checks

[`compile.test.ts`](../../no-zod/compile.test.ts) runs both versions against an in-memory database:
same registered validators, same returned and stored values, and the same decision to accept or
refuse for 110 altered documents.

## Limits

- **Refused values lose Zod's per-field issues.** They raise a `ConvexError` with zodvex's error name
  and context only.
- Supports the fixture's field types. No refinements, defaults, unions, custom codecs, or handlers
  that use Zod; the build throws on those.
- The `ctx.db` has only `insert`, `get` and `delete`. It has no rules, audit, index encoding or
  registry.
- Synthetic app, sequential calls, reuse off.

## Reproduce

```bash
bun run import-floor/run.ts --deployment=<dedicated-dev> --zod-import=named --calls=20 --rounds=4 --only=zod_named,zm_1_object,zm_1_function_tables,zm_32_object,zm_32_function_tables,no_zod_1,no_zod_32
```

Add `--work=touch` for the document table. For the second column, drop `--zod-import=named`, swap
`zod_named` for `zod_namespace`, and patch the built imports as the import-floor study describes.
