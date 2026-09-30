# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Matt Pocock's skills are available in `.claude/skills` (linked to `.agents/skills`). See [AGENTS.md](AGENTS.md) for shared skill guidance and the [skill catalog](.agents/skills/README.md) for the complete collection.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for `panzacoder/zodvex`, using `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Use a single-context layout: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.

## Project Overview

**zodvex lets you use Zod v4 as your schema language for Convex.** You define your tables, function arguments, and return types once as Zod schemas and use them end to end — database to frontend. On top of that foundation: declared function schemas run Zod parsing/encoding automatically, `ctx.db` is codec-aware (`Date`/typed-id/custom encode-decode at the database boundary, with `.withRules()` and `.audit()` on the same wrapped db), and an optional codegen CLI shares client-safe schemas and inferred query validators.

The codec-aware data layer is the standout *differentiator*, but the *identity* is "Zod as your source of truth across a Convex app." zodvex is not a validator-mapper (mapping is the foundation, not the product — and zodvex ships its **own** mapping layer in `internal/mapping/`; `convex-helpers` is a peer used for the custom-function convention and streams, not the mapping) and not a middleware/function-composition framework (its "middleware" is the codec-aware db, wired once via `initZodvex`).

See [`docs/positioning.md`](docs/positioning.md) for the canonical positioning statement — lead with this framing in any comparison or summary.

See [`docs/decisions/2026-09-07-boundary-contract.md`](docs/decisions/2026-09-07-boundary-contract.md) for current guarantees and limits, including modeled reads, patch semantics, and the default client warn/raw decode policy. Do not summarize these as strict validation at every boundary.

## Monorepo Structure

This is a bun workspaces monorepo:

- `packages/zodvex/` — the publishable library (source, tests, build config)
- `examples/task-manager/` — full example app using zodvex via `workspace:*`
- `examples/task-manager-mini/` — same app using `zod/mini` to verify mini compatibility
- `examples/quickstart/` — minimal getting-started example
- `examples/stress-test/` — model graph memory and codec workload benchmarks
- Root `package.json` — workspace root (private, not published)

All commands can be run from the repo root — they delegate to `packages/zodvex/`.

## Key Commands

### Development

- `bun run dev` - Run tsup in watch mode for continuous builds
- `bun run build` - Build the library with tsup
- `bun run type-check` - Type check with TypeScript (no emit)

### Testing

