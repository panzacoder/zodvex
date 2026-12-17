// A small runtime with Zod's schema API, for code that ships to Convex.
//
// Behaviour follows Zod 4.6.7 (MIT, Colin McDonnell) value for value: the same inputs are
// accepted, the same outputs produced, the same issues reported, in both directions. It
// covers the surface zodvex and its largest app use, and throws on anything else. What
// makes it cheaper than Zod is that schemas are plain class instances whose behaviour lives on
// the prototype, so building one allocates two small objects and runs no setup.
//
// Not covered: JSON Schema output, locales other than English, cyclic input values (Convex
// values cannot be cyclic), `validate`, and the schema kinds listed at the end of this file.

import {
  $ZodAsyncError,
  $ZodEncodeError,
  $ZodError,
  aborted,
  addIssue,
  explicitlyAborted,
  finalizeIssue,
  prefixInto,
  ZodError
} from './issues'
import {
  cleanRegex,
  codePoints,
  deferShape,
  enumValues,
  escapeRegex,
  extend,
  isObject,
  isPlainObject,
  merge,
  mergeDefs,
  normalizeParams,
  omit,
  pick,
  rawShape,
  shallowClone,
  wrapShape
} from './util'

type Any = any
type Payload = { value: Any; issues: Any[]; aborted?: boolean; [key: string]: Any }
type Ctx = { async?: boolean; direction?: 'forward' | 'backward'; skipChecks?: boolean } & Any

// ---------------------------------------------------------------------------
// Registry

export class $ZodRegistry {
  _map = new WeakMap<object, Any>()
  _idmap = new Map<string, Any>()
  add(schema: Any, meta?: Any) {
    this._map.set(schema, meta)
    if (meta && typeof meta === 'object' && 'id' in meta) this._idmap.set(meta.id, schema)
    return this
  }
  clear() {
    this._map = new WeakMap()
    this._idmap = new Map()
    return this
  }
  remove(schema: Any) {
    const meta = this._map.get(schema)
    if (meta && typeof meta === 'object' && 'id' in meta) this._idmap.delete(meta.id)
    this._map.delete(schema)
    return this
  }
  get(schema: Any): Any {
    const parent = schema._zod.parent
    if (!parent) return this._map.get(schema)
    const inherited = { ...(this.get(parent) ?? {}) }
    delete inherited.id
    const full = { ...inherited, ...this._map.get(schema) }
    return Object.keys(full).length ? full : undefined
  }
  has(schema: Any) {
    return this._map.has(schema)
  }
}
export const registry = () => new $ZodRegistry()
export const globalRegistry: $ZodRegistry = ((globalThis as Any).__zod_globalRegistry ??=
  registry())

// ---------------------------------------------------------------------------
// Parsing entry points

const finish = (Err: Any, result: Payload, ctx: Ctx, callee: Any) => {
  if (result.issues.length) {
    const e = new Err(result.issues.map(iss => finalizeIssue(iss, ctx)))
    ;(Error as Any).captureStackTrace?.(e, callee)
    throw e
  }
  return result.value
}
const settle = (Err: Any, result: Payload, ctx: Ctx) => {
  if (!result.issues.length) return { success: true, data: result.value }
  let error: Any
  return {
    success: false,
    get error() {
      return (error ??= new Err(result.issues.map(iss => finalizeIssue(iss, ctx))))
    },
    set error(e) {
      error = e
    }
  }
}
const runSync = (schema: Any, value: unknown, ctx: Ctx): Payload => {
  const result = schema._zod.run({ value, issues: [] }, ctx)
  if (result instanceof Promise) throw new $ZodAsyncError()
  return result
}
const backward = (ctx?: Any) => ({ ...ctx, direction: 'backward' })

const entryPoints = (Err: Any) => {
  const parse: Any = (schema: Any, value: unknown, ctx?: Any, callee: Any = parse) => {
    const c = { ...ctx, async: false }
    return finish(Err, runSync(schema, value, c), c, callee)
  }
  const parseAsync: Any = async (schema: Any, value: unknown, ctx?: Any, callee: Any = parseAsync) => {
    const c = { ...ctx, async: true }
    return finish(Err, await schema._zod.run({ value, issues: [] }, c), c, callee)
  }
  const safeParse = (schema: Any, value: unknown, ctx?: Any) => {
    const c = { ...ctx, async: false }
    return settle(Err, runSync(schema, value, c), c)
  }
  const safeParseAsync = async (schema: Any, value: unknown, ctx?: Any) => {
    const c = { ...ctx, async: true }
    return settle(Err, await schema._zod.run({ value, issues: [] }, c), c)
  }
  const encode = (s: Any, v: unknown, ctx?: Any): Any => parse(s, v, backward(ctx), encode)
  const decode = (s: Any, v: unknown, ctx?: Any): Any => parse(s, v, ctx, decode)
  const encodeAsync = async (s: Any, v: unknown, ctx?: Any): Promise<Any> =>
    parseAsync(s, v, backward(ctx), encodeAsync)
  const decodeAsync = async (s: Any, v: unknown, ctx?: Any): Promise<Any> =>
    parseAsync(s, v, ctx, decodeAsync)
  return {
    parse,
    parseAsync,
    safeParse,
    safeParseAsync,
    encode,
    decode,
    encodeAsync,
    decodeAsync,
    safeEncode: (s: Any, v: unknown, ctx?: Any) => safeParse(s, v, backward(ctx)),
    safeDecode: safeParse,
    safeEncodeAsync: (s: Any, v: unknown, ctx?: Any) => safeParseAsync(s, v, backward(ctx)),
    safeDecodeAsync: safeParseAsync
  }
}
/** `zod/v4/core`'s functions throw `$ZodError`; schema methods and `zod`'s throw `ZodError`. */
export const coreEntryPoints = entryPoints($ZodError)
const classic = entryPoints(ZodError)
export const {
  parse,
  parseAsync,
  safeParse,
  safeParseAsync,
  encode,
  decode,
  encodeAsync,
  decodeAsync,
  safeEncode,
  safeDecode,
  safeEncodeAsync,
  safeDecodeAsync
} = classic

// ---------------------------------------------------------------------------
// Internals: what Zod keeps on `schema._zod`

class Internals {
  inst: Any
  def: Any
  parent: Any
  declare _bag: Any
  constructor(inst: Any, def: Any) {
    this.inst = inst
    this.def = def
    this.parent = undefined
  }
  get constr() {
    return this.inst.constructor
  }
  get isSchema() {
    return this.inst instanceof ZodType
  }
  get isCheck() {
    return this.inst instanceof $ZodCheck
  }
  get traits() {
    return traitsOf(this.inst.constructor)
  }
  get bag() {
    return (this._bag ??= {})
  }
  get version() {
    return { major: 4, minor: 6, patch: 7 }
  }
  get onattach(): Any[] {
    return this.inst._onattach ?? []
  }
  check(payload: Payload) {
    return this.inst._check(payload)
  }
  get optin() {
    return this.inst._optin()
  }
  get optout() {
    return this.inst._optout()
  }
  get values() {
    return this.inst._values()
  }
  get pattern() {
    return this.inst._pattern()
  }
  get propValues() {
    return this.inst._propValues()
  }
  parse(payload: Payload, ctx: Ctx) {
    return this.inst._parse(payload, ctx)
  }
  run(payload: Payload, ctx: Ctx): Any {
    return this.inst._run(payload, ctx)
  }
}

const traitCache = new Map<Any, Set<string>>()
function traitsOf(ctor: Any): Set<string> {
  let traits = traitCache.get(ctor)
  if (!traits) {
    traits = new Set()
    for (let c = ctor; c?.name; c = Object.getPrototypeOf(c)) {
      traits.add(c.name)
      if (!c.name.startsWith('$')) traits.add(`$${c.name}`)
    }
    if (ctor.prototype._isCheck) traits.add('$ZodCheck')
    traitCache.set(ctor, traits)
  }
  return traits
}

// ---------------------------------------------------------------------------
// Checks

export class $ZodCheck {
  declare _zod: Any
  declare _onattach: Any[] | undefined
  constructor(def: Any) {
    Object.defineProperty(this, '_zod', { value: new Internals(this, def) })
  }
  get _isCheck() {
    return true
  }
  _check(_payload: Payload): Any {}
  /** Some schemas (`refine`'s, `int()`, `email()`) are checks too. */
  static [Symbol.hasInstance](v: Any) {
    return v?._isCheck === true
  }
}

/** A check that is just a function, as `.superRefine()`, `.check(fn)` and `.trim()` make. */
class FunctionCheck extends $ZodCheck {
  fn: (payload: Payload) => Any
  constructor(def: Any, fn: (payload: Payload) => Any) {
    super(def)
    this.fn = fn
  }
  override _check(payload: Payload) {
    return this.fn(payload)
  }
}

const ORIGIN: Record<string, string> = { number: 'number', bigint: 'bigint', object: 'date' }
const hasKey = (key: string) => (p: Payload) =>
  p.value !== null && p.value !== undefined && p.value[key] !== undefined
const whenLength = hasKey('length')
const whenSize = hasKey('size')
const fail = (p: Payload, inst: Any, issue: Any) => {
  const raw = { ...issue, input: p.value, inst, continue: !inst._zod.def.abort }
  p.issues.push(raw)
}

type Test = (payload: Payload, def: Any, inst: Any) => void
/** A check whose behaviour depends only on its def. */
class BuiltInCheck extends $ZodCheck {
  test: Test
  constructor(def: Any, test: Test) {
    super(def)
    this.test = test
  }
  override _check(p: Payload) {
    this.test(p, this._zod.def, this)
  }
}

