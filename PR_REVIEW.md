# Review: convex-helpers PR #818 - Zod v4 Support

## Summary

This is a comprehensive review of [PR #818](https://github.com/get-convex/convex-helpers/pull/818) which adds Zod v4 support to convex-helpers. The implementation is heavily inspired by zodvex (as noted by the author), and while it provides a solid foundation, there are several areas where it could be enhanced to match zodvex's robustness and feature set.

## Overall Assessment

**Strengths:**
- ✅ Excellent documentation in README with comprehensive examples
- ✅ Clean API surface with good TypeScript types
- ✅ Proper handling of custom builders and context injection
- ✅ Good separation from v3 implementation (separate entry point)
- ✅ Acknowledges zodvex as inspiration

**Areas for Improvement:**
- ⚠️ Type detection using cascading `instanceof` checks (less performant/comprehensive)
- ⚠️ Missing registry system for extensible codecs
- ⚠️ Basic codec conversion without schema-aware union handling
- ⚠️ Minimal test coverage (only smoke test)
- ⚠️ Missing some advanced features present in zodvex

## Detailed Findings

### 1. Type Detection Pattern (Critical)

**Current Implementation (lines 82-185 in zod4.ts):**
```typescript
if (zodValidator instanceof z.ZodDefault) {
  const inner = zodValidator.unwrap() as unknown as z.ZodTypeAny;
  const innerV = zodToConvexInternal(inner, visited);
  return v.optional(asValidator(innerV));
}
if (zodValidator instanceof z.ZodOptional) {
  const inner = zodValidator.unwrap() as unknown as z.ZodTypeAny;
  const innerV = zodToConvexInternal(inner, visited);
  return v.optional(asValidator(innerV));
}
// ... many more instanceof checks
```

**Issue:**
- Cascading `instanceof` checks are slower than a switch statement
- May miss format types like `z.string().email()`, `z.string().url()`, etc.
- Less comprehensive coverage of Zod type variants

**Recommendation:**
Use the `def.type` pattern from zodvex for robust, performant type detection:

```typescript
// zodvex approach (src/mapping/core.ts:84-289)
const defType = (actualValidator as any).def?.type;

switch (defType) {
  case 'string':
    // This catches ZodString and ALL string format types (email, url, uuid, etc.)
    convexValidator = v.string();
    break;
  case 'number':
    convexValidator = v.float64();
    break;
  // ... etc
}
```

**Benefits:**
1. **Performance**: Single switch vs. cascading instanceof checks
2. **Completeness**: Covers ALL Zod variants including formats
3. **Future-proof**: Zod's internal structure is stable
4. **Precision**: Distinguishes between semantically different types

**Compatibility Note:** The `.def.type` property has been stable across Zod v3.x and v4.x.

### 2. Codec Conversion Logic (High Priority)

**Current Implementation:**
```typescript
export function toConvexJS(schema?: z.ZodTypeAny, value?: unknown): unknown {
  if (!schema) return value;
  if (value === undefined || value === null) return value;
  if (schema instanceof z.ZodOptional || ...) {
    return toConvexJS((schema.unwrap() as unknown) as z.ZodTypeAny, value);
  }
  if (schema instanceof z.ZodDate && value instanceof Date) return value.getTime();
  // ... basic conversions
  return value;
}
```

**Issues:**
- No union type validation during conversion
- No registry system for custom codecs
- Cannot properly handle complex nested unions

**Recommendation:**
Implement schema-aware union handling like zodvex:

```typescript
// zodvex approach (src/codec.ts:118-127)
if (schema instanceof z.ZodUnion) {
  // Try each option to see which one matches
  for (const option of schema.options) {
    try {
      (option as any).parse(value); // Validate against this option
      return schemaToConvex(value, option);
    } catch {
      // Try next option
    }
  }
}
```

This ensures that the correct union branch is used for conversion, which is critical for:
- Proper Date handling in union types
- Correct nested object conversions
- Type-specific transformations

### 3. Missing Registry System (Medium Priority)

**What's Missing:**
zodvex has a base codec registry system (`src/registry.ts`) that allows users to extend the library with custom type conversions.

**Use Case:**
```typescript
// Example: Adding support for custom types
import { registerBaseCodec } from 'zodvex';

registerBaseCodec({
  check: (schema) => schema instanceof MyCustomZodType,
  toConvex: (value, schema) => /* convert to Convex */,
  fromConvex: (value, schema) => /* convert from Convex */,
  toValidator: (schema) => /* return Convex validator */
});
```

**Recommendation:**
Add a similar registry system to allow extensibility. This is particularly important for:
- Custom Date/DateTime types
- BigDecimal/Decimal types
- Custom branded types beyond basic `zid`

### 4. Nullable Type Handling (Medium Priority)

**Current Implementation:**
```typescript
if (zodValidator instanceof z.ZodNullable) {
  const inner = zodValidator.unwrap() as unknown as z.ZodTypeAny;
  const innerV = zodToConvexInternal(inner, visited);
  return v.union(asValidator(innerV), v.null());
}
```

**Issue:**
Doesn't properly handle `z.string().nullable().optional()` combinations where both nullable and optional are present.

**Recommendation:**
Use zodvex's dedicated nullable handler (`src/mapping/handlers.ts`):

```typescript
function convertNullableType(
  schema: z.ZodNullable<any>,
  visited: Set<z.ZodTypeAny>,
  converter: (s: z.ZodTypeAny, v: Set<z.ZodTypeAny>) => GenericValidator
): { validator: GenericValidator; isOptional: boolean } {
  const inner = schema.unwrap();

  // Check if inner is optional
  if (inner instanceof z.ZodOptional) {
    const innerInner = inner.unwrap();
    const innerValidator = converter(innerInner, visited);
    return {
      validator: v.union(innerValidator, v.null()),
      isOptional: true  // Signal to parent that this should be wrapped in v.optional
    };
  }

  const innerValidator = converter(inner, visited);
  return {
    validator: v.union(innerValidator, v.null()),
    isOptional: false
  };
}
```

This correctly produces `v.optional(v.union(v.string(), v.null()))` for `.nullable().optional()`.

### 5. Default Value Handling (Low Priority)

**Current Implementation:**
Treats defaults as optional but doesn't preserve the default value.

**zodvex Approach:**
```typescript
// Store default value in metadata for potential future use
if (hasDefault && typeof finalValidator === 'object' && finalValidator !== null) {
  (finalValidator as any)._zodDefault = defaultValue;
}
```

**Recommendation:**
Preserve default values in metadata. While Convex doesn't use them for validation, they can be useful for:
- Documentation generation
- Client-side form initialization
- Future Convex features

### 6. Test Coverage (Critical)

**Current State:**
Only a minimal smoke test:
```typescript
test("zod4 basic roundtrip", () => {
  const shape = { a: z.string(), b: z.number().optional() };
  const vObj = zodToConvexFields(shape);
  expect(vObj.a.kind).toBe("string");
  expect(vObj.b.isOptional).toBe("optional");
  const zObj = convexToZod(v.object(vObj));
  expect(zObj.constructor.name).toBe("ZodObject");
});
```

**Recommendation:**
Add comprehensive test coverage based on zodvex's test suite. Key test areas:

1. **Mapping tests** (`__tests__/mapping.test.ts`):
   - All primitive types
   - Optional and nullable combinations
   - Nested objects and arrays
   - Unions and discriminated unions
   - Records
   - Enums and literals
   - Branded types (zid)
   - Edge cases (circular refs, lazy schemas, etc.)

2. **Codec tests** (`__tests__/codec.test.ts`):
   - Date conversions
   - Nested object conversions
   - Union type conversions
   - Array conversions
   - Undefined stripping

3. **Integration tests**:
   - Full query/mutation/action workflows
   - Custom builders with context injection
   - Return value validation
   - Error handling

### 7. Missing Features

**Features in zodvex not present in PR:**

1. **containsCustom check** (src/wrappers.ts:28-59):
   - Skips return validators for schemas with `z.custom()` to avoid type depth issues
   - Important for complex schemas

2. **Tuple handling** (src/mapping/core.ts:216-233):
   - Converts tuples to objects with numeric keys
   - Useful for positional data

3. **Lazy schema resolution** (src/mapping/core.ts:234-257):
   - Proper handling of recursive schemas
   - Protected by visited set

4. **Codec pick() method**:
   ```typescript
   const codec = convexCodec(UserSchema);
   const partialCodec = codec.pick(['name', 'email']);
   ```

5. **Enhanced error messages**:
   - Development-mode warnings for unrecognized types
   - Better debugging experience

**Recommendation:**
Consider adding these features in follow-up PRs for feature parity with zodvex.

### 8. Documentation (Excellent!)

**Strengths:**
- Comprehensive README documentation
- Clear examples
- Migration guide from v3
- API reference

**Minor Suggestions:**
1. Add a "Differences from zodvex" section to help users understand trade-offs
2. Document which Zod types are NOT supported (if any)
3. Add performance notes about validation overhead
4. Include troubleshooting section for common issues

## Specific Code Suggestions

### Issue 1: `makeUnion` function (lines 62-68)

**Current:**
```typescript
function makeUnion(members: GenericValidator[]) {
  const arr = members.filter((m): m is GenericValidator => !!m);
  if (arr.length === 0) return v.any();
  if (arr.length === 1) return arr[0];
  const [a, b, ...rest] = arr as [GenericValidator, GenericValidator, ...GenericValidator[]];
  return v.union(a, b, ...rest);
}
```

**Issue:** Type assertion may fail if arr.length < 2 after filter.

**Suggestion:**
```typescript
function makeUnion(members: GenericValidator[]) {
  const arr = members.filter((m): m is GenericValidator => !!m);
  if (arr.length === 0) return v.any();
  if (arr.length === 1) return arr[0]!;
  const [a, b, ...rest] = arr;
  return v.union(a!, b!, ...rest);
}
```

### Issue 2: `zodToConvexInternal` discriminated union handling (lines 138-146)

**Current:**
```typescript
if (zodValidator instanceof z.ZodDiscriminatedUnion) {
  const options: Iterable<z.ZodTypeAny> =
    ((zodValidator as any).def?.options as z.ZodTypeAny[]) ||
    ((zodValidator as any).def?.optionsMap?.values?.() as Iterable<z.ZodTypeAny> | undefined) ||
    [];
  const arr = Array.isArray(options) ? options : Array.from(options);
  // ...
}
```

**Issue:** Fragile access to internal structure.

**Suggestion:**
Use the `def.type` switch pattern and extract options more robustly:

```typescript
case 'discriminatedUnion': {
  // Zod v4 stores options in optionsMap
  const optionsMap = (actualValidator as any).def?.optionsMap;
  if (optionsMap && typeof optionsMap.values === 'function') {
    const options = Array.from(optionsMap.values());
    const members = options.map((opt) => zodToConvexInternal(opt, visited));
    return makeUnion(members);
  }
  return v.any();
}
```

### Issue 3: `convexCodec` pick implementation (line 423)

**Current:**
```typescript
pick: <K extends keyof T>(keys: K[] | Record<K, true>) => {
  if (!(schema instanceof z.ZodObject)) {
    throw new Error("pick() can only be called on object schemas");
  }
  const pickObj = Array.isArray(keys)
    ? (keys as K[]).reduce((acc, k) => ({ ...acc, [k]: true }), {} as Record<K, true>)
    : (keys as Record<K, true>);
  const pickedSchema = schema.pick(pickObj as any);
  return convexCodec(pickedSchema) as ConvexCodec<Pick<T, K>>;
},
```

**Suggestion:** Good implementation! Consider also supporting an array of keys for ergonomics (zodvex does this).

## Testing Recommendations

### Minimal Test Suite (Immediate Priority)

```typescript
import { expect, test, describe } from "vitest";
import { z } from "zod";
import { v } from "convex/values";
import {
  zodToConvex,
  zodToConvexFields,
  zid,
  toConvexJS,
  fromConvexJS
} from "./zod4.js";

describe("Primitive Types", () => {
  test("string", () => {
    expect(zodToConvex(z.string()).kind).toBe("string");
  });

  test("number", () => {
    expect(zodToConvex(z.number()).kind).toBe("float64");
  });

  test("boolean", () => {
    expect(zodToConvex(z.boolean()).kind).toBe("boolean");
  });

  test("bigint", () => {
    expect(zodToConvex(z.bigint()).kind).toBe("int64");
  });

  test("date becomes float64", () => {
    expect(zodToConvex(z.date()).kind).toBe("float64");
  });
});

describe("Optional and Nullable", () => {
  test("optional", () => {
    const validator = zodToConvex(z.string().optional());
    expect(validator.isOptional).toBe("optional");
  });

  test("nullable", () => {
    const validator = zodToConvex(z.string().nullable());
    expect(validator.kind).toBe("union");
  });

  test("optional nullable", () => {
    const validator = zodToConvex(z.string().nullable().optional());
    expect(validator.isOptional).toBe("optional");
    expect((validator as any).value.kind).toBe("union");
  });

  test("default values", () => {
    const validator = zodToConvex(z.string().default("foo"));
    expect(validator.isOptional).toBe("optional");
  });
});

describe("Complex Types", () => {
  test("object", () => {
    const schema = z.object({ a: z.string(), b: z.number() });
    const validator = zodToConvex(schema);
    expect(validator.kind).toBe("object");
    expect((validator as any).fields.a.kind).toBe("string");
    expect((validator as any).fields.b.kind).toBe("float64");
  });

  test("array", () => {
    const schema = z.array(z.string());
    const validator = zodToConvex(schema);
    expect(validator.kind).toBe("array");
    expect((validator as any).element.kind).toBe("string");
  });

  test("union", () => {
    const schema = z.union([z.string(), z.number()]);
    const validator = zodToConvex(schema);
    expect(validator.kind).toBe("union");
  });

  test("discriminated union", () => {
    const schema = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("a"), a: z.string() }),
      z.object({ kind: z.literal("b"), b: z.number() }),
    ]);
    const validator = zodToConvex(schema);
    expect(validator.kind).toBe("union");
  });
});

describe("zid", () => {
  test("creates id validator", () => {
    const validator = zodToConvex(zid("users"));
    expect(validator.kind).toBe("id");
    expect((validator as any).tableName).toBe("users");
  });
});

describe("Codec conversions", () => {
  test("Date encoding", () => {
    const date = new Date("2024-01-01T00:00:00.000Z");
    const encoded = toConvexJS(z.date(), date);
    expect(typeof encoded).toBe("number");
    expect(encoded).toBe(date.getTime());
  });

  test("Date decoding", () => {
    const timestamp = 1704067200000;
    const decoded = fromConvexJS(timestamp, z.date());
    expect(decoded instanceof Date).toBe(true);
    expect((decoded as Date).getTime()).toBe(timestamp);
  });

  test("undefined stripping in objects", () => {
    const schema = z.object({ a: z.string(), b: z.number().optional() });
    const value = { a: "test", b: undefined };
    const encoded = toConvexJS(schema, value);
    expect(encoded).toEqual({ a: "test" });
  });

  test("nested object conversion", () => {
    const schema = z.object({
      user: z.object({
        name: z.string(),
        birthday: z.date()
      })
    });
    const value = {
      user: {
        name: "Alice",
        birthday: new Date("1990-01-01")
      }
    };
    const encoded = toConvexJS(schema, value);
    expect(typeof encoded.user.birthday).toBe("number");
  });
});

describe("Edge Cases", () => {
  test("enum", () => {
    const schema = z.enum(["a", "b", "c"]);
    const validator = zodToConvex(schema);
    expect(validator.kind).toBe("union");
  });

  test("literal", () => {
    const schema = z.literal("foo");
    const validator = zodToConvex(schema);
    expect(validator.kind).toBe("literal");
    expect((validator as any).value).toBe("foo");
  });

  test("record", () => {
    const schema = z.record(z.string(), z.number());
    const validator = zodToConvex(schema);
    expect(validator.kind).toBe("record");
  });
});
```

### Extended Test Suite (Follow-up)

1. **Circular reference handling**
2. **Lazy schema resolution**
3. **Transform and pipe types**
4. **Readonly types**
5. **Custom types (if supported)**
6. **Error handling edge cases**

## Performance Considerations

### Benchmark Suggestions

Since the library validates twice (Zod + Convex), it would be valuable to:

1. Add benchmarks comparing validation overhead
2. Document when to use `skipConvexValidation: true`
3. Provide guidance on optimization strategies

Example benchmark:
```typescript
// bench/validation.bench.ts
import { bench, describe } from 'vitest';
import { z } from 'zod';
import { zCustomQuery } from '../server/zod4.js';

const UserSchema = z.object({
  name: z.string(),
  email: z.string().email(),
  age: z.number().min(0).max(120),
  // ... more fields
});

describe('Validation Performance', () => {
  bench('with Convex validation', async () => {
    // Test with skipConvexValidation: false
  });

  bench('without Convex validation', async () => {
    // Test with skipConvexValidation: true
  });
});
```

## Migration Path from zodvex

Users of zodvex might want to migrate to the official convex-helpers implementation. Consider adding a migration guide:

```markdown
### Migrating from zodvex

The APIs are very similar, but there are some differences:

| zodvex | convex-helpers/server/zod4 | Notes |
|--------|---------------------------|-------|
| `zQueryBuilder(query)` | `zCustomQuery(query, NoOp)` | Different builder pattern |
| `zodvex/codec` | `convex-helpers/server/zod4` | Same module |
| `zid('users')` | `zid('users')` | Same API |
| Custom codecs via registry | Not supported yet | Use transforms |
```

## Summary of Recommendations

### Critical (Should address before merge):
1. ✅ Add comprehensive test suite (at minimum, the core mapping and codec tests)
2. ⚠️ Switch from `instanceof` to `def.type` pattern for type detection
3. ⚠️ Fix nullable + optional combination handling

### High Priority (Should address soon):
1. Implement schema-aware union handling in codec conversion
2. Add union validation in `fromConvexJS`
3. Document unsupported types and limitations

### Medium Priority (Nice to have):
1. Add codec registry system for extensibility
2. Preserve default values in metadata
3. Add `containsCustom` check for return validators
4. Support tuple types
5. Add lazy schema resolution

### Low Priority (Future enhancements):
1. Add performance benchmarks
2. Add migration guide from zodvex
3. Add development-mode warnings
4. Enhanced error messages

## Conclusion

This is an excellent first implementation that provides solid Zod v4 support for convex-helpers. The author has done a great job creating a clean API and comprehensive documentation.

The main areas for improvement are:
1. **Type detection robustness** (use `def.type` switch pattern)
2. **Test coverage** (critical for production use)
3. **Codec conversion completeness** (union handling, registry system)

With these improvements, this implementation would match or exceed zodvex's capabilities while being part of the official convex-helpers package.

## Suggested Comments for PR

### Comment 1: Type Detection Pattern
```markdown
**Type Detection Performance & Robustness**

Consider using the `def.type` switch pattern instead of cascading `instanceof` checks. This approach is:
- More performant (single switch vs. cascade)
- More comprehensive (catches format types like `.email()`, `.url()`, etc.)
- More maintainable

Example from zodvex:
\`\`\`typescript
const defType = (actualValidator as any).def?.type;
switch (defType) {
  case 'string':
    convexValidator = v.string();
    break;
  // ...
}
\`\`\`

This pattern has been stable across Zod v3 and v4.
```

### Comment 2: Test Coverage
```markdown
**Test Coverage**

The current smoke test is a good start, but we should add comprehensive tests before merging. Suggested test areas:
- All primitive types
- Optional/nullable combinations (especially `.nullable().optional()`)
- Nested objects and arrays
- Unions and discriminated unions
- Codec conversions (especially Date and undefined handling)
- Edge cases (circular refs, enums, literals, records)

Happy to help port tests from zodvex if that would be useful!
```

### Comment 3: Codec Union Handling
```markdown
**Schema-Aware Union Conversion**

The `toConvexJS` function could benefit from union type validation to ensure the correct branch is used for conversion:

\`\`\`typescript
if (schema instanceof z.ZodUnion) {
  for (const option of schema.options) {
    try {
      (option as any).parse(value);
      return toConvexJS(option, value);
    } catch {
      // Try next option
    }
  }
}
\`\`\`

This is especially important for unions containing Date types or nested objects.
```

### Comment 4: Optional Nullable Handling
```markdown
**Optional + Nullable Combination**

The current nullable handling might not correctly handle `z.string().nullable().optional()` combinations.

Expected: `v.optional(v.union(v.string(), v.null()))`
Current: May produce `v.union(v.string(), v.null())` (missing outer optional)

Consider a dedicated nullable handler that returns `{ validator, isOptional }` to signal when the parent should wrap in `v.optional()`.
```

## Testing Locally

If you want to test the PR implementation against zodvex's test suite, you can:

1. Clone the convex-helpers repo and check out the PR:
```bash
gh pr checkout 818 --repo get-convex/convex-helpers
```

2. Copy zodvex's tests and adapt them to the new API:
```bash
# Copy mapping tests
cp zodvex/__tests__/mapping.test.ts convex-helpers/packages/convex-helpers/server/zod4.mapping.test.ts

# Update imports in the copied file
sed -i 's/from "zodvex"/from ".\/zod4.js"/g' zod4.mapping.test.ts
```

3. Run the tests to see which ones pass/fail
4. Use the failures to guide improvements

This approach would give you a concrete measure of parity between the two implementations.
