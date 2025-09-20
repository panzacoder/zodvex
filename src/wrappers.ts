import { z } from 'zod'
import { ConvexError } from 'convex/values'
import { toConvexJS, fromConvexJS } from './codec'
import { zodToConvex, zodToConvexFields } from './mapping'
// Removed unused types from import
import { formatZodIssues } from './utils'
import type { RegisteredQuery, RegisteredMutation, RegisteredAction } from 'convex/server'

export function zQuery<
  Builder extends (fn: any) => RegisteredQuery<any, any, any>,
  A extends z.ZodTypeAny | Record<string, z.ZodTypeAny>,
  R extends z.ZodTypeAny | undefined = undefined
>(
  query: Builder,
  input: A,
  handler: (
    ctx: any,
    args: any
  ) => any,
  options?: { returns?: R }
): any {
  let zodSchema: z.ZodTypeAny
  let args: Record<string, any>
  if (input instanceof z.ZodObject) {
    zodSchema = input
    args = zodToConvexFields(input)
  } else if (input instanceof z.ZodType) {
    zodSchema = z.object({ value: input as z.ZodTypeAny })
    args = { value: zodToConvex(input as z.ZodTypeAny) }
  } else {
    zodSchema = z.object(input as Record<string, z.ZodTypeAny>)
    args = zodToConvexFields(input as Record<string, z.ZodTypeAny>)
  }
  const returns = options?.returns ? zodToConvex(options.returns) : undefined

  return query({
    args,
    returns,
    handler: async (ctx: any, argsObject: unknown) => {
      const decoded = fromConvexJS(argsObject, zodSchema)
      let parsed: any
      try {
        parsed = zodSchema.parse(decoded) as any
      } catch (e) {
        if (e instanceof z.ZodError) {
          throw new ConvexError(formatZodIssues(e, 'args'))
        }
        throw e
      }
      const raw = await handler(ctx, parsed)
      if (options?.returns) {
        try {
          const validated = (options.returns as z.ZodTypeAny).parse(raw)
          return toConvexJS(options.returns as z.ZodTypeAny, validated)
        } catch (e) {
          if (e instanceof z.ZodError) {
            throw new ConvexError(formatZodIssues(e, 'returns'))
          }
          throw e
        }
      }
      // Fallback: ensure Convex-safe return values (e.g., Date → timestamp)
      return toConvexJS(raw) as any
    }
  }) as any
}

export function zInternalQuery<
  Builder extends (fn: any) => RegisteredQuery<any, any, any>,
  A extends z.ZodTypeAny | Record<string, z.ZodTypeAny>,
  R extends z.ZodTypeAny | undefined = undefined
>(
  internalQuery: Builder,
  input: A,
  handler: (
    ctx: any,
    args: any
  ) => any,
  options?: { returns?: R }
): any {
  return zQuery(internalQuery, input, handler, options)
}

export function zMutation<
  Builder extends (fn: any) => RegisteredMutation<any, any, any>,
  A extends z.ZodTypeAny | Record<string, z.ZodTypeAny>,
  R extends z.ZodTypeAny | undefined = undefined
>(
  mutation: Builder,
  input: A,
  handler: (
    ctx: any,
    args: any
  ) => any,
  options?: { returns?: R }
): any {
  let zodSchema: z.ZodTypeAny
  let args: Record<string, any>
  if (input instanceof z.ZodObject) {
    zodSchema = input
    args = zodToConvexFields(input)
  } else if (input instanceof z.ZodType) {
    zodSchema = z.object({ value: input as z.ZodTypeAny })
    args = { value: zodToConvex(input as z.ZodTypeAny) }
  } else {
    zodSchema = z.object(input as Record<string, z.ZodTypeAny>)
    args = zodToConvexFields(input as Record<string, z.ZodTypeAny>)
  }
  const returns = options?.returns ? zodToConvex(options.returns) : undefined

  return mutation({
    args,
    returns,
    handler: async (ctx: any, argsObject: unknown) => {
      const decoded = fromConvexJS(argsObject, zodSchema)
      let parsed: any
      try {
        parsed = zodSchema.parse(decoded) as any
      } catch (e) {
        if (e instanceof z.ZodError) {
          throw new ConvexError(formatZodIssues(e, 'args'))
        }
        throw e
      }
      const raw = await handler(ctx, parsed)
      if (options?.returns) {
        try {
          const validated = (options.returns as z.ZodTypeAny).parse(raw)
          return toConvexJS(options.returns as z.ZodTypeAny, validated)
        } catch (e) {
          if (e instanceof z.ZodError) {
            throw new ConvexError(formatZodIssues(e, 'returns'))
          }
          throw e
        }
      }
      // Fallback: ensure Convex-safe return values (e.g., Date → timestamp)
      return toConvexJS(raw) as any
    }
  }) as any
}

export function zInternalMutation<
  Builder extends (fn: any) => RegisteredMutation<any, any, any>,
  A extends z.ZodTypeAny | Record<string, z.ZodTypeAny>,
  R extends z.ZodTypeAny | undefined = undefined
>(
  internalMutation: Builder,
  input: A,
  handler: (
    ctx: any,
    args: any
  ) => any,
  options?: { returns?: R }
): any {
  return zMutation(internalMutation, input, handler, options)
}

export function zAction<
  Builder extends (fn: any) => RegisteredAction<any, any, any>,
  A extends z.ZodTypeAny | Record<string, z.ZodTypeAny>,
  R extends z.ZodTypeAny | undefined = undefined
>(
  action: Builder,
  input: A,
  handler: (
    ctx: any,
    args: any
  ) => any,
  options?: { returns?: R }
): any {
  let zodSchema: z.ZodTypeAny
  let args: Record<string, any>
  if (input instanceof z.ZodObject) {
    zodSchema = input
    args = zodToConvexFields(input)
  } else if (input instanceof z.ZodType) {
    zodSchema = z.object({ value: input as z.ZodTypeAny })
    args = { value: zodToConvex(input as z.ZodTypeAny) }
  } else {
    zodSchema = z.object(input as Record<string, z.ZodTypeAny>)
    args = zodToConvexFields(input as Record<string, z.ZodTypeAny>)
  }
  const returns = options?.returns ? zodToConvex(options.returns) : undefined

  return action({
    args,
    returns,
    handler: async (ctx: any, argsObject: unknown) => {
      const decoded = fromConvexJS(argsObject, zodSchema)
      let parsed: any
      try {
        parsed = zodSchema.parse(decoded) as any
      } catch (e) {
        if (e instanceof z.ZodError) {
          throw new ConvexError(formatZodIssues(e, 'args'))
        }
        throw e
      }
      const raw = await handler(ctx, parsed)
      if (options?.returns) {
        try {
          const validated = (options.returns as z.ZodTypeAny).parse(raw)
          return toConvexJS(options.returns as z.ZodTypeAny, validated)
        } catch (e) {
          if (e instanceof z.ZodError) {
            throw new ConvexError(formatZodIssues(e, 'returns'))
          }
          throw e
        }
      }
      // Fallback: ensure Convex-safe return values (e.g., Date → timestamp)
      return toConvexJS(raw) as any
    }
  }) as any
}

export function zInternalAction<
  Builder extends (fn: any) => RegisteredAction<any, any, any>,
  A extends z.ZodTypeAny | Record<string, z.ZodTypeAny>,
  R extends z.ZodTypeAny | undefined = undefined
>(
  internalAction: Builder,
  input: A,
  handler: (
    ctx: any,
    args: any
  ) => any,
  options?: { returns?: R }
): any {
  return zAction(internalAction, input, handler, options)
}
