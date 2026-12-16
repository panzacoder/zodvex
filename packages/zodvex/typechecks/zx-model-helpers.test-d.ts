import type { GenericId } from 'convex/values'
import { z } from 'zod'
import { z as zm } from 'zod/mini'
import { defineZodModel, zx } from '../src'
import { defineZodModel as defineMiniModel, zx as zxm } from '../src/public/mini'
import type { Equal, Expect } from './test-helpers'

const shape = { name: z.string(), joined: zx.date() }

// Full models: zx.* returns the bundle's own schema types
{
  const m = defineZodModel('users', shape)
  type _Doc = Expect<Equal<ReturnType<typeof zx.doc<typeof m>>, typeof m.schema.doc>>
  type _Base = Expect<Equal<ReturnType<typeof zx.base<typeof m>>, typeof m.schema.base>>
  type _Update = Expect<Equal<ReturnType<typeof zx.update<typeof m>>, typeof m.schema.update>>
  type _Array = Expect<Equal<ReturnType<typeof zx.docArray<typeof m>>, typeof m.schema.docArray>>
}

// Function-form and slim object models get the same types as the full model
for (const m of [
  defineZodModel('users', () => shape),
  defineZodModel('users', shape, { schemaHelpers: false })
]) {
  type Doc = z.output<ReturnType<typeof zx.doc<typeof m>>>
  type _Id = Expect<Equal<Doc['_id'], GenericId<'users'>>>
  type _Joined = Expect<Equal<Doc['joined'], Date>>
  type _Creation = Expect<Equal<Doc['_creationTime'], number>>
  type _Base = Expect<Equal<z.output<ReturnType<typeof zx.base<typeof m>>>['name'], string>>
  type Update = z.output<ReturnType<typeof zx.update<typeof m>>>
  type _UpdateName = Expect<Equal<Update['name'], string | undefined>>
  type _UpdateId = Expect<Equal<Update['_id'], GenericId<'users'>>>
  type _Array = Expect<
    Equal<z.output<ReturnType<typeof zx.docArray<typeof m>>>[number]['joined'], Date>
  >

  // Full-zod chaining used at call sites
  zx.doc(m).nullable()
  zx.update(m).pick({ _id: true, name: true })
  zx.base(m).omit({ joined: true })
  // @ts-expect-error — 'bogus' is not a field
  zx.base(m).pick({ bogus: true })
}

// Function-form union model
{
  const visits = defineZodModel('visits', () =>
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('phone'), minutes: z.number() }),
      z.object({ kind: z.literal('office'), room: z.string() })
    ])
  )
  type Doc = z.output<ReturnType<typeof zx.doc<typeof visits>>>
  type _Kind = Expect<Equal<Doc['kind'], 'phone' | 'office'>>
  type _Id = Expect<Equal<Doc['_id'], GenericId<'visits'>>>
}

// zod/mini
{
  const notes = defineMiniModel('notes', () => ({ body: zm.string(), at: zxm.date() }))
  type Doc = zm.output<ReturnType<typeof zxm.doc<typeof notes>>>
  type _Body = Expect<Equal<Doc['body'], string>>
  type _At = Expect<Equal<Doc['at'], Date>>
  type _Id = Expect<Equal<Doc['_id'], GenericId<'notes'>>>
  zm.nullable(zxm.doc(notes))
  zm.partial(zxm.base(notes))
}
