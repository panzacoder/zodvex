/**
 * AST transforms for converting Zod v4 full syntax to zod/mini functional forms.
 *
 * Each transform handles one category of method-to-function conversion.
 * Transforms are applied repeatedly until no more changes are made (fixed-point).
 */
import { Project, Node, type SourceFile, SyntaxKind, type CallExpression, type PropertyAccessExpression, type TypeChecker } from 'ts-morph'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Get the full text of a call expression's object (everything before the `.method()`).
 * For `z.string().optional()`, returns `z.string()`.
 */
function getCallObject(call: CallExpression): string | null {
  const expr = call.getExpression()
  if (expr.getKind() !== SyntaxKind.PropertyAccessExpression) return null
  const propAccess = expr as PropertyAccessExpression
  return propAccess.getExpression().getText()
}

/**
 * Get the method name from a call expression.
 * For `z.string().optional()`, returns `optional`.
 */
function getMethodName(call: CallExpression): string | null {
  const expr = call.getExpression()
  if (expr.getKind() !== SyntaxKind.PropertyAccessExpression) return null
  return (expr as PropertyAccessExpression).getName()
}

// ---------------------------------------------------------------------------
// Transform: method wrappers → functional wrappers
// .optional() → z.optional(expr)
// .nullable() → z.nullable(expr)
// ---------------------------------------------------------------------------

const WRAPPER_METHODS = ['optional', 'nullable'] as const

export function transformWrappers(file: SourceFile, typeChecker?: TypeChecker): number {
  let count = 0

  // Process innermost calls first by reversing (deepest nodes last in AST order)
  const calls = file.getDescendantsOfKind(SyntaxKind.CallExpression).reverse()
  const receivers = analyzeCallReceivers(calls, WRAPPER_METHODS, typeChecker)

  for (const call of calls) {
    if (call.wasForgotten() || !receivers.get(call)?.schema) continue
    const method = getMethodName(call)
    if (!method || !WRAPPER_METHODS.includes(method as any)) continue
    if (call.getArguments().length > 0) continue // .optional(value) is different

    const obj = getCallObject(call)
    if (!obj) continue

    // Skip namespace calls — `z.optional()` is a constructor, not a method chain.
    if (isNamespaceCall(obj)) continue


    // Replace `expr.optional()` → `z.optional(expr)`
    call.replaceWithText(`z.${method}(${obj})`)
    count++
  }

  return count
}

// ---------------------------------------------------------------------------
// Transform: string/number validation methods → .check()
// .email() → .check(z.email())
// .url() → .check(z.url())
// .min(n) → .check(z.minLength(n)) / .check(z.gte(n))
// .max(n) → .check(z.maxLength(n)) / .check(z.lte(n))
// .length(n) → .check(z.length(n))
// .regex(r) → .check(z.regex(r))
// .trim() → .check(z.trim())
// .toLowerCase() → .check(z.toLowerCase())
// .toUpperCase() → .check(z.toUpperCase())
// .startsWith(s) → .check(z.startsWith(s))
// .endsWith(s) → .check(z.endsWith(s))
// .includes(s) → .check(z.includes(s))
// .int() → .check(z.int())
// .positive() → .check(z.positive())
// .negative() → .check(z.negative())
// .nonnegative() → .check(z.nonnegative())
// .nonpositive() → .check(z.nonpositive())
// .multipleOf(n) → .check(z.multipleOf(n))
// .finite() → .check(z.finite()) — not in mini, but included for completeness
//
// Special cases:
// .min(n) on string → z.minLength(n)
// .max(n) on string → z.maxLength(n)
// .min(n) on number → z.gte(n)
// .max(n) on number → z.lte(n)
// ---------------------------------------------------------------------------

/** Identifiers that are Zod/zodvex namespaces, not schema expressions.
 *  Calls like `z.string()`, `zx.date()` are constructors, not method chains. */
const NAMESPACE_IDENTIFIERS = new Set(['z', 'zx', 'zm', 'zod'])

/** Returns true if the object expression is a bare namespace (z, zx, zm) */
function isNamespaceCall(obj: string): boolean {
  return NAMESPACE_IDENTIFIERS.has(obj.trim())
}

/** Schema checks with verified standalone z.methodName() equivalents.
 *  EXCLUDED: ip, cidr, datetime, duration, finite, safe — no standalone functions. */
const ZOD_ONLY_CHECK_METHODS = [
  'email', 'url', 'uuid', 'cuid', 'cuid2', 'ulid', 'nanoid',
  'emoji', 'base64', 'base64url', 'jwt',
  'int', 'positive', 'negative', 'nonnegative', 'nonpositive',
  'multipleOf',
] as const

/** Check methods that COLLIDE with standard JS methods (String.startsWith, etc.).
 *  Only convert these when the object expression is clearly a Zod schema chain
 *  (starts with z. or is a known schema construction pattern). */
const AMBIGUOUS_CHECK_METHODS = [
  'trim', 'toLowerCase', 'toUpperCase',
  'startsWith', 'endsWith', 'includes', 'regex',
  'length',
  'gt', 'gte', 'lt', 'lte',
] as const