const bound =
  (upper: boolean): Test =>
  (p, def, inst) => {
    const v = p.value
    const b = def.value
    if (upper ? (def.inclusive ? v <= b : v < b) : def.inclusive ? v >= b : v > b) return
    const at = typeof b === 'object' ? b.getTime() : b
    fail(p, inst, {
      origin: ORIGIN[typeof v] ?? ORIGIN[typeof b],
      code: upper ? 'too_big' : 'too_small',
      [upper ? 'maximum' : 'minimum']: at,
      inclusive: def.inclusive
    })
  }
const below = bound(true)
const above = bound(false)
const compare = (value: Any, inclusive: boolean, upper: boolean, params?: Any) =>
  new BuiltInCheck(
    {
      check: upper ? 'less_than' : 'greater_than',
      ...normalizeParams(params),
      value,
      inclusive
    },
    upper ? below : above
  )
export const lt = (value: Any, params?: Any) => compare(value, false, true, params)
export const lte = (value: Any, params?: Any) => compare(value, true, true, params)
export const gt = (value: Any, params?: Any) => compare(value, false, false, params)
export const gte = (value: Any, params?: Any) => compare(value, true, false, params)

const multiple: Test = (p, def, inst) => {
  const v = p.value
  if (typeof v !== typeof def.value)
    throw new Error('Cannot mix number and bigint in multiple_of check.')
  let ok: boolean
  if (typeof v === 'bigint') ok = def.value !== BigInt(0) && v % def.value === BigInt(0)
  else {
    const ratio = v / def.value
    ok =
      Math.abs(ratio - Math.round(ratio)) < 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1) ||
      ratio - Math.round(ratio) === 0
  }
  if (!ok) fail(p, inst, { origin: typeof v, code: 'not_multiple_of', divisor: def.value })
}
export const multipleOf = (value: Any, params?: Any) =>
  new BuiltInCheck({ check: 'multiple_of', ...normalizeParams(params), value }, multiple)

const measured = (v: Any) => (typeof v === 'string' ? codePoints(v) : v.length)
const lengthOrigin = (v: Any) =>
  Array.isArray(v) ? 'array' : typeof v === 'string' ? 'string' : 'unknown'
const sizeOrigin = (v: Any) => (v instanceof Set ? 'set' : v instanceof Map ? 'map' : 'unknown')

const maxLen: Test = (p, def, inst) => {
  const v = p.value
  if (v.length <= def.maximum || measured(v) <= def.maximum) return
  fail(p, inst, {
    origin: lengthOrigin(v),
    code: 'too_big',
    maximum: def.maximum,
    inclusive: true
  })
}
const minLen: Test = (p, def, inst) => {
  if (measured(p.value) >= def.minimum) return
  fail(p, inst, {
    origin: lengthOrigin(p.value),
    code: 'too_small',
    minimum: def.minimum,
    inclusive: true
  })
}
const exactLen: Test = (p, def, inst) => {
  const n = measured(p.value)
  if (n === def.length) return
  fail(p, inst, {
    origin: lengthOrigin(p.value),
    ...(n > def.length
      ? { code: 'too_big', maximum: def.length }
      : { code: 'too_small', minimum: def.length }),
    inclusive: true,
    exact: true
  })
}
const sizeTest: Test = (p, def, inst) => {
  const n = p.value.size
  const origin = sizeOrigin(p.value)
  if (def.check === 'max_size') {
    if (n > def.maximum)
      fail(p, inst, { origin, code: 'too_big', maximum: def.maximum, inclusive: true })
  } else if (n < def.minimum) {
    fail(p, inst, { origin, code: 'too_small', minimum: def.minimum, inclusive: true })
  }
}
const sized = (check: string, test: Test, when: Any, params: Any, own: Any) => {
  const def = { check, ...normalizeParams(params), ...own }
  def.when ??= when
  return new BuiltInCheck(def, test)
}
export const maxLength = (maximum: number, params?: Any) =>
  sized('max_length', maxLen, whenLength, params, { maximum })
export const minLength = (minimum: number, params?: Any) =>
  sized('min_length', minLen, whenLength, params, { minimum })
export const length = (n: number, params?: Any) =>
  sized('length_equals', exactLen, whenLength, params, { length: n })
export const maxSize = (maximum: number, params?: Any) =>
  sized('max_size', sizeTest, whenSize, params, { maximum })
export const minSize = (minimum: number, params?: Any) =>
  sized('min_size', sizeTest, whenSize, params, { minimum })

const regexTest: Test = (p, def, inst) => {
  def.pattern.lastIndex = 0
  if (def.pattern.test(p.value)) return
  fail(p, inst, {
    origin: 'string',
    code: 'invalid_format',
    format: def.format,
    pattern: def.pattern.toString()
  })
}
const affix =
  (key: string, ok: (value: string, def: Any) => boolean): Test =>
  (p, def, inst) => {
    if (!ok(p.value, def))
      fail(p, inst, {
        origin: 'string',
        code: 'invalid_format',
        format: def.format,
        [key]: def[key]
      })
  }
const startsTest = affix('prefix', (v, def) => v.startsWith(def.prefix))
const endsTest = affix('suffix', (v, def) => v.endsWith(def.suffix))
const includesTest = affix('includes', (v, def) => v.includes(def.includes, def.position))
const stringCheck = (format: string, test: Test, params: Any, own: Any) =>
  new BuiltInCheck({ check: 'string_format', format, ...normalizeParams(params), ...own }, test)
export const regex = (pattern: RegExp, params?: Any) =>
  stringCheck('regex', regexTest, params, { pattern })
export const startsWith = (prefix: string, params?: Any) =>
  stringCheck('starts_with', startsTest, params, {
    prefix,
    pattern: new RegExp(`^${escapeRegex(prefix)}.*`)
  })
export const endsWith = (suffix: string, params?: Any) =>
  stringCheck('ends_with', endsTest, params, {
    suffix,
    pattern: new RegExp(`.*${escapeRegex(suffix)}$`)
  })
export const includes = (text: string, params?: Any) =>
  stringCheck('includes', includesTest, params, {
    includes: text,
    pattern: new RegExp(escapeRegex(text))
  })

export const overwrite = (tx: (value: Any) => Any) =>
  new FunctionCheck({ check: 'overwrite', tx }, p => {
    p.value = tx(p.value)
  })
export const trim = () => overwrite(v => v.trim())
export const toLowerCase = () => overwrite(v => v.toLowerCase())
export const toUpperCase = () => overwrite(v => v.toUpperCase())
export const normalize = (form?: string) => overwrite(v => v.normalize(form))

export const check = (fn: (payload: Any) => Any) => new FunctionCheck({ check: 'custom' }, fn)
export function superRefine(fn: (value: Any, ctx: Any) => Any, params?: Any) {
  const ch: FunctionCheck = new FunctionCheck(
    { check: 'custom', ...normalizeParams(params) },
    payload => {
      const def = ch._zod.def
      payload.addIssue = (issue: Any) => addIssue(payload, issue, ch, def, !def.abort)
      return fn(payload.value, payload)
    }
  )
  return ch
}

const attached = (name: string, data: Any) => {
  const ch = new $ZodCheck({ check: name })
  ch._onattach = [
    (inst: Any) => globalRegistry.add(inst, { ...(globalRegistry.get(inst) ?? {}), ...data })
  ]
  return ch
}
export const describe = (description: string) => attached('describe', { description })
export const meta = (data: Any) => attached('meta', data)

/** Runs `checks` in order, as Zod does: an aborting issue skips the rest, except for those with a
 * `when`, which only an explicit abort skips. */
function runChecks(inst: Any, checks: Any[], payload: Payload, ctx: Ctx): Any {
  let stopped = payload.issues.length > 0 || payload.aborted ? aborted(payload) : false
  let pending: Promise<void> | undefined
  const note = (from: number) => {
    const issues = payload.issues
    if (issues.length === from) return
    for (let i = from; i < issues.length; i++) issues[i].schema ??= inst
    if (!stopped) stopped = aborted(payload, from)
  }
  for (const ch of checks) {
    const z = ch._zod
    if (z.def.when) {
      if (explicitlyAborted(payload) || !z.def.when(payload)) continue
    } else if (stopped) continue
    const from = payload.issues.length
    const r = z.check(payload)
    if (r instanceof Promise && ctx?.async === false) throw new $ZodAsyncError()
    if (pending || r instanceof Promise) {
      pending = (pending ?? Promise.resolve()).then(async () => {
        await r
        note(from)
      })
    } else note(from)
  }
  return pending ? pending.then(() => payload) : payload
}

// ---------------------------------------------------------------------------
// Base schema

const bindable = [
  'parse',
  'parseAsync',
  'safeParse',
  'safeParseAsync',
  'encode',
  'decode',
  'encodeAsync',
  'decodeAsync',
  'safeEncode',
  'safeDecode',
  'safeEncodeAsync',
  'safeDecodeAsync'
] as const

export abstract class ZodType {
  declare _zod: Any
  constructor(def: Any) {
    Object.defineProperty(this, '_zod', { value: new Internals(this, def) })
    if (def.checks?.length) for (const ch of def.checks) for (const fn of ch._zod.onattach) fn(this)
  }

  // -- behaviour each kind overrides
  abstract _parse(payload: Payload, ctx: Ctx): Any
  _optin(): Any {}
  _optout(): Any {}
  _values(): Any {}
  _pattern(): Any {}
  _propValues(): Any {}
  /** The schema's own check, then the ones added to it. */
  _checks(): Any[] | undefined {
    const checks = this._zod.def.checks
    return checks?.length ? checks : undefined
  }

