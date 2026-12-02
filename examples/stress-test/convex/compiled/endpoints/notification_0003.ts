import { z } from 'zod/mini'
import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Notification0003Model } from '../models/notification_0003'

const byIdArgs = { id: zx.id('notifications_0003') }

export const getNotification = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Notification0003Model)),
})

export const listNotifications = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('notifications_0003').collect(),
  returns: zx.docArray(Notification0003Model),
})

export const createNotification = zm({
  args: {
    kind: z.literal('in_app'),
    recipientId: zx.id('notifications_0003'),
    message: z.string(),
    read: z.boolean(),
  },
  handler: async (ctx, args) =>
    ctx.db.insert('notifications_0003', { ...args, createdAt: new Date() }),
  returns: zx.id('notifications_0003'),
})

export const updateNotification = zm({
  args: { id: zx.id('notifications_0003'), message: z.string() },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteNotification = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
