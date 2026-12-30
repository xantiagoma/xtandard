import { parsePaginationParams } from "../src/entry-pagination.ts";
import { describe, expect, test } from "vitest";
import { PgDialect, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { combineWhere, createDrizzleKeyset } from "../src/filters/drizzle/pagination.ts";

const tbl = pgTable("tbl", {
  id: text("id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }),
});

const strict = pgTable("strict", {
  id: text("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
});

const dialect = new PgDialect();

describe("parsePaginationParams (transport → normalized input)", () => {
  test("detects page / offset / cursor styles", () => {
    expect(parsePaginationParams({ page: 3, per_page: 25 })).toMatchObject({
      type: "page",
      page: 3,
      pageSize: 25,
    });
    expect(parsePaginationParams({ limit: 10, offset: 40 })).toMatchObject({
      type: "offset",
      limit: 10,
      offset: 40,
    });
    expect(parsePaginationParams({ cursor: "abc" })).toMatchObject({
      type: "cursor",
      cursor: "abc",
    });
  });

  test("clamps an oversized page size", () => {
    const parsed = parsePaginationParams({ page: 1, per_page: 10_000 }, { maxPageSize: 100 });

    expect(parsed).toMatchObject({ type: "page", pageSize: 100 });
  });
});

describe("createDrizzleKeyset", () => {
  const keyset = createDrizzleKeyset({
    sort: [
      { key: "createdAt", order: "desc" },
      { key: "id", order: "desc" },
    ],
    columns: { createdAt: tbl.createdAt, id: tbl.id },
  });

  test("keys() reflects the sort order", () => {
    expect(keyset.keys()).toEqual(["createdAt", "id"]);
  });

  test("orderBy renders DESC order keys", () => {
    const order = keyset.orderBy("forward");
    const sql = order.map((o) => dialect.sqlToQuery(o).sql.toLowerCase()).join(", ");

    expect(sql).toContain("desc");
  });

  test("where renders a lexicographic seek for a cursor position", () => {
    const seek = keyset.where(
      { createdAt: new Date("2026-06-18T00:00:00Z"), id: "run_x" },
      "forward",
    );

    expect(seek).toBeDefined();
    const q = seek ? dialect.sqlToQuery(seek) : null;
    expect(q?.sql.toLowerCase()).toContain(" or ");
    expect(q?.params).toHaveLength(3); // (a<x) OR (a=x AND b<y) → 3 bound params
  });

  test("first page (null cursor) has no seek", () => {
    expect(keyset.where(null, "forward")).toBeUndefined();
  });
});

describe('createDrizzleKeyset compare: "row"', () => {
  const desc = [
    { key: "createdAt", order: "desc" as const },
    { key: "id", order: "desc" as const },
  ];
  const at = new Date("2026-06-18T00:00:00Z");

  test("renders one row comparison; default stays the OR", () => {
    const keyset = createDrizzleKeyset({
      sort: desc,
      columns: { createdAt: strict.createdAt, id: strict.id },
      compare: "row",
    });
    const seek = dialect.sqlToQuery(keyset.where({ createdAt: at, id: "p_9" })!);
    expect(seek).toMatchObject({
      sql: '("strict"."created_at", "strict"."id") < ($1, $2)',
      params: ["2026-06-18T00:00:00.000Z", "p_9"],
    });
    expect(dialect.sqlToQuery(keyset.where({ createdAt: at, id: "p_9" }, "backward")!).sql).toBe(
      '("strict"."created_at", "strict"."id") > ($1, $2)',
    );
    expect(keyset.where(null)).toBeUndefined();
  });

  test("refuses at construction: nullable column, mixed directions, unmapped sort key", () => {
    expect(() =>
      createDrizzleKeyset({
        sort: desc,
        columns: { createdAt: tbl.createdAt, id: tbl.id },
        compare: "row",
      }),
    ).toThrow(
      'createDrizzleKeyset: compare: "row" needs columns that are never NULL, but "createdAt" is a nullable column',
    );
    expect(() =>
      createDrizzleKeyset({
        sort: [desc[0]!, { key: "id", order: "asc" }],
        columns: { createdAt: strict.createdAt, id: strict.id },
        compare: "row",
      }),
    ).toThrow(/"id" sorts the other way from "createdAt"/);
    expect(() =>
      createDrizzleKeyset({ sort: desc, columns: { createdAt: strict.createdAt }, compare: "row" }),
    ).toThrow(/needs a column for every sort key, but "id" has none/);
  });

  test("notNull declares a nullable column the query filters IS NOT NULL", () => {
    const keyset = createDrizzleKeyset({
      sort: desc,
      columns: { createdAt: tbl.createdAt, id: tbl.id },
      compare: "row",
      notNull: ["createdAt", "id"],
    });
    expect(dialect.sqlToQuery(keyset.where({ createdAt: at, id: "x" })!).sql).toBe(
      '("tbl"."created_at", "tbl"."id") < ($1, $2)',
    );
  });
});

describe("combineWhere", () => {
  test("ANDs defined conditions and drops undefined", () => {
    const seek = createDrizzleKeyset({
      sort: [{ key: "id", order: "asc" }],
      columns: { id: tbl.id },
    }).where({ id: "x" });

    expect(combineWhere(undefined, undefined)).toBeUndefined();
    expect(combineWhere(seek, undefined)).toBeDefined();
  });
});