  _run(payload: Payload, ctx: Ctx): Any {
    const checks = this._checks()
    if (!checks || ctx.skipChecks) return this._parse(payload, ctx)
    if (ctx.direction === 'backward') {
      // Encoding: confirm the shape first, run checks on the runtime value, then encode.
      const canary = this._parse(
        { value: payload.value, issues: [] },
        { ...ctx, skipChecks: true }
      )
      const next = (c: Payload): Any => {
        if (aborted(c)) {
          c.aborted = true
          return c
        }
        const checked = runChecks(this, checks, payload, ctx)
        return checked instanceof Promise
          ? checked.then(p => this._parse(p, ctx))
          : this._parse(checked, ctx)
      }
      return canary instanceof Promise ? canary.then(next) : next(canary)
    }
    const result = this._parse(payload, ctx)
    if (result instanceof Promise) {
      if (ctx.async === false) throw new $ZodAsyncError()
      return result.then(r => runChecks(this, checks, r, ctx))
    }
    return runChecks(this, checks, result, ctx)
  }

  // -- public API
  get def() {
    return this._zod.def
  }
  get _def() {
    return this._zod.def
  }
  get type(): string {
    return this._zod.def.type
  }
  get description(): string | undefined {
    return globalRegistry.get(this)?.description
  }
  get '~standard'() {
    return {
      vendor: 'zod',
      version: 1,
      validate: (value: unknown) => {
        const out = (r: Payload, ctx: Ctx) =>
          r.issues.length
            ? { issues: r.issues.map(iss => finalizeIssue(iss, ctx)) }
            : { value: r.value }
        try {
          const ctx = { async: false }
          const r = this._run({ value, issues: [] }, ctx)
          if (!(r instanceof Promise)) return out(r, ctx)
        } catch {}
        const ctx = { async: true }
        return Promise.resolve(this._run({ value, issues: [] }, ctx)).then(r => out(r, ctx))
      }
    }
  }
  clone(def?: Any, params?: Any): Any {
    return clone(this, def, params)
  }
  check(...checks: Any[]): Any {
    const def = this._zod.def
    return this.clone(
      mergeDefs(def, {
        checks: [
          ...(def.checks ?? []),
          ...checks.map(ch => (typeof ch === 'function' ? check(ch) : ch))
        ]
      }),
      { parent: true }
    )
  }
  with(...checks: Any[]): Any {
    return this.check(...checks)
  }
  refine(fn: Any, params?: Any): Any {
    return this.check(refine(fn, params))
  }
  superRefine(fn: Any, params?: Any): Any {
    return this.check(superRefine(fn, params))
  }
  overwrite(fn: Any): Any {
    return this.check(overwrite(fn))
  }
  brand(): Any {
    return this
  }
  register(reg: Any, data: Any): Any {
    reg.add(this, data)
    return this
  }
  describe(description: string): Any {
    const copy = this.clone()
    globalRegistry.add(copy, { description })
    return copy
  }
  meta(...args: Any[]): Any {
    if (args.length === 0) return globalRegistry.get(this)
    const copy = this.clone()
    globalRegistry.add(copy, args[0])
    return copy
  }
  optional(): Any {
    return optional(this)
  }
  exactOptional(): Any {
    return exactOptional(this)
  }
  nullable(): Any {
    return nullable(this)
  }
  nullish(): Any {
    return optional(nullable(this))
  }
  nonoptional(params?: Any): Any {
    return nonoptional(this, params)
  }
  array(): Any {
    return array(this)
  }
  or(other: Any): Any {
    return union([this, other])
  }
  and(other: Any): Any {
    return intersection(this, other)
  }
  transform(fn: Any): Any {
    return pipe(this, transform(fn))
  }
  pipe(target: Any): Any {
    return pipe(this, target)
  }
  default(value: Any): Any {
    return _default(this, value)
  }
  prefault(value: Any): Any {
    return prefault(this, value)
  }
  catch(value: Any): Any {
    return _catch(this, value)
  }
  readonly(): Any {
    return readonly(this)
  }
  isOptional(): boolean {
    return safeParse(this, undefined).success
  }
  isNullable(): boolean {
    return safeParse(this, null).success
  }
  apply(fn: Any, ...args: Any[]): Any {
    return fn(this, ...args)
  }
  toJSONSchema(): never {
    return toJSONSchema()
  }
}
export interface ZodType extends Record<(typeof bindable)[number], (v: unknown, ctx?: Any) => Any> {}
// Read through a getter so a detached `const { parse } = schema` keeps working.
for (const name of bindable) {
  const fn = classic[name] as Any
  Object.defineProperty(ZodType.prototype, name, {
    configurable: true,
    get() {
      return (value: unknown, ctx?: Any) => fn(this, value, ctx)
    }
  })
}

export function clone(inst: Any, def?: Any, params?: Any): Any {
  const copy = new inst.constructor(def ?? inst._zod.def)
  if (!def || params?.parent) copy._zod.parent = inst
  return copy
}

const wrongType = (p: Payload, inst: Any, expected: string, extra?: Any) => {
  p.issues.push({ expected, code: 'invalid_type', input: p.value, inst, ...extra })
  return p
}

// ---------------------------------------------------------------------------
// Primitives

const ANY_STRING = /^[\s\S]{0,}$/
/** `z.email()` and friends are strings to `zod/v4/core` but not `instanceof z.ZodString`. */
export class $ZodString extends ZodType {
  override _parse(p: Payload) {
    if (this._zod.def.coerce)
      try {
        p.value = String(p.value)
      } catch {}
    return typeof p.value === 'string' ? p : wrongType(p, this, 'string')
  }
  override _pattern() {
    const def = this._zod.def
    if (def.pattern) return def.pattern
    let pattern = ANY_STRING
    for (const ch of def.checks ?? []) if (ch._zod.def.pattern) pattern = ch._zod.def.pattern
    return pattern
  }
  regex(pattern: RegExp, params?: Any): Any {
    return this.check(regex(pattern, params))
  }
  includes(text: string, params?: Any): Any {
    return this.check(includes(text, params))
  }
  startsWith(prefix: string, params?: Any): Any {
    return this.check(startsWith(prefix, params))
  }
  endsWith(suffix: string, params?: Any): Any {
    return this.check(endsWith(suffix, params))
  }
  min(n: number, params?: Any): Any {
    return this.check(minLength(n, params))
  }
  max(n: number, params?: Any): Any {
    return this.check(maxLength(n, params))
  }
  length(n: number, params?: Any): Any {
    return this.check(length(n, params))
  }
  nonempty(params?: Any): Any {
    return this.check(minLength(1, params))
  }
  trim(): Any {
    return this.check(trim())
  }
  normalize(form?: string): Any {
    return this.check(normalize(form))
  }
  toLowerCase(): Any {
    return this.check(toLowerCase())
  }
  toUpperCase(): Any {
    return this.check(toUpperCase())
  }
}
export class ZodString extends $ZodString {
  email(params?: Any): Any {
    return this.check(email(params))
  }
  url(params?: Any): Any {
    return this.check(url(params))
  }
  uuid(params?: Any): Any {
    return this.check(uuid(params))
  }
}

/** A schema that is also its own first check, as `z.email()` and `z.int()` are. */
const selfCheck = <T extends Any>(Base: T): T => {
  Object.defineProperty((Base as Any).prototype, '_isCheck', { value: true })
  return Base
}

export class ZodStringFormat extends $ZodString {
  override _checks() {
    return [this, ...(this._zod.def.checks ?? [])]
  }
  _check(p: Payload): Any {
    if (this._zod.def.pattern) regexTest(p, this._zod.def, this)
  }
}
selfCheck(ZodStringFormat)

const EMAIL =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/
const UUID =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/
const format = (name: string, params: Any, pattern?: RegExp) => {
  const def = {
    type: 'string',
    format: name,
    check: 'string_format',
    abort: false,
    ...normalizeParams(params)
  }
  if (pattern) def.pattern ??= pattern
  return def
}

export class ZodEmail extends ZodStringFormat {}
export const email = (params?: Any) => new ZodEmail(format('email', params, EMAIL))
export class ZodUUID extends ZodStringFormat {}
export function uuid(params?: Any) {
  const def = format('uuid', params)
  if (def.version) unsupported('uuid({ version })')
  def.pattern ??= UUID
  return new ZodUUID(def)
}

export class ZodURL extends ZodStringFormat {
  override _check(p: Payload) {
    const def = this._zod.def
    const bad = (extra?: Any) => fail(p, this, { code: 'invalid_format', format: 'url', ...extra })
    let parsed: URL
    let trimmed: string
    try {
      trimmed = p.value.trim()
      if (
        !def.normalize &&
        def.protocol?.source === '^https?$' &&
        !/^https?:\/\//i.test(trimmed)
      )
        return bad({ note: 'Invalid URL format' })
      parsed = new URL(trimmed)
    } catch {
      return bad()
    }
    const matches = (pattern: RegExp, text: string) => {
      pattern.lastIndex = 0
      return pattern.test(text)
    }
    if (def.hostname && !matches(def.hostname, parsed.hostname))
      bad({ note: 'Invalid hostname', pattern: def.hostname.source })
    if (def.protocol && !matches(def.protocol, parsed.protocol.replace(/:$/, '')))
      bad({ note: 'Invalid protocol', pattern: def.protocol.source })
    p.value = def.normalize ? parsed.href : trimmed.replace(/[\t\n\r]/g, '')
  }
}
export const url = (params?: Any) => new ZodURL(format('url', params))

