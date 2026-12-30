import { describe, it, expect } from 'vitest'
import { Project } from 'ts-morph'
import * as full from 'zod'
import * as mini from 'zod/mini'
import { transformFile, transformCode, findInternalPropertyAccess } from './transforms'

function transform(code: string): string {
  const project = new Project({ useInMemoryFileSystem: true })
  const file = project.createSourceFile('test.ts', code)
  transformFile(file)
  // Strip the auto-injected `import { z } from 'zod/mini'` so these unit
  // tests can keep asserting against the bare transformed expression.
  // Real callers WANT the import — the test contract just predates it.
  return file
    .getFullText()
    .replace(/^import\s*\{\s*z\s*\}\s*from\s*"zod\/mini";\s*\n+/, '')
    .trim()
}

describe('transformWrappers', () => {
  it('.optional() → z.optional()', () => {
    expect(transform('z.string().optional()')).toBe('z.optional(z.string())')
  })

  it('.nullable() → z.nullable()', () => {
    expect(transform('z.number().nullable()')).toBe('z.nullable(z.number())')
  })

  it('chains: .nullable().optional()', () => {
    expect(transform('z.string().nullable().optional()')).toBe('z.optional(z.nullable(z.string()))')
  })

  it('nested in object', () => {
    const input = `z.object({ name: z.string().optional() })`
    const expected = `z.object({ name: z.optional(z.string()) })`
    expect(transform(input)).toBe(expected)
  })

  it('does not touch z.optional() functional form', () => {
    expect(transform('z.optional(z.string())')).toBe('z.optional(z.string())')
  })

  it('does not touch .optional(defaultValue) with args', () => {
    // .optional() with args is a different API
    expect(transform('schema.optional("default")')).toBe('schema.optional("default")')
  })
})

describe('transformChecks', () => {
  it('.email() → .check(z.email())', () => {
    expect(transform('z.string().email()')).toBe('z.string().check(z.email())')
  })

  it('.email(msg) preserves message', () => {
    expect(transform('z.string().email("bad")')).toBe('z.string().check(z.email("bad"))')
  })

  it('.uuid() → .check(z.uuid())', () => {
    expect(transform('z.string().uuid()')).toBe('z.string().check(z.uuid())')
  })

  it('.int() → .check(z.int())', () => {
    expect(transform('z.number().int()')).toBe('z.number().check(z.int())')
  })

  it('.positive() → .check(z.positive())', () => {
    expect(transform('z.number().positive()')).toBe('z.number().check(z.positive())')
  })

  it('.min(n) on string → .check(z.minLength(n))', () => {
    expect(transform('z.string().min(1)')).toBe('z.string().check(z.minLength(1))')
  })

  it('.max(n) on string → .check(z.maxLength(n))', () => {
    expect(transform('z.string().max(10)')).toBe('z.string().check(z.maxLength(10))')
  })

  it('.min(n) on number → .check(z.gte(n))', () => {
    expect(transform('z.number().min(0)')).toBe('z.number().check(z.gte(0))')
  })

  it('.max(n) on number → .check(z.lte(n))', () => {
    expect(transform('z.number().max(100)')).toBe('z.number().check(z.lte(100))')
  })

  it('does NOT convert .startsWith() on non-schema expressions', () => {
    // String.prototype.startsWith — should not be converted
    expect(transform('name.startsWith("foo")')).toBe('name.startsWith("foo")')
  })

  it('does NOT convert .includes() on non-schema expressions', () => {
    expect(transform('arr.includes(item)')).toBe('arr.includes(item)')
  })

  it('does NOT convert z.email() (namespace call)', () => {
    expect(transform('z.email()')).toBe('z.email()')
  })

  it('does NOT convert z.string() constructor', () => {
    expect(transform('z.string()')).toBe('z.string()')
  })

  it('does NOT convert zx.date() constructor', () => {
    expect(transform('zx.date()')).toBe('zx.date()')
  })
})

