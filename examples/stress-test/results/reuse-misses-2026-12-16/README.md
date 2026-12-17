# Context-reuse misses and bulk reads: 2026-12-16

Follows the [compile-ceiling study](../compile-ceiling-2026-12-16/README.md): same deployment,
fixture (32 models, ten fields each) and #175 build with its Zod imports patched to `import * as z`.
Calls were sequential. `compiled` is hand-built, not compiler output.

## What a miss costs

A miss is a call that can't find a saved context. We forced two kinds: the first call to each of
24 newly pushed modules, and the call right after a thrown error. No-op mutation, p50 ms
[Q1, Q3], two rounds; 48 first calls and 40 calls after an error per variant.

| Variant | Reuse off: after error | Reuse on: first call | Reuse on: after error |
|---|---|---|---|
| Plain Convex | 3.4 [3.4, 3.5] | 8.3 [8.1, 8.5] | 8.2 [8.0, 8.3] |
| Compiled | 4.1 [4.0, 4.1] | 9.9 [9.6, 10.1] | 9.7 [9.6, 10.0] |
| Zod, function form | – | 23.1 [22.5, 23.4] | 23.1 [22.9, 23.8] |
| Zod, object form | 17.1 [16.9, 18.2] | 36.1 [35.6, 36.9] | 35.8 [35.2, 36.7] |

- **Turning reuse on makes a miss at least twice as expensive as the same call without it**, even
  for plain Convex. We don't know why.
- With reuse on, compiling saves about 26 ms per miss over the object form and 13 ms over the
  function form. The function form saves about 13 ms over the object form.
- A few function-form calls hit a warm context (minimum 2.6 ms), so its figures include them.

## Reading many documents

A mutation reads N documents and checks one date. p50 ms [Q1, Q3], 60 samples, reuse on in every
row, so these are mostly warm calls.

| Variant | 100 documents | 1,000 documents |
|---|---|---|
| Plain Convex | 10.6 [10.4, 11.0] | 79.2 [78.1, 81.7] |
| Compiled | 10.7 [10.6, 11.0] | 80.9 [79.9, 83.6] |
| Zod, object form | 11.2 [10.9, 11.9] | 84.8 [82.9, 89.6] |

Zod decoding adds about 6 µs per document and compiled decoding about 2 µs. Compiling therefore
saves about 4 ms on 1,000 documents and 0.5 ms on 100. Plain controls in the same runs moved by
about 1 ms between variants, so the 100-document difference is close to noise. Documents are flat
apart from one nested object; larger or deeper ones would cost more.

## Reproduce

```bash
bun run import-floor/run.ts --deployment=<dedicated-dev> --mode=misses --modules=24 --calls=20 --rounds=2 --only=plain_module,reuse_plain,models_object_schema,compiled,reuse_object_schema,reuse_function_tables,reuse_compiled
```

```bash
bun run import-floor/run.ts --deployment=<dedicated-dev> --work=read --rows=1000 --calls=30 --rounds=2 --only=reuse_plain,reuse_compiled,reuse_object_schema
```

Patch the built imports first, as the import-floor study describes. The read run seeds `t0`, refuses
to start if `t0` already has documents, and deletes what it seeded.