const NUMBER = /^-?\d+(?:\.\d+)?$/
export class ZodNumber extends ZodType {
  override _parse(p: Payload) {
    if (this._zod.def.coerce)
      try {
        p.value = Number(p.value)
      } catch {}
    const v = p.value
    if (typeof v === 'number') {
      if (Number.isFinite(v)) return p
      return wrongType(p, this, 'number', { received: Number.isNaN(v) ? 'NaN' : String(v) })
    }
    return wrongType(p, this, 'number')
  }
  override _pattern() {
    return NUMBER
  }
  gt(n: number, params?: Any): Any {
    return this.check(gt(n, params))
  }
  gte(n: number, params?: Any): Any {
    return this.check(gte(n, params))
  }
  min(n: number, params?: Any): Any {
    return this.check(gte(n, params))
  }
  lt(n: number, params?: Any): Any {
    return this.check(lt(n, params))
  }
  lte(n: number, params?: Any): Any {
    return this.check(lte(n, params))
  }
  max(n: number, params?: Any): Any {
    return this.check(lte(n, params))
  }
  int(params?: Any): Any {
    return this.check(int(params))
  }
  safe(params?: Any): Any {
    return this.check(int(params))
  }
  positive(params?: Any): Any {
    return this.check(gt(0, params))
  }
  nonnegative(params?: Any): Any {
    return this.check(gte(0, params))
  }
  negative(params?: Any): Any {
    return this.check(lt(0, params))
  }
  nonpositive(params?: Any): Any {
    return this.check(lte(0, params))
  }
  multipleOf(n: number, params?: Any): Any {
    return this.check(multipleOf(n, params))
  }
  step(n: number, params?: Any): Any {
    return this.check(multipleOf(n, params))
  }
  finite(): Any {
    return this
  }
}
export class ZodNumberFormat extends ZodNumber {
  override _checks() {
    return [this, ...(this._zod.def.checks ?? [])]
  }
  _check(p: Payload) {
    const v = p.value
    if (!Number.isInteger(v)) {
      p.issues.push({
        expected: 'int',
        format: this._zod.def.format,
        code: 'invalid_type',
        continue: false,
        input: v,
        inst: this
      })
    } else if (!Number.isSafeInteger(v)) {
      const big = v > 0
      fail(p, this, {
        code: big ? 'too_big' : 'too_small',
        [big ? 'maximum' : 'minimum']: big ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER,
        note: 'Integers must be within the safe integer range.',
        origin: 'int',
        inclusive: true
      })
    }
  }
}
selfCheck(ZodNumberFormat)
export const int = (params?: Any) =>
  new ZodNumberFormat({
    type: 'number',
    check: 'number_format',
    abort: false,
    format: 'safeint',
    ...normalizeParams(params)
  })

export class ZodBoolean extends ZodType {
  override _parse(p: Payload) {
    if (this._zod.def.coerce) p.value = Boolean(p.value)
    return typeof p.value === 'boolean' ? p : wrongType(p, this, 'boolean')
  }
  override _pattern() {
    return /^(?:true|false)$/i
  }
}
export class ZodBigInt extends ZodType {
  override _parse(p: Payload) {
    if (this._zod.def.coerce)
      try {
        p.value = BigInt(p.value)
      } catch {}
    return typeof p.value === 'bigint' ? p : wrongType(p, this, 'bigint')
  }
  override _pattern() {
    return /^-?\d+n?$/
  }
  gt(n: bigint, params?: Any): Any {
    return this.check(gt(n, params))
  }
  gte(n: bigint, params?: Any): Any {
    return this.check(gte(n, params))
  }
  min(n: bigint, params?: Any): Any {
    return this.check(gte(n, params))
  }
  lt(n: bigint, params?: Any): Any {
    return this.check(lt(n, params))
  }
  lte(n: bigint, params?: Any): Any {
    return this.check(lte(n, params))
  }
  max(n: bigint, params?: Any): Any {
    return this.check(lte(n, params))
  }
  positive(params?: Any): Any {
    return this.check(gt(BigInt(0), params))
  }
  nonnegative(params?: Any): Any {
    return this.check(gte(BigInt(0), params))
  }
}
export class ZodSymbol extends ZodType {
  override _parse(p: Payload) {
    return typeof p.value === 'symbol' ? p : wrongType(p, this, 'symbol')
  }
}
export class ZodNull extends ZodType {
  override _parse(p: Payload) {
    return p.value === null ? p : wrongType(p, this, 'null')
  }
  override _values() {
    return new Set([null])
  }
  override _pattern() {
    return /^null$/i
  }
}
export class ZodUndefined extends ZodType {
  override _parse(p: Payload) {
    return p.value === undefined ? p : wrongType(p, this, 'undefined')
  }
  override _values() {
    return new Set([undefined])
  }
  override _pattern() {
    return /^undefined$/i
  }
}
export class ZodVoid extends ZodType {
  override _parse(p: Payload) {
    return p.value === undefined ? p : wrongType(p, this, 'void')
  }
}
export class ZodAny extends ZodType {
  override _parse(p: Payload) {
    return p
  }
}
export class ZodUnknown extends ZodType {
  override _parse(p: Payload) {
    return p
  }
}
export class ZodNever extends ZodType {
  override _parse(p: Payload) {
    return wrongType(p, this, 'never')
  }
}
export class ZodNaN extends ZodType {
  override _parse(p: Payload) {
    return typeof p.value === 'number' && Number.isNaN(p.value) ? p : wrongType(p, this, 'nan')
  }
}
export class ZodDate extends ZodType {
  override _parse(p: Payload) {
    if (this._zod.def.coerce)
      try {
        p.value = new Date(p.value)
      } catch {}
    const isDate = p.value instanceof Date
    if (isDate && !Number.isNaN(p.value.getTime())) return p
    return wrongType(p, this, 'date', isDate ? { received: 'Invalid Date' } : undefined)
  }
  min(d: Any, params?: Any): Any {
    return this.check(gte(d, params))
  }
  max(d: Any, params?: Any): Any {
    return this.check(lte(d, params))
  }
}

const simple =
  (Class: Any, type: string, extra?: Any) =>
  (params?: Any): Any =>
    new Class({ type, ...extra, ...normalizeParams(params) })
export const string = simple(ZodString, 'string')
export const number = (params?: Any) =>
  new ZodNumber({ type: 'number', checks: [], ...normalizeParams(params) })
export const boolean = simple(ZodBoolean, 'boolean')
export const bigint = simple(ZodBigInt, 'bigint')
export const symbol = simple(ZodSymbol, 'symbol')
export const date = simple(ZodDate, 'date')
export const never = simple(ZodNever, 'never')
export const nan = simple(ZodNaN, 'nan')
export const any = () => new ZodAny({ type: 'any' })
export const unknown = () => new ZodUnknown({ type: 'unknown' })
const _null = simple(ZodNull, 'null')
const _undefined = simple(ZodUndefined, 'undefined')
const _void = simple(ZodVoid, 'void')
export { _null as null, _undefined as undefined, _void as void }
const coerced = { coerce: true }
export const coerce = {
  string: simple(ZodString, 'string', coerced),
  number: simple(ZodNumber, 'number', { ...coerced, checks: [] }),
  boolean: simple(ZodBoolean, 'boolean', coerced),
  bigint: simple(ZodBigInt, 'bigint', coerced),
  date: simple(ZodDate, 'date', coerced)
}

export class ZodEnum extends ZodType {
  declare _set: Set<Any> | undefined
  override _parse(p: Payload) {
    if (this._values().has(p.value)) return p
    p.issues.push({
      code: 'invalid_value',
      values: enumValues(this._zod.def.entries),
      input: p.value,
      inst: this
    })
    return p
  }
  override _values(): Set<Any> {
    return (this._set ??= new Set(enumValues(this._zod.def.entries)))
  }
  override _pattern() {
    return alternatives(enumValues(this._zod.def.entries))
  }
  get enum() {
    return this._zod.def.entries
  }
  get options(): Any[] {
    return [...this._values()]
  }
  extract(values: Any[], params?: Any): Any {
    const entries: Any = {}
    for (const v of values) {
      if (!Object.keys(this.enum).includes(v)) throw new Error(`Key ${v} not found in enum`)
      entries[v] = this.enum[v]
    }
    return new ZodEnum({ ...this._zod.def, checks: [], ...normalizeParams(params), entries })
  }
  exclude(values: Any[], params?: Any): Any {
    const entries = { ...this.enum }
    for (const v of values) {
      if (!Object.keys(this.enum).includes(v)) throw new Error(`Key ${v} not found in enum`)
      delete entries[v]
    }
    return new ZodEnum({ ...this._zod.def, checks: [], ...normalizeParams(params), entries })
  }
}
const alternatives = (values: Any[]) =>
  new RegExp(
    values.length
      ? `^(${values.map(v => (v === null || v === undefined || v === false ? String(v) : escapeRegex(String(v)))).join('|')})$`
      : '^[^\\s\\S]$'
  )
const _enum = (values: Any, params?: Any) =>
  new ZodEnum({
    type: 'enum',
    entries: Array.isArray(values) ? Object.fromEntries(values.map(v => [v, v])) : values,
    ...normalizeParams(params)
  })
export { _enum as enum }
export const nativeEnum = _enum

export class ZodLiteral extends ZodType {
  declare _set: Set<Any> | undefined
  override _parse(p: Payload) {
    if (this._values().has(p.value)) return p
    p.issues.push({
      code: 'invalid_value',
      values: this._zod.def.values,
      input: p.value,
      inst: this
    })
    return p
  }
  override _values(): Set<Any> {
    return (this._set ??= new Set(this._zod.def.values))
  }
  override _pattern() {
    return alternatives(this._zod.def.values)
  }
  get values(): Set<Any> {
    return this._values()
  }
  get value() {
    if (this._zod.def.values.length > 1)
      throw new Error(
        'This schema contains multiple valid literal values. Use `.values` instead.'
      )
    return this._zod.def.values[0]
  }
}
export const literal = (value: Any, params?: Any) =>
  new ZodLiteral({
    type: 'literal',
    values: Array.isArray(value) ? value : [value],
    ...normalizeParams(params)
  })

