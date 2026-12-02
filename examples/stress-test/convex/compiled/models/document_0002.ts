import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

export const document0002Fields = {
  title: z.string(),
  content: z.string(),
  status: z.enum(['draft', 'review', 'published', 'archived']),
  authorId: zx.id('documents_0002'),
  tags: z.array(z.string()),
  metadata: z.object({
    wordCount: z.number(),
    version: z.number(),
    source: z.optional(z.string()),
  }),
  isPublic: z.boolean(),
  score: z.nullable(z.number()),
  updatedAt: z.optional(zx.date()),
  createdAt: zx.date(),
}

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const Document0002Model = defineZodModel('documents_0002', document0002Fields, opts)
  .index('by_author', ['authorId'])
  .index('by_status', ['status'])
  .index('by_created', ['createdAt'])
