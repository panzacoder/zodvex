import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Activity0007Model, activity0007Fields } from '../models/activity_0007'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('activities_0007') }

export const getActivity = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Activity0007Model)),
})

export const listActivities = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('activities_0007').collect(),
  returns: zx.docArray(Activity0007Model),
})

export const createActivity = zm({
  args: { title: activity0007Fields.title, ownerId: activity0007Fields.ownerId, priority: activity0007Fields.priority },
  handler: async (ctx, args) =>
    ctx.db.insert('activities_0007', { ...args, status: 'draft', tags: [], labels: [], metadata: { source: 'test', version: 1, features: [] }, isPublic: false, score: null, retryCount: 0, createdAt: new Date() }),
  returns: zx.id('activities_0007'),
})

export const updateActivity = zm({
  args: { id: zx.id('activities_0007'), title: activity0007Fields.title },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteActivity = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
