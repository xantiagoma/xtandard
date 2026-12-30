import { describe, expect, test } from "vitest";
import { PgDialect, pgTable, text } from "drizzle-orm/pg-core";

import {
  compileFilterNode,
  compileFilters,
  createFilterUrlCodec,
  expandFilterNode,
  expandFilters,
  FilterLimitError,
  MAX_FILTER_DEPTH,
  parseSortParam,
  type ColumnFilter,
  type CompiledWhere,
  type FilterNode,
} from "../src/filters/index.ts";
import * as drizzle from "../src/filters/drizzle/index.ts";
import * as drizzleRqb from "../src/filters/drizzle-rqb.ts";
import * as elasticsearch from "../src/filters/elasticsearch.ts";
import * as knex from "../src/filters/knex.ts";
import * as kysely from "../src/filters/kysely.ts";
import * as memory from "../src/filters/memory.ts";
import * as mongo from "../src/filters/mongo.ts";
import * as postgrest from "../src/filters/postgrest.ts";
import * as prisma from "../src/filters/prisma.ts";
import * as sqlTag from "../src/filters/sql-tag.ts";
import { createTableBridge, numberColumn, textColumn } from "../src/filters/tanstack-table.ts";
import { fakeSqlTag } from "./sql-tag-helpers.ts";

const leaf = (field: string, value = "public"): FilterNode => ({
  type: "column",
  field,
  filter: { kind: "text", operator: "eq", value },
});

/** `n` nested `not`s around one leaf (depth n + 1). */
function nestedNot(n: number): FilterNode {
  let node = leaf("state");
  for (let i = 0; i < n; i += 1) node = { type: "not", node };
  return node;
}

// The four problems, one condition each, after one good condition.
const mixed = [
  { field: "state", filter: { kind: "text", operator: "eq", value: "public" } },
  { field: "sate", filter: { kind: "text", operator: "eq", value: "public" } },
  { field: "state", filter: { kind: "number", operator: "eq", value: 3 } },
  { field: "state", filter: { kind: "text", operator: "lt", value: "a" } },
  { field: "state", filter: { kind: "text", operator: "eq", value: 3 } },
] as unknown as ColumnFilter[];

const mixedProblems = [
  { path: ["filters", 1], field: "sate", problem: "unknown_field" },
  { path: ["filters", 2], field: "state", problem: "wrong_kind" },
  { path: ["filters", 3], field: "state", problem: "wrong_operator" },
  { path: ["filters", 4], field: "state", problem: "wrong_value" },
];

const kinds = { state: "text" } as const;
const stateWhere: CompiledWhere = {
  type: "cond",
  cond: { field: "state", op: "eq", value: "public" },
};

