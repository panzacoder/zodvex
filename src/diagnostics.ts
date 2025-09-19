import { z } from 'zod'
import { getObjectShape } from './mapping'

export type DiagnosticKind =
  | 'effects'
  | 'transform'
  | 'refine'
  | 'pipeline'
  | 'tuple'
  | 'intersection'
  | 'lazy'
  | 'function'
  | 'promise'
  | 'set'
  | 'map'
  | 'symbol'
  | 'unsupported'

export interface SchemaIssue {
  path: string
  kind: DiagnosticKind
  message: string
}

export interface DiagnoseOptions {
  throwOnUnsupported?: boolean
}

function typeName(t: any): string {
  return (t && t._def && t._def.typeName) || (t && t.type) || (t && t.constructor && t.constructor.name) || 'Unknown'
}

function push(issues: SchemaIssue[], path: string, kind: DiagnosticKind, message: string) {
  issues.push({ path, kind, message })
}

function diag(node: z.ZodTypeAny, path: string, issues: SchemaIssue[]) {
  if (!node) return

  // Handle pipelines used internally by zod v4
  if ((node as any)?.type === 'pipe' && 'out' in (node as any)) {
    push(issues, path, 'pipeline', 'Zod pipeline detected; mapping uses output side and may be lossy for validators')
    diag(((node as any).out as z.ZodTypeAny), path, issues)
    return
  }

  const def = (node as any)?._def || {}
  // Duck-typing fast paths
  if (def.items && Array.isArray(def.items)) {
    // Tuple
    push(issues, path, 'tuple', 'Zod tuple detected; convex has no fixed-length tuple validator; mapping becomes array<union>')
    const items: z.ZodTypeAny[] = (def.items as any[]) ?? []
    items.forEach((it, i) => diag(it as z.ZodTypeAny, `${path}[${i}]`, issues))
    return
  }
  if (def.left && def.right) {
    // Intersection
    push(issues, path, 'intersection', 'Zod intersection detected; object intersections merge fields with unions; may be lossy')
    diag(def.left as z.ZodTypeAny, path, issues)
    diag(def.right as z.ZodTypeAny, path, issues)
    return
  }
  if (def.effect) {
    const effType = def.effect?.type
    if (effType === 'transform') push(issues, path, 'transform', 'Zod transform detected; mapping will ignore transform and may be lossy')
    else if (effType === 'refinement' || effType === 'superRefine') push(issues, path, 'refine', 'Zod refinement detected; validator mapping ignores refinements')
    else push(issues, path, 'effects', 'Zod effects detected; mapping may be lossy')
    const inner = def.schema
    if (inner) diag(inner as z.ZodTypeAny, path, issues)
    return
  }
  if (def.getter) {
    push(issues, path, 'lazy', 'Zod lazy detected; not supported for mapping to Convex validators')
    return
  }
  if (def.args && def.returns) {
    push(issues, path, 'function', 'Zod function detected; not supported')
    return
  }

  const tn = typeName(node)

  switch (tn) {
    case 'ZodDefault':
    case 'ZodOptional':
    case 'ZodNullable': {
      const inner = (node as any)._def?.innerType || (node as any).unwrap?.()
      if (inner) diag(inner as z.ZodTypeAny, path, issues)
      return
    }
    case 'ZodEffects': {
      push(issues, path, 'effects', 'Zod effects detected; mapping may be lossy')
      const inner = (node as any)._def?.schema
      if (inner) diag(inner as z.ZodTypeAny, path, issues)
      return
    }
    case 'ZodPipeline': {
      push(issues, path, 'pipeline', 'Zod pipeline detected; mapping uses output side and may be lossy for validators')
      const out = (node as any)._def?.out
      if (out) diag(out as z.ZodTypeAny, path, issues)
      return
    }
    case 'ZodTuple':
      // handled above via duck-typing
      return
    case 'ZodIntersection':
      // handled above via duck-typing
      return
    case 'ZodLazy':
      push(issues, path, 'lazy', 'Zod lazy detected; not supported for mapping to Convex validators')
      return
    case 'ZodFunction':
      push(issues, path, 'function', 'Zod function detected; not supported')
      return
    case 'ZodPromise':
      push(issues, path, 'promise', 'Zod promise detected; not supported')
      return
    case 'ZodSet':
      push(issues, path, 'set', 'Zod set detected; not supported')
      return
    case 'ZodMap':
      push(issues, path, 'map', 'Zod map detected; not supported')
      return
    case 'ZodSymbol':
      push(issues, path, 'symbol', 'Zod symbol detected; not supported')
      return
    case 'ZodUnion': {
      const options: z.ZodTypeAny[] = (node as any)._def?.options ?? []
      options.forEach((opt, i) => diag(opt, `${path}|${i}`, issues))
      return
    }
    case 'ZodDiscriminatedUnion': {
      const options = (node as any)._def?.options
      if (options instanceof Map) {
        let idx = 0
        for (const [, sch] of options.entries()) {
          diag(sch as z.ZodTypeAny, `${path}|${idx++}`, issues)
        }
      } else if (Array.isArray(options)) {
        options.forEach((opt: any, i: number) => diag(opt as z.ZodTypeAny, `${path}|${i}`, issues))
      }
      return
    }
    case 'ZodArray': {
      const el = (node as any)._def?.type
      if (el) diag(el as z.ZodTypeAny, `${path}[]`, issues)
      return
    }
    case 'ZodRecord': {
      const valueType = (node as any)._def?.valueType
      if (valueType) diag(valueType as z.ZodTypeAny, `${path}{}`, issues)
      return
    }
    case 'ZodObject': {
      const shape = getObjectShape(node as z.ZodObject<any>)
      for (const [k, v] of Object.entries(shape)) diag(v as z.ZodTypeAny, path ? `${path}.${k}` : k, issues)
      return
    }
    default:
      // primitives and supported types are fine
      return
  }
}

export function diagnoseSchema(schema: z.ZodTypeAny, options?: DiagnoseOptions): SchemaIssue[] {
  const issues: SchemaIssue[] = []
  diag(schema, '', issues)
  if (options?.throwOnUnsupported && issues.length) {
    const err = new Error('Unsupported or lossy Zod constructs detected by zodvex diagnostics')
    ;(err as any).issues = issues
    throw err
  }
  return issues
}
