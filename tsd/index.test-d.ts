import { expectAssignable, expectType } from 'tsd'
import { z } from 'zod'
import type { Validator } from 'convex/values'
import { zodToConvex, zodToConvexFields, convexCodec } from '..'

// zodToConvex typing
expectAssignable<Validator<string, 'optional', any>>(zodToConvex(z.string().optional()))
expectAssignable<Validator<number | null, 'required', any>>(zodToConvex(z.number().nullable()))

// zodToConvexFields typing preserves keys and optionality
const fields = zodToConvexFields({
  name: z.string(),
  age: z.number().optional(),
  born: z.date().nullable(),
})
expectAssignable<Validator<string, 'required', any>>(fields.name)
expectAssignable<Validator<number, 'optional', any>>(fields.age)
// Date maps to number at storage-level; nullable adds null
expectAssignable<Validator<number | null, 'required', any>>(fields.born)

// convexCodec encode/decode typing follows schema input types
const Schema = z.object({ n: z.number().optional(), s: z.string() })
const codec = convexCodec(Schema)
// encode accepts z.input<typeof Schema>
codec.encode({ s: 'ok' })
codec.encode({ s: 'ok', n: 1 })
// decode returns z.input<typeof Schema>
expectType<z.input<typeof Schema>>(codec.decode({ s: 'ok' }))

