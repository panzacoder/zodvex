import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

export const project0004Fields = {
  name: z.string(),
  description: z.optional(z.string()),
  ownerId: zx.id('projects_0004'),
  active: z.boolean(),
  createdAt: zx.date(),
}

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const Project0004Model = defineZodModel('projects_0004', project0004Fields, opts)
  .index('by_owner', ['ownerId'])
  .index('by_created', ['createdAt'])
