# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `defineZodModel(...).index(name, fields, { staged: true })` stages an index, and `searchIndex` / `vectorIndex` accept `staged: true` in their config object. A staged index is pushed to Convex's `stagedDbIndexes` / `stagedSearchIndexes` / `stagedVectorIndexes`, so the deploy no longer blocks on backfilling it. Without this, adding an index to a table whose backfill outlasts your deploy timeout fails the push outright, and the next deploy retries the same backfill. Convex's object form (`.index(name, { fields, staged: true })`) is accepted too, and the flag follows Convex in requiring a literal (`{ staged: true } as const` for a hoisted object). Staged declarations are held apart from the rest, so their names stay out of `withIndex` / `withSearchIndex` / `withVectorIndex` until you drop `staged` in a later deploy and the index becomes real; read them off `model.stagedIndexes`, `model.stagedSearchIndexes`, and `model.stagedVectorIndexes`.

### Changed

- A full model builds `schema.update`, `schema.docArray` and `schema.paginatedDoc` the first time each is read, not when the model is defined. Convex evaluates a function's whole module graph on every execution, so every model a function imports paid for three schemas most functions never read. `doc`, `base` and `insert` are still built at definition. Each read returns the same instance, and the keys still enumerate and spread; enumerating or spreading `model.schema` builds all three. `zodTable` shares the bundle, though its deprecated top-level `docArray` still builds that one at definition.
- zodvex and the `_zodvex/api.js` it generates import Zod as `import * as z`, so esbuild can drop the parts of Zod a function does not use, including every locale. With `import { z }` it keeps the whole namespace. One remaining `import { z } from 'zod'` in a function's module graph brings it all back, so switch your own `convex/` files too, and regenerate `_zodvex/`. In the task-manager example one bundled function drops from 727 KB to 286 KB. Upgrade to Zod 4.5.0 or later first: on 4.3.6 to 4.4.3 esbuild also drops the English messages once nothing imports `{ z }`, and every issue reads "Invalid input". Public types are unchanged.

### Fixed