// ---------------------------------------------------------------------------
// Containers

/** Zod rejects an oversized array, set or map before parsing its items. */
function overCap(inst: Any, p: Payload, size: number, ctx: Ctx): boolean {
  const checks = inst._zod.def.checks
  if (!checks?.length || ctx.skipChecks || ctx.direction === 'backward') return false
  for (const ch of checks) {
    const d = ch._zod.def
    if (!/_(length|size)$|_equals$/.test(d.check)) break
    const max = d.maximum ?? d.length ?? d.size
    if (max >= 0 && size > max && d.when(p)) {
      const from = p.issues.length
      ch._zod.check(p)
      p.issues[from].continue = false
      for (let i = from; i < p.issues.length; i++) p.issues[i].schema ??= inst
      return true
    }
  }
  return false
}

export class ZodArray extends ZodType {
  override _parse(p: Payload, ctx: Ctx) {
    const input = p.value
    if (!Array.isArray(input)) return wrongType(p, this, 'array')
    if (overCap(this, p, input.length, ctx)) return p
    const element = this._zod.def.element._zod
    const out = Array(input.length)
    p.value = out
    let pending: Promise<void>[] | undefined
    const put = (r: Payload, i: number) => {
      if (r.issues.length) prefixInto(p.issues, i, r.issues)
      out[i] = r.value
    }
    for (let i = 0; i < input.length; i++) {
      const r = element.run({ value: input[i], issues: [] }, ctx)
      if (r instanceof Promise) (pending ??= []).push(r.then(v => put(v, i)))
      else put(r, i)
    }
    return pending ? Promise.all(pending).then(() => p) : p
  }
  get element() {
    return this._zod.def.element
  }
  unwrap() {
    return this._zod.def.element
  }
  min(n: number, params?: Any): Any {
    return this.check(minLength(n, params))
  }
  max(n: number, params?: Any): Any {
    return this.check(maxLength(n, params))
  }
  length(n: number, params?: Any): Any {
    return this.check(length(n, params))
  }
  nonempty(params?: Any): Any {
    return this.check(minLength(1, params))
  }
}
export const array = (element: Any, params?: Any): ZodArray =>
  new ZodArray({ type: 'array', element, ...normalizeParams(params) })

/** Places one property's result, applying Zod's rules for absent keys. */
function putProperty(r: Payload, p: Payload, key: PropertyKey, input: Any, field: Any) {
  const present = key in input
  const optin = field.optin
  const optionalOut = field.optout === 'optional'
  if (!present && optionalOut && optin === 'optional') return
  if (r.issues.length) {
    if (optin !== undefined && optionalOut && !present) return
    prefixInto(p.issues, key, r.issues)
  }
  if (!present && optin === undefined) {
    if (!r.issues.length)
      p.issues.push({
        code: 'invalid_type',
        expected: 'nonoptional',
        input: undefined,
        path: [key]
      })
    return
  }
  if (r.value !== undefined) p.value[key] = r.value
  else if (present || (optin === 'defaulted' && !optionalOut)) p.value[key] = undefined
}