describe("compileFilters: unknown", () => {
  test("drop (default) keeps the 0.10 behaviour: field + kind only", () => {
    const { where } = compileFilters({ spec: kinds, filters: mixed });
    // 0.10 passed a wrong operator / value through to the renderer; drop still does.
    expect(where).toEqual({
      type: "and",
      nodes: [
        stateWhere,
        { type: "cond", cond: { field: "state", op: "lt", value: "a" } },
        { type: "cond", cond: { field: "state", op: "eq", value: 3 } },
      ],
    });
    expect(compileFilters({ spec: kinds, filters: mixed, unknown: "drop" }).where).toEqual(where);
  });

  test("report drops all four problems and lists them", () => {
    const out = compileFilters({ spec: kinds, filters: mixed, unknown: "report" });
    expect(out.where).toEqual(stateWhere);
    expect(out.dropped).toEqual(mixedProblems);
  });

  test("refuse returns an error Result with every problem", () => {
    expect(compileFilters({ spec: kinds, filters: mixed, unknown: "refuse" })).toEqual([
      null,
      mixedProblems,
    ]);
    expect(compileFilters({ spec: kinds, filters: [mixed[0]!], unknown: "refuse" })).toEqual([
      { where: stateWhere },
      null,
    ]);
  });

  test("a filter that is only an unknown field is never 'every row' under refuse", () => {
    const [ok, problems] = compileFilters({
      spec: kinds,
      filters: [mixed[1]!],
      unknown: "refuse",
    });
    expect(ok).toBeNull();
    expect(problems).toEqual([{ ...mixedProblems[0], path: ["filters", 0] }]);
  });

  test("prototype keys are not fields", () => {
    const out = compileFilters({
      spec: kinds,
      filters: [{ field: "toString", filter: { kind: "text", operator: "isNull" } }],
      unknown: "report",
    });
    expect(out.dropped).toEqual([
      { path: ["filters", 0], field: "toString", problem: "unknown_field" },
    ]);
  });

  test("checks the arguments of every operator group", () => {
    const spec = { n: "number", d: "date", a: "array", b: "boolean", e: "enum" } as const;
    const bad = [
      { field: "n", filter: { kind: "number", operator: "between", from: 1 } },
      { field: "n", filter: { kind: "number", operator: "inArray", values: [1, "2"] } },
      {
        field: "d",
        filter: { kind: "date", operator: "is", unit: "fortnight", timeZone: "UTC", anchor: "x" },
      },
      { field: "a", filter: { kind: "array", operator: "arrayOverlaps", values: [true] } },
      { field: "b", filter: { kind: "boolean", operator: "eq", value: "true" } },
      { field: "e", filter: { kind: "enum", operator: "eq" } },
    ] as unknown as ColumnFilter[];
    const out = compileFilters({ spec, filters: bad, unknown: "report" });
    expect(out.where).toBeNull();
    expect(out.dropped.map((p) => p.problem)).toEqual(Array(6).fill("wrong_value"));
  });

  test("a malformed list item is wrong_value with an empty field", () => {
    const out = compileFilters({
      spec: kinds,
      filters: [null] as unknown as ColumnFilter[],
      unknown: "report",
    });
    expect(out.dropped).toEqual([{ path: ["filters", 0], field: "", problem: "wrong_value" }]);
  });
});

describe("compileFilterNode: unknown inside not/and/or", () => {
  const node: FilterNode = {
    type: "or",
    nodes: [
      leaf("state"),
      { type: "not", node: leaf("sate") },
      { type: "and", nodes: [leaf("nope"), leaf("state", "x")] },
    ],
  };

  test("drop: the not around nothing disappears (0.10)", () => {
    expect(compileFilterNode({ spec: kinds, node }).where).toEqual({
      type: "or",
      nodes: [
        stateWhere,
        { type: "and", nodes: [{ type: "cond", cond: { field: "state", op: "eq", value: "x" } }] },
      ],
    });
  });

  test("report: paths point into the tree", () => {
    expect(compileFilterNode({ spec: kinds, node, unknown: "report" }).dropped).toEqual([
      { path: ["node", "nodes", 1, "node"], field: "sate", problem: "unknown_field" },
      { path: ["node", "nodes", 2, "nodes", 0], field: "nope", problem: "unknown_field" },
    ]);
  });

  test("refuse: a not around an unknown field is refused, not 'not nothing'", () => {
    const [ok, problems] = compileFilterNode({
      spec: kinds,
      node: { type: "not", node: leaf("sate") },
      unknown: "refuse",
    });
    expect(ok).toBeNull();
    expect(problems).toEqual([{ path: ["node", "node"], field: "sate", problem: "unknown_field" }]);
  });

  test("a malformed group is reported", () => {
    const out = compileFilterNode({
      spec: kinds,
      node: { type: "xor", nodes: [] } as unknown as FilterNode,
      unknown: "report",
    });
    expect(out).toEqual({
      where: null,
      dropped: [{ path: ["node"], field: "", problem: "wrong_value" }],
    });
  });
});

