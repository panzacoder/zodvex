import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

export const user0006Fields = {
  name: z.string(),
  email: z.string(),
  avatarUrl: z.optional(z.string()),
  role: z.enum(['admin', 'member', 'viewer']),
  settings: z.optional(z.object({
      theme: z.enum(['light', 'dark']),
      notifications: z.boolean(),
    })),
  lastLoginAt: z.optional(zx.date()),
  active: z.boolean(),
  createdAt: zx.date(),
}

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const User0006Model = defineZodModel('users_0006', user0006Fields, opts)
  .index('by_email', ['email'])
  .index('by_role', ['role'])
  .index('by_created', ['createdAt'])