type SchemaContext = Map<SourceFile, Set<string>>

/** Resolve declarations through TypeScript symbols, so shadowed parameters and
 * sibling blocks cannot inherit evidence from a same-spelled variable. */
function schemaKind(node: Node, seen = new Set<Node>(), context: SchemaContext = new Map()): string | null {
  if (seen.has(node)) return null
  seen.add(node)
  if (Node.isParenthesizedExpression(node) || Node.isAsExpression(node) || Node.isNonNullExpression(node)) {
    return schemaKind(node.getExpression(), seen, context)
  }
  if (Node.isIdentifier(node)) {
    for (const decl of node.getSymbol()?.getDeclarations() ?? []) {
      if (Node.isVariableDeclaration(decl)) {
        const init = decl.getInitializer()
        if (init) return schemaKind(init, seen, context)
      }
      if (Node.isParameterDeclaration(decl)) {
        const annotation = decl.getTypeNode()?.getText()
        if (annotation && /^z\.Zod(?:Mini)?\w+/.test(annotation)) return 'schema'
      }
    }
    return null
  }
  if (!Node.isCallExpression(node)) return null
  const expr = node.getExpression()
  if (!Node.isPropertyAccessExpression(expr)) return null
  const receiver = expr.getExpression()
  const name = expr.getName()
  if (Node.isIdentifier(receiver) && NAMESPACE_IDENTIFIERS.has(receiver.getText())) {
    // A local object named z is not a Zod namespace.
    // Most files only import the namespace. Avoid initializing/rebuilding the
    // type checker for every constructor unless a local binding could shadow it.
    const file = node.getSourceFile()
    let localNamespaces = context.get(file)
    if (!localNamespaces) {
      localNamespaces = new Set<string>()
      for (const declaration of file.getDescendants()) {
        if (Node.isVariableDeclaration(declaration) || Node.isParameterDeclaration(declaration) || Node.isFunctionDeclaration(declaration) || Node.isBindingElement(declaration) || Node.isClassDeclaration(declaration) || Node.isEnumDeclaration(declaration)) {
          const name = declaration.getName()
          if (name && NAMESPACE_IDENTIFIERS.has(name)) localNamespaces.add(name)
        }
      }
      context.set(file, localNamespaces)
    }
    if (localNamespaces.has(receiver.getText())) {
      const declarations = receiver.getSymbol()?.getDeclarations() ?? []
      if (declarations.some(d => !Node.isImportSpecifier(d) && !Node.isNamespaceImport(d))) return null
    }
    if (['parse', 'safeParse', 'parseAsync', 'safeParseAsync', 'encode', 'decode'].includes(name)) return null
    if (['string', 'number', 'bigint', 'array', 'set', 'date'].includes(name)) return name
    return 'schema'
  }
  // Parsing produces values, not schemas, even when a schema starts the chain.
  if (['parse', 'safeParse', 'parseAsync', 'safeParseAsync', 'encode', 'decode'].includes(name)) return null
  if (name === 'array' && schemaKind(receiver, seen, context)) return 'array'
  return schemaKind(receiver, seen, context)
}

function isSchemaReceiver(call: CallExpression, typeChecker?: TypeChecker, context: SchemaContext = new Map()): boolean {
  const expr = call.getExpression()
  if (!Node.isPropertyAccessExpression(expr)) return false
  const receiver = expr.getExpression()
  if (typeChecker) {
    const type = typeChecker.getTypeAtLocation(receiver)
    // A resolved non-schema type is definitive; syntax cannot override it.
    if (!type.isAny() && !type.isUnknown()) return type.getProperty('_zod') !== undefined
  }
  return schemaKind(receiver, new Set(), context) !== null
}

function receiverKind(call: CallExpression, typeChecker?: TypeChecker, context: SchemaContext = new Map()): string | null {
  const expr = call.getExpression()
  if (!Node.isPropertyAccessExpression(expr)) return null
  const receiver = expr.getExpression()
  if (typeChecker) {
    const type = typeChecker.getTypeAtLocation(receiver)
    const def = type.getProperty('_zod')?.getTypeAtLocation(receiver).getProperty('def')?.getTypeAtLocation(receiver)
    const kind = def?.getProperty('type')?.getTypeAtLocation(receiver).getLiteralValue()
    if (typeof kind === 'string') return kind
  }
  return schemaKind(receiver, new Set(), context)
}

/** Resolve receiver evidence before the first edit in a pass. ts-morph resets
 * TypeScript's program after each mutation; interleaving resolution and edits
 * otherwise rebuilds the checker for every schema method. Keep call identities
 * (rather than receiver text) so shadowed bindings retain their own evidence. */