describe("limits", () => {
  test("depth, conditions and values are refused with the limit", () => {
    expect(compileFilterNode({ spec: kinds, node: nestedNot(3), limits: { depth: 3 } })).toEqual([
      null,
      [{ path: ["node", "node", "node", "node"], problem: "too_deep", limit: 3 }],
    ]);
    const wide: FilterNode = { type: "and", nodes: [leaf("state"), leaf("state"), leaf("state")] };
    expect(compileFilterNode({ spec: kinds, node: wide, limits: { conditions: 2 } })).toEqual([
      null,
      [{ path: ["node", "nodes", 2], problem: "too_many_conditions", limit: 2 }],
    ]);
    const list: ColumnFilter[] = [
      { field: "state", filter: { kind: "text", operator: "inArray", values: ["a", "b"] } },
      { field: "state", filter: { kind: "text", operator: "inArray", values: ["c"] } },
    ];
    expect(compileFilters({ spec: kinds, filters: list, limits: { values: 2 } })).toEqual([
      null,
      [{ path: ["filters", 1], problem: "too_many_values", limit: 2 }],
    ]);
    expect(compileFilters({ spec: kinds, filters: list, limits: { conditions: 1 } })[1]).toEqual([
      { path: ["filters", 1], problem: "too_many_conditions", limit: 1 },
    ]);
  });

  test("within the limits a Result wraps the plain value (with dropped under report)", () => {
    expect(compileFilterNode({ spec: kinds, node: leaf("state"), limits: { depth: 3 } })).toEqual([
      { where: stateWhere },
      null,
    ]);
    expect(
      compileFilterNode({
        spec: kinds,
        node: leaf("sate"),
        unknown: "report",
        limits: { depth: 3 },
      }),
    ).toEqual([
      { where: null, dropped: [{ path: ["node"], field: "sate", problem: "unknown_field" }] },
      null,
    ]);
  });

  test("limits.depth can't go past MAX_FILTER_DEPTH", () => {
    const [, problems] = compileFilterNode({
      spec: kinds,
      node: nestedNot(MAX_FILTER_DEPTH),
      limits: { depth: 10_000 },
    });
    expect(problems).toEqual([expect.objectContaining({ problem: "too_deep", limit: 100 })]);
  });

  test("5,000 nested not: a plain call throws FilterLimitError, never a stack overflow", () => {
    const node = nestedNot(5000);
    expect(() => compileFilterNode({ spec: kinds, node })).toThrow(FilterLimitError);
    expect(compileFilterNode({ spec: kinds, node, unknown: "refuse" })[1]).toEqual([
      expect.objectContaining({ problem: "too_deep", limit: MAX_FILTER_DEPTH }),
    ]);
    const t = pgTable("t", { state: text("state") });
    expect(() =>
      drizzle.buildFilterNode({ spec: { state: drizzle.textField({ column: t.state }) }, node }),
    ).toThrow(FilterLimitError);
  });

  test("MAX_FILTER_DEPTH itself compiles and renders", () => {
    const t = pgTable("t", { state: text("state") });
    const { where } = drizzle.buildFilterNode({
      spec: { state: drizzle.textField({ column: t.state }) },
      node: nestedNot(MAX_FILTER_DEPTH - 1),
    });
    expect(new PgDialect().sqlToQuery(where!).params).toEqual(["public"]);
  });

  test("renderers refuse a hand-built AST deeper than any compile makes", () => {
    let where: CompiledWhere = stateWhere;
    for (let i = 0; i < 5000; i += 1) where = { type: "not", node: where };
    const t = pgTable("t", { state: text("state") });
    expect(() => drizzle.toDrizzleWhere({ where, columns: { state: t.state } })).toThrow(
      FilterLimitError,
    );
    expect(() => mongo.toMongoFilter({ where, paths: { state: "state" } })).toThrow(
      FilterLimitError,
    );
    expect(() => knex.toFilterWhereSql({ where, columns: { state: "state" } })).toThrow(
      FilterLimitError,
    );
    expect(() => memory.toFilterPredicate({ where, paths: { state: "state" } })).toThrow(
      FilterLimitError,
    );
  });
});

// ── every adapter gets it from the portable layer ──────────────────────────

type Adapter = {
  name: string;
  build: (opts: object) => unknown;
  buildNode: (opts: object) => unknown;
  key: string;
};

const t = pgTable("space", { state: text("state") });
const { sql } = fakeSqlTag();

