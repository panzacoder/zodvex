/**
 * Throwaway probe, not a compiler: emits Zod-free decode/encode JavaScript for the handful of
 * schema kinds the import-floor fixture uses, and throws on anything else. It exists to measure
 * the ceiling of compiling Zod away. `emit.test.ts` checks it against live Zod.
 *
 * Generated functions return INVALID instead of building an error, so the caller can hand the
 * value to the real schema (loaded lazily) and get Zod's own error. Same contract as `z.withParser`.
 */
import type { $ZodType } from 'zod/v4/core'

type Direction = 'decode' | 'encode'
const DATE_BRAND = Symbol.for('zodvex.zxDate')

export function emit(schema: $ZodType, direction: Direction): string {
  let counter = 0
  const lines: string[] = []
  const fail = 'return INVALID'
  const visit = (node: any, input: string): string => {
    const def = node._zod.def
    if (node._tableName) {
      lines.push(`if (typeof ${input} !== 'string' || ${input}.length === 0) ${fail}`)
      return input
    }
    if (def[DATE_BRAND]) {
      if (direction === 'decode') {
        lines.push(`if (typeof ${input} !== 'number' || !Number.isFinite(${input})) ${fail}`)
        // Like zx.date, an out-of-range timestamp decodes to an Invalid Date rather than failing.
        return `new Date(${input})`
      }
      lines.push(`if (!(${input} instanceof Date) || Number.isNaN(${input}.getTime())) ${fail}`)
      return `${input}.getTime()`
    }
    if (def.checks?.length) throw new Error(`probe emitter: checks on ${def.type}`)
    const out = `v${counter++}`
    switch (def.type) {
      case 'string': case 'boolean':
        lines.push(`if (typeof ${input} !== '${def.type}') ${fail}`)
        return input
      case 'number':
        lines.push(`if (typeof ${input} !== 'number' || !Number.isFinite(${input})) ${fail}`)
        return input
      case 'enum':
        lines.push(`if (!(${Object.values(def.entries).map(value => `${input} === ${JSON.stringify(value)}`).join(' || ')})) ${fail}`)
        return input
      case 'optional': case 'nullable': {
        const empty = def.type === 'optional' ? 'undefined' : 'null'
        lines.push(`let ${out} = ${input}`, `if (${input} !== ${empty}) {`)
        const inner = visit(def.innerType, input)
        lines.push(`${out} = ${inner}`, '}')
        return out
      }
      case 'array': {
        const item = `v${counter++}`
        lines.push(`if (!Array.isArray(${input})) ${fail}`, `const ${out} = []`, `for (const ${item} of ${input}) {`)
        const inner = visit(def.element, item)
        lines.push(`${out}.push(${inner})`, '}')
        return out
      }
      case 'object': {
        if (def.catchall) throw new Error('probe emitter: catchall')
        lines.push(`if (typeof ${input} !== 'object' || ${input} === null || Array.isArray(${input})) ${fail}`, `const ${out} = {}`)
        for (const [key, child] of Object.entries<any>(def.shape)) {
          const value = `v${counter++}`
          lines.push(`const ${value} = ${input}[${JSON.stringify(key)}]`)
          const result = visit(child, value)
          const assign = `${out}[${JSON.stringify(key)}] = ${result}`
          lines.push(child._zod.def.type === 'optional' ? `if (${JSON.stringify(key)} in ${input}) ${assign}` : assign)
        }
        return out
      }
      default: throw new Error(`probe emitter: ${def.type}`)
    }
  }
  const result = visit(schema, 'input')
  return `(input) => {\n${lines.map(line => `  ${line}`).join('\n')}\n  return ${result}\n}`
}