function analyzeCallReceivers(calls: CallExpression[], methods: readonly string[], typeChecker?: TypeChecker) {
  const context: SchemaContext = new Map()
  const receivers = new Map<CallExpression, { schema: boolean; kind: string | null }>()
  for (const call of calls) {
    const method = getMethodName(call)
    if (!method || !methods.includes(method)) continue
    const obj = getCallObject(call)
    if (!obj || isNamespaceCall(obj)) continue
    const schema = isSchemaReceiver(call, typeChecker, context)
    const kind = schema && (method === 'min' || method === 'max')
      ? receiverKind(call, typeChecker, context) : null
    receivers.set(call, { schema, kind })
  }
  return receivers
}

/** Methods that need renaming for string context */
const STRING_RENAME: Record<string, string> = {
  min: 'minLength',
  max: 'maxLength',
}

/** Number .min()/.max() → z.gte()/z.lte() (the standalone names differ from the method names) */
const NUMBER_RENAME: Record<string, string> = {
  min: 'gte',
  max: 'lte',
}

export function transformChecks(file: SourceFile, typeChecker?: TypeChecker): number {
  let count = 0
  const calls = file.getDescendantsOfKind(SyntaxKind.CallExpression).reverse()
  const receivers = analyzeCallReceivers(calls, [...ZOD_ONLY_CHECK_METHODS, ...AMBIGUOUS_CHECK_METHODS, 'min', 'max'], typeChecker)

  for (const call of calls) {
    if (call.wasForgotten() || !receivers.get(call)?.schema) continue
    const method = getMethodName(call)
    if (!method) continue

    const obj = getCallObject(call)
    if (!obj) continue

    // Skip namespace calls (z.email() is a constructor, not a method chain)
    if (isNamespaceCall(obj)) continue

    const args = call.getArguments().map(a => a.getText())
    const argsStr = args.length > 0 ? args.join(', ') : ''

    if (![...ZOD_ONLY_CHECK_METHODS, ...AMBIGUOUS_CHECK_METHODS, 'min', 'max'].includes(method)) continue

    // Schema check methods
    if ((ZOD_ONLY_CHECK_METHODS as readonly string[]).includes(method)) {
      call.replaceWithText(`${obj}.check(z.${method}(${argsStr}))`)
      count++
      continue
    }

    // Ambiguous methods — only convert when the object is clearly a schema
    if ((AMBIGUOUS_CHECK_METHODS as readonly string[]).includes(method)) {
      call.replaceWithText(`${obj}.check(z.${method}(${argsStr}))`)
      count++
      continue
    }

    // .min()/.max() — only on schema expressions, context-dependent rename
    if (method === 'min' || method === 'max') {
      const kind = receivers.get(call)?.kind
      const checkName = kind === 'string' || kind === 'array' ? STRING_RENAME[method]
        : kind === 'number' || kind === 'bigint' ? NUMBER_RENAME[method]
        : kind === 'set' ? (method === 'min' ? 'minSize' : 'maxSize') : null
      if (!checkName) continue
      call.replaceWithText(`${obj}.check(z.${checkName}(${argsStr}))`)
      count++
      continue
    }
  }

  return count
}

// ---------------------------------------------------------------------------
// Transform: schema methods → top-level functions
// schema.transform(fn) → z.transform(schema, fn)
// schema.refine(fn, opts) → schema.check(z.refine(fn, opts))
// schema.superRefine(fn) → schema.check(z.superRefine(fn))
// schema.describe(str) → schema.check(z.describe(str))
// schema.default(val) → z.default(schema, val) — NOT in mini, but transform anyway
// schema.pipe(other) → z.pipe(schema, other)
// schema.brand(tag) → z.brand(schema, tag)
// ---------------------------------------------------------------------------

/** Methods that become z.methodName(schema, ...args) — only for confirmed schema receivers.
 *  `parse` and `safeParse` exist as instance methods on mini schemas at runtime, but
 *  `$ZodType` from `zod/v4/core` doesn't declare them in its interface. Transforming to
 *  the functional form `z.parse(schema, value)` works at both the type AND runtime level
 *  and is the recommended idiom in mini. */
const TOP_LEVEL_METHODS = ['pipe', 'brand', 'parse', 'safeParse', 'partial', 'extend', 'catchall', 'omit', 'pick'] as const

/** schema.default(val) → z._default(schema, val) — underscore-prefixed in mini */
const RENAMED_METHODS = new Map<string, string>([
  ['default', '_default'],
])

/** schema.transform(fn) → z.pipe(schema, z.transform(fn)) */
const TRANSFORM_METHOD = 'transform'

/** Methods that become schema.check(z.methodName(...args)) */
const CHECK_WRAP_METHODS = ['refine', 'superRefine', 'describe'] as const

