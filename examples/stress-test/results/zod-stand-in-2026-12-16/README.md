# Running a whole app with Zod replaced: 2026-12-16

**A large production app (hotpot) behaves the same on Convex with no Zod in its backend bundle. Its
calls take roughly half to two thirds of the time.** This is a prototype, not a zodvex feature.

## How it works

[`no-zod/lite`](../../no-zod/lite) is a small runtime with Zod's API: same constructors, parsing,
codecs, errors and introspection. Convex gets it in place of `zod`. App code, zodvex and types don't
change, and clients keep real Zod.

```text
import { z } from 'zodvex/z'
   ├─ TypeScript            → Zod's own types
   ├─ browser, Node, tests  → Zod
   └─ Convex bundler        → the stand-in   (`convex` export condition, no build step)
```

This replaces the plan to generate code for each function. Hotpot reads schemas at load to find
sensitive fields, and its handlers call `parse` and `encode`. Generated functions can't serve those
uses; a runtime with the same API can.

## Does hotpot behave the same?

We used clean copies of hotpot v4.36.1 (Zod 4.6.7, zodvex 0.8.0-beta.4). Nothing was deployed.

| Check | Result |
|---|---|
| Zod files in the Convex bundle | 95 → **0** |
| Zod files in the client bundle | 95 → 95, no stand-in files |
| Native validators of 193 functions, and the database schema | Identical |
| 1,501 schemas, 377,372 comparisons of output and errors, both directions | **0 differences** |
| 17,924 values encoded by one side and decoded by the other | **0 differences** |
| Emitted types for 195 backend files | Identical |
| Deliberate wire-type mistakes | Same six errors |
| Unmodified client with real Zod, over HTTP to a local backend: 23 accepted calls, 20 refused | Identical results, error data and stored rows |
| The same 43 calls on hosted Convex, sent through `convex run`: 24 accepted, 19 refused | Identical results, errors and stored rows in all four rounds |
| Client-to-backend scenario tests | 212 of 212 pass, as with Zod |
| 4,722 unit tests | Every test passes on both (how, below) |
| `zodvex generate` | Same output, apart from the import path |

**How the unit tests compare.** Run as they are, five tests fail some of the time on both versions, and
more often on the faster one. The cause is `convex-test`: it rounds each transaction's clock up to the
next millisecond, so two transactions in one millisecond put the second slightly in the future. With
that rounding removed and hotpot's tests unmodified, both versions gave the same 4,681 passes and 41
failures in three runs out of three. Those 41 pass on both versions once their causes are removed:

| Failures | Cause |
|---:|---|
| 38 | A test-runner limit when all files share one process. They pass when their files run alone |
| 2 | Our local substitute for a private package used the wrong claim names |
| 1 | Relies on the rounding we removed. It passes with the original `convex-test` |

Beyond hotpot:

- **#63's audit:** all seven behaviours are kept ([`audit.test.ts`](../../no-zod/lite/audit.test.ts)).
- **task-manager and quickstart:** 292 schemas, 0 differences.
- **Against Zod directly:** about 140 listed schemas and 2,000 generated ones match, including issue
  order and messages ([`parity.test.ts`](../../no-zod/lite/parity.test.ts)).

## Is it faster?

**Synthetic app on hosted Convex**, p50 `userExecutionTime` in ms, 80 calls per cell over four
alternating rounds. zodvex is the #175 build.

| | No-op | Insert, read, delete one document |
|---|---:|---:|
| Plain mutation | 1.4 to 1.6 | 1.6 to 1.8 |
| Generated code, 1 model | 1.6 | 2.0 |
| **Stand-in, 1 model** | **3.4** | **4.4** |
| **Stand-in, 32 models, function form** | **3.8** | **4.5** |
| Stand-in, 32 models, object form | 7.2 | 8.2 |
| Zod, 1 model | 9.6 | 10.3 |
| Zod, 32 models, function form | 9.7 | 10.5 |
| Zod, 32 models, object form | 23.3 | 23.9 |

**It misses the 2 ms target** that the generated prototype met. The stand-in still loads zodvex and
builds schemas on each call, which costs about 2 ms more than a plain mutation.

**Hotpot on hosted Convex**, p50 ms, two rounds each, alternating (2026-12-17, `hotpot-hosted.json`).
Query and mutation times are `userExecutionTime`. Background rows are the app's own jobs:

| | Zod | Stand-in |
|---|---|---|
| Indexed query | 52.9–54.6 | 30.6–31.7 |
| Paginated query | 51.6–52.0 | 29.4–30.3 |
| Background query | 61.8–62.6 | 34.3–35.1 |
| Background mutation | 66.9–67.0 | 40.2 |

**Hotpot on a local backend**, p50 `executionTime` in ms, three rounds:

| | Zod | Stand-in |
|---|---:|---:|
| Busy mutation | 14.0 to 14.7 | **8.1 to 9.2** |
| Indexed query | 12.5 to 13.0 | **6.4 to 7.4** |
| Paginated query | 11.9 to 12.4 | **6.1 to 7.0** |
| Mixed, 8 at once | 20.5 to 22.4 | **12.2 to 13.5** |

No calls failed. These are laptop times, so compare them only within the table.

## Limits

- **We would own a copy of Zod's behaviour.** Zod patch releases differ: 4.6.5 and 4.6.7 report
  different issues for oversized arrays. The tests pin 4.6.7, and each Zod upgrade would need them
  re-run and the stand-in updated.
- **Never mix the two on the backend.** A backend file or dependency that still imports `zod` brings
  it back into the bundle, and its schemas are a different class. A release needs a build check.
- **Left out, with an error when used:** `zod/mini`, JSON Schema output, files, promises and
  function schemas. Non-English messages and cyclic input aren't supported either.
  A search of hotpot's backend found none of these.
- The hosted hotpot run used synthetic calls on a dev deployment, at most four at once. It isn't a
  production load test.

## Reproduce

```bash
bunx vitest run no-zod/lite
bun no-zod/lite/wire.ts <app>/convex --env=<file>     # compare every schema in an app
bun no-zod/lite/adopt.ts <copy of app> [tests]        # rewrite a throwaway copy to use zodvex/z
bun no-zod/lite/install.ts <copy of app>              # or replace its installed zod
bun run import-floor/run.ts --deployment=<dedicated-dev> --zod-import=named --calls=20 --rounds=4 --only=zm_1_object,zm_1_function_tables,zm_32_object,zm_32_function_tables,stand_in_1_object,stand_in_1_function_tables,stand_in_32_object,stand_in_32_function_tables,no_zod_1
```

Add `--work=touch` for the document column. `adopt.ts` and `install.ts` edit the copy you give them.
The hotpot call scripts aren't included, because they contain its private function names.