export class ZodObject extends ZodType {
  declare _keys: PropertyKey[] | undefined
  constructor(def: Any) {
    deferShape(def)
    super(def)
  }
  /** Own keys of the shape, checked once to be schemas. */
  _shapeKeys(): PropertyKey[] {
    if (!this._keys) {
      const shape = this._zod.def.shape
      const keys = Reflect.ownKeys(shape).filter(
        k => typeof k === 'symbol' || Object.prototype.propertyIsEnumerable.call(shape, k)
      )
      for (const k of keys)
        if (!shape[k]?._zod?.isSchema)
          throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`)
      this._keys = keys
    }
    return this._keys
  }
  override _parse(p: Payload, ctx: Ctx) {
    const keys = this._shapeKeys()
    const input = p.value
    if (!isObject(input)) return wrongType(p, this, 'object')
    const { shape, catchall } = this._zod.def
    p.value = {}
    let pending: Promise<void>[] | undefined
    const field = (key: PropertyKey, z: Any) => {
      const r = z.run({ value: input[key], issues: [] }, ctx)
      if (r instanceof Promise)
        (pending ??= []).push(r.then(v => putProperty(v, p, key, input, z)))
      else putProperty(r, p, key, input, z)
    }
    for (const key of keys) if (key !== '__proto__') field(key, shape[key]._zod)
    if (catchall) {
      const z = catchall._zod
      const isNever = z.def.type === 'never'
      let unrecognized: string[] | undefined
      for (const key in input) {
        if (Object.prototype.propertyIsEnumerable.call(shape, key)) continue
        if (isNever) (unrecognized ??= []).push(key)
        else if (key !== '__proto__') field(key, z)
      }
      if (unrecognized)
        p.issues.push({
          code: 'unrecognized_keys',
          keys: unrecognized,
          input,
          inst: this,
          continue: true
        })
    }
    return pending ? Promise.all(pending).then(() => p) : p
  }
  override _propValues() {
    const shape = this._zod.def.shape
    const out: Any = {}
    for (const key in shape) {
      const z = shape[key]._zod
      const values = z.values
      if (!values) continue
      const set = new Set(values)
      if (z.optin !== undefined) set.add(undefined)
      out[key] = set
    }
    return out
  }
  get shape() {
    return this._zod.def.shape
  }
  keyof(): Any {
    return _enum(Object.keys(this._zod.def.shape))
  }
  catchall(schema: Any): Any {
    return this.clone(mergeDefs(this._zod.def, { catchall: schema }))
  }
  passthrough(): Any {
    return this.catchall(unknown())
  }
  loose(): Any {
    return this.catchall(unknown())
  }
  strict(): Any {
    return this.catchall(never())
  }
  strip(): Any {
    return this.catchall(undefined)
  }
  extend(shape: Any): Any {
    return extend(this, shape, false)
  }
  safeExtend(shape: Any): Any {
    return extend(this, shape, true)
  }
  merge(other: Any): Any {
    return merge(this, other)
  }
  pick(mask: Any): Any {
    return pick(this, mask)
  }
  omit(mask: Any): Any {
    return omit(this, mask)
  }
  partial(mask?: Any): Any {
    return wrapShape(this, mask, optional, 'partial')
  }
  exactPartial(mask?: Any): Any {
    return wrapShape(this, mask, exactOptional, 'exactPartial')
  }
  required(mask?: Any): Any {
    return wrapShape(this, mask, v => nonoptional(v))
  }
}
export const object = (shape?: Any, params?: Any) =>
  new ZodObject({ type: 'object', shape: shape ?? {}, ...normalizeParams(params) })
export const strictObject = (shape: Any, params?: Any) =>
  new ZodObject({ type: 'object', shape, catchall: never(), ...normalizeParams(params) })
export const looseObject = (shape: Any, params?: Any) =>
  new ZodObject({ type: 'object', shape, catchall: unknown(), ...normalizeParams(params) })

function pickUnion(inst: Any, results: Payload[], p: Payload, ctx: Ctx): Payload {
  for (const r of results)
    if (r.issues.length === 0) {
      p.value = r.value
      return p
    }
  const usable = results.filter(r => !aborted(r))
  if (usable.length === 1) {
    const only = usable[0] as Payload
    p.value = only.value
    return only
  }
  p.issues.push({
    code: 'invalid_union',
    input: p.value,
    inst,
    errors: results.map(r => r.issues.map(iss => finalizeIssue(iss, ctx)))
  })
  return p
}

export class ZodUnion extends ZodType {
  override _parse(p: Payload, ctx: Ctx): Any {
    const options = this._zod.def.options
    if (options.length === 1) return options[0]._zod.run(p, ctx)
    const results: Any[] = []
    let async = false
    for (const option of options) {
      const r = option._zod.run({ value: p.value, issues: [] }, ctx)
      if (r instanceof Promise) async = true
      else if (r.issues.length === 0) return r
      results.push(r)
    }
    return async
      ? Promise.all(results).then(all => pickUnion(this, all, p, ctx))
      : pickUnion(this, results, p, ctx)
  }
  get options(): Any[] {
    return this._zod.def.options
  }
  override _optin() {
    let found: Any
    for (const o of this.options) {
      const optin = o._zod.optin
      if (optin === 'defaulted') return optin
      if (optin !== undefined) found = 'optional'
    }
    return found
  }
  override _optout() {
    return this.options.some(o => o._zod.optout === 'optional') ? 'optional' : undefined
  }
  override _values() {
    const all = new Set()
    for (const o of this.options) {
      const values = o._zod.values
      if (!values) return undefined
      for (const v of values) all.add(v)
    }
    return all
  }
  override _pattern() {
    const patterns = this.options.map(o => o._zod.pattern)
    return patterns.every(Boolean)
      ? new RegExp(`^(${patterns.map(p => cleanRegex(p.source)).join('|')})$`)
      : undefined
  }
}
export const union = (options: Any[], params?: Any) =>
  new ZodUnion({ type: 'union', options, ...normalizeParams(params) })

export class ZodDiscriminatedUnion extends ZodUnion {
  declare _map: Map<Any, Any> | undefined
  constructor(def: Any) {
    def.inclusive = false
    super(def)
    def.options.forEach((option: Any, i: number) => {
      const shape = rawShape(option._zod.def)
      if (shape && !Object.prototype.hasOwnProperty.call(shape, def.discriminator))
        throw new Error(`Invalid discriminated union option at index "${i}"`)
    })
  }
  _options(): Map<Any, Any> {
    if (this._map) return this._map
    const { options, discriminator } = this._zod.def
    const map = new Map()
    options.forEach((option: Any, i: number) => {
      const values = option._zod.propValues?.[discriminator]
      if (!values?.size) throw new Error(`Invalid discriminated union option at index "${i}"`)
      for (const v of values) {
        if (!map.has(v)) map.set(v, option)
        else if (v !== undefined) throw new Error(`Duplicate discriminator value "${String(v)}"`)
        else map.set(v, null)
      }
    })
    this._map = map
    return map
  }
  override _parse(p: Payload, ctx: Ctx): Any {
    const input = p.value
    if (!isObject(input)) {
      p.issues.push({ code: 'invalid_type', expected: 'object', input, inst: this })
      return p
    }
    const { discriminator, unionFallback } = this._zod.def
    const value = input[discriminator]
    const map = this._options()
    const option = map.get(value)
    if (option && (value !== undefined || ctx.direction !== 'backward'))
      return option._zod.run(p, ctx)
    if (unionFallback || ctx.direction === 'backward') return super._parse(p, ctx)
    p.issues.push({
      code: 'invalid_union',
      errors: [],
      note: 'No matching discriminator',
      discriminator,
      options: [...map.keys()].filter(v => map.get(v) !== null),
      input,
      path: [discriminator],
      inst: this
    })
    return p
  }
  override _propValues() {
    const { discriminator, unionFallback } = this._zod.def
    const out: Any = {}
    let absent = 0
    this.options.forEach((option, i) => {
      const pv = option._zod.propValues
      if (!pv || Object.keys(pv).length === 0)
        throw new Error(`Invalid discriminated union option at index "${i}"`)
      if (pv[discriminator]?.has(undefined)) absent++
      for (const k of Object.keys(pv)) {
        out[k] ??= new Set()
        for (const v of pv[k]) out[k].add(v)
      }
    })
    if (!unionFallback && absent > 1) out[discriminator]?.delete(undefined)
    return out
  }
}
export const discriminatedUnion = (discriminator: string, options: Any[], params?: Any) =>
  new ZodDiscriminatedUnion({
    type: 'union',
    options,
    discriminator,
    ...normalizeParams(params)
  })

type Merged = { valid: true; data: Any } | { valid: false; path: PropertyKey[] }
function mergeValues(a: Any, b: Any): Merged {
  if (a === b || (a instanceof Date && b instanceof Date && +a === +b))
    return { valid: true, data: a }
  if (isPlainObject(a) && isPlainObject(b)) {
    const data: Any = { ...a, ...b }
    for (const key of Object.keys(a)) {
      if (key === '__proto__' || !Object.prototype.propertyIsEnumerable.call(b, key)) continue
      const m = mergeValues(a[key], b[key])
      if (!m.valid) return { valid: false, path: [key, ...m.path] }
      data[key] = m.data
    }
    return { valid: true, data }
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    const data: Any[] = []
    for (let i = 0; i < a.length; i++) {
      const m = mergeValues(a[i], b[i])
      if (!m.valid) return { valid: false, path: [i, ...m.path] }
      data.push(m.data)
    }
    return { valid: true, data }
  }
  return { valid: false, path: [] }
}

export class ZodIntersection extends ZodType {
  override _parse(p: Payload, ctx: Ctx): Any {
    const { left, right } = this._zod.def
    const l = left._zod.run({ value: p.value, issues: [] }, ctx)
    const r = right._zod.run({ value: p.value, issues: [] }, ctx)
    return l instanceof Promise || r instanceof Promise
      ? Promise.all([l, r]).then(([a, b]) => intersect(p, a, b))
      : intersect(p, l, r)
  }
}
/** A key one side rejects is fine when the other side owns it. */
function intersect(p: Payload, left: Payload, right: Payload): Payload {
  const rejected = new Map<string, number>()
  const keyIssues = new Map<string, Any>()
  let unrecognized: Any
  for (const [side, r] of [
    [1, left],
    [2, right]
  ] as const)
    for (const iss of r.issues) {
      let keys: string[]
      if (iss.code === 'unrecognized_keys' && !iss.path?.length) {
        unrecognized ??= iss
        keys = iss.keys
      } else if (iss.code === 'invalid_key' && iss.origin === 'record' && iss.path?.length === 1) {
        const key = String(iss.path[0])
        if (!keyIssues.has(key)) keyIssues.set(key, iss)
        keys = [key]
      } else {
        p.issues.push(iss)
        continue
      }
      for (const k of keys) rejected.set(k, (rejected.get(k) ?? 0) | side)
    }
  const both = [...rejected].filter(([, sides]) => sides === 3).map(([k]) => k)
  const grouped = unrecognized ? both.filter(k => unrecognized.keys.includes(k)) : []
  if (grouped.length) p.issues.push({ ...unrecognized, keys: grouped })
  for (const k of both)
    if (!grouped.includes(k) && keyIssues.has(k)) p.issues.push(keyIssues.get(k))
  const merged = mergeValues(left.value, right.value)
  if (merged.valid) p.value = merged.data
  else if (!aborted(p))
    throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.path)}`)
  return p
}
export const intersection = (left: Any, right: Any) =>
  new ZodIntersection({ type: 'intersection', left, right })

export class ZodRecord extends ZodType {
  get keyType() {
    return this._zod.def.keyType
  }
  get valueType() {
    return this._zod.def.valueType
  }
  override _parse(p: Payload, ctx: Ctx): Any {
    const input = p.value
    if (!isPlainObject(input)) return wrongType(p, this, 'record')
    const { keyType, valueType, partial, mode } = this._zod.def
    const out: Any = {}
    p.value = out
    let pending: Promise<void>[] | undefined
    let unrecognized: Any[] | undefined
    const keyRun = (value: Any): Payload => {
      const r = keyType._zod.run({ value, issues: [] }, ctx)
      if (r instanceof Promise)
        throw new Error('Async schemas not supported in object keys currently')
      return r
    }
    const value = (key: Any, outKey: Any) => {
      if (outKey === '__proto__') return
      const put = (r: Payload) => {
        if (r.issues.length) prefixInto(p.issues, key, r.issues)
        out[outKey] = r.value
      }
      const r = valueType._zod.run({ value: input[key], issues: [] }, ctx)
      if (r instanceof Promise) (pending ??= []).push(r.then(put))
      else put(r)
    }
    const badKey = (key: Any, r: Payload) =>
      p.issues.push({
        code: 'invalid_key',
        origin: 'record',
        issues: r.issues.map(iss => finalizeIssue(iss, ctx)),
        input: key,
        path: [key],
        inst: this
      })
    const values = keyType._zod.values
    if (values && !partial) {
      // The key schema lists its keys, so every one of them is required.
      const known = new Set()
      for (const key of values) {
        if (typeof key !== 'string' && typeof key !== 'number' && typeof key !== 'symbol') continue
        known.add(typeof key === 'number' ? String(key) : key)
        if (key === '__proto__') continue
        const r = keyRun(key)
        if (r.issues.length) badKey(key, r)
        else value(key, r.value)
      }
      for (const key in input) {
        if (known.has(key)) continue
        if (mode !== 'loose') (unrecognized ??= []).push(key)
        else if (key !== '__proto__') out[key] = input[key]
      }
    } else {
      for (const key of Reflect.ownKeys(input)) {
        if (key === '__proto__' || !Object.prototype.propertyIsEnumerable.call(input, key))
          continue
        let r = keyRun(key)
        if (r.issues.length && typeof key === 'string' && NUMBER.test(key)) {
          const retry = keyRun(Number(key))
          if (retry.issues.length === 0) r = retry
        }
        if (!r.issues.length) value(key, r.value)
        else if (mode === 'loose') out[key] = input[key]
        else if (values) (unrecognized ??= []).push(key)
        else badKey(key, r)
      }
    }
    if (unrecognized)
      p.issues.push({
        code: 'unrecognized_keys',
        input,
        inst: this,
        keys: unrecognized,
        continue: true
      })
    return pending ? Promise.all(pending).then(() => p) : p
  }
}
export function record(keyType: Any, valueType?: Any, params?: Any) {
  const single = !valueType?._zod
  return new ZodRecord({
    type: 'record',
    keyType: single ? string() : keyType,
    valueType: single ? keyType : valueType,
    ...normalizeParams(single ? valueType : params)
  })
}
export const partialRecord = (keyType: Any, valueType: Any, params?: Any) =>
  new ZodRecord({ type: 'record', keyType, valueType, ...normalizeParams(params), partial: true })
export const looseRecord = (keyType: Any, valueType: Any, params?: Any) =>
  new ZodRecord({ type: 'record', keyType, valueType, mode: 'loose', ...normalizeParams(params) })

export class ZodTuple extends ZodType {
  _from(test: (z: Any) => boolean): number {
    const items = this._zod.def.items
    for (let i = items.length - 1; i >= 0; i--) if (!test(items[i]._zod)) return i + 1
    return 0
  }
  override _parse(p: Payload, ctx: Ctx): Any {
    const input = p.value
    if (!Array.isArray(input)) return wrongType(p, this, 'tuple')
    const { items, rest } = this._zod.def
    const out: Any[] = []
    p.value = out
    const needed = this._from(z => z.optin !== undefined)
    const optionalFrom = this._from(z => z.optout === 'optional')
    const bounds = { inclusive: true, input, inst: this, origin: 'array' }
    if (!rest) {
      if (input.length < needed) {
        p.issues.push({ code: 'too_small', minimum: needed, ...bounds })
        return p
      }
      if (input.length > items.length)
        p.issues.push({ code: 'too_big', maximum: items.length, ...bounds })
    }
    const results: Any[] = []
    let async = false
    const total = rest ? Math.max(items.length, input.length) : items.length
    for (let i = 0; i < total; i++) {
      const r = (items[i] ?? rest)._zod.run({ value: input[i], issues: [] }, ctx)
      if (r instanceof Promise) async = true
      results.push(r)
    }
    const place = (all: Payload[]) => {
      const put = (i: number) => {
        const r = all[i] as Payload
        if (r.issues.length) prefixInto(p.issues, i, r.issues)
        out[i] = r.value
      }
      for (let i = items.length; i < total; i++) put(i)
      for (let i = 0; i < items.length; i++) {
        if (i >= input.length && i >= optionalFrom) {
          if (items[i]._zod.optin === 'optional' || all[i]?.issues.length) {
            out.length = i
            break
          }
        }
        put(i)
      }
      for (let i = out.length - 1; i >= input.length; i--) {
        if (items[i]._zod.optout !== 'optional' || out[i] !== undefined) break
        out.length = i
      }
      return p
    }
    return async ? Promise.all(results).then(place) : place(results)
  }
  rest(schema: Any): Any {
    return this.clone({ ...this._zod.def, rest: schema })
  }
}
export function tuple(items: Any[], restOrParams?: Any, params?: Any) {
  const hasRest = restOrParams instanceof ZodType
  return new ZodTuple({
    type: 'tuple',
    items,
    rest: hasRest ? restOrParams : null,
    ...normalizeParams(hasRest ? params : restOrParams)
  })
}

const isPropertyKey = (k: unknown): k is PropertyKey =>
  typeof k === 'string' || typeof k === 'number' || typeof k === 'symbol'

export class ZodMap extends ZodType {
  get keyType() {
    return this._zod.def.keyType
  }
  get valueType() {
    return this._zod.def.valueType
  }
  override _parse(p: Payload, ctx: Ctx): Any {
    const input = p.value
    if (!(input instanceof Map)) return wrongType(p, this, 'map')
    if (overCap(this, p, input.size, ctx)) return p
    const out = new Map()
    p.value = out
    let pending: Promise<void>[] | undefined
    const put = (key: Any, k: Payload, v: Payload) => {
      const report = (r: Payload, extra: Any) => {
        if (!r.issues.length) return
        if (isPropertyKey(key)) prefixInto(p.issues, key, r.issues)
        else
          p.issues.push({
            ...extra,
            input,
            inst: this,
            issues: r.issues.map(iss => finalizeIssue(iss, ctx))
          })
      }
      report(k, { code: 'invalid_key', origin: 'map' })
      report(v, { origin: 'map', code: 'invalid_element', key })
      out.set(k.value, v.value)
    }
    for (const [key, value] of input) {
      const k = this.keyType._zod.run({ value: key, issues: [] }, ctx)
      const v = this.valueType._zod.run({ value, issues: [] }, ctx)
      if (k instanceof Promise || v instanceof Promise)
        (pending ??= []).push(Promise.all([k, v]).then(([a, b]) => put(key, a, b)))
      else put(key, k, v)
    }
    return pending ? Promise.all(pending).then(() => p) : p
  }
  min(n: number, params?: Any): Any {
    return this.check(minSize(n, params))
  }
  max(n: number, params?: Any): Any {
    return this.check(maxSize(n, params))
  }
  nonempty(params?: Any): Any {
    return this.check(minSize(1, params))
  }
}
export const map = (keyType: Any, valueType: Any, params?: Any) =>
  new ZodMap({ type: 'map', keyType, valueType, ...normalizeParams(params) })

export class ZodSet extends ZodType {
  override _parse(p: Payload, ctx: Ctx): Any {
    const input = p.value
    if (!(input instanceof Set)) return wrongType(p, this, 'set')
    if (overCap(this, p, input.size, ctx)) return p
    const out = new Set()
    p.value = out
    let pending: Promise<void>[] | undefined
    const put = (r: Payload) => {
      p.issues.push(...r.issues)
      out.add(r.value)
    }
    for (const value of input) {
      const r = this._zod.def.valueType._zod.run({ value, issues: [] }, ctx)
      if (r instanceof Promise) (pending ??= []).push(r.then(put))
      else put(r)
    }
    return pending ? Promise.all(pending).then(() => p) : p
  }
  min(n: number, params?: Any): Any {
    return this.check(minSize(n, params))
  }
  max(n: number, params?: Any): Any {
    return this.check(maxSize(n, params))
  }
  nonempty(params?: Any): Any {
    return this.check(minSize(1, params))
  }
}
export const set = (valueType: Any, params?: Any) =>
  new ZodSet({ type: 'set', valueType, ...normalizeParams(params) })

// ---------------------------------------------------------------------------
// Wrappers

const after = (r: Any, fn: (payload: Payload) => Any) => (r instanceof Promise ? r.then(fn) : fn(r))

/** A schema around one inner schema; by default it shares the inner's facts. */
abstract class Wrapper extends ZodType {
  get _inner() {
    return this._zod.def.innerType._zod
  }
  override _values(): Any {
    return this._inner.values
  }
  unwrap() {
    return this._zod.def.innerType
  }
}

export class ZodOptional extends Wrapper {
  override _parse(p: Payload, ctx: Ctx): Any {
    const inner = this._inner
    if (p.value !== undefined) return inner.run(p, ctx)
    if (inner.optin !== 'defaulted') return p
    return after(inner.run({ value: undefined, issues: [] }, ctx), r => {
      p.value = r.issues.length ? undefined : r.value
      return p
    })
  }
  override _optin(): Any {
    return this._inner.optin === 'defaulted' ? 'defaulted' : 'optional'
  }
  override _optout() {
    return 'optional'
  }
  override _values(): Any {
    const values = this._inner.values
    return values ? new Set([...values, undefined]) : undefined
  }
  override _pattern() {
    const pattern = this._inner.pattern
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : undefined
  }
}
export const optional = (innerType: Any) => new ZodOptional({ type: 'optional', innerType })

export class ZodExactOptional extends ZodOptional {
  override _parse(p: Payload, ctx: Ctx): Any {
    return this._inner.run(p, ctx)
  }
  override _values(): Any {
    return this._inner.values
  }
  override _pattern() {
    return this._inner.pattern
  }
}
export const exactOptional = (innerType: Any) =>
  new ZodExactOptional({ type: 'optional', innerType })

export class ZodNullable extends Wrapper {
  override _parse(p: Payload, ctx: Ctx): Any {
    return p.value === null ? p : this._inner.run(p, ctx)
  }
  override _optin(): Any {
    return this._inner.optin
  }
  override _optout(): Any {
    return this._inner.optout
  }
  override _values(): Any {
    const values = this._inner.values
    return values ? new Set([...values, null]) : undefined
  }
  override _pattern() {
    const pattern = this._inner.pattern
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : undefined
  }
}
export const nullable = (innerType: Any) => new ZodNullable({ type: 'nullable', innerType })
export const nullish = (innerType: Any) => optional(nullable(innerType))

const withDefault = (type: string, innerType: Any, value: Any) => ({
  type,
  innerType,
  get defaultValue() {
    return typeof value === 'function' ? value() : shallowClone(value)
  }
})
export class ZodDefault extends Wrapper {
  override _parse(p: Payload, ctx: Ctx): Any {
    if (ctx.direction === 'backward') return this._inner.run(p, ctx)
    const def = this._zod.def
    if (p.value === undefined) {
      p.value = def.defaultValue
      return p
    }
    return after(this._inner.run(p, ctx), r => {
      if (r.value === undefined) r.value = def.defaultValue
      return r
    })
  }
  override _optin() {
    return 'defaulted'
  }
  removeDefault() {
    return this._zod.def.innerType
  }
}
export const _default = (innerType: Any, value: Any) =>
  new ZodDefault(withDefault('default', innerType, value))

export class ZodPrefault extends Wrapper {
  override _parse(p: Payload, ctx: Ctx): Any {
    if (ctx.direction !== 'backward' && p.value === undefined) p.value = this._zod.def.defaultValue
    return this._inner.run(p, ctx)
  }
  override _optin() {
    return 'defaulted'
  }
}
export const prefault = (innerType: Any, value: Any) =>
  new ZodPrefault(withDefault('prefault', innerType, value))

export class ZodNonOptional extends Wrapper {
  override _parse(p: Payload, ctx: Ctx): Any {
    return after(this._inner.run(p, ctx), r => {
      if (!r.issues.length && r.value === undefined)
        r.issues.push({ code: 'invalid_type', expected: 'nonoptional', input: undefined, inst: this })
      return r
    })
  }
  override _values(): Any {
    const values = this._inner.values
    return values ? new Set([...values].filter(v => v !== undefined)) : undefined
  }
}
export const nonoptional = (innerType: Any, params?: Any) =>
  new ZodNonOptional({ type: 'nonoptional', innerType, ...normalizeParams(params) })

export class ZodCatch extends Wrapper {
  override _parse(p: Payload, ctx: Ctx): Any {
    if (ctx.direction === 'backward') return this._inner.run(p, ctx)
    return after(this._inner.run({ value: p.value, issues: [] }, ctx), r => {
      p.value = r.issues.length
        ? this._zod.def.catchValue({
            ...r,
            value: p.value,
            error: { issues: r.issues.map(iss => finalizeIssue(iss, ctx)) },
            input: p.value
          })
        : r.value
      return p
    })
  }
  override _optin(): Any {
    return this._inner.optin === 'defaulted' ? 'defaulted' : 'optional'
  }
  override _optout(): Any {
    return this._inner.optout
  }
  removeCatch() {
    return this._zod.def.innerType
  }
}
export const _catch = (innerType: Any, value: Any) =>
  new ZodCatch({
    type: 'catch',
    innerType,
    catchValue: typeof value === 'function' ? value : () => value
  })
export { _catch as catch }

export class ZodReadonly extends Wrapper {
  override _parse(p: Payload, ctx: Ctx): Any {
    const r = this._inner.run(p, ctx)
    if (ctx.direction === 'backward') return r
    return after(r, out => {
      out.value = Object.freeze(out.value)
      return out
    })
  }
  override _optin(): Any {
    return this._inner.optin
  }
  override _optout(): Any {
    return this._inner.optout
  }
  override _propValues(): Any {
    return this._inner.propValues
  }
}
export const readonly = (innerType: Any) => new ZodReadonly({ type: 'readonly', innerType })

export class ZodLazy extends ZodType {
  get _inner(): Any {
    const def = this._zod.def
    return (def._cachedInner ??= def.getter())._zod
  }
  override _parse(p: Payload, ctx: Ctx): Any {
    return this._inner.run(p, ctx)
  }
  override _optin(): Any {
    return this._inner.optin
  }
  override _optout(): Any {
    return this._inner.optout
  }
  override _pattern(): Any {
    return this._inner.pattern
  }
  override _propValues(): Any {
    return this._inner.propValues
  }
  unwrap() {
    return this._zod.def.getter()
  }
}
export const lazy = (getter: () => Any) => new ZodLazy({ type: 'lazy', getter })

// ---------------------------------------------------------------------------
// Transforms, pipes and codecs

export class ZodTransform extends ZodType {
  override _parse(p: Payload, ctx: Ctx): Any {
    if (ctx.direction === 'backward') throw new $ZodEncodeError('ZodTransform')
    const def = this._zod.def
    p.addIssue = (issue: Any) => addIssue(p, issue, this, def)
    const put = (value: Any) => {
      p.value = value
      return p
    }
    const out = def.transform(p.value, p)
    return out instanceof Promise ? out.then(put) : put(out)
  }
  override _optin() {
    return 'optional'
  }
}
export const transform = (fn: Any) => new ZodTransform({ type: 'transform', transform: fn })

export class ZodPipe extends ZodType {
  get in() {
    return this._zod.def.in
  }
  get out() {
    return this._zod.def.out
  }
  override _parse(p: Payload, ctx: Ctx): Any {
    const { in: a, out: b } = this._zod.def
    const [first, second] = ctx.direction === 'backward' ? [b, a] : [a, b]
    return after(first._zod.run(p, ctx), r => {
      if (r.issues.some(iss => iss.code !== 'unrecognized_keys')) {
        r.aborted = true
        return r
      }
      return second._zod.run({ value: r.value, issues: r.issues }, ctx)
    })
  }
  override _values(): Any {
    return this.in._zod.values
  }
  override _optin(): Any {
    return this.in._zod.optin
  }
  override _optout(): Any {
    return this.out._zod.optout
  }
  override _propValues(): Any {
    return this.in._zod.propValues
  }
}
export const pipe = (in_: Any, out: Any) => new ZodPipe({ type: 'pipe', in: in_, out })

export class ZodPreprocess extends ZodPipe {}
export const preprocess = (fn: Any, schema: Any) =>
  new ZodPreprocess({ type: 'pipe', in: transform(fn), out: schema })

export class ZodCodec extends ZodPipe {
  override _parse(p: Payload, ctx: Ctx): Any {
    const def = this._zod.def
    const back = ctx.direction === 'backward'
    const stop = (r: Payload) => {
      r.aborted = true
      return r
    }
    return after((back ? def.out : def.in)._zod.run(p, ctx), r => {
      if (r.issues.length) return stop(r)
      const value = back ? def.reverseTransform(r.value, r) : def.transform(r.value, r)
      const next = (v: Any) =>
        r.issues.length
          ? stop(r)
          : (back ? def.in : def.out)._zod.run({ value: v, issues: r.issues }, ctx)
      return value instanceof Promise ? value.then(next) : next(value)
    })
  }
}
export const codec = (in_: Any, out: Any, params: Any) =>
  new ZodCodec({
    type: 'pipe',
    in: in_,
    out,
    transform: params.decode,
    reverseTransform: params.encode
  })

export class ZodCustom extends ZodType {
  override _parse(p: Payload) {
    return p
  }
  override _checks() {
    return [this, ...(this._zod.def.checks ?? [])]
  }
  _check(p: Payload): Any {
    const def = this._zod.def
    const input = p.value
    const judge = (ok: unknown) => {
      if (ok) return
      const issue: Any = {
        code: 'custom',
        input,
        inst: this,
        path: [...(def.path ?? [])],
        continue: !def.abort
      }
      if (def.params) issue.params = def.params
      p.issues.push(issue)
    }
    const r = def.fn(input)
    if (r instanceof Promise) return r.then(judge)
    judge(r)
  }
}
selfCheck(ZodCustom)
export function custom(fn?: Any, params?: Any) {
  const norm = normalizeParams(params)
  norm.abort ??= true
  return new ZodCustom({ type: 'custom', check: 'custom', fn: fn ?? (() => true), ...norm })
}
export const refine = (fn: Any, params?: Any) =>
  new ZodCustom({ type: 'custom', check: 'custom', fn, ...normalizeParams(params) })

class InstanceOf extends ZodCustom {
  override _check(p: Payload) {
    const def = this._zod.def
    if (p.value instanceof def.Class) return
    p.issues.push({
      code: 'invalid_type',
      expected: def.Class.name,
      input: p.value,
      inst: this,
      path: [...(def.path ?? [])]
    })
  }
}
const _instanceof = (Class: Any, params?: Any) =>
  new InstanceOf({
    type: 'custom',
    check: 'custom',
    fn: (v: unknown) => v instanceof Class,
    abort: true,
    ...normalizeParams(params),
    Class
  })
export { _instanceof as instanceof }

// ---------------------------------------------------------------------------
// Template literals

/** A leaf's pattern, narrowed by its own checks. */
function leafPattern(schema: Any): string | undefined {
  const def = schema._zod.def
  let pattern = def.pattern
  let isInt = !!def.format?.includes('int')
  let minimum: number | undefined
  let maximum: number | undefined
  for (const { _zod } of def.checks ?? []) {
    const d = _zod.def
    if (d.pattern) pattern = d.pattern
    isInt ||= !!d.format?.includes('int')
    const lo = d.minimum ?? d.length
    const hi = d.maximum ?? d.length
    if (lo !== undefined && (minimum === undefined || lo > minimum)) minimum = lo
    if (hi !== undefined && (maximum === undefined || hi < maximum)) maximum = hi
  }
  if (pattern) return pattern.source
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) return '(?!)'
  if (minimum !== undefined || maximum !== undefined)
    return `^[\\s\\S]{${minimum ?? 0},${maximum ?? ''}}$`
  const own = schema._zod.pattern?.source
  return isInt && schema instanceof ZodNumber ? '^-?\\d+$' : own
}
function partPattern(schema: Any): string | undefined {
  const { def } = schema._zod
  const own = schema._zod.pattern?.source
  const inner = def.innerType ?? (def.type === 'lazy' ? def.getter() : undefined)
  if (inner) {
    const before = inner._zod.pattern?.source
    const after = partPattern(inner)
    return own && before && after && after !== before
      ? own.replace(cleanRegex(before), () => cleanRegex(after))
      : own
  }
  if (def.options) {
    const sources = def.options.map(partPattern)
    if (sources.every(Boolean)) return `^(${sources.map(cleanRegex).join('|')})$`
  }
  return leafPattern(schema)
}
export class ZodTemplateLiteral extends ZodType {
  constructor(def: Any) {
    super(def)
    const source = def.parts.map((part: Any) => {
      if (typeof part === 'object' && part !== null) {
        const pattern = partPattern(part)
        if (!pattern)
          throw new Error(
            `Invalid template literal part, no pattern found: ${part.constructor.name}`
          )
        return cleanRegex(pattern)
      }
      if (typeof part === 'function') throw new Error(`Invalid template literal part: ${part}`)
      return escapeRegex(`${part}`)
    })
    Object.defineProperty(def, '_cachedPattern', {
      value: new RegExp(`^${source.join('')}$`),
      enumerable: false
    })
  }
  override _pattern() {
    return this._zod.def._cachedPattern
  }
  override _parse(p: Payload) {
    if (typeof p.value !== 'string') return wrongType(p, this, 'string')
    const { def, pattern } = this._zod
    if (!pattern.test(p.value))
      p.issues.push({
        input: p.value,
        inst: this,
        code: 'invalid_format',
        format: def.format ?? 'template_literal',
        pattern: pattern.source
      })
    return p
  }
}
export const templateLiteral = (parts: Any[], params?: Any): Any =>
  new ZodTemplateLiteral({ type: 'template_literal', parts, ...normalizeParams(params) })

// ---------------------------------------------------------------------------
// Left out: these exist so `instanceof` works, and fail loudly when built.

function unsupported(what: string): never {
  throw new Error(`${what} is not supported by the Zod stand-in that runs on Convex`)
}
export const toJSONSchema = (): never => unsupported('toJSONSchema')

const missing = (name: string): Any => {
  const Class = class extends ZodType {
    constructor() {
      unsupported(name)
      super({})
    }
    override _parse() {}
  }
  return Object.defineProperty(Class, 'name', { value: name })
}
export const ZodFile = missing('ZodFile')
export const ZodPromise = missing('ZodPromise')
export const ZodFunction = missing('ZodFunction')
export const file = () => unsupported('file')
export const promise = () => unsupported('promise')
