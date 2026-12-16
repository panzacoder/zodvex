// Resolves `zodvex` through node_modules (a symlink the verify script creates),
// so the package's `exports` map applies as it does for real consumers. A
// declaration that needs a type only reachable through an unexported dist file
// fails here with TS2742 (TS 6: TS2883), which `paths`-mapped fixtures miss.
import { z } from 'zod'
import { z as zm } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex'
import { defineZodModel as defineMiniZodModel } from 'zodvex/mini'
import { defineZodTables } from 'zodvex/server'

export function lazyIndexedModel<Name extends string, Fields extends z.ZodRawShape>(
  name: Name,
  fields: () => Fields
) {
  return defineZodModel(name, () => ({ ...fields(), stamp: z.number().optional() })).index(
    'byStamp',
    ['stamp'] as any
  )
}

export function slimIndexedModel<Name extends string, Fields extends z.ZodRawShape>(
  name: Name,
  fields: Fields
) {
  return defineZodModel(name, fields, { schemaHelpers: false }).index('byCreation', [
    '_creationTime'
  ])
}

export function lazyUnionModel<Name extends string>(name: Name) {
  return defineZodModel(name, () =>
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('a'), a: z.string() }),
      z.object({ kind: z.literal('b'), b: z.number() })
    ])
  ).index('byKind', ['kind'])
}

export function lazyMiniModel<Name extends string>(name: Name) {
  return defineMiniZodModel(name, () => ({ body: zm.string() })).index('byBody', ['body'])
}

export const notes = defineZodModel('notes', () => ({ body: z.string(), at: zx.date() }))
export const tables = defineZodTables({ notes })
export const noteDoc = zx.doc(notes)
export const noteUpdate = zx.update(notes)