export function transformMethods(file: SourceFile, typeChecker?: TypeChecker): number {
  let count = 0
  const calls = file.getDescendantsOfKind(SyntaxKind.CallExpression).reverse()
  const receivers = analyzeCallReceivers(calls, [...TOP_LEVEL_METHODS, ...RENAMED_METHODS.keys(), TRANSFORM_METHOD, 'unwrap', ...CHECK_WRAP_METHODS], typeChecker)

  for (const call of calls) {
    if (call.wasForgotten() || !receivers.get(call)?.schema) continue
    const method = getMethodName(call)
    if (!method) continue

    const obj = getCallObject(call)
    if (!obj) continue

    // Skip namespace calls (z.transform() is a constructor, not a method chain)
    if (isNamespaceCall(obj)) continue

    const args = call.getArguments().map(a => a.getText())

    if (![...TOP_LEVEL_METHODS, ...RENAMED_METHODS.keys(), TRANSFORM_METHOD, 'unwrap', ...CHECK_WRAP_METHODS].includes(method)) continue

    // Top-level forms for confirmed schema receivers
    if ((TOP_LEVEL_METHODS as readonly string[]).includes(method)) {
      const argsStr = args.length > 0 ? `, ${args.join(', ')}` : ''
      call.replaceWithText(`z.${method}(${obj}${argsStr})`)
      count++
      continue
    }

    // Renamed methods: schema.default(val) → z._default(schema, val)
    if (RENAMED_METHODS.has(method)) {
      const newName = RENAMED_METHODS.get(method)!
      const argsStr = args.length > 0 ? `, ${args.join(', ')}` : ''
      call.replaceWithText(`z.${newName}(${obj}${argsStr})`)
      count++
      continue
    }

    // schema.transform(fn) → z.pipe(schema, z.transform(fn))
    if (method === TRANSFORM_METHOD) {
      const argsStr = args.join(', ')
      call.replaceWithText(`z.pipe(${obj}, z.transform(${argsStr}))`)
      count++
      continue
    }

    // schema.unwrap() → schema._zod.def.innerType
    // .unwrap() on ZodOptional/ZodNullable returns the inner type.
    // In mini, the accessor is the internal ._zod.def.innerType property.
    if (method === 'unwrap' && call.getArguments().length === 0) {
      call.replaceWithText(`${obj}._zod.def.innerType`)
      count++
      continue
    }

    // Check-wrap form: schema.method(args) → schema.check(z.method(args))
    if ((CHECK_WRAP_METHODS as readonly string[]).includes(method)) {
      const argsStr = args.join(', ')
      call.replaceWithText(`${obj}.check(z.${method}(${argsStr}))`)
      count++
      continue
    }

  }

  return count
}

// ---------------------------------------------------------------------------
// Transform: constructor-replacing methods
// z.object(shape).passthrough() → z.looseObject(shape)
// z.object(shape).strict() → z.strictObject(shape)
//
// These change the constructor, so the object expression MUST be z.object(shape).
// We extract the shape argument from z.object() and emit the replacement constructor.
// ---------------------------------------------------------------------------

const CONSTRUCTOR_REPLACEMENTS: Record<string, string> = {
  passthrough: 'looseObject',
  strict: 'strictObject',
}

export function transformConstructorReplacements(file: SourceFile, typeChecker?: TypeChecker): number {
  let count = 0
  const calls = file.getDescendantsOfKind(SyntaxKind.CallExpression).reverse()
  const receivers = analyzeCallReceivers(calls, [...Object.keys(CONSTRUCTOR_REPLACEMENTS), 'datetime'], typeChecker)

  for (const call of calls) {
    if (call.wasForgotten() || !receivers.get(call)?.schema) continue
    const method = getMethodName(call)
    if (!method) continue

    const obj = getCallObject(call)
    if (!obj) continue

    if (!(method in CONSTRUCTOR_REPLACEMENTS) && method !== 'datetime') continue

    // z.object(shape).passthrough() → z.looseObject(shape)
    // z.object(shape).strict() → z.strictObject(shape)
    if (method in CONSTRUCTOR_REPLACEMENTS && call.getArguments().length === 0) {
      // Must be z.object(shape) — allow optional whitespace between z and .object(
      const match = obj.match(/^z\s*\.object\(([\s\S]*)\)$/)
      if (!match) continue

      const shape = match[1]
      const replacement = CONSTRUCTOR_REPLACEMENTS[method]
      call.replaceWithText(`z.${replacement}(${shape})`)
      count++
      continue
    }

    // z.string().datetime(opts?) → z.iso.datetime(opts?)
    // In zod/mini, .datetime() is not a method on string — it's z.iso.datetime().
    if (method === 'datetime' && /^z\s*\.string\(\s*\)$/.test(obj)) {
      const args = call.getArguments().map(a => a.getText())
      const argsStr = args.length > 0 ? args.join(', ') : ''
      call.replaceWithText(`z.iso.datetime(${argsStr})`)
      count++
      continue
    }
  }

  return count
}

// ---------------------------------------------------------------------------
// Transform: internal property accessors
// schema.shape → schema._zod.def.shape
// schema.element → schema._zod.def.element
// schema.options → schema._zod.def.options
//
// These are property accesses (not method calls) that exist on full-zod schemas
// but not on zod/mini schemas. The mini equivalent accesses the internal _zod.def.
//
// Because .shape, .element, .options are common property names, we only auto-
// transform when the type checker confirms the receiver is a Zod schema.
// Without type info, we emit warnings instead.
// ---------------------------------------------------------------------------

