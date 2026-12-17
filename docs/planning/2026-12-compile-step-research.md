# Compiling Zod out of the Convex runtime

**Date:** 2026-12-16
**Status:** Two working prototypes. Nothing is in zodvex yet.

## Recommendation

**Replace Zod on the backend with a small runtime that has the same API, instead of generating code for
each function.** In a prototype, hotpot behaves the same with no Zod in its Convex bundle, and its
calls drop from 12 to 15 ms to 6 to 9 ms on a local backend. On hosted Convex, queries drop from
about 53 to 30 ms, with identical results. Types and clients keep real Zod.
([Results](../../examples/stress-test/results/zod-stand-in-2026-12-16/README.md))

| Hosted Convex, no-op, p50 user ms | 1 model | 32 models, function form |
|---|---:|---:|
| Plain Convex | 1.4 | 1.6 |
| Generated code | 1.6 | 1.7 (earlier run) |
| **Same-API runtime** | **3.4** | **3.8** |
| Zod | 9.3 to 9.6 | 9.7 |

**The trade-off:**

| | Same-API runtime | Generated code |
|---|---|---|
| Speed | About 2 ms over plain | Near plain |
| Hotpot's field security, and `parse` in handlers | Works unchanged | Must be rewritten |
| Closures, refinements, error details | Work unchanged | Each needs its own handling |
| Build step | None | Output folder, dev mode, source maps |
| What we maintain | A copy of Zod's behaviour, tested per Zod release | A compiler |

Generated code met the 2 ms target and the runtime doesn't. Generation could still be added later for
the busiest functions. The sections below describe that compiler and were written before the runtime
existed.

**Decision needed before this ships:** whether zodvex should own a reimplementation of Zod. Zod's patch
releases change behaviour, so every upgrade would need the comparison tests re-run.

**Treat context reuse as an optional extra, not the plan.** It makes warm calls fast, but it is
undocumented and its hosted miss rate is unknown. Compiling helps every call, and the two combine.

Earlier measurements, with the compiled version keeping Zod behind a lazy `require()`:

