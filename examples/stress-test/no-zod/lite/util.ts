// Object-shape helpers for the Zod stand-in. Follows Zod 4.6.7's `core/util.js` (MIT).

type Any = any

export const isObject = (v: unknown): v is Record<PropertyKey, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function isPlainObject(o: Any): boolean {
  if (!isObject(o)) return false
  const ctor = o.constructor as Any
  if (ctor === undefined || typeof ctor !== 'function') return true
  const prot = ctor.prototype
  return isObject(prot) && Object.prototype.hasOwnProperty.call(prot, 'isPrototypeOf')
}

export function normalizeParams(params: Any): Any {
  if (!params) return {}
  if (typeof params === 'string') return { error: () => params }
  if (params.message !== undefined) {
    if (params.error !== undefined)
      throw new Error('Cannot specify both `message` and `error` params')
    params.error = params.message
  }
  delete params.message
  if (typeof params.error === 'string') return { ...params, error: () => params.error }
  return params
}

export function shallowClone(o: Any): Any {
  if (isPlainObject(o)) return { ...o }
  if (Array.isArray(o)) return [...o]
  if (o instanceof Map) return new Map(o)
  if (o instanceof Set) return new Set(o)
  return o
}

export function enumValues(entries: Any): Any[] {
  const numeric = Object.values(entries).filter(v => typeof v === 'number')
  return Object.entries(entries)
    .filter(([k]) => numeric.indexOf(+k) === -1)
    .map(([, v]) => v)
}

export const cleanRegex = (source: string) =>
  source.slice(source.startsWith('^') ? 1 : 0, source.endsWith('$') ? -1 : undefined)
export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Merges defs while keeping accessors (a deferred `shape`, a factory `defaultValue`). */
export function mergeDefs(...defs: Any[]): Any {
  const merged = {}
  for (const def of defs) Object.assign(merged, Object.getOwnPropertyDescriptors(def))
  return Object.defineProperties({}, merged)
}

const define = (target: Any, key: PropertyKey, value: unknown) =>
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  })

/** Makes `def.shape` a copy taken on first read, so shapes with self-referencing getters work. */
export function deferShape(def: Any): void {
  const desc = Object.getOwnPropertyDescriptor(def, 'shape')
  const source = desc?.get ? (desc.get as Any).raw : (def.shape ?? {})
  if (!source) return
  const get: Any = () => {
    const copy = { ...source }
    Object.defineProperty(def, 'shape', { value: copy })
    get.raw = copy
    return copy
  }
  get.raw = source
  Object.defineProperty(def, 'shape', { get })
}

/** The shape without running its getters. */
export function rawShape(def: Any): Any {
  const desc = Object.getOwnPropertyDescriptor(def, 'shape')
  return desc?.get ? (desc.get as Any).raw : desc?.value
}
const sourceShape = (schema: Any) => rawShape(schema._zod.def) ?? schema._zod.def.shape

function defer(target: Any, key: PropertyKey, getter: () => Any) {
  Object.defineProperty(target, key, {
    get() {
      const value = getter()
      define(this, key, value)
      return value
    },
    enumerable: true,
    configurable: true
  })
}
const put = (target: Any, key: PropertyKey, value: unknown) => {
  if (key in target) define(target, key, value)
  else target[key] = value
}

function mirrorShape(
  target: Any,
  source: Any,
  keys: PropertyKey[],
  wrap?: (value: Any, key: PropertyKey) => Any
) {
  const raw = sourceShape(source)
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(raw, key)
    if (!desc?.enumerable) continue
    if (desc.get)
      defer(target, key, () => {
        const value = source._zod.def.shape[key]
        return wrap ? wrap(value, key) : value
      })
    else put(target, key, wrap ? wrap(desc.value, key) : desc.value)
  }
}

const shapeKeys = (schema: Any) => Reflect.ownKeys(sourceShape(schema))

function maskedKeys(schema: Any, mask: Any): PropertyKey[] {
  const raw = sourceShape(schema)
  const keys: PropertyKey[] = []
  for (const key of Reflect.ownKeys(mask)) {
    if (!Object.getOwnPropertyDescriptor(raw, key)?.enumerable)
      throw new Error(`Unrecognized key: "${String(key)}"`)
    if (mask[key]) keys.push(key)
  }
  return keys
}

function rejectChecks(schema: Any, name: string) {
  if (schema._zod.def.checks?.length)
    throw new Error(`.${name}() cannot be used on object schemas containing refinements`)
}
const reshape = (schema: Any, shape: Any, extra: Any = { checks: [] }) =>
  schema.clone(mergeDefs(schema._zod.def, { shape, ...extra }))

export function pick(schema: Any, mask: Any) {
  rejectChecks(schema, 'pick')
  const shape = {}
  mirrorShape(shape, schema, maskedKeys(schema, mask))
  return reshape(schema, shape)
}

export function omit(schema: Any, mask: Any) {
  rejectChecks(schema, 'omit')
  const omitted = new Set(maskedKeys(schema, mask))
  const shape = {}
  mirrorShape(
    shape,
    schema,
    shapeKeys(schema).filter(key => !omitted.has(key))
  )
  return reshape(schema, shape)
}

export function extend(schema: Any, incoming: Any, safe: boolean) {
  if (!isPlainObject(incoming))
    throw new Error(`Invalid input to ${safe ? 'safeExtend' : 'extend'}: expected a plain object`)
  if (!safe && schema._zod.def.checks?.length) {
    const existing = sourceShape(schema)
    for (const key of Reflect.ownKeys(incoming))
      if (Object.getOwnPropertyDescriptor(existing, key) !== undefined)
        throw new Error(
          'Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.'
        )
  }
  const shape: Any = {}
  mirrorShape(shape, schema, shapeKeys(schema))
  for (const key of Reflect.ownKeys(incoming)) {
    const desc = Object.getOwnPropertyDescriptor(incoming, key)
    if (!desc?.enumerable) continue
    if (desc.get) defer(shape, key, () => incoming[key])
    else put(shape, key, desc.value)
  }
  return reshape(schema, shape, {})
}

export function merge(a: Any, b: Any) {
  if (!b?._zod?.def)
    throw new Error(
      'Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.'
    )
  if (a._zod.def.checks?.length)
    throw new Error(
      '.merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.'
    )
  const shape = {}
  mirrorShape(shape, a, shapeKeys(a))
  mirrorShape(shape, b, shapeKeys(b))
  return a.clone(
    mergeDefs(a._zod.def, {
      shape,
      get catchall() {
        return b._zod.def.catchall
      },
      checks: b._zod.def.checks ?? []
    })
  )
}

export function wrapShape(
  schema: Any,
  mask: Any,
  wrap: (value: Any) => Any,
  partialName?: string
) {
  if (partialName) rejectChecks(schema, partialName)
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined
  const shape = {}
  mirrorShape(shape, schema, shapeKeys(schema), (value, key) =>
    selected && !selected.has(key) ? value : wrap(value)
  )
  return reshape(schema, shape, partialName ? { checks: [] } : {})
}

const surrogate = /[\uD800-\uDBFF]/
/** String length in Unicode code points, which is how Zod measures `.min()` and `.max()`. */
export function codePoints(s: string): number {
  if (!surrogate.test(s)) return s.length
  let count = s.length
  for (let i = 0; i < s.length - 1; i++)
    if ((s.charCodeAt(i) & 0xfc00) === 0xd800 && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      count--
      i++
    }
  return count
}