const adapters: Adapter[] = [
  {
    name: "drizzle",
    build: (o) =>
      drizzle.buildWhere({
        spec: { state: drizzle.textField({ column: t.state }) },
        filters: [],
        ...o,
      } as never),
    buildNode: (o) =>
      drizzle.buildFilterNode({
        spec: { state: drizzle.textField({ column: t.state }) },
        ...o,
      } as never),
    key: "where",
  },
  {
    name: "drizzle-rqb",
    build: (o) =>
      drizzleRqb.buildWhere({
        spec: { state: drizzleRqb.textField({ column: "state" }) },
        ...o,
      } as never),
    buildNode: (o) =>
      drizzleRqb.buildFilterNode({
        spec: { state: drizzleRqb.textField({ column: "state" }) },
        ...o,
      } as never),
    key: "where",
  },
  {
    name: "drizzle-rqb v1",
    build: (o) =>
      drizzleRqb.buildRqbV1Where({
        spec: { state: drizzleRqb.textField({ column: "state" }) },
        ...o,
      } as never),
    buildNode: (o) =>
      drizzleRqb.buildRqbV1FilterNode({
        spec: { state: drizzleRqb.textField({ column: "state" }) },
        ...o,
      } as never),
    key: "where",
  },
  {
    name: "kysely",
    build: (o) =>
      kysely.buildWhere({ spec: { state: kysely.textField({ column: "state" }) }, ...o } as never),
    buildNode: (o) =>
      kysely.buildFilterNode({
        spec: { state: kysely.textField({ column: "state" }) },
        ...o,
      } as never),
    key: "where",
  },
  {
    name: "knex",
    build: (o) =>
      knex.buildWhereSql({ spec: { state: knex.textField({ column: "state" }) }, ...o } as never),
    buildNode: (o) =>
      knex.buildFilterNodeSql({
        spec: { state: knex.textField({ column: "state" }) },
        ...o,
      } as never),
    key: "fragment",
  },
  {
    name: "sql-tag",
    build: (o) =>
      sqlTag.buildWhere({
        sql,
        spec: { state: sqlTag.textField({ column: "state" }) },
        ...o,
      } as never),
    buildNode: (o) =>
      sqlTag.buildFilterNode({
        sql,
        spec: { state: sqlTag.textField({ column: "state" }) },
        ...o,
      } as never),
    key: "where",
  },
  {
    name: "mongo",
    build: (o) =>
      mongo.buildFilter({ spec: { state: mongo.textField({ path: "state" }) }, ...o } as never),
    buildNode: (o) =>
      mongo.buildFilterNode({ spec: { state: mongo.textField({ path: "state" }) }, ...o } as never),
    key: "filter",
  },
  {
    name: "prisma",
    build: (o) =>
      prisma.buildWhere({ spec: { state: prisma.textField({ field: "state" }) }, ...o } as never),
    buildNode: (o) =>
      prisma.buildFilterNode({
        spec: { state: prisma.textField({ field: "state" }) },
        ...o,
      } as never),
    key: "where",
  },
  {
    name: "memory",
    build: (o) =>
      memory.buildFilterPredicate({
        spec: { state: memory.textField({ path: "state" }) },
        ...o,
      } as never),
    buildNode: (o) =>
      memory.buildFilterNodePredicate({
        spec: { state: memory.textField({ path: "state" }) },
        ...o,
      } as never),
    key: "predicate",
  },
  {
    name: "postgrest",
    build: (o) =>
      postgrest.buildParams({
        spec: { state: postgrest.textField({ column: "state" }) },
        ...o,
      } as never),
    buildNode: (o) =>
      postgrest.buildFilterNode({
        spec: { state: postgrest.textField({ column: "state" }) },
        ...o,
      } as never),
    key: "params",
  },
  {
    name: "elasticsearch",
    build: (o) =>
      elasticsearch.buildQuery({
        spec: { state: elasticsearch.textField({ field: "state" }) },
        ...o,
      } as never),
    buildNode: (o) =>
      elasticsearch.buildFilterNode({
        spec: { state: elasticsearch.textField({ field: "state" }) },
        ...o,
      } as never),
    key: "query",
  },
];

const typo: ColumnFilter[] = [
  { field: "sate", filter: { kind: "text", operator: "eq", value: "public" } },
];
const typoProblem = { path: ["filters", 0], field: "sate", problem: "unknown_field" };

