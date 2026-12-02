import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { User0006Model, user0006Fields } from '../models/user_0006'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('users_0006') }

export const getUser = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(User0006Model)),
})

export const listUsers = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('users_0006').collect(),
  returns: zx.docArray(User0006Model),
})

export const createUser = zm({
  args: { name: user0006Fields.name, email: user0006Fields.email, role: user0006Fields.role },
  handler: async (ctx, args) =>
    ctx.db.insert('users_0006', { ...args, active: true, createdAt: new Date() }),
  returns: zx.id('users_0006'),
})

export const updateUser = zm({
  args: { id: zx.id('users_0006'), name: user0006Fields.name },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteUser = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
