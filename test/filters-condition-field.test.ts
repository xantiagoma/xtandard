import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  sql as ksql,
  type SqlBool,
} from "kysely";
import { and, eq, exists, gt, gte, lt, lte, not, sql, type SQL } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import { boolean, integer, PgDialect, pgTable, QueryBuilder, text } from "drizzle-orm/pg-core";

import {
  describeColumnFilter,
  type AnyConditionCall,
  type ColumnFilter,
  type DatePreset,
  type FilterNode,
} from "../src/filters/index.ts";
import * as drizzle from "../src/filters/drizzle/index.ts";
import * as drizzleRqb from "../src/filters/drizzle-rqb.ts";
import * as elasticsearch from "../src/filters/elasticsearch.ts";
import * as knex from "../src/filters/knex.ts";
import * as kysely from "../src/filters/kysely.ts";
import * as memory from "../src/filters/memory.ts";
import * as mongo from "../src/filters/mongo.ts";
import * as prisma from "../src/filters/prisma.ts";
import * as sqlTag from "../src/filters/sql-tag.ts";
import { fakeSqlTag, PGLITE_TIMEOUT, startPglite } from "./sql-tag-helpers.ts";

const space = pgTable("space", {
  id: text("id").primaryKey(),
  state: text("state"),
});
const report = pgTable("report", {
  spaceId: text("space_id"),
  open: boolean("open"),
  severity: integer("severity"),
});

const openReports = new QueryBuilder()
  .select({ one: sql`1` })
  .from(report)
  .where(and(eq(report.spaceId, space.id), eq(report.open, true)));
const reportCount = sql<number>`(select count(*)::int from ${report} where ${report.spaceId} = ${space.id})`;

const compareCount = (call: AnyConditionCall): SQL | undefined => {
  const v = call.value as number;
  switch (call.operator) {
    case "gte":
      return gte(reportCount, v);
    case "lte":
      return lte(reportCount, v);
    case "gt":
      return gt(reportCount, v);
    case "lt":
      return lt(reportCount, v);
    default:
      return undefined;
  }
};

const spec = {
  state: drizzle.textField({ column: space.state }),
  hasOpenReport: drizzle.conditionField({
    kind: "boolean",
    operators: ["eq"],
    where: ({ value }) => (value ? exists(openReports) : not(exists(openReports))),
  }),
  reports: drizzle.conditionField({
    kind: "number",
    operators: ["gte", "lte", "between", "notBetween"],
    where: (call) => compareCount(call),
  }),
};

const dialect = new PgDialect();
const render = (where: SQL | undefined) => dialect.sqlToQuery(where!);
const hasOpen = (value: boolean): ColumnFilter => ({
  field: "hasOpenReport",
  filter: { kind: "boolean", operator: "eq", value },
});

describe("drizzle conditionField", () => {
  test("renders the condition itself (no `exists (…) = $1`)", () => {
    const { where } = drizzle.buildWhere({ spec, filters: [hasOpen(true)] });
    expect(render(where).sql).toBe(
      'exists (select 1 from "report" where ("report"."space_id" = "space"."id" and "report"."open" = $1))',
    );
    expect(render(drizzle.buildWhere({ spec, filters: [hasOpen(false)] }).where).sql).toBe(
      'not exists (select 1 from "report" where ("report"."space_id" = "space"."id" and "report"."open" = $1))',
    );
  });

  test("works inside not / and / or, next to columns", () => {
    const node: FilterNode = {
      type: "or",
      nodes: [
        { type: "not", node: { type: "column", ...hasOpen(true) } },
        {
          type: "and",
          nodes: [
            {
              type: "column",
              field: "state",
              filter: { kind: "text", operator: "eq", value: "public" },
            },
            {
              type: "column",
              field: "reports",
              filter: { kind: "number", operator: "between", from: 1, to: 3 },
            },
          ],
        },
      ],
    };
    const { sql: text, params } = render(drizzle.buildFilterNode({ spec, node }).where);
    expect(text).toBe(
      '(not exists (select 1 from "report" where ("report"."space_id" = "space"."id" and "report"."open" = $1))' +
        ' or ("space"."state" = $2 and ((select count(*)::int from "report" where "report"."space_id" = "space"."id") >= $3' +
        ' and (select count(*)::int from "report" where "report"."space_id" = "space"."id") <= $4)))',
    );
    expect(params).toEqual([true, "public", 1, 3]);
  });

  test("its operators are an allow-list in every mode", () => {
    const ne: ColumnFilter = {
      field: "hasOpenReport",
      filter: { kind: "boolean", operator: "ne", value: true },
    };
    expect(drizzle.buildWhere({ spec, filters: [ne] }).where).toBeUndefined(); // dropped
    expect(drizzle.buildWhere({ spec, filters: [ne], unknown: "refuse" })).toEqual([
      null,
      [{ path: ["filters", 0], field: "hasOpenReport", problem: "wrong_operator" }],
    ]);
    const wrongKind: ColumnFilter = {
      field: "hasOpenReport",
      filter: { kind: "text", operator: "eq", value: "x" },
    };
    expect(drizzle.buildWhere({ spec, filters: [wrongKind], unknown: "report" }).dropped).toEqual([
      { path: ["filters", 0], field: "hasOpenReport", problem: "wrong_kind" },
    ]);
  });

  test("date presets arrive resolved (gte / lt with Dates)", () => {
    const calls: AnyConditionCall[] = [];
    const created = drizzle.conditionField({
      kind: "date",
      operators: ["is"],
      where: (call) => {
        calls.push(call);
        return sql`true`;
      },
    });
    const preset: DatePreset = {
      kind: "date",
      operator: "is",
      unit: "day",
      timeZone: "UTC",
      anchor: "2026-01-01T00:00:00",
    };
    drizzle.buildWhere({
      spec: { created },
      filters: [{ field: "created", filter: preset }],
      resolveDate: () => ({ start: new Date("2026-01-01Z"), end: new Date("2026-01-02Z") }),
    });
    expect(calls).toEqual([
      { operator: "gte", value: new Date("2026-01-01Z") },
      { operator: "lt", value: new Date("2026-01-02Z") },
    ]);
  });

  test("describe works on a condition field like any field", () => {
    expect(describeColumnFilter({ columnFilter: hasOpen(true), label: "Has an open report" })).toBe(
      "Has an open report = true",
    );
  });
});

