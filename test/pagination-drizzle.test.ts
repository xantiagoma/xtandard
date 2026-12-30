import { sql } from "drizzle-orm";
import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { PgDialect } from "drizzle-orm/pg-core/dialect";
import { describe, expect, test } from "vitest";
import { assertNotNull } from "../src/assert-not-null.ts";
import { createKeysetSpec } from "../src/keyset.ts";
import { toDrizzleKeyset } from "../src/pagination-drizzle.ts";

const posts = pgTable("posts", {
  id: integer("id"),
  createdAt: timestamp("created_at"),
  firstName: text("first_name"),
  lastName: text("last_name"),
});

const spaces = pgTable("spaces", {
  id: integer("id").primaryKey(),
  publishedAt: timestamp("published_at").notNull(),
  title: text("title"),
});

const dialect = new PgDialect();

const render = (statement: ReturnType<typeof sql>) => dialect.sqlToQuery(statement);

describe("toDrizzleKeyset", () => {
  const keyset = createKeysetSpec({
    sort: [
      { key: "createdAt", order: "asc" },
      { key: "id", order: "asc" },
    ],
  });

  test("renders where SQL", () => {
    const drizzleKeyset = toDrizzleKeyset({ createdAt: posts.createdAt, id: posts.id });
    const where = drizzleKeyset.where(keyset.where({ createdAt: new Date("2024-01-01"), id: 42 }));

    const definedWhere = assertNotNull(where);
    expect(render(definedWhere).sql).toBe(
      '("posts"."created_at" > $1 or ("posts"."created_at" = $2 and "posts"."id" > $3))',
    );
    expect(render(definedWhere).params).toEqual([
      "2024-01-01T00:00:00.000Z",
      "2024-01-01T00:00:00.000Z",
      42,
    ]);
  });

  test("first page where is undefined", () => {
    const drizzleKeyset = toDrizzleKeyset({ createdAt: posts.createdAt, id: posts.id });
    expect(drizzleKeyset.where(null)).toBeUndefined();
  });

  test("renders order by", () => {
    const drizzleKeyset = toDrizzleKeyset({ createdAt: posts.createdAt, id: posts.id });
    const order = drizzleKeyset.orderBy(keyset.orderBy("backward"));

    expect(order.map((item) => render(item).sql)).toEqual([
      '"posts"."created_at" desc',
      '"posts"."id" desc',
    ]);
  });

  test("supports SQL expression mappings", () => {
    const expr = createKeysetSpec({ sort: [{ key: "normalizedName" }, { key: "id" }] });
    const drizzleKeyset = toDrizzleKeyset({
      normalizedName: sql<string>`upper(${posts.firstName} || ' ' || ${posts.lastName})`,
      id: posts.id,
    });
    const where = drizzleKeyset.where(expr.where({ normalizedName: "SANTI MONTOYA", id: 7 }));

    expect(render(assertNotNull(where)).sql).toBe(
      `(upper("posts"."first_name" || ' ' || "posts"."last_name") > $1 or (upper("posts"."first_name" || ' ' || "posts"."last_name") = $2 and "posts"."id" > $3))`,
    );
    expect(render(where!).params).toEqual(["SANTI MONTOYA", "SANTI MONTOYA", 7]);
  });

  test("throws on missing column mapping", () => {
    const drizzleKeyset = toDrizzleKeyset({ id: posts.id });
    expect(() => drizzleKeyset.where(keyset.where({ createdAt: "x", id: 1 }))).toThrow(
      /missing column mapping/,
    );
  });
});

describe('toDrizzleKeyset compare: "row"', () => {
  const keyset = createKeysetSpec({
    sort: [
      { key: "publishedAt", order: "desc" },
      { key: "id", order: "desc" },
    ],
  });
  const at = new Date("2026-01-01T00:00:00Z");

  test("NOT NULL columns → one row comparison, params encoded like gt()/lt()", () => {
    const k = toDrizzleKeyset(
      { publishedAt: spaces.publishedAt, id: spaces.id },
      { compare: "row" },
    );
    const where = render(assertNotNull(k.where(keyset.where({ publishedAt: at, id: 7 }))));

    expect(where.sql).toBe('("spaces"."published_at", "spaces"."id") < ($1, $2)');
    expect(where.params).toEqual(["2026-01-01T00:00:00.000Z", 7]);
    expect(
      render(assertNotNull(k.where(keyset.where({ publishedAt: at, id: 7 }, "backward")))).sql,
    ).toBe('("spaces"."published_at", "spaces"."id") > ($1, $2)');
    expect(k.where(null)).toBeUndefined();
    expect(k.orderBy(keyset.orderBy()).map((o) => render(o).sql)).toEqual([
      '"spaces"."published_at" desc',
      '"spaces"."id" desc',
    ]);
  });

  test("the default output is unchanged", () => {
    const k = toDrizzleKeyset({ publishedAt: spaces.publishedAt, id: spaces.id });
    expect(render(assertNotNull(k.where(keyset.where({ publishedAt: at, id: 7 })))).sql).toBe(
      '("spaces"."published_at" < $1 or ("spaces"."published_at" = $2 and "spaces"."id" < $3))',
    );
  });

  test("refuses a nullable column unless declared in notNull", () => {
    const k = toDrizzleKeyset({ createdAt: posts.createdAt, id: spaces.id }, { compare: "row" });
    const spec = createKeysetSpec({ sort: [{ key: "createdAt" }, { key: "id" }] });
    const where = spec.where({ createdAt: at, id: 1 });

    expect(() => k.where(where)).toThrow(
      'toDrizzleKeyset: compare: "row" needs columns that are never NULL, but "createdAt" is a nullable column',
    );
    // orderBy checks too, so the first page already fails.
    expect(() => k.orderBy(spec.orderBy())).toThrow(/"createdAt" is a nullable column/);

    const declared = toDrizzleKeyset(
      { createdAt: posts.createdAt, id: spaces.id },
      { compare: "row", notNull: ["createdAt"] },
    );
    expect(render(assertNotNull(declared.where(where))).sql).toBe(
      '("posts"."created_at", "spaces"."id") > ($1, $2)',
    );
  });

  test("refuses an SQL expression unless declared", () => {
    const columns = {
      day: sql<string>`date_trunc('day', ${spaces.publishedAt})`,
      id: spaces.id,
    };
    const spec = createKeysetSpec({ sort: [{ key: "day" }, { key: "id" }] });
    const where = spec.where({ day: "2026-01-01", id: 1 });

    expect(() => toDrizzleKeyset(columns, { compare: "row" }).where(where)).toThrow(
      '"day" has no nullability information',
    );
    const k = toDrizzleKeyset(columns, { compare: "row", notNull: ["day"] });
    const q = render(assertNotNull(k.where(where)));
    expect(q.sql).toBe(`(date_trunc('day', "spaces"."published_at"), "spaces"."id") > ($1, $2)`);
    expect(q.params).toEqual(["2026-01-01", 1]);
  });

  test("refuses mixed directions in where and orderBy", () => {
    const mixed = createKeysetSpec({
      sort: [
        { key: "publishedAt", order: "desc" },
        { key: "id", order: "asc" },
      ],
    });
    const k = toDrizzleKeyset(
      { publishedAt: spaces.publishedAt, id: spaces.id },
      { compare: "row" },
    );

    expect(() => k.where(mixed.where({ publishedAt: at, id: 1 }))).toThrow(
      '"id" sorts the other way from "publishedAt" (mixed asc/desc). Use compare: "or"',
    );
    expect(() => k.orderBy(mixed.orderBy())).toThrow(/mixed asc\/desc/);
  });
});
