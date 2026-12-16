# Lazy models

Convex evaluates a function's module graph on every execution. By default each
model file builds its Zod schemas when it is imported, and `functions.ts`
imports `schema.ts`, which imports every model and maps it to Convex
validators. So every call pays for every table, even one that touches no table.

Two opt-in pieces let a call pay only for the tables it reads or writes.

## Give `initZodvex` a table map, not the schema

`defineZodTables` returns the table map that `initZodvex`,
`createZodDbReader`/`createZodDbWriter` and `zodvexStream` need, without
calling Convex's `defineSchema`. Keep `schema.ts` for deploys.

```ts
// convex/tables.ts
import { defineZodTables } from 'zodvex/server'
import { TaskModel } from './models/task'
import { UserModel } from './models/user'

export const tables = defineZodTables({ users: UserModel, tasks: TaskModel })
```

```ts
// convex/functions.ts
import { tables } from './tables'

export const { zq, zm, za } = initZodvex(tables, server, {
  registry: () => zodvexRegistry
})
```

```ts
// convex/schema.ts — unchanged, used by `convex deploy`
export default defineZodSchema({ users: UserModel, tasks: TaskModel })
```

Pass the same object to `zodvexStream(ctx.db, tables)`: it carries each table's
queryable index metadata, read from the model declarations without building any
schema.

Every table name is listed up front, so the db wrapper can resolve a bare id to
its table. A table's `{ doc, insert }` schemas are built the first time the
wrapper reads that table, then reused.

On its own this saves only the validator mapping: the model files still build
their schemas on import. Pair it with function-form models.

## Define a model's fields with a function

```ts
export const UserModel = defineZodModel('users', () => ({
  name: z.string(),
  joined: zx.date(),
  teamId: zx.id('teams')
})).index('byTeam', ['teamId'])
```

The function runs once, on the first read of the model's `fields`, `schema`,
`validator`, table map entry, or a `zx.*` helper. `.index()`, `.searchIndex()`
and `.vectorIndex()` do not run it, and every step of the chain shares its
result. Types are inferred from the returned shape or schema, exactly as for the
eager form. A function may also return a union or discriminated union.

Function-form models are slim: there is no `Model.schema.doc` bundle. Use
`zx.doc(Model)`, `zx.base(Model)`, `zx.update(Model)` and `zx.docArray(Model)`.

Schemas shared between model files must be deferred too. A top-level
`const address = z.object(...)` in `models/common.ts` is still built when any
model file imports it. Build it inside the model function, or behind a
memoized function of your own.

## What still builds every model

- `defineZodSchema` maps every model, so `convex deploy` still evaluates and
  checks every model.
- Enumerating the table map (`Object.values`, a spread) builds every table.
  Code that genuinely needs every table, such as retention or scrubbing jobs,
  can do this; per-request code should read tables by name.

## Catching model errors in CI

With lazy models, a model whose function throws fails on the first call that
touches it rather than when the module loads. `convex deploy` still catches it,
because `defineZodSchema` builds every model. To catch it earlier, add a test
that imports `schema.ts` and enumerates the generated registry:

```ts
import schema from '../convex/schema'
import { zodvexRegistry } from '../convex/_zodvex/api'

it('builds every model and registry entry', () => {
  for (const tables of Object.values(schema.__zodTableMap)) {
    expect(tables.doc).toBeDefined()
  }
  for (const entry of Object.values(zodvexRegistry)) {
    expect(entry).toHaveProperty('args')
  }
})
```
