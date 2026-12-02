import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Comment0008Model, comment0008Fields } from '../models/comment_0008'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('comments_0008') }

export const getComment = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Comment0008Model)),
})

export const listComments = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('comments_0008').collect(),
  returns: zx.docArray(Comment0008Model),
})

export const createComment = zm({
  args: { parentId: comment0008Fields.parentId, authorId: comment0008Fields.authorId, body: comment0008Fields.body },
  handler: async (ctx, args) =>
    ctx.db.insert('comments_0008', { ...args, createdAt: new Date() }),
  returns: zx.id('comments_0008'),
})

export const updateComment = zm({
  args: { id: zx.id('comments_0008'), body: comment0008Fields.body },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteComment = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