/** Property names that are Zod schema accessors in full zod but not in mini */
const INTERNAL_PROPERTY_ACCESSORS: Record<string, string> = {
  shape: '_zod.def.shape',
  element: '_zod.def.element',
  options: '_zod.def.options',
}

/**
 * Uses the TypeScript type checker to determine if the receiver of a property
 * access is a Zod schema. Same logic as isZodSchemaByType but for PropertyAccessExpression
 * instead of CallExpression.
 */
function isZodSchemaByTypePA(pa: PropertyAccessExpression, typeChecker: TypeChecker): boolean | null {
  const receiver = pa.getExpression()
  try {
    const type = typeChecker.getTypeAtLocation(receiver)
    if (type.isAny()) return null
    return type.getProperties().some(p => p.getName() === '_zod')
  } catch {
    return null
  }
}

export function transformPropertyAccessors(file: SourceFile, typeChecker?: TypeChecker): number {
  let count = 0
  const propAccesses = file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression).reverse()

  for (const pa of propAccesses) {
    if (pa.wasForgotten()) continue
    const propName = pa.getName()
    const replacement = INTERNAL_PROPERTY_ACCESSORS[propName]
    if (!replacement) continue

    const receiver = pa.getExpression()
    const receiverText = receiver.getText()

    // Skip namespace calls like z.shape (shouldn't happen but be safe)
    if (NAMESPACE_IDENTIFIERS.has(receiverText.trim())) continue

    // Skip if this is already an internal access (e.g., foo._zod.def.shape)
    // Check both "contains" (for deeply nested) and "ends with" (the receiver of
    // ._zod.def.shape is "foo._zod.def" which ends with but doesn't contain "._zod.def.")
    if (receiverText.includes('._zod.def.') || receiverText.endsWith('._zod.def')) continue

    // Determine if receiver is a Zod schema
    let isSchema: boolean
    if (typeChecker) {
      const typeResult = isZodSchemaByTypePA(pa, typeChecker)
      isSchema = typeResult === true || (typeResult === null && schemaKind(receiver) !== null)
    } else {
      isSchema = schemaKind(receiver) !== null
    }

    if (!isSchema) continue

    pa.replaceWithText(`${receiverText}.${replacement}`)
    count++
  }

  return count
}

/**
 * Find property accesses that may need manual migration (.shape, .element, .options)
 * when the type checker can't confirm the receiver is a Zod schema.
 */
export function findInternalPropertyAccess(
  file: SourceFile,
  typeChecker?: TypeChecker,
): Array<{ line: number; property: string; text: string }> {
  const results: Array<{ line: number; property: string; text: string }> = []
  const propAccesses = file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)

  for (const pa of propAccesses) {
    if (pa.wasForgotten()) continue
    const propName = pa.getName()
    if (!(propName in INTERNAL_PROPERTY_ACCESSORS)) continue

    const receiver = pa.getExpression()
    const receiverText = receiver.getText()

    // Skip namespace and already-internal accesses
    if (NAMESPACE_IDENTIFIERS.has(receiverText.trim())) continue
    if (receiverText.includes('._zod.def.') || receiverText.endsWith('._zod.def')) continue

    // Skip if already transformed by transformPropertyAccessors (heuristic matched)
    if (schemaKind(receiver) !== null) continue

    // If type checker says it's definitely not a schema, skip the warning
    if (typeChecker) {
      const typeResult = isZodSchemaByTypePA(pa, typeChecker)
      if (typeResult === false) continue
    }

    results.push({
      line: pa.getStartLineNumber(),
      property: propName,
      text: pa.getText().slice(0, 80),
    })
  }

  return results
}

// ---------------------------------------------------------------------------
// Warnings: methods that need manual attention
// ---------------------------------------------------------------------------

/** Methods that need manual attention — not auto-convertible */
const WARN_METHODS = [
  'merge',        // use z.extend() or spread
] as const

export function findObjectOnlyMethods(file: SourceFile, typeChecker?: TypeChecker): Array<{ line: number; method: string; text: string }> {
  const results: Array<{ line: number; method: string; text: string }> = []
  const calls = file.getDescendantsOfKind(SyntaxKind.CallExpression)
  // Date bounds have no automatic rewrite; retain the same receiver and scope
  // checks as transformChecks when flagging them for manual migration.
  const bounds = analyzeCallReceivers(calls, ['min', 'max'], typeChecker)

  for (const call of calls) {
    const method = getMethodName(call)
    if (!method) continue
    if (!(WARN_METHODS as readonly string[]).includes(method) && bounds.get(call)?.kind !== 'date') continue
    results.push({
      line: call.getStartLineNumber(),
      method,
      text: call.getText().slice(0, 80),
    })
  }

  return results
}

// ---------------------------------------------------------------------------
// Ensure `z` import is present if the transformed source references it.
//
// Other transforms emit `z.optional(...)`, `z.nullable(...)`, `z.check(...)`,
// `z.pipe(...)`, etc. If the source file didn't already import `z`, the
// transformed module would crash at load time. We scan for any property
// access starting with `z.` (excluding strings/comments) and inject
// `import { z } from 'zod/mini'` if needed.
// ---------------------------------------------------------------------------

