import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

const addressSchema = z.object({
  street: z.string(),
  city: z.string(),
  state: z.string(),
  zip: z.string(),
  country: z.optional(z.string()),
})

const contactVariantA = z.object({
  kind: z.literal('email'),
  email: z.string(),
  verified: z.boolean(),
})

const contactVariantB = z.object({
  kind: z.literal('phone'),
  phone: z.string(),
  extension: z.optional(z.string()),
})

const contactVariantC = z.object({
  kind: z.literal('address'),
  address: addressSchema,
  isPrimary: z.boolean(),
})

export const activity0007Fields = {
  title: z.string(),
  description: z.optional(z.string()),
  status: z.enum(['draft', 'review', 'active', 'suspended', 'archived']),
  priority: z.number(),
  ownerId: zx.id('activities_0007'),
  assigneeId: z.optional(zx.id('activities_0007')),
  contact: z.discriminatedUnion('kind', [contactVariantA, contactVariantB, contactVariantC]),
  tags: z.array(z.string()),
  labels: z.array(z.object({ name: z.string(), color: z.string() })),
  metadata: z.object({
    source: z.string(),
    version: z.number(),
    features: z.array(z.string()),
  }),
  isPublic: z.boolean(),
  score: z.nullable(z.number()),
  rating: z.optional(z.number()),
  retryCount: z.number(),
  lastActivityAt: z.optional(zx.date()),
  createdAt: zx.date(),
  updatedAt: z.optional(zx.date()),
}

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const Activity0007Model = defineZodModel('activities_0007', activity0007Fields, opts)
  .index('by_owner', ['ownerId'])
  .index('by_status', ['status'])
  .index('by_created', ['createdAt'])
  .index('by_priority', ['priority'])