describe('transformMethods', () => {
  it('.describe(str) → .check(z.describe(str))', () => {
    expect(transform('z.string().describe("a name")')).toBe('z.string().check(z.describe("a name"))')
  })

  it('.pipe(other) → z.pipe(schema, other)', () => {
    expect(transform('z.string().pipe(z.number())')).toBe('z.pipe(z.string(), z.number())')
  })

  it('.transform(fn) → z.pipe(schema, z.transform(fn))', () => {
    expect(transform('z.string().transform(v => parseInt(v))')).toBe('z.pipe(z.string(), z.transform(v => parseInt(v)))')
  })

  it('.refine(fn, opts) → .check(z.refine(fn, opts))', () => {
    const input = `z.string().refine(v => v.length > 0, { message: "Required" })`
    const expected = `z.string().check(z.refine(v => v.length > 0, { message: "Required" }))`
    expect(transform(input)).toBe(expected)
  })

  it('does NOT convert z.transform() namespace call', () => {
    expect(transform('z.transform(v => v)')).toBe('z.transform(v => v)')
  })

  it('does NOT convert z.describe() namespace call', () => {
    expect(transform('z.describe("name")')).toBe('z.describe("name")')
  })

  it('does NOT convert .toString() (Object.prototype method)', () => {
    // Previously crashed because `"toString" in { default: "_default" }` was true
    // due to prototype chain lookup
    expect(transform('num.toString()')).toBe('num.toString()')
  })
})

describe('transformClassRefs', () => {
  it('z.ZodError → $ZodError', () => {
    const input = `import { z } from 'zod'\nfoo instanceof z.ZodError`
    const result = transform(input)
    expect(result).toContain('instanceof $ZodError')
    expect(result).toContain("import { $ZodError } from")
  })

  it('z.ZodObject → z.ZodMiniObject', () => {
    const input = `import { z } from 'zod'\nfoo instanceof z.ZodObject`
    const result = transform(input)
    expect(result).toContain('instanceof z.ZodMiniObject')
  })

  it('z.ZodTypeAny → z.ZodMiniType (runtime usage)', () => {
    const input = `import { z } from 'zod'\nfoo instanceof z.ZodTypeAny`
    const result = transform(input)
    expect(result).toContain('instanceof z.ZodMiniType')
  })

  it('z.ZodType in type annotation → z.ZodMiniType', () => {
    const input = `import { z } from 'zod'\nfunction validate(schema: z.ZodType) { return schema }`
    const result = transform(input)
    expect(result).toContain('schema: z.ZodMiniType')
  })

  it('z.ZodRawShape in type annotation → $ZodShape', () => {
    const input = `import { z } from 'zod'\nfunction makeObj(shape: z.ZodRawShape) { return z.object(shape) }`
    const result = transform(input)
    expect(result).toContain('shape: $ZodShape')
  })

  it('z.ZodTypeAny in generic constraint → z.ZodMiniType', () => {
    const input = `import { z } from 'zod'\nfunction wrap<T extends z.ZodTypeAny>(s: T) { return s }`
    const result = transform(input)
    expect(result).toContain('extends z.ZodMiniType')
  })

  it('z.ZodObject in type alias → z.ZodMiniObject', () => {
    const input = `import { z } from 'zod'\ntype MySchema = z.ZodObject<any>`
    const result = transform(input)
    expect(result).toContain('z.ZodMiniObject<any>')
  })
})

describe('transformMethods — object methods', () => {
  it('.partial() on z.object() → z.partial(schema)', () => {
    expect(transform('z.object({ a: z.string() }).partial()')).toBe('z.partial(z.object({ a: z.string() }))')
  })

  it('.extend(shape) on z.object() → z.extend(schema, shape)', () => {
    expect(transform('z.object({ a: z.string() }).extend({ foo: z.string() })')).toBe('z.extend(z.object({ a: z.string() }), { foo: z.string() })')
  })

  it('.pick(keys) on z.object() → z.pick(schema, keys)', () => {
    expect(transform('z.object({ a: z.string() }).pick({ a: true })')).toBe('z.pick(z.object({ a: z.string() }), { a: true })')
  })

  it('.omit(keys) on z.object() → z.omit(schema, keys)', () => {
    expect(transform('z.object({ a: z.string(), b: z.number() }).omit({ b: true })')).toBe('z.omit(z.object({ a: z.string(), b: z.number() }), { b: true })')
  })

  it('.catchall(schema) on z.object() → z.catchall(schema, catchallSchema)', () => {
    expect(transform('z.object({ a: z.string() }).catchall(z.string())')).toBe('z.catchall(z.object({ a: z.string() }), z.string())')
  })

  it('.default(val) → z._default(schema, val)', () => {
    expect(transform('z.string().default("hello")')).toBe('z._default(z.string(), "hello")')
  })
})

