/** The app as a person writes it: plain zodvex. Both the live and the compiled variants start here. */
const fields = `
  name: z.string(), count: z.number(), active: z.boolean(), createdAt: zx.date(),
  updatedAt: z.optional(zx.date()), status: z.enum(['a', 'b', 'c']), tags: z.array(z.string()),
  note: z.nullable(z.string()), checkpoint: z.object({ at: zx.date(), label: z.string() }), ref: zx.id('t0'),
`
export type Form = 'object' | 'function'
/** `named` (`import { z }`) is how most apps, hotpot included, import Zod. */
export type ZodImport = 'named' | 'namespace'
const zodImport = (style: ZodImport) => style === 'named' ? `import { z } from 'zod'` : `import * as z from 'zod'`

export function appSource(models: number, form: Form, style: ZodImport): Record<string, string> {
  const define = form === 'function' ? 'defineZodTables' : 'defineZodSchema'
  return {
    'models.ts': `${zodImport(style)}
import { defineZodModel, zx } from 'zodvex/core'
${Array.from({ length: models }, (_, i) => `export const m${i} = defineZodModel('t${i}', ${form === 'function' ? `() => ({${fields}})` : `{${fields}}`})`).join('\n')}
`,
    'functions.ts': `import * as server from 'convex/server'
import { ${define}, initZodvex } from 'zodvex/server'
import * as m from './models'
const builders = { query: server.queryGeneric, mutation: server.mutationGeneric, action: server.actionGeneric, internalQuery: server.internalQueryGeneric, internalMutation: server.internalMutationGeneric, internalAction: server.internalActionGeneric }
export const { zm } = initZodvex(${define}({ ${Array.from({ length: models }, (_, i) => `t${i}: m.m${i}`).join(', ')} }) as never, builders as never) as any
`,
    // With no doc this is a no-op; with one it inserts, reads back and deletes it.
    'probe.ts': `${zodImport(style)}
import { zx } from 'zodvex/core'
import { zm } from './functions'
import { m0 } from './models'
export const run = zm({
  args: { marker: z.string(), doc: z.optional(zx.base(m0)) },
  returns: z.nullable(zx.doc(m0)),
  handler: async (ctx: any, { marker, doc }: { marker: string; doc?: any }) => {
    console.log(marker)
    if (!doc) return null
    const id = await ctx.db.insert('t0', doc)
    const row = await ctx.db.get(id)
    if (!(row.createdAt instanceof Date)) throw new Error('not decoded')
    await ctx.db.delete(id)
    return row
  },
})
`,
  }
}
