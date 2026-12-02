import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

export const task0005Fields = {
  title: z.string(),
  done: z.boolean(),
  priority: z.number(),
  createdAt: zx.date(),
}

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const Task0005Model = defineZodModel('tasks_0005', task0005Fields, opts)
  .index('by_created', ['createdAt'])