describe.each(adapters)("$name", ({ build, buildNode, key }) => {
  test("refuse: a typo is an error, not every row", () => {
    expect(build({ filters: typo, unknown: "refuse" })).toEqual([null, [typoProblem]]);
    expect(buildNode({ node: { type: "not", node: leaf("sate") }, unknown: "refuse" })).toEqual([
      null,
      [{ path: ["node", "node"], field: "sate", problem: "unknown_field" }],
    ]);
  });

  test("report: the plain output plus dropped", () => {
    const out = build({ filters: typo, unknown: "report" }) as Record<string, unknown>;
    expect(out.dropped).toEqual([typoProblem]);
    expect(key in out).toBe(true);
  });

  test("ok under refuse: a Result of the plain output", () => {
    const [ok, err] = build({
      filters: [{ field: "state", filter: { kind: "text", operator: "eq", value: "x" } }],
      unknown: "refuse",
    }) as [Record<string, unknown>, null];
    expect(err).toBeNull();
    expect(Object.keys(ok)).toEqual([key]);
    expect(ok[key]).toBeDefined();
  });

  test("limits: refused before rendering", () => {
    expect(buildNode({ node: nestedNot(5000), limits: { depth: 4 } })).toEqual([
      null,
      [expect.objectContaining({ problem: "too_deep", limit: 4 })],
    ]);
    expect(() => buildNode({ node: nestedNot(5000) })).toThrow(FilterLimitError);
  });
});

test("the request's own example (drizzle, verbatim spec)", () => {
  const space = pgTable("space", { state: text("state") });
  const spec = { state: drizzle.textField({ column: space.state }) };
  const dialect = new PgDialect();

  const ok = drizzle.buildWhere({
    spec,
    filters: [{ field: "state", filter: { kind: "text", operator: "eq", value: "public" } }],
  }).where;
  expect(dialect.sqlToQuery(ok!).sql).toBe('"space"."state" = $1');

  expect(drizzle.buildWhere({ spec, filters: typo }).where).toBeUndefined(); // 0.10: every row
  expect(drizzle.buildWhere({ spec, filters: typo, unknown: "refuse" })).toEqual([
    null,
    [typoProblem],
  ]);
  const wrongKind: ColumnFilter[] = [
    { field: "state", filter: { kind: "number", operator: "eq", value: 3 } },
  ];
  const reported = drizzle.buildWhere({ spec, filters: wrongKind, unknown: "report" });
  expect(reported.where).toBeUndefined();
  expect(reported.dropped).toEqual([
    { path: ["filters", 0], field: "state", problem: "wrong_kind" },
  ]);
});

test("knex keeps the bare fragment in the plain call", () => {
  const spec = { state: knex.textField({ column: "state" }) };
  expect(knex.buildWhereSql({ spec, filters: typo })).toBeNull();
  expect(knex.buildWhereSql({ spec, filters: typo, unknown: "report" })).toEqual({
    fragment: null,
    dropped: [typoProblem],
  });
});

// ── URL codec ───────────────────────────────────────────────────────────────

