import { paginationOptsValidator } from "convex/server";
import { Table } from "convex-helpers/server";
import { z } from "zod";
// import { convexCodec } from "./codec";
import { zodToConvexFields } from "./mapping";
import { zMutation, zQuery } from "./wrappers";
import { zid } from "./ids";

export function zodTable<S extends z.ZodRawShape, TableName extends string>(
  name: TableName,
  schema: z.ZodObject<S>,
) {
  // const codec = convexCodec(schema);
  // Use the ZodObject directly so generics preserve literal keys/types.
  const fields = zodToConvexFields(schema);
  const tableDefinition = Table(name, fields);
  const docSchema = schema.extend({
    _id: zid(name),
    _creationTime: z.number(),
  });
  const docArray = z.array(docSchema);

  // Return with explicit type annotation to avoid deep instantiation
  return {
    table: tableDefinition.table as any, // Type is too complex, use any to break the chain
    name,
    schema,
    docSchema,
    docArray,
  };
}

export function zCrud<
  TableName extends string,
  TSchema extends z.ZodObject<any>,
  TableDef extends ReturnType<typeof zodTable<any, TableName>> & {
    name: TableName;
    schema: TSchema;
  },
  QueryBuilder extends (fn: any) => any,
  MutationBuilder extends (fn: any) => any,
>(
  table: TableDef,
  queryBuilder: QueryBuilder,
  mutationBuilder: MutationBuilder,
) {
  const tableName: TableName = table.name;
  const shape = table.schema.shape as Record<string, z.ZodTypeAny>;

  return {
    create: zMutation(mutationBuilder, shape, async (ctx: any, args) => {
      return await ctx.db.insert(tableName, args);
    }),

    read: zQuery(
      queryBuilder,
      { id: zid(tableName) },
      async (ctx: any, { id }) => {
        return await ctx.db.get(id);
      },
    ),

    paginate: queryBuilder({
      args: { paginationOpts: paginationOptsValidator },
      handler: async (ctx: any, { paginationOpts }: any) => {
        return await ctx.db.query(tableName).paginate(paginationOpts);
      },
    }),

    update: zMutation(
      mutationBuilder,
      {
        id: zid(tableName),
        patch: z.object(shape).partial(),
      },
      async (ctx: any, { id, patch }) => {
        await ctx.db.patch(id, patch);
      },
    ),

    destroy: zMutation(
      mutationBuilder,
      { id: zid(tableName) },
      async (ctx: any, { id }) => {
        const doc = await ctx.db.get(id);
        if (doc) await ctx.db.delete(id);
        return doc;
      },
    ),
  };
}