describe('type-aware ambiguous methods', () => {
  it('does NOT transform codec.pick() without type checker (ambiguous)', () => {
    // Without type info, ambiguous methods require isLikelySchemaExpr
    expect(transform('codec.pick({ name: true })')).toBe('codec.pick({ name: true })')
  })

  it('does NOT transform myObj.extend() without type checker (ambiguous)', () => {
    expect(transform('myObj.extend({ foo: 1 })')).toBe('myObj.extend({ foo: 1 })')
  })

  it('still transforms z.object().pick() without type checker (schema expr)', () => {
    expect(transform('z.object({ a: z.string() }).pick({ a: true })')).toBe('z.pick(z.object({ a: z.string() }), { a: true })')
  })

  it('leaves unknown pipe receivers alone', () => {
    expect(transform('schema.pipe(z.number())')).toBe('schema.pipe(z.number())')
  })

  it('leaves unknown brand receivers alone', () => {
    expect(transform('schema.brand("Email")')).toBe('schema.brand("Email")')
  })

  it('transforms .extend() on variable assigned from z.object()', () => {
    const input = `import { z } from 'zod'\nconst base = z.object({ a: z.string() })\nbase.extend({ b: z.number() })`
    const result = transform(input)
    expect(result).toContain('z.extend(base, { b: z.number() })')
  })

  it('transforms .extend() on variable assigned from z.omit()', () => {
    const input = `import { z } from 'zod'\nconst base = z.omit(z.object({ a: z.string(), b: z.number() }), { b: true })\nbase.extend({ c: z.boolean() })`
    const result = transform(input)
    expect(result).toContain('z.extend(base, { c: z.boolean() })')
  })

  it('transforms .pick() on variable assigned from z.partial()', () => {
    const input = `import { z } from 'zod'\nconst partial = z.partial(z.object({ a: z.string(), b: z.number() }))\npartial.pick({ a: true })`
    const result = transform(input)
    expect(result).toContain('z.pick(partial, { a: true })')
  })

  it('does NOT transform .extend() on unknown variable', () => {
    expect(transform('unknownVar.extend({ foo: 1 })')).toBe('unknownVar.extend({ foo: 1 })')
  })
})

describe('transformConstructorReplacements', () => {
  it('.passthrough() → z.looseObject()', () => {
    expect(transform('z.object({ name: z.string() }).passthrough()')).toBe('z.looseObject({ name: z.string() })')
  })

  it('.strict() → z.strictObject()', () => {
    expect(transform('z.object({ name: z.string() }).strict()')).toBe('z.strictObject({ name: z.string() })')
  })

  it('handles multiline shape', () => {
    const input = `z.object({\n  name: z.string()\n}).passthrough()`
    const result = transform(input)
    expect(result).toContain('z.looseObject(')
    expect(result).toContain('name: z.string()')
  })

  it('does NOT convert non-z.object().passthrough()', () => {
    expect(transform('schema.passthrough()')).toBe('schema.passthrough()')
  })

  it('does NOT convert non-z.object().strict()', () => {
    expect(transform('schema.strict()')).toBe('schema.strict()')
  })

  it('handles chained: z.object(shape).passthrough().optional()', () => {
    expect(transform('z.object({ a: z.string() }).passthrough().optional()')).toBe('z.optional(z.looseObject({ a: z.string() }))')
  })

  it('.datetime() → z.iso.datetime()', () => {
    expect(transform('z.string().datetime()')).toBe('z.iso.datetime()')
  })

  it('.datetime(opts) → z.iso.datetime(opts)', () => {
    expect(transform('z.string().datetime({ offset: true })')).toBe('z.iso.datetime({ offset: true })')
  })

  it('does NOT convert .datetime() on non-z.string() receiver', () => {
    expect(transform('schema.datetime()')).toBe('schema.datetime()')
  })
})

