import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Activity0000Model, activity0000Fields } from '../models/activity_0000'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('activities_0000') }

export const getActivity = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Activity0000Model)),
})

export const listActivities = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('activities_0000').collect(),
  returns: zx.docArray(Activity0000Model),
})

export const createActivity = zm({
  args: { title: activity0000Fields.title, ownerId: activity0000Fields.ownerId, priority: activity0000Fields.priority },
  handler: async (ctx, args) =>
    ctx.db.insert('activities_0000', { ...args, status: 'draft', tags: [], labels: [], metadata: { source: 'test', version: 1, features: [] }, isPublic: false, score: null, retryCount: 0, createdAt: new Date() }),
  returns: zx.id('activities_0000'),
})

export const updateActivity = zm({
  args: { id: zx.id('activities_0000'), title: activity0000Fields.title },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteActivity = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
