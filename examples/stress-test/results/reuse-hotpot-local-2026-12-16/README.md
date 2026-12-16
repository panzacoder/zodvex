# Context reuse on a real app, local backend: 2026-12-16

How often do calls miss the warm context when `experimental_reuseContext` is on? We ran the full
hotpot app (zodvex 0.8.0-beta.4, Zod 4.6.7) on an anonymous **local** Convex backend
(`precompiled-2026-11-30-e48d3c8`, 18-core Mac). No cloud deployment was touched.

A counter in shared code logged how many calls each context had served, so misses are counted, not
inferred. Traffic was 60% one busy mutation and 40% two indexed queries, spread over three modules.
Query-cache hits are excluded. Each setup ran twice, in reversed order. All calls succeeded except
the errors we forced.

## Results

p50 server ms, round 1 / round 2. "Three" turns reuse on for the three modules we called; "28" turns
it on for nearly every function module.

| Traffic | Reuse off | Three | Three: missed | 28 | 28: missed |
|---|---:|---:|---:|---:|---:|
| One at a time | 14.2 / 14.0 | 1.5 / 1.7 | 0% / 0% | 1.5 / 1.6 | 0% / 0% |
| 2 at once | 15.1 / 15.0 | 1.7 / 1.7 | 0.8% / 0% | 1.8 / 1.7 | 0.8% / 0% |
| 8 at once | 20.5 / 21.3 | 3.0 / 3.0 | 1.4% / 0.3% | 3.1 / 3.1 | 1.5% / 0.1% |
| 32 at once | 61.4 / 66.9 | 11.9 / 12.2 | 1.1% / 0.4% | 12.8 / 12.8 | 1.3% / 0.3% |
| 8 at once, 1% throwing | 20.3 / 21.2 | 2.8 / 3.2 | 0.6% / 0.6% | 3.2 / 2.9 | 0% / 0% |
| 8 at once, 10% throwing | 20.6 / 20.6 | 3.3 / 3.7 | 6.4% / 8.6% | 3.4 / 3.5 | 7.6% / 6.5% |
| Steady 30 per second | 16.4 / 15.9 | 2.3 / 2.6 | 0% / 0% | 2.8 / 3.2 | 0% / 0% |

- **Warm contexts survive concurrency.** New misses appear when concurrency first rises, because each
  extra isolate loads once.
- **Errors are the main cause of misses.** The miss rate follows the error rate.
- **A miss costs more than a normal call**: 26 to 34 ms against about 20 ms at eight at once.
- After 60 seconds without our traffic, none of 9 calls missed (round 1). The app's own background
  jobs kept running during the gap.

## Safety checks

- Pushing a changed dependency, and changing an environment variable, both replaced the warm context.
- 64 identities made concurrent calls. All 640 returned rows belonged to the caller, and all 640
  reads of another caller's room were refused.
- The app's own module-level state was read for the three modules and held nothing per caller. One
  other module caches a promise across calls, so it stayed off. Dependencies were not read.

## Limits

- **Hosted Convex schedules isolates differently**, so its miss rate could differ in either direction.
- Only three modules received our traffic, even with reuse on for 28. Many busy modules competing for
  isolates is untested.
- Absolute times come from a laptop. Compare them within the table only.
- One optional private dependency was stubbed. No traffic reached it.
