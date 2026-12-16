import type { z } from 'zod'
import type { $ZodShape, $ZodType } from '../internal/zod-core'
import { zx as _zx } from '../internal/zx'
import type { FullZodModelSchemas, UnionModelSchemas } from './model'

export type { FullZodvexCodec, ZxDate, ZxId } from '../internal/zx'

type ModelSchemaKey = 'doc' | 'base' | 'update' | 'docArray'

/** The minimal model shape the zx model helpers accept. */
type ZxModel = {
  readonly name: string
  readonly fields: Record<string, $ZodType>
  readonly validator: $ZodType
}

/**
 * The schema `zx.<Key>(model)` returns:
 * - full models: the type of `model.schema[Key]`, the same instance returned at runtime;
 * - slim and function-form object models: the full-model bundle type for that shape;
 * - slim and function-form union models: the union-model bundle type.
 */
export type ZxModelSchema<M extends ZxModel, Key extends ModelSchemaKey> = M extends {
  schema: infer S extends Record<Key, $ZodType>
}
  ? S[Key]
  : M['validator'] extends z.ZodObject<infer F extends $ZodShape>
    ? FullZodModelSchemas<M['name'], F>[Key]
    : UnionModelSchemas<M['name'], M['validator']>[Key]

/** The zx namespace with model helpers typed from the model they are given. */
export const zx = {
  ..._zx,
  base: _zx.base as <M extends ZxModel>(model: M) => ZxModelSchema<M, 'base'>,
  doc: _zx.doc as <M extends ZxModel>(model: M) => ZxModelSchema<M, 'doc'>,
  update: _zx.update as <M extends ZxModel>(model: M) => ZxModelSchema<M, 'update'>,
  docArray: _zx.docArray as <M extends ZxModel>(model: M) => ZxModelSchema<M, 'docArray'>
} as const