- `zodvex codemod --to-mini` no longer adds a second `z` import to a file that already has `import * as z from 'zod'`.
- `zodvex generate` no longer resolves a function's codec to a different codec that only looks the same at the top level. The codec fingerprint read checks only on the top level of the wire schema, so codecs that wrap their inner schema in an object (a `sensitive(z.string().max(100))` whose wire is `{ value }`) all collided, and the generated client referenced the alphabetically first one, encoding args with another field's limits. The fingerprint now covers the whole wire and runtime trees. A codec with a refinement (`.refine()`, `.superRefine()`, `.check()`) is no longer matched by structure, because its predicate's source cannot show what it closes over: export it standalone, add it to a model, or brand it. A function codec that used to resolve to a lookalike now fails codegen with the existing "no importable reference" error.
- Handler argument types follow customization replacement semantics across all six modern builders (`zq`, `zm`, `za`, `ziq`, `zim`, `zia`), under full Zod and `zod/mini`. A customization that replaced an argument's type, such as `count: number` with `count: string`, previously intersected the two and inferred `never` for the handler. The generated API and legacy public signatures are unchanged; a consumer that leaned on the old intersected type may see a different inferred type. (#141)
- `zx.id()` fields map to `v.id(table)` when the id and the schema come from different entrypoints, e.g. `zx` from `zodvex` with `defineZodSchema` from `zodvex/server`. Each entrypoint bundled its own id registry, so the table name was lost and the field was pushed as `v.string()`, which hides table relationships in the Convex dashboard. The table name now lives on the schema itself. Redeploying changes those columns from `string` to `id`, which Convex revalidates on the first push: stored ids of that table pass unchanged, but if any document holds a value that is not a valid id of the table `zx.id()` names, the push is rejected and the previous schema stays in place.
- `z.tuple(...)` and multi-value / `null` `z.literal(...)` fields now map to Convex validators that accept their encoded values. Tuples previously mapped to `v.object({_0, _1, ...})`, which rejects the arrays Zod actually produces, and multi-value literals collapsed to a single `v.literal`. Tuple fields change from object-shaped to array-shaped validators on schema push; Convex revalidates stored documents, but no valid data could have matched the old shape. Convex has no fixed-length tuple validator, so element count and position are enforced only where zodvex runs Zod parsing (e.g. declared function args), not by Convex storage validation. (#168)

### Deprecated

- `zodvex@0.8.0-beta.0` on npm (published 2026-06-13 from the closed #80 branch) is an unrelated experimental build, not a predecessor of this line. The first 0.8.0 prerelease built from `main` is 0.8.0-beta.1. Do not pin the June build.

## [0.7.11] - 2026-09-17

### Changed

- Development and example dependencies pin Zod 4.6.5 (from 4.5.4), including the stress harness deployment manifest. The library peer range stays `^4.3.6`. The lockfile changes no other resolved package. The full local gate passes under both `zod` and `zod/mini` on 4.6.5.
- `zodvex generate` emits `zodvexRegistry` entries as memoizing getters. Each function's `args` / `returns` schemas are constructed on first access instead of at module evaluation, so importing the registry (which every server function does through `initZodvex`) no longer builds every function's schemas per Convex execution. The declared type, key lookups, and enumeration are unchanged; enumerating builds every entry. Regenerate `_zodvex/` to pick this up.

## [0.7.10] - 2026-09-08

### Added

- Generated clients and `createZodvexHooks` expose `useZodPaginatedQuery`, with encoded filters and decoded accumulated items while Convex manages pagination. Aggregate pagination uses strict item decoding and rejects unsupported outer schema checks rather than silently dropping them.
- `PaginatedResult` and `PaginatedSubscription` describe decoded vanilla pagination results and subscription controls.

### Fixed

- `onPaginatedUpdate_experimental` now handles Convex's actual `{ results, status, loadMore }` response instead of expecting a page envelope. Both callbacks and `getCurrentValue()` decode items; decode failures reach `onError` when supplied.

## [0.7.9] - 2026-09-08

### Added

- Generated clients and `createZodvexHooks` expose `useQuery_experimental`, with decoded arguments/results, explicit query states, and strict codec error handling. Calling the new hook requires Convex >=1.37; existing hooks remain compatible with older SDKs.

## [0.7.8] - 2026-09-08

### Added

- `PatchValue` and `WriteValue` are public database input types from the full and mini server entrypoints. The earlier `ZodvexPatchValue` and `ZodvexWriteValue` names remain compatibility aliases.
- `underlyingDb` composition and `db.unwrap()` allow native database wrappers such as convex-helpers triggers to sit underneath the codec layer.

### Fixed

- Database write signatures preserve decoded field types, table IDs, required union fields, and explicit index signatures. Generic helpers can use the public value types directly.
- Invalid React query arguments surface encoding errors instead of appearing to load indefinitely. Watch caches recover correctly after decode failures.
- Query expressions retain their Convex representation; bounded scans and iterators close correctly.
- Code generation escapes schema literals and property names. The Zod-to-mini codemod preserves receiver semantics and batches migration analysis.
- **Decode-failure `warn` logs no longer include a raw-wire preview.** The default `onDecodeError: 'warn'` message previously appended `Preview: <JSON.stringify(wireResult)>` (truncated to 200 chars) to every decode failure — copying potentially sensitive wire values into browser/server logs. The message now stops at the function path and zod issue list. Opt back into the preview for debugging by passing `warnWirePreview: true` to `createZodvexClient` / `createZodvexReactClient` / `createBoundaryHelpers` (#111).

### Upgrade notes

- Stricter write types may expose existing errors or require generic helpers to use `PatchValue` / `WriteValue`. Object patches remain partial; modeled unions can require a complete variant to match their encoding path.
- Validation and type checks use a pinned Zod 4.5.4 development baseline; the published peer range is unchanged. Hotpot was also verified with Zod 4.4.3 and Convex 1.43.0.
- This release preserves the current boundary contract. It does not include the descriptor architecture from #80 or the experimental pagination restriction from #123. See [release notes](docs/releases/v0.7.8.md).

## [0.7.6] - 2026-06-12

### Added

- **`zodvexStream` / `zodvexMergedStream`** (`zodvex/server`) — typed `convex-helpers/server/stream` interop for the secure `ctx.db` (#78). Enables honest pagination over set-valued equality predicates (`roomId IN {a, b, c}`): fan out one substream per value, k-way merge with `zodvexMergedStream(substreams, orderByIndexFields).paginate(opts)`. No more double-casting the secure reader at call sites — the unavoidable cast lives in one audited place inside zodvex, pinned by tests that exercise the duck-typed surface `stream()` relies on. Streamed item/page types are the **decoded** doc types (codec outputs applied), matching what the zodvex chain actually yields. Streams are rules-preserving: each row flows through decode + read rules mid-stream; denied rows never enter the cursor space (no holes, no stuck cursors). Codec-backed fields are rejected in `orderByIndexFields` (the merge comparator would compare decoded values against a wire-ordered index) — the throw is fail-fast at `zodvexMergedStream()` construction, before any database access, and protects substreams created via `zodvexStream` (raw convex-helpers streams pass through unchecked as the incremental-migration path). See `docs/guide/streams.md`. Verified downstream against hotpot (drop-in migration + live cursor smokes, then codec-bearing-table coverage of decoded typing and the merge-key rejection).

## [0.7.4] - 2026-06-09

### Fixed

- **`.withContext()` empty-args type regression (#72 fallout).** With `args: {}` (or no `args`), `input`'s args parameter widened to `{ [x: string]: unknown }` instead of `Record<string, never>` — breaking **standalone** (shared) customizations whose `input` params were hand-annotated narrower than that wide index signature (`TS2345` at `zm.withContext` / `zim.withContext`). Empty/absent args now resolve to `Record<string, never>`. Surfaced in hotpot's shared secure-mutation wrappers; only triggers when `input`'s args param is explicitly annotated (inline customizations get contextual inference), which is why it slipped the test suite.

### Added

- **`defineContext(builder, customization)`** (`zodvex/server`) — author a reusable `.withContext()` customization with full type inference and zero hand-annotations. An identity at runtime; the `builder` argument pins the input ctx (so `input`'s `ctx`/`args` are inferred) and the output generics are inferred from your `input`'s return. The result carries no visibility, so **one** customization feeds both same-kind builders — `zm`+`zim`, `za`+`zia`, `zq`+`ziq`. This is the blessed way to share a customization across the public + internal builder of a kind. See `docs/guide/custom-context.md`.
- **`ZodvexCustomization<InputCtx, …>`** exported from `zodvex/server` — the raw structural shape of a `.withContext()` customization (parallel to convex-helpers' `Customization`). You supply every generic explicitly; it does no inference. For **authoring** a customization, use `defineContext` — `ZodvexCustomization` is only for the rare case of constraining a higher-order helper without a value. (There is intentionally no type-only "customization for builder B" alias: typing `input`'s `args` from declared args and propagating the output ctx both require inference from the value, which only a function can do — so `defineContext` is the single blessed path.)

## [0.7.3] - 2026-06-08

### Fixed

- **`za.withContext()` reliably narrows the action `ctx` to `ActionCtx`.** A side effect of the #72 retype: when a customization's `input` declares an `extra?` parameter, the action `ctx` previously collapsed to `Record<string, never>`, forcing an explicit `ActionCtx` annotation. It now infers cleanly — `ctx.auth` / `ctx.runQuery` / `ctx.scheduler` are accessible with no annotation. Guarded by the `examples/task-manager` action; verified against hotpot.
- **`.withContext()` customization args now go through the zod pipeline (#72).** A customization's declared `args` (e.g. a codec-typed `token`) were passed to Convex registration raw — no zod→Convex conversion — and handed to `input` **undecoded**; only per-function (consumer) args were handled. Now customization args are converted to Convex validators for registration and codec-**decoded** before `input` runs, symmetric with consumer args. The fix lives in the shared `customFnBuilder`, so it also covers direct `zCustomQuery` / `zCustomMutation` / `zCustomAction({ args: <zod>, input })`, not just `.withContext`. Pre-built Convex-validator customization args still pass through unchanged.

### Changed

- **`.withContext()` is now typed for zod args.** The customization's `args` are typed as a zod validator and `input` receives the **decoded runtime** values (`z.output`), matching the runtime behavior above. `CustomBuilder`'s custom-args slot became a resolved object type to express this. (#72)

## [0.7.2] - 2026-06-08

### Added

- **Codegen determinism guarantees** — `discoverModules` now sorts globbed files, and `generateApiFile` sorts every input collection (models, functions, codecs, model-embedded codecs, function-embedded codecs) by stable keys before emission. Regenerated output is byte-identical regardless of filesystem traversal order. Fixes cross-platform churn in `_zodvex/*.{js,d.ts}` (Hotpot MR 206).
- **Fingerprint ambiguity handling** — when multiple codecs share a structural fingerprint they are, by the fingerprint contract, behaviorally interchangeable, so codegen references one deterministically (prefers a same-source-file candidate, otherwise the stable-sorted-first) rather than gambling on insertion order. It never falls through to inline serialization, which silently drops the codec's transform. Fingerprints now fold in the decode/encode transform bodies as well as `.max()` / `.min()` / regex / format checks, so codecs that differ by constraint *or* transform are no longer conflated. A codec with no importable reference at all is a hard error (see Fixed).
- **Watch-mode regeneration** (`zodvex dev`) — the watcher now spawns a fresh `zodvex generate` subprocess on each change instead of regenerating in-process. A long-lived process can't reliably re-import edited modules: Bun caches ESM by resolved path and ignores the query-string cache-busting that works under Node, so in-process regen emitted stale output. A fresh process starts with an empty module cache on every runtime.
- **Codec provenance brands** — `zx.codec(wire, runtime, transforms, { brand })` attaches a stable, non-enumerable brand to a codec. Codegen matches a function-embedded codec to its importable twin by *declared* brand first (collision-free and namespaced across factories), then by structural fingerprint. Lets factory codecs (`tagged()`, `sensitive()`) whose every call returns a fresh instance resolve inline calls precisely instead of relying on fuzzy structural inference. Frontend-safe — the brand is discovery-time metadata and changes no generated imports. `examples/task-manager` brands its `tagged()` factory and demonstrates resolving an inline branded codec. See `docs/decisions/2026-06-08-codec-provenance-brands.md`.
- **`model.validator`** — every `defineZodModel(...)` result now exposes a `.validator` property that returns a parseable Zod schema typed exactly as the input the caller passed. For raw-shape input (`defineZodModel('events', { ... })`) it's `z.object(model.fields)`, built lazily and cached. For pre-built schema input (`defineZodModel('events', z.object({...}).refine(...))`) it's the exact schema you passed — refinements / checks / wrappers preserved. Drop-in suitable for TanStack Form's `validators.onChange` and other client-side validation. See #56.

### Changed

- **Examples updated** — `examples/task-manager` and `examples/task-manager-mini` now export shared `taggedEmail` / `taggedTag` codecs from `tagged.ts` and reference them across models + functions (instead of calling the `tagged()` factory inline at each site). Both also gain a `getTaskOrThrow(ctx: QueryCtx, id)` helper called from a mutation handler to demonstrate the `MutationCtx → QueryCtx` narrowing.
- **`ZodvexDatabaseWriter` now extends `ZodvexDatabaseReader`** — was previously a composition (`private reader: ZodvexDatabaseReader`) which tripped TypeScript's nominal-typing rule and blocked the native Convex idiom of typing read-only helpers as `ctx: QueryCtx` and calling them from mutations. Now a `ZodvexMutationCtx` is structurally assignable to `ZodvexQueryCtx` at the call site, no cast required. See #64.

### Fixed

- **`zodvex dev` regeneration ignored file edits under Bun.** The watcher fired and printed `Regenerating...`, but `_zodvex/api.js` was unchanged because Bun's loader returned the previously-cached module (query-string cache-busting is a Node-only trick Bun ignores — the per-run busting added in 0.7.2-beta.0 worked under Node/Vitest but not under real `bun run dev`). Now fixed by regenerating in a fresh subprocess. Reported by Heath; confirmed by the hotpot 0.7.2-beta smoke test.
- **Codec transforms silently dropped for fingerprint-ambiguous function args.** When a function's codec matched multiple equally-fingerprinted codecs (e.g. several `sensitive(...)` fields sharing a wire shape), codegen emitted the wire schema only — `z.string() /* codec: transforms lost */` — with no build or type error, breaking the client→server encode path at runtime. Codegen now references a fingerprint-equivalent codec instead (and hard-errors if none is importable). Surfaced by the hotpot 0.7.2-beta smoke test (`messages.send`).
- **`zod-to-mini` codemod safety** (`zodvex/labs`, internal `packages/zod-to-mini`) — `transformWrappers` no longer rewrites every `.nullable()` / `.optional()` chain unconditionally. With a type checker available, it confirms the receiver is a Zod schema; without one (string-in `transformCode`) it falls back to the same `z.<ctor>` / `zx.<ctor>` heuristic the rest of the codemod uses (now generalized to strip leading parens and `as <Type>` casts so common idioms work). And the codemod now injects `import { z } from 'zod/mini'` automatically when any transform emits `z.*` and the source didn't already import `z` — closes the runtime `ReferenceError: z is not defined` crash reported in #65.

## [0.7.1] - 2026-05-19

Memory-focused release. Roughly **3.7×** more endpoints fit in Convex's 64 MB push-time isolate when combining the new slim-model option with `zod/mini` (stress-test ceiling: 135 → 500 endpoints).

### Added

- **`defineZodModel(name, fields, { schemaHelpers: false })`** — slim models. Object-slim carries zero pre-built schemas; union-slim retains only the user-supplied schema. All derived schemas come from cached `zx.*` helpers on demand. Headline of the ceiling gain.
- **`zx.base(model)`** — base (no system fields) schema helper. Replaces direct `__zodTableMap[name].base` access.
- **`zx.paginationOpts`** / **`zx.paginationResult(schema)`** — Convex pagination helpers. WeakMap-cached on the underlying schema, so they don't allocate per call site.
- Per-model `zx` caches (`zx.doc` / `zx.base` / `zx.update` / `zx.docArray`) keyed on stable identity (fields or user schema) and survive `.index()`-chain methods. Caches live on `globalThis` via `Symbol.for`, so every tsup-bundled copy of `zx.ts` in a process shares state — eliminates duplicate schemas across bundle boundaries.
- WeakMap memoization on the internal `zodToConvex` validator builder, keyed on Zod schema instance identity.
- **`examples/stress-test/`** — black-box harness for measuring real-Convex-deploy memory ceilings across flavors (`convex`, `convex-helpers/zod3`, `convex-helpers/zod4`, `zodvex`, `zodvex-mini`) and N values. Used to verify ceiling claims in this release.

### Changed

- **Lazy `__zodTableMap`** — shrunk from 6 fields (`doc/base/insert/update/docArray/paginatedDoc`) to 2 (`doc/insert`). Only what the DB wrapper reads at runtime. Codegen and user code derive the rest from `zx.*`. Reduces retained schema graph per table.
- **`.withRules()` / `.audit()`** — replaced the dynamic-import workaround in `db.ts` with a synchronous install pattern (`installRulesSubclasses`). No public API change; calls made as the first statement after import now resolve cleanly instead of intermittently throwing *"zodvex rules module not yet loaded"*. Fixes the race that previously forced consumers (e.g. Hotpot) into Proxy workarounds.

### Removed

- **BREAKING**: `ZodTableSchemas` (exported type) shrunk to `{ doc, insert }`. External code that read `__zodTableMap[name].{docArray, paginatedDoc, base, update}` must migrate to the matching `zx.*` helper — e.g. `zx.docArray(model)` instead of `__zodTableMap.foo.docArray`.
- **BREAKING**: Slim object models no longer expose `.schema` or `.doc` on the model itself. Use `zx.base(model)` / `zx.doc(model)`. Union-slim models keep `.schema` (unchanged). Non-slim models (the default) are unaffected.

### Stress-test ceiling gains (64 MB budget)

| Variant     | Pre-0.7.1 | 0.7.1   | Δ    |
|-------------|-----------|---------|------|
| zod         | 135       | **166** | +23% |
| zod + slim  | 110       | **219** | +99% |
| mini        | 316       | **372** | +18% |
| mini + slim | 263       | **500** | +90% |

## [0.7.0] - 2026-04-02

### Added

- **zod/mini compatibility**: All exported type constraints and `instanceof` checks now use `$ZodType` and subclasses from `zod/v4/core`, following [Zod's library author guidance](https://zod.dev/library-authors). zodvex now works with both full `zod` and `zod/mini`.
- **`zodvex/mini` entrypoint**: Client-safe imports typed for `zod/mini` compatibility. Same API as `zodvex/core`, but `zx` helpers return `$ZodType` (no `.optional()` chaining — use `z.optional(zx.id(...))` instead).
- `zod-core.ts` internal module: Centralized re-export hub for `zod/v4/core` types and functions.
- `examples/task-manager-mini/`: Example app demonstrating `zod/mini` usage.

### Changed

- Type constraints widened from `z.ZodTypeAny` to `$ZodType` and `z.ZodRawShape` to `$ZodShape` across all public APIs. This is backwards-compatible — existing code using full `zod` types is unaffected.
- Internal `instanceof` checks migrated from `z.ZodObject` etc. to `$ZodObject` etc. from `zod/v4/core`.
- Internal property access migrated from `.shape`, `.options`, `.unwrap()` to `._zod.def.*` paths for core compatibility.
- Remediated ~80 `as any` casts introduced during the `zod/v4/core` migration, replacing them with typed `_zod.def` access after `instanceof` narrowing.

### Removed

- **BREAKING**: `zodvex/transform` subpath export removed. The transform/traverse utilities were superseded by the codec-in-schema pattern and had no production consumers. If you imported from `zodvex/transform`, use `zx.codec()` or Zod's native `z.codec()` instead.

## [0.6.0] - 2026-03-30

### Added

- `defineZodModel()` — primary API for defining Convex table schemas with full codec, index, search index, and vector index support. Replaces `zodTable()`.
- `initZodvex()` — one-time project setup returning pre-configured function builders (`zq`, `zm`, `za`, `ziq`, `zim`, `zia`) with codec-wrapped `ctx.db`.
- `zodvex/react` entrypoint with `useZodQuery` and `useZodMutation` hooks.
- `zodvex/client` entrypoint with `ZodvexClient` for vanilla JS usage.
- `zodvex generate` CLI for codegen (`zodvex/codegen`).
- DB wrapper layer: `ZodvexDatabaseReader` / `ZodvexDatabaseWriter` with automatic codec encode/decode.
- `.withRules()` on DB wrappers for RLS/FLS integration.
- `zodvexCodec()` / `zx.codec()` for creating branded codecs that preserve wire schema through type aliases.
- `ZodvexCodec<Wire, Runtime>` branded type for custom codec type safety.
- `decodeDoc()` / `encodeDoc()` / `encodePartialDoc()` primitives.

### Changed

- `zodTable()` deprecated in favor of `defineZodModel()`.
- Builder functions (`zQueryBuilder`, etc.) deprecated in favor of `initZodvex()`.

## [0.5.1] - 2026-02-09

### Added

- New `zodvex/core` entry point for client-safe imports
  - Contains: `zx`, `zodToConvex`, `zodToConvexFields`, codec utilities, registry, and more
  - No imports from `convex/server` or `convex-helpers/server`
  - Reduces client bundle size when used instead of root import
- New `zodvex/server` entry point for server-only utilities
  - Contains: `zodTable`, function builders, custom function utilities

### Changed

- Root `zodvex` import now re-exports from `zodvex/core` and `zodvex/server`
- No breaking changes — existing imports continue to work

## [0.1.0] - 2025-01-16

### Added

- Initial release of zodvex
- Core mapping functionality between Zod v4 and Convex validators
- Proper handling of optional vs nullable semantics
- Function wrappers for type-safe Convex functions (query, mutation, action)
- Codec system for encoding/decoding between Zod and Convex formats
- Table helper for defining Convex tables with Zod schemas
- Support for Date encoding/decoding
- Support for complex nested structures (arrays, objects, records)
- Integration with convex-helpers for ID handling

[0.7.4]: https://github.com/panzacoder/zodvex/compare/v0.7.3...v0.7.4
[0.7.1]: https://github.com/panzacoder/zodvex/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/panzacoder/zodvex/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/panzacoder/zodvex/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/panzacoder/zodvex/compare/v0.1.0...v0.5.1
[0.1.0]: https://github.com/panzacoder/zodvex/releases/tag/v0.1.0
