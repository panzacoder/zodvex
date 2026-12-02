import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Task0005Model, task0005Fields } from '../models/task_0005'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('tasks_0005') }

export const getTask = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Task0005Model)),
})

export const listTasks = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('tasks_0005').collect(),
  returns: zx.docArray(Task0005Model),
})

export const createTask = zm({
  args: { title: task0005Fields.title, priority: task0005Fields.priority },
  handler: async (ctx, args) =>
    ctx.db.insert('tasks_0005', { ...args, done: false, createdAt: new Date() }),
  returns: zx.id('tasks_0005'),
})

export const updateTask = zm({
  args: { id: zx.id('tasks_0005'), title: task0005Fields.title },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteTask = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
