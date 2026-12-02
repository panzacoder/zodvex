import { zx } from 'zodvex/mini'
import { zq, zm } from '../functions'
import { Document0009Model, document0009Fields } from '../models/document_0009'
import { z } from "zod/mini";

const byIdArgs = { id: zx.id('documents_0009') }

export const getDocument = zq({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.get(id),
  returns: z.nullable(zx.doc(Document0009Model)),
})

export const listDocuments = zq({
  args: {},
  handler: async (ctx) => ctx.db.query('documents_0009').collect(),
  returns: zx.docArray(Document0009Model),
})

export const createDocument = zm({
  args: { title: document0009Fields.title, content: document0009Fields.content, authorId: document0009Fields.authorId },
  handler: async (ctx, args) =>
    ctx.db.insert('documents_0009', { ...args, status: 'draft', tags: [], metadata: { wordCount: 0, version: 1 }, isPublic: false, score: null, createdAt: new Date() }),
  returns: zx.id('documents_0009'),
})

export const updateDocument = zm({
  args: { id: zx.id('documents_0009'), title: document0009Fields.title },
  handler: async (ctx, { id, ...fields }) => ctx.db.patch(id, fields),
})

export const deleteDocument = zm({
  args: byIdArgs,
  handler: async (ctx, { id }) => ctx.db.delete(id),
})
