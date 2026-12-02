import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

export const comment0008Fields = {
  parentId: zx.id('comments_0008'),
  authorId: zx.id('comments_0008'),
  body: z.string(),
  createdAt: zx.date(),
}

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const Comment0008Model = defineZodModel('comments_0008', comment0008Fields, opts)
  .index('by_parent', ['parentId'])
  .index('by_created', ['createdAt'])