describe("drizzle conditionField on real Postgres", () => {
  let pg: Awaited<ReturnType<typeof startPglite>>;

  beforeAll(async () => {
    pg = await startPglite();
    await pg.sql.unsafe(`
      create table space (id text primary key, state text);
      create table report (space_id text, open boolean, severity integer);
      insert into space values ('a', 'public'), ('b', 'public'), ('c', 'private');
      insert into report values ('a', true, 1), ('a', false, 2), ('b', false, 1), ('b', false, 1), ('b', false, 3);
    `);
  }, PGLITE_TIMEOUT);
  afterAll(async () => pg?.stop());

  const ids = async (where: SQL | undefined) => {
    const db = drizzlePg(pg.sql);
    const rows = await db.select({ id: space.id }).from(space).where(where).orderBy(space.id);
    return rows.map((r) => r.id);
  };

  test("semi-join, anti-join and a computed count", async () => {
    expect(await ids(drizzle.buildWhere({ spec, filters: [hasOpen(true)] }).where)).toEqual(["a"]);
    expect(await ids(drizzle.buildWhere({ spec, filters: [hasOpen(false)] }).where)).toEqual([
      "b",
      "c",
    ]);
    const node: FilterNode = {
      type: "and",
      nodes: [
        {
          type: "column",
          field: "state",
          filter: { kind: "text", operator: "eq", value: "public" },
        },
        {
          type: "column",
          field: "reports",
          filter: { kind: "number", operator: "notBetween", from: 1, to: 2 },
        },
      ],
    };
    expect(await ids(drizzle.buildFilterNode({ spec, node }).where)).toEqual(["b"]); // 3 reports
  });

  test("PostgreSQL pulls the exists up into a join; `exists (…) = $1` stays a SubPlan", async () => {
    const plan = async (where: SQL) => {
      const q = render(where);
      const rows = await pg.sql.unsafe(
        `explain select id from space where ${q.sql}`,
        q.params as never,
      );
      return rows.map((r) => r["QUERY PLAN"]).join("\n");
    };
    const semi = await plan(drizzle.buildWhere({ spec, filters: [hasOpen(true)] }).where!);
    expect(semi).toMatch(/Join/);
    expect(semi).not.toMatch(/SubPlan/);
    const anti = await plan(drizzle.buildWhere({ spec, filters: [hasOpen(false)] }).where!);
    expect(anti).toMatch(/Anti Join/);
    // the 0.10 workaround: the expression forced into a column field, compared to a value
    const forced = await plan(eq(exists(openReports), true));
    expect(forced).toMatch(/SubPlan/);
  });
});

// ── the other adapters: same model, their own expression type ──────────────

const notOpen: FilterNode = { type: "not", node: { type: "column", ...hasOpen(true) } };
const between: FilterNode = {
  type: "column",
  field: "n",
  filter: { kind: "number", operator: "between", from: 1, to: 3 },
};

