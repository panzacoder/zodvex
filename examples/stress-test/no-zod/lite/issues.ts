// Issue building, messages and errors for the Zod stand-in. Behaviour (and much
// of the logic) follows Zod 4.6.7 (MIT, Colin McDonnell), because the stand-in has to
// report exactly what real Zod reports.

type Any = any

export function parsedType(data: unknown): string {
  if (typeof data === 'number') return Number.isNaN(data) ? 'nan' : 'number'
  if (typeof data === 'object') {
    if (data === null) return 'null'
    if (Array.isArray(data)) return 'array'
    if (
      Object.getPrototypeOf(data) !== Object.prototype &&
      'constructor' in data &&
      data.constructor
    )
      return data.constructor.name
  }
  return typeof data
}

function primitive(value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'string') return `"${value}"`
  return `${value as Any}`
}

const UNITS: Record<string, string> = {
  string: 'characters',
  file: 'bytes',
  array: 'items',
  set: 'items',
  map: 'entries'
}

const FORMATS: Record<string, string> = {
  regex: 'input',
  email: 'email address',
  url: 'URL',
  uuid: 'UUID',
  datetime: 'ISO datetime',
  date: 'ISO date',
  time: 'ISO time',
  template_literal: 'input'
}

const typeName = (type: string, input?: unknown) => {
  if (type === 'number' && typeof input === 'number' && !Number.isFinite(input))
    return String(input)
  return type === 'nan' ? 'NaN' : type
}

export function localeMessage(iss: Any): string {
  switch (iss.code) {
    case 'invalid_type':
      return `Invalid input: expected ${typeName(iss.expected)}, received ${typeName(parsedType(iss.input), iss.input)}`
    case 'invalid_value':
      return iss.values.length === 1
        ? `Invalid input: expected ${primitive(iss.values[0])}`
        : `Invalid option: expected one of ${iss.values.map(primitive).join('|')}`
    case 'too_big': {
      const adj = iss.exact ? 'exactly ' : iss.inclusive ? '<=' : '<'
      const unit = UNITS[iss.origin]
      return unit
        ? `Too big: expected ${iss.origin ?? 'value'} to have ${adj}${iss.maximum} ${unit}`
        : `Too big: expected ${iss.origin ?? 'value'} to be ${adj}${iss.maximum}`
    }
    case 'too_small': {
      const adj = iss.exact ? 'exactly ' : iss.inclusive ? '>=' : '>'
      const unit = UNITS[iss.origin]
      return unit
        ? `Too small: expected ${iss.origin} to have ${adj}${iss.minimum} ${unit}`
        : `Too small: expected ${iss.origin} to be ${adj}${iss.minimum}`
    }
    case 'invalid_format':
      if (iss.format === 'starts_with') return `Invalid string: must start with "${iss.prefix}"`
      if (iss.format === 'ends_with') return `Invalid string: must end with "${iss.suffix}"`
      if (iss.format === 'includes') return `Invalid string: must include "${iss.includes}"`
      if (iss.format === 'regex') return `Invalid string: must match pattern ${iss.pattern}`
      return `Invalid ${FORMATS[iss.format] ?? iss.format}`
    case 'not_multiple_of':
      return `Invalid number: must be a multiple of ${iss.divisor}`
    case 'unrecognized_keys':
      return `Unrecognized key${iss.keys.length > 1 ? 's' : ''}: ${iss.keys.map(primitive).join(', ')}`
    case 'invalid_key':
      return `Invalid key in ${iss.origin}`
    case 'invalid_union':
      if (Array.isArray(iss.options) && iss.options.length > 0)
        return `Invalid discriminator value. Expected ${iss.options.map((o: Any) => `'${o}'`).join(' | ')}`
      return 'Invalid input'
    case 'invalid_element':
      return `Invalid value in ${iss.origin}`
    default:
      return 'Invalid input'
  }
}

const unwrap = (message: Any): string | undefined =>
  typeof message === 'string' ? message : message?.message

/** Turns a raw issue into the public one: drops internals, resolves the message. */
export function finalizeIssue(iss: Any, ctx?: Any): Any {
  const inst = iss.inst
  const isSchema = inst?._zod?.isSchema
  if (isSchema) {
    if (inst._zod.isCheck) iss.schema ??= inst
    else iss.schema = inst
  }
  const schemaError = iss.schema !== inst ? iss.schema?._zod.def?.error : undefined
  const message =
    iss.message ||
    (unwrap(inst?._zod?.def?.error?.(iss)) ??
      unwrap(schemaError?.(iss)) ??
      unwrap(ctx?.error?.(iss)) ??
      localeMessage(iss))
  const full: Any = {}
  for (const k of Object.keys(iss)) {
    if (
      k === 'inst' ||
      k === 'schema' ||
      k === 'continue' ||
      k === 'input' ||
      k === '__proto__'
    )
      continue
    full[k] = iss[k]
  }
  full.path ??= []
  full.message = message
  if (ctx?.reportInput) full.input = iss.input
  return full
}

