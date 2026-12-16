import type { DataModelFromSchemaDefinition, GenericDatabaseReader } from 'convex/server'
import { z } from 'zod'
import { z as zm } from 'zod/mini'
import { defineZodModel, zx } from '../src'
import { defineZodModel as defineMiniModel } from '../src/public/mini'
import { createZodDbReader, defineZodSchema, defineZodTables, zodvexStream } from '../src/server'
import type { Equal, Expect } from './test-helpers'

// Shape given as a function: field paths, decoded docs and the Convex data model
{
  const users = defineZodModel('users', () => ({
    name: z.string(),
    joined: zx.date(),
    address: z.object({ city: z.string() })
  }))
    .index('byName', ['name'])
    .index('byCity', ['address.city'])

  // @ts-expect-error — 'bogus' is not a field of the returned shape
  users.index('bad', ['bogus'])

  const tables = defineZodTables({ users })
  type Decoded = (typeof tables)['__decodedDocs']['users']
  type _Name = Expect<Equal<Decoded['name'], string>>
  type _Joined = Expect<Equal<Decoded['joined'], Date>>

  const schema = defineZodSchema({ users })
  type Doc = DataModelFromSchemaDefinition<typeof schema>['users']['document']
  type _Wire = Expect<Equal<Doc['joined'], number>>
  type _Indexes = Expect<
    Equal<
      keyof DataModelFromSchemaDefinition<typeof schema>['users']['indexes'],
      'by_creation_time' | 'by_id' | 'byName' | 'byCity'
    >
  >
}

// Discriminated union given as a function
{
  const visits = defineZodModel('visits', () =>
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('phone'), minutes: z.number() }),
      z.object({ kind: z.literal('office'), room: z.string() })
    ])
  ).index('byKind', ['kind'])

  const tables = defineZodTables({ visits })
  type Decoded = (typeof tables)['__decodedDocs']['visits']
  type _Kind = Expect<Equal<Decoded['kind'], 'phone' | 'office'>>
}

// zod/mini entrypoint
{
  const notes = defineMiniModel('notes', () => ({ body: zm.string() })).index('byBody', ['body'])
  // @ts-expect-error — 'title' is not a field of the returned shape
  notes.index('bad', ['title'])
  const tables = defineZodTables({ notes })
  type _Body = Expect<Equal<(typeof tables)['__decodedDocs']['notes']['body'], string>>
}

// Slim and function-form models decode to the same document type as full models
{
  const shape = { title: z.string(), due: zx.date() }
  const full = defineZodModel('tasks', shape)
  const lazy = defineZodModel('tasks', () => shape)
  const slim = defineZodModel('tasks', shape, { schemaHelpers: false })
  type Full = (ReturnType<typeof defineZodTables<{ tasks: typeof full }>>)['__decodedDocs']['tasks']
  type Lazy = (ReturnType<typeof defineZodTables<{ tasks: typeof lazy }>>)['__decodedDocs']['tasks']
  type Slim = (ReturnType<typeof defineZodTables<{ tasks: typeof slim }>>)['__decodedDocs']['tasks']
  type _Id = Expect<Equal<Lazy['_id'], Full['_id']>>
  type _Due = Expect<Equal<Lazy['due'], Full['due']>>
  type _SlimCreation = Expect<Equal<Slim['_creationTime'], Full['_creationTime']>>
}

// zodvexStream over a defineZodTables map: index names and decoded rows are typed
{
  const people = defineZodModel('people', () => ({ name: z.string(), joined: zx.date() })).index(
    'byName',
    ['name']
  )
  const tables = defineZodTables({ people })
  const reader = createZodDbReader(null as unknown as GenericDatabaseReader<any>, tables)
  const s = zodvexStream(reader, tables)
    .query('people')
    .withIndex('byName', q => q.eq('name', 'Ada'))
  type Row = Awaited<ReturnType<typeof s.first>>
  type _Joined = Expect<Equal<NonNullable<Row>['joined'], Date>>

  // @ts-expect-error — 'byAge' is not an index of people
  zodvexStream(reader, tables).query('people').withIndex('byAge')
  // @ts-expect-error — 'ghosts' is not a table
  zodvexStream(reader, tables).query('ghosts')
}