- `bun run test` - Run tests via vitest (NEVER use `bun test` — it invokes Bun's built-in runner which fails on vitest APIs)

### Code Quality

- `bun run lint` - Check code with Biome (linting and formatting)
- `bun run lint:fix` - Fix code issues with Biome
- `bun run format` - Format code with Biome

### Validation

- `bun run validate:local` - Lint, type-check, build, runtime and codemod correctness tests, consumer declaration checks, local examples, and generated-file freshness. Build precedes every check that consumes `dist`. CI uses this command.
- `bun run validate:network` - Deploy example apps and run their smoke tests. Requires configured example deployments. Run after local validation. Memory and workload benchmarks are separate, explicit experiments; see `examples/stress-test/README.md`.
- `bun run validate` - Alias for local validation. CI and `bin/release-beta` use the same local gate. Run `validate:network` explicitly when checking deployment behavior; unavailable example deployments do not block unrelated fixes. See the example and stress-test READMEs for deployment setup.
- `bun run verify:examples` - Local-only subset (no network). Typechecks and tests the benchmarks, then typechecks, runs vitest, and regenerates codegen in both task-manager apps.
- `bun run verify:examples:network` - Deploys schemas to real Convex and runs smoke tests. Standalone script if you want the Convex portion without the whole pipeline.

### Releasing

Merging an untagged numeric alpha/beta/rc version into `main` triggers `.github/workflows/release.yml` (validation, npm publish with the matching dist-tag). Already-tagged and stable versions skip automatic publication. `bin/release-beta` is the explicit local path: it validates, bumps, commits, and pushes main plus the tag atomically. Main then sees the tag and skips; the tag workflow publishes. The script requires a clean, synced `main`. If either ref is rejected, neither moves.

- `bin/release-beta` — prerelease only: retries the current version if unpublished, else bumps the beta number. **Errors if the current version is stable** (an auto-increment would silently produce a stable publish to `latest`).
- `bin/release-beta 0.8.0-beta.0` — explicit prerelease → npm `--tag beta`, no GitHub Release
- `bin/release-beta 0.8.0 --stable` — explicit stable → npm `latest` + a GitHub Release (body from `docs/releases/v<version>.md` when present, auto-generated notes appended)

**Tag-less environments**: merge a prerelease version bump PR to publish automatically; do not also push a release branch. For stable releases or retries, push `release/v<version>` at the intended commit — `release.yml` verifies the version against `package.json`, creates the tag via `GITHUB_TOKEN`, publishes, and deletes the branch. `workflow_dispatch` with a `tag` input is equivalent. To add a GitHub Release entry for an already-published tag, push `gh-release/v<version>` (`.github/workflows/gh-release.yml`).

**PR titles** must follow conventional commit format (`feat:`, `fix:`, `chore:`, etc.) — enforced by `.github/workflows/pr-title.yml`

## Architecture

### Core Modules

The library is organized into focused modules in `packages/zodvex/src/`:

- **zod-core.ts** - Central re-export of `zod/v4/core` types and functions. All instanceof checks and type constraints use these core types so zodvex works with both `zod` and `zod/mini`.

- **model.ts** - `defineZodModel()` — the primary API for defining Convex table schemas with codec support. Client-safe.

- **init.ts** - `initZodvex()` — one-time project setup that returns pre-configured function builders (`zq`, `zm`, `za`) with codec-wrapped `ctx.db`.

- **mapping/** - Core Zod to Convex validator conversion logic (`mapping/core.ts`) with type-specific handlers in `mapping/handlers/`.

- **codec.ts** - `convexCodec` / `zodvexCodec` for encoding/decoding between Zod-shaped data and Convex-safe JSON.

- **wrappers.ts** - Function wrappers (`zQuery`, `zMutation`, `zAction` and their internal variants) that add Zod validation to Convex functions.

- **custom.ts** - Custom function builders (`zCustomQuery`, `zCustomMutation`, `zCustomAction`). Supports convex-helpers' `onSuccess` callback convention.

- **codegen/** - `zodvex generate` CLI. Runtime discovery (`discover.ts`), schema-to-source serialization (`zodToSource.ts`), and file generation (`generate.ts`).

- **tables.ts** - `zodTable` for defining Convex tables from Zod schemas (legacy — prefer `defineZodModel`).

- **types.ts** - TypeScript type definitions and utility types.

- **utils.ts** - Shared utility functions.

### Entrypoints

- `zodvex` — everything (re-exports core + server)
- `zodvex/core` — client-safe: validators, codecs, model definitions, registry
- `zodvex/mini` — same as core but with `zx` typed for `zod/mini` compatibility
- `zodvex/server` — server-only: `initZodvex`, function builders, DB wrappers
- `zodvex/react` — React hooks (`useZodQuery`, `useZodMutation`)
- `zodvex/client` — vanilla JS client
- `zodvex/codegen` — CLI and generation utilities

### Key Design Principles

1. **Semantic Preservation**: The library carefully preserves the distinction between optional and nullable fields:
   - `.optional()` → `v.optional(T)`
   - `.nullable()` → `v.union(T, v.null())`
   - Both → `v.optional(v.union(T, v.null()))`

2. **Self-owned mapping**: zodvex ships its own Zod → Convex mapping (`internal/mapping/`), built directly on `zod/v4/core` and `convex/values` — codec awareness and the optional/null semantics above require it. `convex-helpers` is used only for the custom-function convention (`customCtx`/`Customization`/`onSuccess`) and stream interop, plus `Table` in the deprecated legacy layer.

3. **Type Safety**: Provides full TypeScript type inference from Zod schemas through to Convex validators and function arguments.

4. **zod/mini Compatibility**: All type constraints and instanceof checks use `$ZodType` and subclasses from `zod/v4/core`, following [Zod's library author guidance](https://zod.dev/library-authors). This ensures zodvex works with both full `zod` and `zod/mini`. Schema construction still uses `z.*()` from full zod internally.

5. **Cross-Bundle State**: tsup emits one bundle per entrypoint, so each gets its own copy of every module. State another bundle must see goes on the object under a `Symbol.for` key, or on `globalThis` under one, never in a module-level `WeakMap`/`Map`. Module-level memo caches are fine, since a miss only recomputes.

## Testing Approach

Tests are located in `packages/zodvex/__tests__/` and use vitest. Run a specific test file:

```bash
bun run test -- packages/zodvex/__tests__/mapping.test.ts
bun run test -- packages/zodvex/__tests__/codec.test.ts
```

## Dependencies

This is a library package with peer dependencies on:

- `zod` (v4.x)
- `convex` (>= 1.27)
- `convex-helpers` (>= 0.1.101-alpha.1)

The library is built with tsup and can run on:

- Node.js 20+
- Bun 1.0+

## Convex Reference

See `docs/convex_rules.txt` for official Convex agent guidance (query patterns, schema design, function registration, etc.). This is the canonical reference for how Convex APIs should be used — always consult it before writing or reviewing Convex code.

## Tooling

- **Runtime/Package Manager**: Bun (replaces pnpm)
- **Linting/Formatting**: Biome (replaces ESLint + Prettier)
- **Building**: tsup (powered by esbuild)
- **Testing**: vitest
- **TypeScript**: v5.x with strict mode
