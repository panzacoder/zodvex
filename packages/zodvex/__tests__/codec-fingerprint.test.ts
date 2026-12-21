import { expect, it } from 'vitest'
import { z } from 'zod'
import { fingerprintCodec } from '../src/public/codegen/codecFingerprint'

const transforms = {
  decode: (value: unknown) => value,
  encode: (value: unknown) => value
}

it('distinguishes codecs whose nested checks differ', () => {
  const plain = z.codec(z.object({ name: z.string() }), z.string(), transforms)
  const bounded = z.codec(z.object({ name: z.string().max(10) }), z.string(), transforms)
  const sameBound = z.codec(z.object({ name: z.string().max(10) }), z.string(), transforms)

  // Nested bounds must not collide (#170): sensitive(z.string().max(n)) keeps
  // its bound on the wire object's field, not at the top level.
  expect(fingerprintCodec(bounded)).not.toBe(fingerprintCodec(plain))
  expect(fingerprintCodec(bounded)).toBe(fingerprintCodec(sameBound))
})

it('retains root checks and distinguishes different transforms', () => {
  const bounded = z.codec(z.string().max(10), z.string(), transforms)
  const plain = z.codec(z.string(), z.string(), transforms)
  const upper = z.codec(z.string(), z.string(), {
    decode: value => value.toUpperCase(),
    encode: value => value.toLowerCase()
  })
  expect(fingerprintCodec(bounded)).not.toBe(fingerprintCodec(plain))
  expect(fingerprintCodec(upper)).not.toBe(fingerprintCodec(plain))
})

it('leaves refined codecs unmatchable by structure', () => {
  const refined = z.codec(
    z.string().refine(value => value.length > 0),
    z.string(),
    transforms
  )
  expect(fingerprintCodec(refined)).toBe('')
})