| 32 models, hosted Convex, p50 ms | No-op | Insert, read, delete one doc |
|---|---:|---:|
| Plain Convex | 3.5 | 4.1 |
| **Compiled, Zod loaded only on failure** | **4.1** | **4.9** |
| zod/mini, function form | 5.2 | 7.0 |
| Zod, function form (#175) | 7.5 | 10.4 |
| Zod, plain eager form | 21.7 | 22.9 |
| Zod, plain eager form, **context reuse** | 2.6 | 3.1 |

All Zod rows include the import fix described under [stage 0](#stage-0-cheap-fixes-and-the-reuse-trial),
except the reuse no-op. The compiled row is hand-built, with a reduced `ctx.db` wrapper, so a real
one will cost somewhat more. ([Results and steps](../../examples/stress-test/results/compile-ceiling-2026-12-16/README.md))

**What context reuse does and doesn't solve.**
Convex's `experimental_reuseContext` makes the compiled and plain eager forms equal on warm calls
(3.0 against 3.1 ms). On a miss they are far apart: about 10 ms compiled and 36 ms eager. A miss
also costs about twice what the same call costs with reuse off.

**On hotpot, misses were rare.** On a local backend, turning reuse on took its calls from 14 to 1.5 ms
one at a time, and from about 21 to 3 ms at eight at once
([results](../../examples/stress-test/results/reuse-hotpot-local-2026-12-16/README.md)). Misses were
0 to 1.5% with rare errors and 6 to 9% when 10% of calls threw. At 1.5%, compiling would save about
0.4 ms per call on average. The feature is still experimental and undocumented, and hosted Convex may
miss at a different rate.

## What changed since #63

[#63](https://github.com/panzacoder/zodvex/pull/63) was judged incompatible because its output
dropped argument decoding, return encoding, refinements and defaults
([audit](../../examples/stress-test/results/compile-experiment-2026-09-09/README.md)).

**The cause was one design choice, not the idea.** The compiler passed each schema through
`zodToConvex` and emitted the result. That function describes the wire format, so it loses
behaviour by design:

| In the schema | What `zodToConvex` keeps | What was lost |
|---|---|---|
| Codec | The wire type | Decode and encode functions |
| Refinement or check | Nothing | The check |
| Default | An optional field | The value |

The compiler skipped a schema only when `zodToConvex` threw, which it doesn't do for these. It
also replaced `zq`/`zm` with native builders, so handlers lost the codec-aware `ctx.db`. Its
header promised to leave such functions alone, but no code checked for them.

**Three things are different now:**

1. **Zod ships a compiler.** #63 ran on Zod 4.3.6. Zod 4.5 added code generation for parsing, and
   4.6 added `z.withParser`, which its docs describe as being for "a build-time or native
   compiler". ([`compile.js`](https://github.com/colinhacks/zod/blob/main/packages/zod/src/v4/core/compile.ts))
2. **It covers our schemas.** It generated schema-free decoders for all 374 of hotpot's schemas and
   all 93 of task-manager's, once one zodvex detail is fixed (below).
3. **Zod can be present but not evaluated.** esbuild turns `require('./file')` into a synchronous
   lazy initializer. It isn't dynamic `import()`, so Convex allows it in queries and mutations. We
   ran this on hosted Convex, including a fallback that produced a real `ZodError`.

## What can be compiled

| Feature | How |
|---|---|
| Objects, arrays, unions, records, literals, enums, optional, nullable | Generated JS plus `v.*` |
| `zx.id`, `zx.date` | Generated JS. Library-owned, recognized by brand |
| `min`, `max`, `int`, `regex`, `email`, `trim` and similar | Generated JS from Zod's compiler |
| Constant defaults | Generated JS |
| `.refine`, `.superRefine`, `.transform`, codec functions | Generated JS that calls the **user's function**, which must be importable |
| Async checks, `z.coerce`, `z.xor`, recursive schemas, `catch` with a callback | Zod's compiler refuses these or needs the live schema. Keep Zod |

### How much of hotpot is easy

| | Schemas | Share |
|---|---:|---:|
| Structure only | 185 | 49% |
| Built-in checks, IDs, dates | 132 | 35% |
| App-written closures | 57 | 15% |
| **Total** | **374** | |

- **131 of 166 functions (79%)** have no app-written closure in their args or returns. The others
  mostly carry a codec. This doesn't count the tables a handler touches: 10 of 21
  table schemas contain closures.
- **Only 11 distinct functions** account for every closure. None is async, and the codec functions
  we read don't call Zod.
- task-manager: 30 of 45 functions have no closures, with 4 distinct functions overall.

### Two obstacles in real code

**`zx.id` blocks Zod's compiler.** It records its table name with a `z.describe()` check, which the
compiler doesn't support, so every ID falls back to the live schema. Without it, coverage rises
from 196 to 374 of 374 in hotpot. The fix is small: store the description without a check.

**Hotpot's field security reads Zod schemas directly.** It walks the schema trees to find sensitive
fields when its modules load. Any function importing that layer evaluates Zod, however well its
own schemas compile. The walk gives a fixed list of paths, so a compiler could emit it as data,
but hotpot would have to accept that list in place of schemas. **Without this, hotpot gains
little.** A further 12 files call `parse`, `encode` or similar inside their code.

## What to do with the closures

| Strategy | For | Against |
|---|---|---|
| **Import by reference** | Same function, same behaviour, good stack traces | The function must be exported from a file that doesn't evaluate Zod |
| **Copy the source** into generated code | Works on inline closures | Must also move everything the closure refers to. Fails on factory arguments |
| **Small runtime subset** | One mechanism for everything | This is zod/mini: 5.2 ms against 4.1 ms, with user code in functional form |
| **Partial compilation** | Nothing breaks | A function with one unsupported schema pays the full Zod cost, so it must be reported |
| **Fail the build** | No surprises | Blocks adoption for one odd schema |

**Recommended combination:**

1. Compile the structure and call closures by reference.
2. When a closure sits beside Zod code, move it and what it refers to into a generated file.
3. When it can't be moved safely, keep Zod for that schema and print which function pays and why.
4. Offer `--strict`, which turns those reports into build failures for CI.

## Design sketch

```ts
// You write
export const get = zq({
  args: { id: zx.id('tasks') },
  returns: zx.doc(TaskModel).nullable(),
  handler: async (ctx, { id }) => ctx.db.get(id)
})

// Deployed (shape only)
import { compiledQuery } from './_zodvex/runtime'
import { getArgs, getReturns } from './_zodvex/compiled/tasks'
export const get = compiledQuery({
  args: getArgs,        // { validator: v.*, decode, slow: () => require('../zod/tasks').getArgs }
  returns: getReturns,
  handler: async (ctx, { id }) => ctx.db.get(id)
})
```

Every boundary works the same way:

```text
value → generated function → result
             │ refuses
             └→ lazily load the original Zod schema → Zod's result or Zod's error
```

This is what makes parity realistic:

- **Errors are Zod's own**, so messages and paths match without reimplementing them.
- **A refusal is always safe**; it only costs time (9.6 ms against about 4).
- **The dangerous bug is a wrong acceptance**, which nothing catches at runtime. Tests must target it.
- User closures can run twice on invalid input, which Zod's compiled mode also does.

What we have to build:

| Piece | Source |
|---|---|
| `v.*` validators | #63's serializer, still useful for this half |
| Decoders | Zod's compiler, with its hoisted constants written out as imports or literals |
| **Encoders** | **Ours.** Zod compiles only the decode direction. One idea to test: build a mirrored schema with each codec reversed, and compile that |
| Patches and index values | Ours. Partial encoding has [its own rules](../decisions/2026-09-07-boundary-contract.md) |
| `ctx.db`, rules, audit | Split today's wrapper so it takes decode/encode functions and imports no Zod |
| Function file rewrite | Replace `args`/`returns`; move the originals to the lazy module |

Zod's generated code isn't a public source format: `compileFn` is marked internal and produces a
live function. We would pin Zod versions, or ask upstream for a source-emitting API.

## How the pipeline fits

Function files build schemas at module scope, so the deployed file must differ from the written
one. That needs an output folder.

**Keep `convex/` as the source and send the output elsewhere.** `convex.json` has a `functions`
setting that tells Convex which folder to deploy. Pointing it at a build folder leaves the source
layout alone, unlike confect. `_generated/` would follow the output, so imports of it need mapping.
We haven't tried this.

| Concern | Approach |
|---|---|
| Deploy | `convex deploy --cmd 'zodvex compile'`. The command runs before the push ([`deploy2.ts`](https://github.com/get-convex/convex-js/blob/npm/1.51.2/src/cli/lib/deploy2.ts#L492-L524)), so the April note that this was [blocked on a pre-build hook](../decisions/2026-04-03-memory-optimization-strategy.md) holds only for dev |
| Dev | `zodvex dev` compiles, then `convex dev` picks up the output after 500 ms of quiet. Publish output in one step, and only changed files |
| Failed compile | Leave the last good output in place |
| Type errors | Typecheck the source. Turn off Convex's check on the output |
| Stack traces | esbuild follows an inline source map in a generated `.ts` back to the original (checked locally). Convex's handling is untested |
| Codegen | Compiling needs the same live discovery as `zodvex generate`, so make it one command |
| Client | Unchanged. Clients import models and `_zodvex/` from the source folder and keep Zod |
| Deleted files | Remove only files the tool wrote, tracked by a manifest |

## Staged plan for the compiler

The same-API runtime would replace stages 1 to 3. It already passes stage 1's audit, parity and
"no Zod" criteria, but not "within 1 ms of plain".

### Stage 0: cheap fixes and the reuse trial

Worth doing whatever happens to the compiler:

1. Change `import { z } from 'zod'` to `import * as z` in zodvex, its generated files and apps. The
   named form keeps all of Zod, including 312 KB of locales. Lazy models went from 12.5 to 7.5 ms.
   Hotpot's `convex/` has 77 files using it.
2. Remove the `describe` check from `zx.id`.
3. Trial `experimental_reuseContext` on three busy hotpot modules, after checking their
   module-level state. Include concurrent callers, errors and idle gaps. **Done on a local backend;
   a hosted run remains.**

**Gate for relying on reuse instead:** measure the miss rate at realistic load. With reuse on, compiling saves about 26 ms per
miss over eager models, so an average of 0.3 ms per call at 1% misses, 2.6 ms at 10% and 8 ms at 30%.
Reuse could replace the compiler only if misses are rare, their slow tail is acceptable, and Convex
commits to the feature. Until then, carry on to stage 1.

### Stage 1: one real function, by hand-driven tooling

**Started.** The [no-Zod prototype](../../examples/stress-test/no-zod/compile.ts) meets the "Zod not
evaluated" and no-op criteria on a synthetic app, more strictly than written: Zod isn't in the graph at
all. That rules out the lazy fallback to Zod, so generated code must build the per-field errors itself.
The other criteria are open.

Compile the args, returns and tables for one hotpot read and one write that don't import the
field-security layer, plus the seven-endpoint fixture that #63 failed. No watch mode and no file
rewriting.

**Exit criteria, all required:**

| | Pass |
|---|---|
| #63's audit | All seven probes match the uncompiled runtime |
| Parity | For all 374 hotpot and 93 task-manager schemas, generated valid and invalid values give the same acceptance, output and error in both directions. **No wrong acceptances** |
| Zod not evaluated | A test fails if a valid call evaluates any Zod module |
| No-op | Within 1 ms of plain Convex |
| One-document read and write | At least 3 ms faster than lazy Zod on the same build |
| Coverage report | Names every function that still loads Zod, and why |

**Stop if** encoding can't reach parity, or the real functions save less than 3 ms.

### Stage 2: the pipeline

File rewriting, output folder, source maps, dev mode and `--strict`. Exit when task-manager passes
its network smoke tests compiled and uncompiled, and an edit reaches Convex within a second of what
`convex dev` takes today.

### Stage 3: hotpot

Emit sensitive-field paths as data, move its security layer onto them, and deploy to dev.
Exit when its smoke checks pass and p50 falls by the amount stage 1 predicted.

## Background

### The per-call floor

Measured before the import fix unless noted ([tables](../../examples/stress-test/results/import-floor-2026-12-16/README.md)):

| Module graph | p50 ms |
|---|---:|
| Plain mutation | 3.5 |
| `import * as z from 'zod'`, one schema | 5.5 |
| `import { z } from 'zod'`, one schema | 8.8 |
| `import * as z from 'zod/mini'`, one schema | 3.8 |
| zodvex, no models | 9.0, or 5.9 with the fix |

Tree-shaken Zod costs about 2 ms, not the 16 ms seen when importing the whole package in Node.
Hotpot's own figures (43.7 to 19.5 ms, plain 1.8 ms) come from a different app and deployment, so
don't subtract across the two.

### Context reuse in detail

Convex normally evaluates a module graph in a fresh V8 context on every call. A module can opt out:

```ts
export const experimental_reuseContext = true
```

From the open-source backend at [`e335f5c`](https://github.com/get-convex/convex-backend/tree/e335f5c7c0e98d83761d42f64945cf3f314b1988):

- Push analysis reads the export from each module
  ([`analyze.rs`](https://github.com/get-convex/convex-backend/blob/e335f5c7c0e98d83761d42f64945cf3f314b1988/crates/isolate/src/environment/analyze.rs#L451-L467)).
  The flag that could disable it was removed on 2026-07-21 with the note "This is always on now"
  ([commit](https://github.com/get-convex/convex-backend/commit/3c25419f34e5ca3cde6faac7497060f4b412cc9b)).
- Each isolate saves **one** module's context, and the scheduler prefers an isolate already
  holding the requested module
  ([`context_cache.rs`](https://github.com/get-convex/convex-backend/blob/e335f5c7c0e98d83761d42f64945cf3f314b1988/crates/isolate/src/context_cache.rs#L34-L182)).
- Only queries and mutations reuse a context. Actions and HTTP actions never do.
- Module load may read system tables (code, environment variables). Those reads are hashed, and a
  saved context is used only if the hashes still match. Our tests of code pushes and environment
  changes agree, but it is not a documented guarantee. A `Date.now()` read at load would stay stale.
- **Why a miss costs more:** a reuse request with no matching context skips the app's idle isolates.
  It starts a new isolate worker, or takes over the least recently used one
  ([`client.rs`](https://github.com/get-convex/convex-backend/blob/aa33ea7/crates/isolate/src/client.rs#L1360-L1425)).
  It can also lose the blank context that idle isolates prepare in advance. This is our reading of
  the source, not a measured cause.
- With one slot per isolate, many busy modules would compete. Our trials kept at most eight busy.
- A context is saved only after a successful call, so a thrown error discards it
  ([`udf/mod.rs`](https://github.com/get-convex/convex-backend/blob/e335f5c7c0e98d83761d42f64945cf3f314b1988/crates/isolate/src/environment/udf/mod.rs#L911-L933)).

Risks to settle before recommending it:

- **Support.** It appears nowhere in Convex's published docs (`llms-full.txt`, 2026-12-16). Ask
  the Convex team about its status.
- **Shared state.** Module-level variables survive across calls and users. zodvex's own
  module-level state looks safe by reading: caches keyed by schema, plus a set of
  already-warned paths. App code needs its own audit.
- **Hit rate.** Our calls were sequential. Eight modules in rotation stayed warm, but first
  calls took about 50 ms. The local hotpot trial covered concurrency, errors and short idle gaps.
  Hosted concurrency, and many busy modules at once, are untested.

**What a miss costs** ([results](../../examples/stress-test/results/reuse-misses-2026-12-16/README.md)),
no-op, p50 ms:

| | Reuse off | Reuse on, warm | Reuse on, miss |
|---|---:|---:|---:|
| Plain Convex | 3.4 | – | 8.2 |
| Compiled | 4.1 | – | 9.7 |
| Zod, function form | 7.5 | 2.6 | 23.1 |
| Zod, plain eager form | 17.1 | 2.6 | 35.8 |

Reuse therefore has a break-even point. For eager models it helps on average until roughly 45% of
calls miss; for the function form, roughly 25%. The warm and function-form reuse-off figures come
from earlier runs, so treat these as rough.

**Reading many documents** on warm calls: Zod decoding adds about 6 µs per document and compiled
about 2 µs. Compiling saves about 4 ms on 1,000 documents and almost nothing on 100.

**Does this make the lazy forms unnecessary?** With compiling, yes, for functions that compile
fully: nothing builds a schema unless a value is refused. With reuse alone, no: the function form
still saves about 13 ms on each miss. Lazy forms also still help functions that fall back to Zod,
and the client.

Because it is a per-file export, `zodvex generate` can't add it to hand-written files. A lint
rule or codemod could.

### Option A: keep Zod, generate the lazy form

A compiler could instead rewrite plain models into #175's function form. **It isn't worth a
pipeline of its own.** It needs the same output folder and watcher as option B, its best case is the
7.5 ms that #175 already gives by hand, and its hardest step, moving shared module-level schemas
behind functions, changes every file that imports them. If the function form proves a burden before
option B lands, a one-time codemod is enough.

### What confect does

Read at [`35a2f54`](https://github.com/rjdellecese/confect/tree/35a2f54e9809d45cf1c8e2e8ff33dfc37922cf5e)
(all packages 12.0.0). Source only; we did not run it.

**The folder layout is as described, but confect does not compile user code.** Users write
`confect/`, and a CLI generates nearly all of `convex/`. The generated files are thin shims
that import the untransformed source:

```ts
// convex/notes_and_random/notes.ts (generated)
import registeredFunctions from "../../confect/_generated/registeredFunctions/notes_and_random/notes";
export const list = registeredFunctions.list;
```

([source](https://github.com/rjdellecese/confect/blob/35a2f54e9809d45cf1c8e2e8ff33dfc37922cf5e/apps/example/convex/notes_and_random/notes.ts#L1-L13))

| Question | Finding |
|---|---|
| Hand-written in `convex/` | Only `convex.config.ts` and `tsconfig.json` ([docs](https://confect.dev/concepts/project-structure)) |
| How codegen reads source | Bundles with esbuild, then executes it ([`Bundler.ts`](https://github.com/rjdellecese/confect/blob/35a2f54e9809d45cf1c8e2e8ff33dfc37922cf5e/packages/cli/src/Bundler.ts#L543-L577)) |
| Dev | `confect dev` and `convex dev` run as separate processes, coordinated only through files ([quickstart](https://github.com/rjdellecese/confect/blob/35a2f54e9809d45cf1c8e2e8ff33dfc37922cf5e/apps/docs/getting-started/quickstart.mdx#L198-L211)) |
| Deploy | No deploy command; run codegen first. We found no current docs on ordering |
| Editor and runtime errors | Should point at `confect/*.ts`, because that source is bundled as is (inferred, not run) |
| Compiled away | Nothing. Args decode and returns encode with Effect Schema on every call ([source](https://github.com/rjdellecese/confect/blob/35a2f54e9809d45cf1c8e2e8ff33dfc37922cf5e/packages/server/src/RegisteredConvexFunction.ts#L250-L305)) |
| Validators | Computed at runtime from the schema, behind memoized getters ([`RegisteredFunction.ts`](https://github.com/rjdellecese/confect/blob/35a2f54e9809d45cf1c8e2e8ff33dfc37922cf5e/packages/server/src/RegisteredFunction.ts#L138-L151)) |
| Why a second folder | No stated reason found |

**Effect Schema stays at runtime**, both for per-call decoding and encoding. Lessons for us:

- **The folder is not what made it fast.** Confect had both folders when it had its worst cold
  starts ([#424](https://github.com/rjdellecese/confect/issues/424)). Later gains came from
  narrower imports and lazy getters.
- **The closest precedent to option B was closed unmerged.** An opt-in flag generated static
  parsers and kept Effect's interpreter for unsupported cases. Decoding fell from 1.69 to 0.93 μs,
  but import time showed no established gain, probably
  because Effect still loaded ([PR 713](https://github.com/rjdellecese/confect/pull/713)). For us the win has to come from not
  evaluating Zod at all.
- **The tooling has been costly.** Saves took 43 s at 100 groups before a fix
  ([#771](https://github.com/rjdellecese/confect/issues/771)), and touching a file on every save
  invalidated pushes in flight ([PR 784](https://github.com/rjdellecese/confect/pull/784)).
- **One idea is worth copying.** Confect defers building the native `args`/`returns` validators,
  which Convex reads only at push. They report 22.8 to 18.1 ms on a no-op query
  ([PR 880](https://github.com/rjdellecese/confect/pull/880)). zodvex still builds the args
  validators when a function is registered (`internal/functions/customFunctions.ts:287`).
- **They reached the same place we did**: an opt-in for context reuse
  ([PR 895](https://github.com/rjdellecese/confect/pull/895), after
  [#853](https://github.com/rjdellecese/confect/issues/853)).

## Limits of this research

- The gain for hotpot is not measured. In the synthetic app Zod's startup is 2 to 5 ms, so it may not
  explain most of hotpot's remaining 18 ms. Its field-security layer imports Zod and walks schemas at
  load, so hotpot's functions can't leave Zod behind until that changes.

- Misses were forced by new modules and thrown errors. How often hosted traffic misses is unknown, and
  so is why a miss costs more with reuse on.
- Sequential traffic, synthetic models, one deployment, unknown hosted backend revision.
- The compiled variant's generated functions were checked against Zod for the fixture's field types
  only. It leaves out rules, audit, the registry and index-value encoding.
- The census shows that Zod can generate code for these schemas, not that the output is correct.
- The import and `describe` fixes were simulated, not made in source.
- Confect findings come from reading its source.