describe('findObjectOnlyMethods (warnings)', () => {
  it('warns for unsupported date min/max without rewriting the bounds', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const source = `import { z } from 'zod';
const earliest = z.date().min(new Date(0));
const latest = z.date().max(new Date(1));`
    const file = project.createSourceFile('test.ts', source)
    const result = transformFile(file)
    expect(result.objectOnlyWarnings).toEqual([
      { line: 2, method: 'min', text: 'z.date().min(new Date(0))' },
      { line: 3, method: 'max', text: 'z.date().max(new Date(1))' },
    ])
    expect(file.getFullText()).toBe(source)
    expect(result.totalChanges).toBe(0)
  })

  it('warns for date bounds resolved through type evidence', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', `declare const schema: {
      _zod: { def: { type: 'date' } };
      min(value: Date): unknown;
      max(value: Date): unknown;
    };
    schema.min(new Date(0)); schema.max(new Date(1));`)
    const result = transformFile(file, project.getTypeChecker())
    expect(result.objectOnlyWarnings.map(warning => warning.method)).toEqual(['min', 'max'])
  })

  it('keeps date-bound warnings scoped to schema receivers', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', `import { z } from 'zod';
      const date = z.date(); const alias = date;
      alias.min(new Date(0));
      function sibling(alias) { alias.max(value); }
      function shadow(z) { z.date().min(value); }
      z.date().parse(value).max(other);
      Math.min(1, 2); z.min(value);
      z.string().min(1); z.number().max(2);`)
    const result = transformFile(file)
    expect(result.objectOnlyWarnings.map(warning => warning.text)).toEqual(['alias.min(new Date(0))'])
  })

  it('does not warn against definitive non-schema type evidence for date-like initializers', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', `declare const z: any;
      const schema: { min(value: Date): string; max(value: Date): string } = z.date();
      schema.min(new Date(0)); schema.max(new Date(1));`)
    const result = transformFile(file, project.getTypeChecker())
    expect(result.objectOnlyWarnings).toEqual([])
  })

  it('flags .merge() (manual migration needed)', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', 'schema.merge(other)')
    const result = transformFile(file)
    expect(result.objectOnlyWarnings).toHaveLength(1)
    expect(result.objectOnlyWarnings[0].method).toBe('merge')
  })
})

describe('combined transforms', () => {
  it('handles chained: .email().optional()', () => {
    expect(transform('z.string().email().optional()')).toBe('z.optional(z.string().check(z.email()))')
  })

  it('handles chained: .min(1).email().optional()', () => {
    const result = transform('z.string().min(1).email().optional()')
    expect(result).toBe('z.optional(z.string().check(z.minLength(1)).check(z.email()))')
  })

  it('handles .refine().describe() chain', () => {
    const input = `z.string().refine(v => v.length > 0, { message: "Required" }).describe("name")`
    const result = transform(input)
    expect(result).toBe(`z.string().check(z.refine(v => v.length > 0, { message: "Required" })).check(z.describe("name"))`)
  })

  it('handles complex nested schema', () => {
    const input = `z.object({
  name: z.string().min(1),
  email: z.string().email().optional(),
  age: z.number().int().positive(),
  bio: z.string().nullable(),
})`
    const result = transform(input)
    expect(result).toContain('z.string().check(z.minLength(1))')
    expect(result).toContain('z.optional(z.string().check(z.email()))')
    expect(result).toContain('z.number().check(z.int()).check(z.positive())')
    expect(result).toContain('z.nullable(z.string())')
  })
})

describe('transformMethods — .parse() and .safeParse()', () => {
  it('leaves parse on an unknown receiver unchanged', () => {
    expect(transform('schema.parse(data)')).toBe('schema.parse(data)')
  })

  it('leaves safeParse on an unknown receiver unchanged', () => {
    expect(transform('schema.safeParse(data)')).toBe('schema.safeParse(data)')
  })

  it('.parse() with complex expression receiver', () => {
    expect(transform('z.string().parse(input)')).toBe('z.parse(z.string(), input)')
  })

  it('.safeParse() with complex expression receiver', () => {
    expect(transform('z.number().safeParse(val)')).toBe('z.safeParse(z.number(), val)')
  })

  it('does NOT convert z.parse() namespace call', () => {
    expect(transform('z.parse(schema, data)')).toBe('z.parse(schema, data)')
  })

  it('does NOT convert z.safeParse() namespace call', () => {
    expect(transform('z.safeParse(schema, data)')).toBe('z.safeParse(schema, data)')
  })
})

describe('transformMethods — .unwrap()', () => {
  it('leaves unwrap on an unknown receiver unchanged', () => {
    expect(transform('schema.unwrap()')).toBe('schema.unwrap()')
  })

  it('.unwrap() on z.optional() result', () => {
    expect(transform('z.optional(z.string()).unwrap()')).toBe('z.optional(z.string())._zod.def.innerType')
  })

  it('does NOT convert .unwrap() with arguments', () => {
    // .unwrap(something) is not the Zod unwrap pattern
    expect(transform('schema.unwrap(arg)')).toBe('schema.unwrap(arg)')
  })

  it('does NOT convert z.unwrap() namespace call', () => {
    expect(transform('z.unwrap()')).toBe('z.unwrap()')
  })
})

describe('transformPropertyAccessors', () => {
  it('.shape on z.object() → ._zod.def.shape', () => {
    expect(transform('z.object({ a: z.string() }).shape')).toBe('z.object({ a: z.string() })._zod.def.shape')
  })

  it('.element on z.array() → ._zod.def.element', () => {
    expect(transform('z.array(z.string()).element')).toBe('z.array(z.string())._zod.def.element')
  })

  it('.options on z.union() → ._zod.def.options', () => {
    expect(transform('z.union([z.string(), z.number()]).options')).toBe('z.union([z.string(), z.number()])._zod.def.options')
  })

  it('does NOT convert .shape on non-schema expression', () => {
    // "geometry.shape" should NOT be converted
    expect(transform('geometry.shape')).toBe('geometry.shape')
  })

  it('does NOT convert .element on non-schema expression', () => {
    expect(transform('dom.element')).toBe('dom.element')
  })

  it('does NOT convert .options on non-schema expression', () => {
    expect(transform('select.options')).toBe('select.options')
  })

  it('does NOT double-transform ._zod.def.shape', () => {
    // Already internal access — should be left alone
    expect(transform('schema._zod.def.shape')).toBe('schema._zod.def.shape')
  })
})

describe('findInternalPropertyAccess (warnings)', () => {
  it('warns about .shape on non-schema expression', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', 'mySchema.shape')
    const warnings = findInternalPropertyAccess(file)
    expect(warnings).toHaveLength(1)
    expect(warnings[0].property).toBe('shape')
  })

  it('does NOT warn about .shape on z.object() (auto-transformed)', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', 'z.object({ a: z.string() }).shape')
    const warnings = findInternalPropertyAccess(file)
    expect(warnings).toHaveLength(0)
  })

  it('does NOT warn about already-internal ._zod.def.shape', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', 'schema._zod.def.shape')
    const warnings = findInternalPropertyAccess(file)
    expect(warnings).toHaveLength(0)
  })
})

describe('transformClassRefs — import type', () => {
  it('mini type refs do NOT need core imports', () => {
    const input = `import { z } from 'zod'\nfunction validate(schema: z.ZodType) { return schema }`
    const result = transform(input)
    expect(result).toContain('schema: z.ZodMiniType')
    // No core import needed — stays on z namespace
    expect(result).not.toContain('import type')
    expect(result).not.toContain('zod/v4/core')
  })

  it('runtime class refs for core types use regular import', () => {
    const input = `import { z } from 'zod'\nif (x instanceof z.ZodError) {}`
    const result = transform(input)
    expect(result).toContain('instanceof $ZodError')
    expect(result).toContain('import { $ZodError }')
    expect(result).not.toContain('import type { $ZodError }')
  })

  it('mixed runtime + type refs for core type: runtime import only (no duplicate)', () => {
    const input = `import { z } from 'zod'\nif (x instanceof z.ZodError) {}\nfunction f(e: z.ZodError) {}`
    const result = transform(input)
    // $ZodError used in both runtime (instanceof) and type positions
    // Should appear as regular import only, not duplicated
    expect(result).toContain('import { $ZodError }')
    expect(result).not.toContain('import type { $ZodError }')
  })

  it('core runtime + mini type refs: only core import for $ZodError', () => {
    const input = `import { z } from 'zod'\nif (x instanceof z.ZodError) {}\nfunction f(s: z.ZodType) {}`
    const result = transform(input)
    // $ZodError = runtime core import, z.ZodType → z.ZodMiniType (no import needed)
    expect(result).toContain('import { $ZodError }')
    expect(result).toContain('z.ZodMiniType')
    // No type-only core import needed for ZodMiniType
    expect(result).not.toContain('import type')
  })

  it('z.ZodReadonly → z.ZodMiniReadonly (no core import)', () => {
    const input = `import { z } from 'zod'\nfunction f(s: z.ZodReadonly) { return s }`
    const result = transform(input)
    expect(result).toContain('s: z.ZodMiniReadonly')
    expect(result).not.toContain('zod/v4/core')
  })

  it('z.ZodRawShape in type annotation → $ZodShape (core type-only import)', () => {
    const input = `import { z } from 'zod'\nfunction makeObj(shape: z.ZodRawShape) { return z.object(shape) }`
    const result = transform(input)
    expect(result).toContain('shape: $ZodShape')
    expect(result).toContain('import type { $ZodShape }')
  })
})

describe('transformClassRefs — inline import types', () => {
  it("import('zod').ZodTypeAny → import('zod/mini').ZodMiniType", () => {
    const input = `type Schema = import('zod').ZodTypeAny`
    const result = transform(input)
    expect(result).toContain("import('zod/mini').ZodMiniType")
  })

  it("import('zod').ZodObject<Shape> → import('zod/mini').ZodMiniObject<Shape>", () => {
    const input = `type Doc = import('zod').ZodObject<MyShape>`
    const result = transform(input)
    expect(result).toContain("import('zod/mini').ZodMiniObject<MyShape>")
  })

  it("import('zod').ZodError → import('zod/v4/core').$ZodError", () => {
    const input = `type Err = import('zod').ZodError`
    const result = transform(input)
    expect(result).toContain("import('zod/v4/core').$ZodError")
  })

  it("import('zodvex/core').ZodType → import('zod/mini').ZodMiniType", () => {
    const input = `type Schema = import('zodvex/core').ZodType`
    const result = transform(input)
    expect(result).toContain("import('zod/mini').ZodMiniType")
  })

  it("skips import('other-lib').SomeType", () => {
    const input = `type T = import('lodash').DeepPartial`
    const result = transform(input)
    expect(result).toContain("import('lodash').DeepPartial")
  })

  it("import('zod').infer → import('zod/mini').infer (non-class qualifier)", () => {
    const input = `type Out = import('zod').infer<typeof schema>`
    const result = transform(input)
    expect(result).toContain("import('zod/mini').infer")
  })
})

describe('transformCode', () => {
  it('transforms a string and returns the result', () => {
    const input = `import { z } from 'zod'\nconst s = z.string().optional()`
    const result = transformCode(input)
    expect(result.code).toContain('z.optional(z.string())')
    expect(result.changed).toBe(true)
  })

  it('returns changed=false when no transforms apply', () => {
    const input = `const x = 42`
    const result = transformCode(input)
    expect(result.code).toBe(input)
    expect(result.changed).toBe(false)
  })

  it('transforms a realistic file with mixed patterns', () => {
    const input = `import { z } from 'zod'\n\nconst UserSchema = z.object({\n  name: z.string().min(1),\n  email: z.string().email().optional(),\n  age: z.number().int().positive(),\n  bio: z.string().nullable(),\n  role: z.string().default("user"),\n})\n\nconst InsertSchema = UserSchema.partial().extend({ id: z.string() })\n\nfunction validate(schema: z.ZodType) {\n  return schema.describe("validated")\n}\n`
    const result = transformCode(input)
    expect(result.changed).toBe(true)
    expect(result.code).toContain('z.optional(z.string().check(z.email()))')
    expect(result.code).toContain('z.nullable(z.string())')
    expect(result.code).toContain('.check(z.minLength(1))')
    expect(result.code).toContain('.check(z.int())')
    expect(result.code).toContain('.check(z.positive())')
    expect(result.code).toContain('z._default(')
    // Schema variable tracking recognizes UserSchema (assigned from z.object())
    // so ambiguous methods (.partial(), .extend()) are transformed
    expect(result.code).toContain('z.extend(z.partial(UserSchema), { id: z.string() })')
    expect(result.code).toContain('schema.check(z.describe("validated"))')
    // z.ZodType → z.ZodMiniType (stays on z namespace, no core import needed)
    expect(result.code).toContain('z.ZodMiniType')
    expect(result.code).not.toContain('zod/v4/core')
  })

  it('rewrites z.-rooted chains and leaves unresolvable receivers alone (#65)', () => {
    // `taggedEmail.optional()` is a chain whose receiver type can't be
    // resolved in string-in mode (no project / no type info). Under the
    // post-#65 safety rule, transformWrappers skips it instead of blindly
    // rewriting to `z.optional(taggedEmail)` — a false-positive would
    // produce code that crashes at runtime if `taggedEmail` isn't actually
    // a Zod schema. The z.string() chain still rewrites because the
    // receiver clearly matches the `z.<ctor>` heuristic.
    const input = `import { z } from 'zod'\n\nconst taggedEmail = tagged(z.string())\nconst schema = z.object({\n  email: taggedEmail.optional(),\n  notes: z.string().nullable().optional(),\n})\n`
    const result = transformCode(input)
    expect(result.changed).toBe(true)
    expect(result.code).toContain('taggedEmail.optional()')
    expect(result.code).toContain('z.optional(z.nullable(z.string()))')
  })

  it('returns original code when ts-morph crashes (graceful degradation)', () => {
    // Simulate a file that would have crashed before the toString fix
    // The try/catch ensures even unknown crashes don't break the build
    const input = `const x = 42\nconst y = 'hello'`
    const result = transformCode(input)
    expect(result.changed).toBe(false)
    expect(result.code).toBe(input)
  })

  it('handles z.ZodError constructor usage', () => {
    const input = `import { z } from 'zod'\n\nfunction makeError() {\n  return new z.ZodError([{ code: 'custom', path: [], message: 'fail' }])\n}\n\nif (err instanceof z.ZodError) { throw err }\n`
    const result = transformCode(input)
    expect(result.changed).toBe(true)
    expect(result.code).toContain('new $ZodError(')
    expect(result.code).toContain('instanceof $ZodError')
    expect(result.code).toContain('from "zod/v4/core"')
  })

  // ----- Regression: #65 import-injection -----

  it('#65: injects `z` import when transforms emit z.* and source has no z import', () => {
    // zodvex-style source: zx.doc(...).nullable() — the receiver matches
    // the `zx.<ctor>` heuristic, so transformWrappers rewrites to
    // `z.nullable(zx.doc(...))`. Before the fix, the resulting code
    // referenced `z` without importing it and crashed at module load
    // with `ReferenceError: z is not defined`.
    const input = `import { zx } from 'zodvex'\n\nexport const r = zx.doc(M).nullable()\n`
    const result = transformCode(input)
    expect(result.changed).toBe(true)
    expect(result.code).toContain('z.nullable(zx.doc(M))')
    // Must include a `z` import sourced from `zod/mini` (the codemod's target).
    expect(result.code).toMatch(/import\s*\{[^}]*\bz\b[^}]*\}\s*from\s*["']zod\/mini["']/)
  })

  it('#65: does not duplicate `z` import when one already exists', () => {
    const input = `import { z } from 'zod'\n\nexport const s = z.string().nullable()\n`
    const result = transformCode(input)
    expect(result.changed).toBe(true)
    expect(result.code).toContain('z.nullable(z.string())')
    // Should only have one `z` import — transformImports isn't auto-applied,
    // so the original `from 'zod'` stays. The fix must not duplicate it.
    const zImports = result.code.match(/import\s*\{[^}]*\bz\b[^}]*\}\s*from\s*["'][^"']+["']/g) ?? []
    expect(zImports.length).toBe(1)
  })

  it('does not inject a second `z` when the source uses a namespace import', () => {
    const input = `import * as z from 'zod'\n\nexport const s = z.string().nullable()\n`
    const result = transformCode(input)
    expect(result.changed).toBe(true)
    expect(result.code).toContain('z.nullable(z.string())')
    expect(result.code.match(/^import /gm)).toHaveLength(1)
  })

  it('#65: does not inject z when no transform fires (no z. references)', () => {
    // Code with no zod / no transformation should be left untouched.
    const input = `export const x = 42\nexport const y = 'hello'\n`
    const result = transformCode(input)
    expect(result.changed).toBe(false)
    expect(result.code).toBe(input)
    expect(result.code).not.toContain('zod/mini')
  })
})


describe('batched class references', () => {
  it('preserves nested references and runtime core import precedence across phases', () => {
    const source = `import { z } from 'zod';
      const prototype = z.ZodString.prototype;
      const error = new z.ZodError([]);
      type Error = z.ZodError;
      type Schema = z.ZodArray<z.ZodString>;
      type Imported = import('zod').ZodArray<z.ZodString>;`
    const result = transform(source)
    expect(result).toContain('z.ZodMiniString.prototype')
    expect(result).toContain('new $ZodError([])')
    expect(result).toContain('type Error = $ZodError')
    expect(result).toContain('type Schema = z.ZodMiniArray<z.ZodMiniString>')
    expect(result).toContain("type Imported = import('zod/mini').ZodMiniArray<z.ZodMiniString>")
    expect(result.match(/import \{ \$ZodError \} from "zod\/v4\/core"/g)).toHaveLength(1)
    expect(result).not.toContain('import type')
  })
})

describe('receiver and bound regressions', () => {
  it('keeps lexical alias and namespace evidence in syntax-only string transforms', () => {
    const source = `import { z } from 'zod';
      const schema = z.array(z.number());
      const alias = schema;
      function other(alias) { return alias.min(1).optional(); }
      function shadow(z) { return z.string().optional(); }
      alias.min(2).max(3);`
    const result = transformCode(source)
    expect(result.changed).toBe(true)
    expect(result.code).toContain('alias.check(z.minLength(2)).check(z.maxLength(3))')
    expect(result.code).toContain('return alias.min(1).optional()')
    expect(result.code).toContain('return z.string().optional()')
  })

  it('retains negative type evidence from caller-provided string-transform projects', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const source = `declare const z: any;
      const schema: { min(n: number): string; optional(): string } = z.string();
      schema.min(1); schema.optional();`
    const result = transformCode(source, { project })
    expect(result.code).toContain('schema.min(1); schema.optional();')
  })

  it.each([
    'JSON.parse(text)', 'stream.pipe(destination)', 'formatter.email(value)',
    'builder.default(value)', 'query.transform(fn)', 'service.unwrap()',
    'custom.refine(predicate)',
  ])('does not rewrite non-schema call %s', source => {
    expect(transform(source)).toBe(source)
  })

  it('does not treat parsed values as schemas', () => {
    expect(transform('z.string().parse(text).trim()')).toBe('z.parse(z.string(), text).trim()')
  })

  it('resolves shadowed parameters and sibling scopes lexically', () => {
    const source = `const schema = z.string();
      function first() { const schema = z.number(); schema.min(1); }
      function second(schema) { schema.optional(); schema.parse(value); }
      { const schema = service; schema.default(value); }
      schema.min(2);`
    const result = transform(source)
    expect(result).toContain('schema.check(z.gte(1))')
    expect(result).toContain('schema.optional(); schema.parse(value)')
    expect(result).toContain('schema.default(value)')
    expect(result).toContain('schema.check(z.minLength(2))')
  })

  it('follows schema aliases', () => {
    expect(transform('const a = z.array(z.number()); const b = a; b.min(2).max(3);'))
      .toContain('b.check(z.minLength(2)).check(z.maxLength(3))')
  })

  it('does not override definitive negative type evidence', () => {
    const project = new Project({ useInMemoryFileSystem: true })
    const file = project.createSourceFile('test.ts', `declare const z: any;
      const schema: { optional(): string; parse(x: string): string } = z.string();
      schema.optional(); schema.parse('x');`)
    transformFile(file, project.getTypeChecker())
    expect(file.getFullText()).toContain("schema.optional(); schema.parse('x')")
  })

  it('does not mistake a locally shadowed z for the namespace', () => {
    expect(transform('function f(z) { return z.string().optional(); }'))
      .toBe('function f(z) { return z.string().optional(); }')
  })

  it.each([
    ['z.array(z.number()).min(2).max(3)', [[], [1], [1, 2], [1, 2, 3, 4]]],
    ['z.array(z.string()).min(2).max(3)', [[], ['a'], ['a', 'b'], ['a', 'b', 'c', 'd']]],
    ['z.string().min(2).max(3)', ['', 'a', 'ab', 'abcd']],
    ['z.number().min(2).max(3)', [1, 2, 3, 4]],
    ['z.set(z.number()).min(2).max(3)', [new Set(), new Set([1, 2]), new Set([1, 2, 3, 4])]],
  ])('preserves full/mini validation for %s', (source, values) => {
    const original = new Function('z', `return ${source}`)(full)
    const converted = new Function('z', `return ${transform(source)}`)(mini)
    for (const value of values) {
      expect(converted.safeParse(value).success).toBe(original.safeParse(value).success)
    }
  })
})
