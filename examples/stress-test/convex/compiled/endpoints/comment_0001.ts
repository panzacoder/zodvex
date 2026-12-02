import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Comment0001Model, comment0001Fields } from '../models/comment_0001'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('comments_0001') }

export const getComment = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Comment0001Model)),
})

export const listComments = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('comments_0001').collect(),
  returns: zx.docArray(Comment0001Model),
})

export const createComment = zm({
  args: { parentId: comment0001Fields.parentId, authorId: comment0001Fields.authorId, body: comment0001Fields.body },
  handler: async (ctx, args) =>
    ctx.db.insert('comments_0001', { ...args, createdAt: new Date() }),
  returns: zx.id('comments_0001'),
})

export const updateComment = zm({
  args: { id: zx.id('comments_0001'), body: comment0001Fields.body },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteComment = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