export function prefixInto(target: Any[], path: PropertyKey, issues: Any[]): void {
  for (const iss of issues) {
    if (iss.path) iss.path.unshift(path)
    else iss.path = [path]
    target.push(iss)
  }
}

export function aborted(payload: Any, start = 0): boolean {
  if (payload.aborted === true) return true
  const issues = payload.issues
  for (let i = start; i < issues.length; i++) if (issues[i]?.continue !== true) return true
  return false
}

export function explicitlyAborted(payload: Any): boolean {
  if (payload.aborted === true) return true
  for (const iss of payload.issues) if (iss?.continue === false) return true
  return false
}

/** An issue raised through `addIssue` in a transform or superRefine. */
export function addIssue(payload: Any, issue: Any, inst: Any, stringInst: Any, dflt?: boolean) {
  if (typeof issue === 'string') {
    payload.issues.push({ message: issue, code: 'custom', input: payload.value, inst: stringInst })
    return
  }
  if (issue.fatal) issue.continue = false
  issue.code ??= 'custom'
  if (!('input' in issue)) issue.input = payload.value
  issue.inst ??= inst
  if (dflt !== undefined) issue.continue ??= dflt
  payload.issues.push({ ...issue })
}

const bigintReplacer = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)
const MESSAGE = {
  enumerable: true,
  configurable: true,
  get(this: Any) {
    return (this._zod.message ??= JSON.stringify(this._zod.def, bigintReplacer, 2))
  },
  set(this: Any, value: string) {
    this._zod.message = value
  }
}

const own = (inst: object, key: string, value: unknown) =>
  Object.defineProperty(inst, key, { value, enumerable: false, configurable: true, writable: true })

/** What `zod/v4/core`'s standalone functions throw. */
export class $ZodError extends Error {
  declare issues: Any[]
  declare _zod: Any
  constructor(issues: Any[]) {
    super()
    this.name = '$ZodError'
    own(this, '_zod', { def: issues, message: undefined })
    own(this, 'issues', issues)
    Object.defineProperty(this, 'message', MESSAGE)
  }
  override toString(): string {
    return this.message
  }
}

/** What schema methods and `zod`'s functions throw. */
export class ZodError extends $ZodError {
  constructor(issues: Any[]) {
    super(issues)
    this.name = 'ZodError'
  }
  format(mapper?: Any) {
    return formatError(this, mapper)
  }
  flatten(mapper?: Any) {
    return flattenError(this, mapper)
  }
  addIssue(issue: Any) {
    this.addIssues([issue])
  }
  addIssues(issues: Any[]) {
    this.issues.push(...issues)
    this.message = JSON.stringify(this.issues, bigintReplacer, 2)
  }
  get isEmpty() {
    return this.issues.length === 0
  }
}

export class $ZodAsyncError extends Error {
  constructor() {
    super('Encountered Promise during synchronous parse. Use .parseAsync() instead.')
  }
}

export class $ZodEncodeError extends Error {
  constructor(name: string) {
    super(`Encountered unidirectional transform during encode: ${name}`)
    this.name = 'ZodEncodeError'
  }
}

const put = (obj: Any, key: PropertyKey, value: unknown) =>
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true })
const has = (obj: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(obj, key)

export function flattenError(error: Any, mapper: Any = (iss: Any) => iss.message) {
  const fieldErrors: Any = {}
  const formErrors: Any[] = []
  for (const sub of error.issues) {
    if (sub.path.length === 0) formErrors.push(mapper(sub))
    else {
      const key = sub.path[0]
      if (!has(fieldErrors, key)) put(fieldErrors, key, [])
      fieldErrors[key].push(mapper(sub))
    }
  }
  return { formErrors, fieldErrors }
}

export function formatError(error: Any, mapper: Any = (iss: Any) => iss.message) {
  const root: Any = { _errors: [] }
  const visit = (issues: Any[], path: PropertyKey[]) => {
    for (const iss of issues) {
      const full = [...path, ...iss.path]
      if (iss.code === 'invalid_union' && iss.errors.length) {
        for (const errors of iss.errors) visit(errors, full)
      } else if (iss.code === 'invalid_key' || iss.code === 'invalid_element') {
        visit(iss.issues, full)
      } else if (full.length === 0) {
        root._errors.push(mapper(iss))
      } else {
        let curr = root
        for (let i = 0; i < full.length; i++) {
          const el = full[i] as PropertyKey
          const terminal = i === full.length - 1
          if (el === '_errors') {
            if (terminal) curr._errors.push(mapper(iss))
            continue
          }
          if (!has(curr, el)) put(curr, el, { _errors: [] })
          if (terminal) curr[el]._errors.push(mapper(iss))
          curr = curr[el]
        }
      }
    }
  }
  visit(error.issues, [])
  return root
}
