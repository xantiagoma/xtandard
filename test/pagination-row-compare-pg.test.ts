// `compare: "row"` vs the default `OR` on a real Postgres (PGlite over a socket, postgres.js):
// for every SQL keyset adapter, the row comparison must return exactly the pages the OR does,
// on data with ties on the first sort column, in both directions and both sort orders.
import { sql as dsql, type SQL } from "drizzle-orm";
import { integer, PgDialect, pgTable, timestamp } from "drizzle-orm/pg-core";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createDrizzleKeyset } from "../src/filters/drizzle/pagination.ts";
import {
  type KeysetCompare,
  type KeysetSortKey,
  type KeysetWhere,
  createKeysetSpec,
  toKeysetOrderBySql,
  toKeysetWhereSql,
} from "../src/keyset.ts";
import { createPaginator, type CursorDirection } from "../src/pagination.ts";
import { toDrizzleKeyset } from "../src/pagination-drizzle.ts";
import { applyKeysetToKnex } from "../src/pagination-knex.ts";
import { toKyselyKeyset } from "../src/pagination-kysely.ts";
import { toSqlTagKeyset } from "../src/pagination-sql-tag.ts";
import { PGLITE_TIMEOUT, startPglite } from "./sql-tag-helpers.ts";

type Row = { id: number; published_at: Date };
type Order = "asc" | "desc";
type Query = { sql: string; params: unknown[] };
/** Renders the seek + order of one fetch to a `$n` query, through one adapter. */
type Render = (
  compare: KeysetCompare,
  order: Order,
  where: KeysetWhere | null,
  orderBy: KeysetSortKey[],
) => Query;

const spaces = pgTable("spaces", {
  id: integer("id").primaryKey(),
  // `mode: "string"`: cursors carry ISO strings (JSON-encoded), passed through as-is.
  publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }).notNull(),
});
const dialect = new PgDialect();
const kysely = new Kysely<{ spaces: Row }>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});
const select = "select id, published_at from spaces";
const notNull = ["publishedAt", "id"] as const;
const strColumns = { publishedAt: "published_at", id: "id" };

/** Drizzle: "where … order by …" as one SQL chunk (no db instance needed). */
const drizzleTail = (where: SQL | undefined, orderBy: SQL[]): SQL =>
  dsql`${where ? dsql`where ${where} ` : dsql``}order by ${dsql.join(orderBy, dsql`, `)}`;

const withWhere = (where: Query | undefined, orderBy: string, orderParams: unknown[] = []) => ({
  sql: `${select}${where?.sql ? ` where ${where.sql}` : ""} order by ${orderBy}`,
  params: [...(where?.params ?? []), ...orderParams],
});

const adapters: Record<string, Render> = {
  toKeysetWhereSql: (compare, _order, where, orderBy) =>
    withWhere(
      toKeysetWhereSql(where, strColumns, { compare, notNull }),
      toKeysetOrderBySql(orderBy, strColumns, { compare, notNull }),
    ),
  applyKeysetToKnex: (compare, _order, where, orderBy) => {
    const calls: { where?: Query; orderBy?: string } = {};
    let n = 0;
    applyKeysetToKnex(
      {
        whereRaw: (sql: string, params?: unknown[]) =>
          (calls.where = { sql, params: params ?? [] }),
        orderByRaw: (sql: string) => (calls.orderBy = sql),
      },
      where,
      orderBy,
      { columns: strColumns, compare, notNull, placeholder: () => `$${++n}` },
    );
    return withWhere(calls.where, calls.orderBy ?? "");
  },
  toDrizzleKeyset: (compare, _order, where, orderBy) => {
    // `.notNull()` columns: no declaration needed.
    const k = toDrizzleKeyset({ publishedAt: spaces.publishedAt, id: spaces.id }, { compare });
    const q = dialect.sqlToQuery(drizzleTail(k.where(where), k.orderBy(orderBy)));
    return { sql: `${select} ${q.sql}`, params: q.params };
  },
  createDrizzleKeyset: (compare, order, where, orderBy) => {
    const k = createDrizzleKeyset({
      sort: [
        { key: "publishedAt", order },
        { key: "id", order },
      ],
      columns: { publishedAt: spaces.publishedAt, id: spaces.id },
      compare,
    });
    // Re-derive the cursor/direction from the AST the spec produced: same values, same direction.
    const backward = orderBy[0]?.order !== order;
    const cursor = where?.or
      .at(-1)
      ?.and.reduce<Record<string, unknown>>((acc, p) => ({ ...acc, [p.key]: p.value }), {});
    const direction: CursorDirection = backward ? "backward" : "forward";
    const q = dialect.sqlToQuery(
      drizzleTail(k.where(cursor ?? null, direction), k.orderBy(direction)),
    );
    return { sql: `${select} ${q.sql}`, params: q.params };
  },
  toKyselyKeyset: (compare, _order, where, orderBy) => {
    const k = toKyselyKeyset({ publishedAt: "published_at", id: "id" }, { compare, notNull });
    let q = kysely.selectFrom("spaces").select(["id", "published_at"]);
    const seek = k.where(where);
    if (seek) q = q.where(seek);
    for (const o of k.orderBy(orderBy)) q = q.orderBy(o);
    const compiled = q.compile();
    return { sql: compiled.sql, params: [...compiled.parameters] };
  },
};