function ensureZImport(file: SourceFile): void {
  // Cheap text check first — avoid AST work if there's no `z.` at all.
  const text = file.getFullText()
  if (!/\bz\./.test(text)) return

  // Is `z` already imported, as `{ z }` or `* as z`?
  const hasZImport = file
    .getImportDeclarations()
    .some(imp =>
      imp.getNamespaceImport()?.getText() === 'z' ||
      imp.getNamedImports().some(n => n.getName() === 'z'))
  if (hasZImport) return

  // Cheap local-shadow check — only top-level `const z = ...` matters in
  // practice. Avoids a full AST walk on every transformFile call.
  if (/^\s*(?:const|let|var)\s+z\s*[=:]/m.test(text)) return

  file.addImportDeclaration({
    moduleSpecifier: 'zod/mini',
    namedImports: [{ name: 'z' }]
  })
}

// ---------------------------------------------------------------------------
// Transform: import paths
// import { z } from 'zod' → import { z } from 'zod/mini'
// import { ZodError } from 'zod' → import { ZodError } from 'zod/mini'
// ---------------------------------------------------------------------------

export function transformImports(file: SourceFile): number {
  let count = 0
  const imports = file.getImportDeclarations()

  for (const imp of imports) {
    const moduleSpecifier = imp.getModuleSpecifierValue()
    if (moduleSpecifier === 'zod') {
      imp.setModuleSpecifier('zod/mini')
      count++
    }
  }

  return count
}

// ---------------------------------------------------------------------------
// Transform: class references
// z.ZodType → z.ZodMiniType (stays on z namespace, no extra import)
// z.ZodObject → z.ZodMiniObject
// z.ZodError → $ZodError (+ add import from zod/v4/core — no mini equivalent)
// z.ZodRawShape → $ZodShape (+ add import from zod/v4/core — type alias, not on z)
// etc.
// ---------------------------------------------------------------------------

/** Class refs that map to ZodMini* equivalents on the z namespace.
 *  These stay as z.ZodMiniX — no extra import needed since z is already imported from 'zod/mini'. */
const MINI_CLASS_RENAMES: Record<string, string> = {
  'z.ZodType': 'z.ZodMiniType',
  'z.ZodTypeAny': 'z.ZodMiniType',
  'z.ZodObject': 'z.ZodMiniObject',
  'z.ZodArray': 'z.ZodMiniArray',
  'z.ZodString': 'z.ZodMiniString',
  'z.ZodNumber': 'z.ZodMiniNumber',
  'z.ZodBoolean': 'z.ZodMiniBoolean',
  'z.ZodOptional': 'z.ZodMiniOptional',
  'z.ZodNullable': 'z.ZodMiniNullable',
  'z.ZodUnion': 'z.ZodMiniUnion',
  'z.ZodEnum': 'z.ZodMiniEnum',
  'z.ZodLiteral': 'z.ZodMiniLiteral',
  'z.ZodCodec': 'z.ZodMiniCodec',
  'z.ZodCustom': 'z.ZodMiniCustom',
  'z.ZodDefault': 'z.ZodMiniDefault',
  'z.ZodRecord': 'z.ZodMiniRecord',
  'z.ZodTuple': 'z.ZodMiniTuple',
  'z.ZodDiscriminatedUnion': 'z.ZodMiniDiscriminatedUnion',
  'z.ZodLazy': 'z.ZodMiniLazy',
  'z.ZodPipe': 'z.ZodMiniPipe',
  'z.ZodTransform': 'z.ZodMiniTransform',
  'z.ZodReadonly': 'z.ZodMiniReadonly',
}

/** Class refs that must come from zod/v4/core (no mini equivalent on z namespace) */
const CORE_CLASS_RENAMES: Record<string, string> = {
  'z.ZodError': '$ZodError',
  'z.ZodRawShape': '$ZodShape',
}

