import { z } from 'zod/mini'
import { defineZodModel, zx } from 'zodvex/mini'

const EmailNotification = z.object({
  kind: z.literal('email'),
  recipientId: zx.id('notifications_0003'),
  subject: z.string(),
  body: z.string(),
  sentAt: zx.date(),
  createdAt: zx.date(),
})

const PushNotification = z.object({
  kind: z.literal('push'),
  recipientId: zx.id('notifications_0003'),
  title: z.string(),
  badge: z.optional(z.number()),
  sentAt: zx.date(),
  createdAt: zx.date(),
})

const InAppNotification = z.object({
  kind: z.literal('in_app'),
  recipientId: zx.id('notifications_0003'),
  message: z.string(),
  linkTo: z.optional(z.string()),
  read: z.boolean(),
  createdAt: zx.date(),
})

export const notificationSchema = z.discriminatedUnion('kind', [
  EmailNotification,
  PushNotification,
  InAppNotification,
])

const opts = process.env.ZODVEX_SLIM === '1' ? { schemaHelpers: false } : undefined

export const Notification0003Model = defineZodModel('notifications_0003', notificationSchema, opts)
  .index('by_recipient', ['recipientId'])
  .index('by_kind', ['kind'])
  .index('by_created', ['createdAt'])
