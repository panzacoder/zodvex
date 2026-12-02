import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Project0004Model, project0004Fields } from '../models/project_0004'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('projects_0004') }

export const getProject = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Project0004Model)),
})

export const listProjects = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('projects_0004').collect(),
  returns: zx.docArray(Project0004Model),
})

export const createProject = zm({
  args: { name: project0004Fields.name, ownerId: project0004Fields.ownerId },
  handler: async (ctx, args) =>
    ctx.db.insert('projects_0004', { ...args, active: true, createdAt: new Date() }),
  returns: zx.id('projects_0004'),
})

export const updateProject = zm({
  args: { id: zx.id('projects_0004'), name: project0004Fields.name },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteProject = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