describe('compare: "row" returns the same pages as the OR on a real Postgres', () => {
  let pg: Awaited<ReturnType<typeof startPglite>>;

  beforeAll(async () => {
    pg = await startPglite();
    await pg.sql`create table spaces (id int primary key, published_at timestamptz not null)`;
    await pg.sql`create index spaces_published_at_id on spaces (published_at, id)`;
    // 11 rows over 4 timestamps: ties on published_at, ids not in published_at order.
    const ids = [5, 2, 9, 1, 7, 3, 11, 4, 8, 6, 10];
    for (const [i, id] of ids.entries()) {
      const day = (i % 4) + 1;
      await pg.sql`insert into spaces values (${id}, ${new Date(`2026-01-0${day}T00:00:00Z`)})`;
    }
  }, PGLITE_TIMEOUT);
  afterAll(async () => {
    await pg?.stop();
  }, PGLITE_TIMEOUT);

  type Fetch = (
    compare: KeysetCompare,
    order: Order,
    where: KeysetWhere | null,
    orderBy: KeysetSortKey[],
    limit: number,
  ) => Promise<Row[]>;
  const viaQuery =
    (render: Render): Fetch =>
    async (compare, order, where, orderBy, limit) => {
      const q = render(compare, order, where, orderBy);
      return [...(await pg.sql.unsafe<Row[]>(`${q.sql} limit ${limit}`, q.params as never[]))];
    };
  const fetchers = (): Record<string, Fetch> => ({
    ...Object.fromEntries(Object.entries(adapters).map(([name, r]) => [name, viaQuery(r)])),
    // postgres.js renders the fragments itself, so this one runs the query directly.
    toSqlTagKeyset: async (compare, _order, where, orderBy, limit) => {
      const { sql } = pg;
      const k = toSqlTagKeyset(
        sql,
        { publishedAt: "published_at", id: "id" },
        { compare, notNull },
      );
      const seek = k.where(where);
      return [
        ...(await sql<Row[]>`
          select id, published_at from spaces
          ${seek ? sql`where ${seek}` : sql``}
          order by ${k.orderBy(orderBy)}
          limit ${limit}
        `),
      ];
    },
  });

  /** Walk every page forward, then one page back from the last; return all ids seen. */
  const walk = async (fetch: Fetch, compare: KeysetCompare, order: Order) => {
    const keyset = createKeysetSpec({
      sort: [
        { key: "publishedAt", order },
        { key: "id", order },
      ],
    });
    const paginator = createPaginator({
      fetchCursor: async ({ limit, cursor, direction }) => ({
        items: await fetch(
          compare,
          order,
          keyset.where(cursor, direction),
          keyset.orderBy(direction),
          limit,
        ),
      }),
      cursor: {
        fromItem: (r: Row) => ({ publishedAt: r.published_at.toISOString(), id: r.id }),
      },
    });

    const pages: number[][] = [];
    let cursor: string | null | undefined = null;
    let last;
    do {
      last = await paginator.paginate({ type: "cursor", limit: 3, cursor });
      pages.push(last.items.map((r) => r.id));
      cursor = last.pageInfo.endCursor;
    } while (last.pageInfo.hasNextPage);
    const back = await paginator.paginate({
      type: "cursor",
      limit: 3,
      cursor: last.pageInfo.startCursor,
      direction: "backward",
    });

    return { pages, back: back.items.map((r) => r.id) };
  };

  const names = [...Object.keys(adapters), "toSqlTagKeyset"];
  test.each(names.flatMap((name) => [`${name} asc`, `${name} desc`]))("%s", async (label) => {
    const [name, order] = label.split(" ") as [string, Order];
    const render = fetchers()[name]!;

    const expected = await pg.sql.unsafe<Row[]>(
      `${select} order by published_at ${order}, id ${order}`,
    );
    const all = expected.map((r) => r.id);

    const or = await walk(render, "or", order);
    const row = await walk(render, "row", order);
    expect(row).toEqual(or);
    expect(row.pages.flat()).toEqual(all);
    expect(row.back).toEqual(row.pages.at(-2));
  });

  test("the row form is one Index Cond on (published_at, id); each adapter emits it", async () => {
    const keyset = createKeysetSpec({
      sort: [
        { key: "publishedAt", order: "desc" },
        { key: "id", order: "desc" },
      ],
    });
    const where = keyset.where({ publishedAt: "2026-01-03T00:00:00.000Z", id: 6 });
    for (const [name, render] of Object.entries(adapters)) {
      const q = render("row", "desc", where, keyset.orderBy());
      expect(q.sql, name).toMatch(
        /\(\s*"?(spaces"\.")?published_at"?, "?(spaces"\.")?id"?\) < \(\$1, \$2\)/,
      );
    }

    const q = adapters.toKeysetWhereSql!("row", "desc", where, keyset.orderBy());
    const plan = await pg.sql.begin(async (tx) => {
      await tx.unsafe("set local enable_seqscan = off");
      return tx.unsafe<{ "QUERY PLAN": string }[]>(`explain ${q.sql} limit 3`, q.params as never[]);
    });
    const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
    expect(text).toContain("spaces_published_at_id");
    expect(text).toMatch(/Index Cond: \(ROW\(published_at, id\) < ROW\(/);
  });
});