describe("conditionField in every adapter that renders an expression", () => {
  test("kysely", () => {
    const kdb = new Kysely<Record<string, never>>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const spec = {
      hasOpenReport: kysely.conditionField({
        kind: "boolean",
        operators: ["eq"],
        where: ({ value }) =>
          value ? ksql<SqlBool>`exists (select 1)` : ksql<SqlBool>`not exists (select 1)`,
      }),
      n: kysely.conditionField({
        kind: "number",
        operators: ["between"],
        where: ({ operator, value }) =>
          ksql<SqlBool>`n ${ksql.raw(operator === "gte" ? ">=" : "<=")} ${value}`,
      }),
    };
    const { where } = kysely.buildFilterNode({
      spec,
      node: { type: "and", nodes: [notOpen, between] },
    });
    const q = kdb
      .selectFrom("t" as never)
      .selectAll()
      .where(where!)
      .compile();
    expect(q.sql).toBe(
      'select * from "t" where (not (exists (select 1)) and (n >= $1 and n <= $2))',
    );
    expect(q.parameters).toEqual([1, 3]);
  });

  test("knex", () => {
    const spec = {
      hasOpenReport: knex.conditionField({
        kind: "boolean",
        operators: ["eq"],
        where: ({ value }) => ({ sql: "EXISTS (SELECT 1 WHERE ? )", bindings: [value] }),
      }),
    };
    expect(knex.buildFilterNodeSql({ spec, node: notOpen })).toEqual({
      sql: "NOT (EXISTS (SELECT 1 WHERE ? ))",
      bindings: [true],
    });
  });

  test("sql-tag passes its sql tag", () => {
    const { sql: tag, render: show } = fakeSqlTag();
    const spec = {
      hasOpenReport: sqlTag.conditionField({
        kind: "boolean",
        operators: ["eq"],
        where: ({ value }, sql) => sql`EXISTS (SELECT 1 WHERE open = ${value})`,
      }),
    };
    const { where } = sqlTag.buildFilterNode({ sql: tag, spec, node: notOpen });
    expect(show(where)).toEqual({
      sql: "NOT (EXISTS (SELECT 1 WHERE open = ?))",
      bindings: [true],
    });
  });

  test("memory: three-valued, and not keeps UNKNOWN", () => {
    type Row = { reports: { open: boolean }[] | null };
    const spec = {
      hasOpenReport: memory.conditionField({
        kind: "boolean",
        operators: ["eq"],
        where:
          ({ value }) =>
          (row: Row) =>
            row.reports === null ? null : row.reports.some((r) => r.open) === value,
      }),
    };
    const { predicate } = memory.buildFilterNodePredicate({ spec, node: notOpen });
    expect(predicate({ reports: [{ open: false }] })).toBe(true);
    expect(predicate({ reports: [{ open: true }] })).toBe(false);
    expect(predicate({ reports: null })).toBe(false); // NOT UNKNOWN is UNKNOWN
  });

  test("mongo / prisma / drizzle-rqb: their objects, negated their way", () => {
    const where = ({ value }: { value: boolean }) => ({ reports: { some: { open: value } } });
    const mongoSpec = {
      hasOpenReport: mongo.conditionField({ kind: "boolean", operators: ["eq"], where }),
    };
    expect(mongo.buildFilterNode({ spec: mongoSpec, node: notOpen }).filter).toEqual({
      $nor: [{ reports: { some: { open: true } } }],
    });
    const prismaSpec = {
      hasOpenReport: prisma.conditionField({ kind: "boolean", operators: ["eq"], where }),
    };
    expect(prisma.buildFilterNode({ spec: prismaSpec, node: notOpen }).where).toEqual({
      NOT: { reports: { some: { open: true } } },
    });
    const rqbSpec = {
      hasOpenReport: drizzleRqb.conditionField({ kind: "boolean", operators: ["eq"], where }),
    };
    expect(drizzleRqb.buildFilterNode({ spec: rqbSpec, node: notOpen }).where).toEqual({
      NOT: { reports: { some: { open: true } } },
    });
  });

  test("elasticsearch: a not puts the clause in must_not", () => {
    const clause = { nested: { path: "reports", query: { term: { "reports.open": true } } } };
    const spec = {
      hasOpenReport: elasticsearch.conditionField({
        kind: "boolean",
        operators: ["eq"],
        where: () => clause,
      }),
    };
    expect(elasticsearch.buildFilterNode({ spec, node: notOpen }).query).toEqual({
      bool: { must_not: [clause] },
    });
    expect(elasticsearch.buildQuery({ spec, filters: [hasOpen(true)] }).query).toEqual(clause);
  });

  test("strictness reaches condition fields in every adapter", () => {
    const where = () => ({});
    const spec = {
      hasOpenReport: mongo.conditionField({ kind: "boolean", operators: ["eq"], where }),
    };
    expect(
      mongo.buildFilter({
        spec,
        filters: [{ field: "hasOpenReport", filter: { kind: "boolean", operator: "isNull" } }],
        unknown: "refuse",
      }),
    ).toEqual([
      null,
      [{ path: ["filters", 0], field: "hasOpenReport", problem: "wrong_operator" }],
    ]);
  });
});
