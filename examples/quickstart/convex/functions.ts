import { initZodvex } from 'zodvex/server'
import {
  query, mutation, action,
  internalQuery, internalMutation, internalAction,
} from './_generated/server'
import schema from './schema'

export const { zq, zm } = initZodvex(schema, {
  query, mutation, action,
  internalQuery, internalMutation, internalAction,
}, {
  // This example has no actions or scheduled functions, so cross-function
  // codec auto-encoding isn't needed. For that, run `zodvex generate` and
  // pass `registry: () => zodvexRegistry` — see docs/guide/codegen.md.
  registry: false,
})
