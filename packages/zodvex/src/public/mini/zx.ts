import type { GenericId } from 'convex/values'
import type {
  ZodMiniCustom,
  ZodMiniNumber,
  ZodMiniObject,
  ZodMiniString,
  ZodMiniType
} from 'zod/mini'
import type { $strip, $ZodShape, $ZodType } from '../../internal/zod-core'
import { zx as _zx } from '../../internal/zx'
import type { ZodvexCodec } from './codec'
import type { MiniModelSchemas, MiniUnionModelSchemas } from './model'

/** zx.id() return type for mini — no .optional() chaining */
export type ZxMiniId<TableName extends string> = ZodMiniString &
  ZodMiniType<GenericId<TableName>> & {
    _tableName: TableName
  }

/** zx.date() return type for mini — no .optional() chaining */
export type ZxMiniDate = ZodvexCodec<ZodMiniNumber, ZodMiniCustom<Date, Date>>

function date(): ZxMiniDate {
  return _zx.date() as unknown as ZxMiniDate
}

function id<TableName extends string>(tableName: TableName): ZxMiniId<TableName> {
  return _zx.id(tableName) as unknown as ZxMiniId<TableName>
}

function codec<W extends $ZodType, R extends $ZodType>(
  wire: W,
  runtime: R,
  transforms: {
    decode: (wire: any) => any
    encode: (runtime: any) => any
  },
  opts?: { brand?: string }
): ZodvexCodec<W, R> {
  return _zx.codec(wire, runtime, transforms, opts) as unknown as ZodvexCodec<W, R>
}

type ModelSchemaKey = 'doc' | 'base' | 'update' | 'docArray'

/** The minimal model shape the zx model helpers accept. */
type ZxModel = {
  readonly name: string
  readonly fields: Record<string, $ZodType>
  readonly validator: $ZodType
}

/**
 * The schema `zx.<Key>(model)` returns, typed for zod/mini:
 * - full models: the type of `model.schema[Key]`;
 * - slim and function-form object models: the full-model bundle type for that shape;
 * - slim and function-form union models: the union-model bundle type.
 */
export type ZxMiniModelSchema<M extends ZxModel, Key extends ModelSchemaKey> = M extends {
  schema: infer S extends Record<Key, $ZodType>
}
  ? S[Key]
  : M['validator'] extends ZodMiniObject<infer F extends $ZodShape, infer _Config extends $strip>
    ? MiniModelSchemas<M['name'], F>[Key]
    : MiniUnionModelSchemas<M['name'], M['validator']>[Key]

/** The zx namespace typed for zod-mini compatibility. */
export const zx = {
  date,
  id,
  codec,
  paginationOpts: _zx.paginationOpts,
  paginationResult: _zx.paginationResult,
  base: _zx.base as <M extends ZxModel>(model: M) => ZxMiniModelSchema<M, 'base'>,
  doc: _zx.doc as <M extends ZxModel>(model: M) => ZxMiniModelSchema<M, 'doc'>,
  update: _zx.update as <M extends ZxModel>(model: M) => ZxMiniModelSchema<M, 'update'>,
  docArray: _zx.docArray as <M extends ZxModel>(model: M) => ZxMiniModelSchema<M, 'docArray'>
} as const