export function transformClassRefs(file: SourceFile): number {
  let count = 0
  /** Core names that appear in runtime (value) positions — need regular `import` */
  const runtimeCoreImports = new Set<string>()
  /** Core names that appear ONLY in type positions — can use `import type` */
  const typeOnlyCoreImports = new Set<string>()

  // Exact z.ClassName references cannot overlap within either phase. Apply
  // their text edits together to avoid reparsing the file for every reference.
  // applyTextChanges forgets descendants, so collect fresh nodes for each phase.
  const replacements: Array<{ span: { start: number; length: number }; newText: string }> = []
  const queueReplacement = (node: Node, newText: string) => {
    replacements.push({ span: { start: node.getStart(), length: node.getWidth() }, newText })
  }

  // --- Process runtime (PropertyAccessExpression) nodes ---
  const propAccesses = file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)

  for (const pa of propAccesses) {
    if (pa.wasForgotten()) continue
    const text = pa.getText()

    // Check mini renames first (no import needed)
    const miniReplacement = MINI_CLASS_RENAMES[text]
    if (miniReplacement) {
      queueReplacement(pa, miniReplacement)
      count++
      continue
    }

    // Check core renames (need import)
    const coreReplacement = CORE_CLASS_RENAMES[text]
    if (coreReplacement) {
      queueReplacement(pa, coreReplacement)
      runtimeCoreImports.add(coreReplacement)
      count++
    }
  }

  if (replacements.length > 0) file.applyTextChanges(replacements)
  replacements.length = 0

  // --- Process type-level (QualifiedName) nodes ---
  const qualNames = file.getDescendantsOfKind(SyntaxKind.QualifiedName)

  for (const qn of qualNames) {
    if (qn.wasForgotten()) continue
    const text = qn.getText()

    // Check mini renames first
    const miniReplacement = MINI_CLASS_RENAMES[text]
    if (miniReplacement) {
      queueReplacement(qn, miniReplacement)
      count++
      continue
    }

    // Check core renames
    const coreReplacement = CORE_CLASS_RENAMES[text]
    if (coreReplacement) {
      queueReplacement(qn, coreReplacement)
      if (!runtimeCoreImports.has(coreReplacement)) {
        typeOnlyCoreImports.add(coreReplacement)
      }
      count++
    }
  }

  if (replacements.length > 0) file.applyTextChanges(replacements)

  // --- Process inline import type expressions (ImportType nodes) ---
  // e.g., import('zod').ZodTypeAny → import('zod/mini').ZodMiniType
  const importTypes = file.getDescendantsOfKind(SyntaxKind.ImportType)

  for (const itn of importTypes) {
    if (itn.wasForgotten()) continue

    const arg = itn.getArgument()
    if (!arg) continue
    // Extract module specifier from the LiteralType wrapper
    const argText = arg.getText()
    const moduleSpec = argText.replace(/^['"]|['"]$/g, '')
    if (moduleSpec !== 'zod' && moduleSpec !== 'zodvex/core') continue

    const qualifier = itn.getQualifier()
    if (!qualifier) continue
    const qualText = qualifier.getText()

    // Check mini renames: import('zod').ZodObject → import('zod/mini').ZodMiniObject
    const miniKey = `z.${qualText}`
    const miniReplacement = MINI_CLASS_RENAMES[miniKey]
    if (miniReplacement) {
      const newQualifier = miniReplacement.replace('z.', '')
      const typeArgs = itn.getTypeArguments()
      const typeArgsStr = typeArgs.length > 0 ? `<${typeArgs.map(a => a.getText()).join(', ')}>` : ''
      itn.replaceWithText(`import('zod/mini').${newQualifier}${typeArgsStr}`)
      count++
      continue
    }

    // Check core renames: import('zod').ZodError → import('zod/v4/core').$ZodError
    const coreReplacement = CORE_CLASS_RENAMES[miniKey]
    if (coreReplacement) {
      const typeArgs = itn.getTypeArguments()
      const typeArgsStr = typeArgs.length > 0 ? `<${typeArgs.map(a => a.getText()).join(', ')}>` : ''
      itn.replaceWithText(`import('zod/v4/core').${coreReplacement}${typeArgsStr}`)
      count++
      continue
    }

    // No class rename match, but module specifier still needs updating
    // import('zod').infer → import('zod/mini').infer
    itn.replaceWithText(`import('zod/mini').${qualText}${itn.getTypeArguments().length > 0 ? `<${itn.getTypeArguments().map(a => a.getText()).join(', ')}>` : ''}`)
    count++
  }

  // Reconcile: runtime imports take precedence over type-only
  for (const name of runtimeCoreImports) {
    typeOnlyCoreImports.delete(name)
  }

  // Helper: add named imports to an existing import declaration
  const addToExistingImport = (imp: ReturnType<SourceFile['getImportDeclaration']>, names: Set<string>) => {
    if (!imp) return
    for (const name of names) {
      if (!imp.getNamedImports().some(n => n.getName() === name)) {
        imp.addNamedImport(name)
      }
    }
  }

  // Add core imports only for $ZodError / $ZodShape (the rest stay on z namespace)

  // Add runtime imports (regular `import`)
  if (runtimeCoreImports.size > 0) {
    const existingCoreImport = file.getImportDeclaration(d =>
      d.getModuleSpecifierValue() === 'zod/v4/core' && !d.isTypeOnly()
    )

    if (existingCoreImport) {
      addToExistingImport(existingCoreImport, runtimeCoreImports)
    } else {
      const internalImport = file.getImportDeclaration(d =>
        d.getModuleSpecifierValue().endsWith('/zod-core') && !d.isTypeOnly()
      )
      if (internalImport) {
        addToExistingImport(internalImport, runtimeCoreImports)
      } else {
        file.addImportDeclaration({
          moduleSpecifier: 'zod/v4/core',
          namedImports: [...runtimeCoreImports].sort(),
        })
      }
    }
  }

  // Add type-only imports (`import type`)
  if (typeOnlyCoreImports.size > 0) {
    const existingTypeImport = file.getImportDeclaration(d =>
      d.getModuleSpecifierValue() === 'zod/v4/core' && d.isTypeOnly()
    )

    if (existingTypeImport) {
      addToExistingImport(existingTypeImport, typeOnlyCoreImports)
    } else {
      const internalTypeImport = file.getImportDeclaration(d =>
        d.getModuleSpecifierValue().endsWith('/zod-core') && d.isTypeOnly()
      )
      if (internalTypeImport) {
        addToExistingImport(internalTypeImport, typeOnlyCoreImports)
      } else {
        file.addImportDeclaration({
          moduleSpecifier: 'zod/v4/core',
          namedImports: [...typeOnlyCoreImports].sort(),
          isTypeOnly: true,
        })
      }
    }
  }

  return count
}

// ---------------------------------------------------------------------------
// Main: apply all transforms in fixed-point loop
// ---------------------------------------------------------------------------

export interface TransformResult {
  filePath: string
  constructorReplacements: number
  wrappers: number
  checks: number
  methods: number
  propertyAccessors: number
  imports: number
  classRefs: number
  objectOnlyWarnings: Array<{ line: number; method: string; text: string }>
  propertyAccessWarnings: Array<{ line: number; property: string; text: string }>
  totalChanges: number
}

export function transformFile(file: SourceFile, typeChecker?: TypeChecker): TransformResult {
  const filePath = file.getFilePath()
  let constructorReplacements = 0
  let wrappers = 0
  let checks = 0
  let methods = 0
  let propertyAccessors = 0

  // Fixed-point loop: transforms may create new opportunities
  // (e.g., unwrapping .optional() reveals .email() underneath)
  for (let i = 0; i < 10; i++) {
    // Constructor replacements FIRST — they change z.object(shape).passthrough()
    // into z.looseObject(shape), which may then have .optional() etc. on the outside
    const cr = transformConstructorReplacements(file, typeChecker)
    const w = transformWrappers(file, typeChecker)
    const c = transformChecks(file, typeChecker)
    const m = transformMethods(file, typeChecker)
    const pa = transformPropertyAccessors(file, typeChecker)
    constructorReplacements += cr
    wrappers += w
    checks += c
    methods += m
    propertyAccessors += pa
    if (cr + w + c + m + pa === 0) break
  }

  const classRefs = transformClassRefs(file)
  const objectOnlyWarnings = findObjectOnlyMethods(file, typeChecker)
  const propertyAccessWarnings = findInternalPropertyAccess(file, typeChecker)

  // After all transforms, ensure `z` is imported if any transform emitted
  // `z.<something>` and the source didn't already bring it in. Without this,
  // a string-in caller (`transformCode`) that didn't already `import { z }`
  // would produce code that crashes at module load with `ReferenceError: z`.
  // See #65 for the bug this guards against. We always import from 'zod/mini'
  // because that's the destination this codemod targets; if a caller skipped
  // `transformImports` and the file still says `from 'zod'`, that's the
  // caller's choice to resolve.
  ensureZImport(file)

  // Import transform is done LAST (after all other transforms)
  // so we don't accidentally affect the transform logic
  // NOTE: We do NOT transform imports by default — the caller decides
  const imports = 0

  return {
    filePath,
    constructorReplacements,
    wrappers,
    checks,
    methods,
    propertyAccessors,
    imports,
    classRefs,
    objectOnlyWarnings,
    propertyAccessWarnings,
    totalChanges: constructorReplacements + wrappers + checks + methods + propertyAccessors + classRefs,
  }
}

// ---------------------------------------------------------------------------
// String-in/string-out convenience wrapper
// ---------------------------------------------------------------------------

/**
 * String-in/string-out transform wrapper.
 * Creates an in-memory ts-morph project, applies all transforms, returns the result.
 *
 * If ts-morph throws during transformation (e.g., a manipulation error from an
 * unhandled code pattern), the original code is returned unchanged. This ensures
 * the vite plugin never crashes the build — the file simply runs un-transformed.
 */
export function transformCode(
  code: string,
  options?: { filename?: string; project?: Project }
): { code: string; changed: boolean } {
  try {
    const project = options?.project ?? new Project({
      useInMemoryFileSystem: true,
      // Syntax-only mode needs local binding symbols, not standard-library types.
      // Loading the libs for each file dominates alias resolution in this mode.
      skipLoadingLibFiles: true,
      compilerOptions: { strict: false },
    })
    const filename = options?.filename ?? 'transform.ts'
    const file = project.createSourceFile(filename, code, { overwrite: true })

    const typeChecker = options?.project
      ? project.getTypeChecker()
      : undefined

    const result = transformFile(file, typeChecker)
    const transformed = file.getFullText()

    // Clean up the source file from the project if we're reusing it
    if (options?.project) {
      project.removeSourceFile(file)
    }

    return {
      code: transformed,
      changed: result.totalChanges > 0,
    }
  } catch (err) {
    const filename = options?.filename ?? 'unknown'
    const message = err instanceof Error ? err.message : String(err)
    console.warn(`[zod-to-mini] Transform failed for ${filename}, returning original code: ${message}`)
    return { code, changed: false }
  }
}
