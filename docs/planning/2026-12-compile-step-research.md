# Should zodvex offer a compile step?

**Date:** 2026-12-16
**Status:** Research. Nothing here is implemented.

## Recommendation

**Neither A nor B.** Don't build a source-folder compiler. Two smaller changes remove more
per-call cost and leave user code as it is:

1. **Fix how zodvex imports Zod.** `import { z } from 'zod'` defeats esbuild's tree-shaking and
   evaluates all of Zod on every call, locales included. Changing it to `import * as z` in our
   build cut a lazy 32-model no-op from 12.5 to 7.5 ms. It only works if the generated
   `_zodvex/api.js` and the app's own files change too, which is a one-line codemod per file.
2. **Evaluate Convex's `experimental_reuseContext`.** With that one export, the plain eager
   form (32 object-form models, full schema import) dropped from 24.9 to 2.6 ms. The lazy form
   measured the same 2.6 ms. It is experimental and undocumented, so it needs a trial under
   hotpot's real traffic before we recommend it.

Keep [#174](https://github.com/panzacoder/zodvex/pull/174) and
[#175](https://github.com/panzacoder/zodvex/pull/175). They are what a call pays when no warm
context exists, and they are the fallback if reuse proves unsuitable.

**Reopen option A if** the hotpot trial shows a low reuse hit rate or unsafe shared state,
*and* the function form is still a real burden after the import fix. Even then, try a one-time
codemod first: it does the same rewrites without a permanent second folder.

## What we measured

No-op mutations on hosted Convex, p50 server execution time. A plain mutation was 3.5 ms
throughout. Full tables, steps and raw data are in the
[results folder](../../examples/stress-test/results/import-floor-2026-12-16/README.md).

| Module graph | As built today | zodvex imports `* as z` | With context reuse |
|---|---:|---:|---:|
| `import * as z from 'zod'` only | 5.5 | – | – |
| `import { z } from 'zod'` only | 8.8 | – | – |
| `import * as z from 'zod/mini'` only | 3.8 | – | – |
| zodvex, no models | 9.0 | 5.9 | – |
| 32 models, object form, full schema | 24.9 | 19.8 | **2.6** |
| 32 models, function form, table map | 12.5 | **7.5** | **2.6** |

What this says about the question:

- **The Zod floor is about 2 ms, not 16 ms.** That is tree-shaken Zod minus a plain mutation.
  The unshaken import costs about 5 ms. The 16 ms figure was a local Node import of the whole package.
- **Option A's ceiling is about 12 ms here** (24.9 to 12.5, or 19.8 to 7.5 with the import
  fix). #175 already delivers that to anyone who writes the function form.
- **Option B's extra ceiling over A is about 4 ms** once the import is fixed (7.5 against 3.5).
- **Reuse beats both.** It came in below the plain control, which was not using reuse.

Against hotpot's numbers (43.7 to 19.5 ms, plain 1.8 ms): the absolute values differ between
the studies, so don't subtract across them. Hotpot's remaining cost above zodvex-with-no-models
(19.5 against ~13 ms) is app code, registry and codec modules that this fixture leaves out.
Whether hotpot gains from the import fix depends on its own imports, which we haven't seen.

## Why the import style matters

Zod's entry re-exports a namespace object as `z`. Importing that object keeps every member
alive, so esbuild retains `z.locales` and everything else. Bundling one small schema with
Convex's esbuild settings gave:

| Import | Bundle | Locales |
|---|---:|---:|
| `import { z } from 'zod'` | 575 KB | 312 KB |
| `import * as z from 'zod'` | 117 KB | 4 KB |
| `import * as z from 'zod/mini'` | 18 KB | 0 |

zodvex uses the first form in 20 source files, its generated `api.js` uses it, and the mini
build inherits it. One remaining `import { z }` in an app undoes the gain: the patched build
went back to 12.9 ms when the app's files used the named import.

## Why context reuse matters

Convex normally evaluates a module graph in a fresh V8 context on every call. That is the
premise of all the lazy work. A module can opt out:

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
- A context is saved only after a successful call, so a thrown error discards it
  ([`udf/mod.rs`](https://github.com/get-convex/convex-backend/blob/e335f5c7c0e98d83761d42f64945cf3f314b1988/crates/isolate/src/environment/udf/mod.rs#L911-L933)).

Risks to settle before recommending it:

- **Support.** It appears nowhere in Convex's published docs (`llms-full.txt`, 2026-12-16). Ask
  the Convex team about its status.
- **Shared state.** Module-level variables survive across calls and users. zodvex's own
  module-level state looks safe by reading: caches keyed by schema, plus a set of
  already-warned paths. App code needs its own audit.
- **Hit rate.** Our calls were sequential. Eight modules in rotation stayed warm, but first
  calls took about 50 ms. Concurrency, idle periods and errors are untested.

Because it is a per-file export, `zodvex generate` can't add it to hand-written files. A lint
rule or codemod could.

## What confect does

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

Lessons for us:

- **The folder is not what made it fast.** Confect had both folders when it had its worst cold
  starts ([#424](https://github.com/rjdellecese/confect/issues/424)). Later gains came from
  narrower imports and lazy getters.
- **Static schema compilation was tried and closed unmerged**, with no established cold-start
  gain ([PR 713](https://github.com/rjdellecese/confect/pull/713)).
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

## Option A: lazy-shape transform, Zod kept at runtime

| Transform | Mechanical? | What goes wrong |
|---|---|---|
| `defineZodModel(name, fields)` to `() => fields` | **Yes** for inline literals | Field objects that are imported, spread or mutated need the next row too. Errors move from import to first use |
| Generate `tables.ts`, wire it into `initZodvex` | **Mostly** | Table list is derivable from `defineZodSchema`. Rewiring needs a recognizable `initZodvex(schema, …)` call; anything else reading `schema` (streams, triggers) must be found |
| `Model.schema.doc/base/update/docArray` to `zx.*(Model)` | **Yes** for direct access with type information | Destructured, aliased, computed or generic access. Client files outside `convex/` use it as well |
| Module-scope schemas and codecs behind memoized functions | **No, not in general** | See below |

The last row is the hard one, and the lazy form only pays off when it is done: a top-level
shared schema is still built by any file that imports it.

- Every reference becomes a call, in every importing file, including re-exports and client code.
- `z.infer<typeof Address>` has to become `z.infer<ReturnType<typeof address>>`, or the
  compiler must emit separate types.
- Memoization must be exact. Codec identity, `.meta()` registration and zodvex's codec brands
  all depend on one instance per schema.
- Construction side effects and order change. "Semantics-preserving" holds only for pure
  construction, so the compiler needs a purity check and a refusal path.

**DX costs**

| Area | Cost |
|---|---|
| Deploy | Lower than we recorded. `convex deploy --cmd '<command>'` runs before bundling and push ([`deploy2.ts`, 1.51.2](https://github.com/get-convex/convex-js/blob/npm/1.51.2/src/cli/lib/deploy2.ts#L492-L524)), so it works as a pre-build hook. Path 3 in the [April strategy](../decisions/2026-04-03-memory-optimization-strategy.md) called this blocked; that is true only for `convex dev` |
| Watch mode | A second watcher ahead of `convex dev`, which waits for 500 ms of quiet before pushing. Multi-file writes must be atomic enough to avoid pushing half a build |
| Source maps | Feasible. esbuild follows an inline map in a generated `.ts` back to the original; we checked this locally. Convex's own handling of the chained map is untested |
| Type errors | `convex dev` typechecks the output folder, so its errors point at generated code. The app must typecheck the source folder itself and disable Convex's check |
| Codegen | `zodvex generate` imports modules from `convex/` and emits paths relative to it. It must run after the compiler, or learn two roots. `_generated/` imports need the same mapping |
| Two layouts | `convex/` becomes output while docs, templates and agents treat it as source. `convex.config.ts` and component installs expect to live there; confect keeps that file hand-written after an [install failure](https://github.com/rjdellecese/confect/issues/335) |
| Safety | The tool deletes stale files in a folder that used to hold source. It needs ownership markers |

A permanent compiler therefore buys what #175 already offers by hand, in exchange for a second
watcher, a second layout and a refusal path for ordinary code.

## Option B: remove Zod from the runtime

**Still not viable.** [#63](https://github.com/panzacoder/zodvex/pull/63) dropped argument
decoding, return encoding, refinements and defaults, and the
[audit](../../examples/stress-test/results/compile-experiment-2026-09-09/README.md) stands.

| | Since #63 |
|---|---|
| Changed | The [boundary contract](../decisions/2026-09-07-boundary-contract.md) states what a compiler must preserve |
| Changed | [Codec brands](../decisions/2026-06-08-codec-provenance-brands.md) let codegen tell which functions contain codecs, so a compiler could refuse them |
| Changed | We know the prize: about 2 ms of Zod, or 4 ms for zodvex and the lazy graph as a whole, after the import fix |
| Unchanged | Codecs, refinements and transforms are user closures. They can be imported by reference, not serialized |
| Unchanged | Error shapes, unknown-key handling and defaults come from Zod's parser and would need reimplementing |

A version that refuses everything unsafe would compile only functions with plain arguments and
returns, and those functions still load Zod if they use a codec-aware `ctx.db`.

We also tested a cheaper route to the same end. esbuild turns `require('./file')` into a
synchronous lazy initializer, so Zod can be deferred without dynamic `import()`. An unused
deferred Zod cost 3.8 ms against 3.5 ms plain. It helps only functions that never touch Zod,
and every zodvex function with arguments parses them with Zod.

## Next steps

In order, each its own change:

1. Switch zodvex's source, generated files and docs to `import * as z`, and add an app codemod
   or lint rule. Check mini aliasing and emitted types, then rerun the probe.
2. Trial `experimental_reuseContext` on a few hotpot modules, below. Ask Convex about support.
3. Defer native `args`/`returns` validators until Convex reads them.
4. If the function form still hurts, write a one-time codemod for the three mostly mechanical rows.

### The deciding measurement on hotpot

1. On hotpot's dev deployment, record p50 and p95 for a plain no-op, its current lazy no-op
   `zm`, and one real read. Use at least 60 sequential calls, alternated with the plain one.
2. Change every `import { z } from 'zod'` in the app to `import * as z`, use a zodvex build with
   the same fix, and repeat.
3. Audit module-level state in three busy modules, add the reuse export, and repeat.
4. Run step 3 again with 20 concurrent callers across more modules than there are warm isolates,
   with 5% of calls throwing, and after 10 idle minutes. Count calls slower than half the
   no-reuse p50 as misses.

**Decide:** if most calls at realistic concurrency hit a warm context and the audit is clean,
close the compile-step question. If not, compare step 2 against the plain no-op. A gap that the
function form would close, in code users won't write by hand, is the case for option A.

## Limits of this research

Sequential traffic, synthetic models, no database reads, one deployment, unknown hosted backend
revision. The import fix was tested as a text patch to the built files, not as a source change
run through the test suite. Confect findings come from reading its source.
