import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Document0002Model, document0002Fields } from '../models/document_0002'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('documents_0002') }

export const getDocument = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Document0002Model)),
})

export const listDocuments = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('documents_0002').collect(),
  returns: zx.docArray(Document0002Model),
})

export const createDocument = zm({
  args: { title: document0002Fields.title, content: document0002Fields.content, authorId: document0002Fields.authorId },
  handler: async (ctx, args) =>
    ctx.db.insert('documents_0002', { ...args, status: 'draft', tags: [], metadata: { wordCount: 0, version: 1 }, isPublic: false, score: null, createdAt: new Date() }),
  returns: zx.id('documents_0002'),
})

export const updateDocument = zm({
  args: { id: zx.id('documents_0002'), title: document0002Fields.title },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteDocument = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