describe("URL codec", () => {
  const codecKinds = { title: "text", priority: "number" } as const;

  test("expandFilterNode classifies every leaf problem", () => {
    const compact = {
      or: [
        { f: "secret", o: "eq", v: "x" },
        { f: "title", o: "zz", v: "x" },
        { f: "title", o: "lt", v: "x" },
        { f: "priority", o: "eq", v: "1" },
        7,
        { f: "priority", o: "ge", v: 2 },
      ],
    };
    const out = expandFilterNode({ compact, kinds: codecKinds, unknown: "report" });
    expect(out.node).toEqual({
      type: "or",
      nodes: [
        {
          type: "column",
          field: "priority",
          filter: { kind: "number", operator: "gte", value: 2 },
        },
      ],
    });
    expect(out.dropped).toEqual([
      { path: ["compact", "or", 0], field: "secret", problem: "unknown_field" },
      { path: ["compact", "or", 1], field: "title", problem: "wrong_operator" },
      { path: ["compact", "or", 2], field: "title", problem: "wrong_operator" },
      { path: ["compact", "or", 3], field: "priority", problem: "wrong_value" },
      { path: ["compact", "or", 4], field: "", problem: "wrong_value" },
    ]);
    // drop (default) gives the same node, as in 0.10
    expect(expandFilterNode({ compact, kinds: codecKinds }).node).toEqual(out.node);
  });

  test("refuse and limits", () => {
    expect(
      expandFilterNode({
        compact: { not: { f: "secret", o: "nu" } },
        kinds: codecKinds,
        unknown: "refuse",
      }),
    ).toEqual([null, [{ path: ["compact", "not"], field: "secret", problem: "unknown_field" }]]);

    let deep: unknown = { f: "title", o: "nu" };
    for (let i = 0; i < 5000; i += 1) deep = { not: deep };
    expect(() => expandFilterNode({ compact: deep, kinds: codecKinds })).toThrow(FilterLimitError);
    expect(() => createFilterUrlCodec({ kinds: codecKinds }).decodeNode(deep)).toThrow(
      FilterLimitError,
    );
    expect(expandFilterNode({ compact: deep, kinds: codecKinds, limits: { depth: 5 } })).toEqual([
      null,
      [expect.objectContaining({ problem: "too_deep", limit: 5 })],
    ]);
  });

  test("expandFilters (flat)", () => {
    const compact = [
      { f: "priority", o: "bt", fr: 1, to: 3 },
      { f: "nope", o: "eq", v: 1 },
    ];
    expect(expandFilters({ compact, kinds: codecKinds, unknown: "refuse" })).toEqual([
      null,
      [{ path: ["compact", 1], field: "nope", problem: "unknown_field" }],
    ]);
    expect(expandFilters({ compact, kinds: codecKinds, limits: { conditions: 1 } })[1]).toEqual([
      { path: ["compact", 1], problem: "too_many_conditions", limit: 1 },
    ]);
  });
});

// ── sort ────────────────────────────────────────────────────────────────────

describe("parseSortParam", () => {
  test("drop (default) is 0.10", () => {
    expect(parseSortParam({ value: "nope:sideways,name:asc" })).toEqual({
      sort: [{ field: "name", dir: "asc" }],
    });
  });

  test("fields allow-lists; report and refuse list the problems", () => {
    const value = "nope:asc,name:sideways,:asc,price:asc:x,name:asc";
    expect(parseSortParam({ value, fields: ["name", "price"], unknown: "report" })).toEqual({
      sort: [{ field: "name", dir: "asc" }],
      dropped: [
        { path: ["value", 0], field: "nope", problem: "unknown_field" },
        { path: ["value", 1], field: "name", problem: "wrong_value" },
        { path: ["value", 2], field: "", problem: "wrong_value" },
        { path: ["value", 3], field: "price", problem: "wrong_value" },
      ],
    });
    expect(parseSortParam({ value: "nope:sideways,name:asc", unknown: "refuse" })).toEqual([
      null,
      [{ path: ["value", 0], field: "nope", problem: "wrong_value" }],
    ]);
    expect(parseSortParam({ value: "name", fields: ["name"], unknown: "refuse" })).toEqual([
      { sort: [{ field: "name", dir: "desc" }] },
      null,
    ]);
  });
});

// ── TanStack Table bridge ───────────────────────────────────────────────────

describe("tanstack-table bridge", () => {
  const bridge = createTableBridge({ columns: { name: textColumn(), price: numberColumn() } });
  const state = [
    { id: "name", value: "ada" },
    { id: "nmae", value: "ada" },
    { id: "price", value: "abc" },
    { id: "price", value: "" },
  ];

  test("plain toFilters is unchanged", () => {
    expect(bridge.toFilters(state)).toEqual([
      { field: "name", filter: { kind: "text", operator: "contains", value: "ada" } },
    ]);
  });

  test("report / refuse; empty values are not problems", () => {
    const problems = [
      { path: ["columnFilters", 1], field: "nmae", problem: "unknown_field" },
      { path: ["columnFilters", 2], field: "price", problem: "wrong_value" },
    ];
    expect(bridge.toFilters(state, { unknown: "report" })).toEqual({
      filters: bridge.toFilters(state),
      dropped: problems,
    });
    expect(bridge.toFilters(state, { unknown: "refuse" })).toEqual([null, problems]);
    expect(bridge.toFilters([state[0]!, state[3]!], { unknown: "refuse" })).toEqual([
      { filters: bridge.toFilters([state[0]!]) },
      null,
    ]);
  });
});
