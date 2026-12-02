import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

export const comment0001Fields = {
  parentId: zx.id('comments_0001'),
  authorId: zx.id('comments_0001'),
  body: z.string(),
  createdAt: zx.date(),
}

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const Comment0001Model = defineZodModel('comments_0001', comment0001Fields, opts)
  .index('by_parent', ['parentId'])
  .index('by_created', ['createdAt'])
