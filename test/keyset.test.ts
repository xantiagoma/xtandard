import { describe, expect, test } from "vitest";
import {
  assertKeysetRowOrder,
  assertSqlIdentifier,
  createKeysetSpec,
  generateSubArrays,
  keysetSqlExpression,
  toKeysetOrderBySql,
  toKeysetRowComparison,
  toKeysetWhereSql,
} from "../src/keyset.ts";

describe("generateSubArrays", () => {
  test("builds prefix arrays", () => {
    expect(generateSubArrays(["a", "b", "c"])).toEqual([["a"], ["a", "b"], ["a", "b", "c"]]);
  });

  test("empty input", () => {
    expect(generateSubArrays([])).toEqual([]);
  });
});

describe("createKeysetSpec", () => {
  const keyset = createKeysetSpec({
    sort: [
      { key: "createdAt", order: "asc" },
      { key: "id", order: "asc" },
    ],
  });

  test("keys()", () => {
    expect(keyset.keys()).toEqual(["createdAt", "id"]);
  });

  test("orderBy forward", () => {
    expect(keyset.orderBy("forward")).toEqual([
      { key: "createdAt", order: "asc" },
      { key: "id", order: "asc" },
    ]);
  });

  test("orderBy backward flips sort", () => {
    expect(keyset.orderBy("backward")).toEqual([
      { key: "createdAt", order: "desc" },
      { key: "id", order: "desc" },
    ]);
  });

  test("where null cursor → first page", () => {
    expect(keyset.where(null)).toBeNull();
    expect(keyset.where(undefined)).toBeNull();
  });

  test("where forward — lexicographic OR-of-ANDs", () => {
    const cursor = { createdAt: "2024-01-01", id: 42 };
    expect(keyset.where(cursor, "forward")).toEqual({
      or: [
        { and: [{ key: "createdAt", op: "gt", value: "2024-01-01" }] },
        {
          and: [
            { key: "createdAt", op: "eq", value: "2024-01-01" },
            { key: "id", op: "gt", value: 42 },
          ],
        },
      ],
    });
  });

  test("where backward — flipped comparators", () => {
    const cursor = { createdAt: "2024-01-01", id: 42 };
    expect(keyset.where(cursor, "backward")).toEqual({
      or: [
        { and: [{ key: "createdAt", op: "lt", value: "2024-01-01" }] },
        {
          and: [
            { key: "createdAt", op: "eq", value: "2024-01-01" },
            { key: "id", op: "lt", value: 42 },
          ],
        },
      ],
    });
  });

  test("three-column keyset", () => {
    const triple = createKeysetSpec({
      sort: [{ key: "lastName" }, { key: "firstName" }, { key: "id" }],
    });
    expect(triple.where({ lastName: "Doe", firstName: "Jane", id: 7 }, "forward")).toEqual({
      or: [
        { and: [{ key: "lastName", op: "gt", value: "Doe" }] },
        {
          and: [
            { key: "lastName", op: "eq", value: "Doe" },
            { key: "firstName", op: "gt", value: "Jane" },
          ],
        },
        {
          and: [
            { key: "lastName", op: "eq", value: "Doe" },
            { key: "firstName", op: "eq", value: "Jane" },
            { key: "id", op: "gt", value: 7 },
          ],
        },
      ],
    });
  });

  test("desc column — forward uses lt on last branch", () => {
    const desc = createKeysetSpec({ sort: [{ key: "score", order: "desc" }] });
    expect(desc.where({ score: 100 }, "forward")).toEqual({
      or: [{ and: [{ key: "score", op: "lt", value: 100 }] }],
    });
  });

  test("throws on missing cursor key", () => {
    expect(() => keyset.where({ createdAt: "2024-01-01" })).toThrow(/missing key "id"/);
  });

  test("throws on empty sort", () => {
    expect(() => createKeysetSpec({ sort: [] })).toThrow(/at least one column/);
  });

  test("defaults order to asc", () => {
    const spec = createKeysetSpec({ sort: [{ key: "id" }] });
    expect(spec.sort).toEqual([{ key: "id", order: "asc" }]);
  });
});

const columns = { createdAt: "created_at", id: "id" };

describe("toKeysetWhereSql", () => {
  const keyset = createKeysetSpec({
    sort: [
      { key: "createdAt", order: "asc" },
      { key: "id", order: "asc" },
    ],
  });

  test("null where → empty fragment", () => {
    expect(toKeysetWhereSql(null, columns)).toEqual({ sql: "", params: [] });
  });

  test("parameterized OR-of-ANDs", () => {
    const where = keyset.where({ createdAt: "2024-01-01", id: 42 }, "forward");
    expect(toKeysetWhereSql(where, columns)).toEqual({
      sql: "(created_at > $1) OR (created_at = $2 AND id > $3)",
      params: ["2024-01-01", "2024-01-01", 42],
    });
  });

  test("custom placeholder style (? for MySQL)", () => {
    const where = keyset.where({ createdAt: "2024-01-01", id: 42 }, "forward");
    expect(toKeysetWhereSql(where, columns, { placeholder: () => "?" })).toEqual({
      sql: "(created_at > ?) OR (created_at = ? AND id > ?)",
      params: ["2024-01-01", "2024-01-01", 42],
    });
  });

  test("paramStart offset", () => {
    const single = createKeysetSpec({ sort: [{ key: "id" }] });
    expect(
      toKeysetWhereSql(single.where({ id: 1 }, "forward"), columns, {
        paramStart: 3,
      }),
    ).toEqual({ sql: "(id > $3)", params: [1] });
  });

  test("rejects unsafe column identifiers", () => {
    const where = keyset.where({ createdAt: "x", id: 1 }, "forward");
    expect(() =>
      toKeysetWhereSql(where, { createdAt: "created_at; DROP TABLE users", id: "id" }),
    ).toThrow(/invalid identifier/);
  });

  test("supports explicit SQL expressions", () => {
    const expr = createKeysetSpec({
      sort: [{ key: "normalizedName" }, { key: "id" }],
    });
    const columns = {
      normalizedName: keysetSqlExpression("upper(first_name || ' ' || last_name)"),
      id: "id",
    };
    const where = expr.where({ normalizedName: "SANTI MONTOYA", id: 7 });

    expect(toKeysetWhereSql(where, columns)).toEqual({
      sql: "(upper(first_name || ' ' || last_name) > $1) OR (upper(first_name || ' ' || last_name) = $2 AND id > $3)",
      params: ["SANTI MONTOYA", "SANTI MONTOYA", 7],
    });
    expect(toKeysetOrderBySql(expr.orderBy(), columns)).toBe(
      "upper(first_name || ' ' || last_name) ASC, id ASC",
    );
  });

  test("rejects missing column mapping", () => {
    const where = keyset.where({ createdAt: "x", id: 1 }, "forward");
    expect(() => toKeysetWhereSql(where, { id: "id" })).toThrow(/missing column mapping/);
  });
});

describe("toKeysetOrderBySql", () => {
  const keyset = createKeysetSpec({
    sort: [
      { key: "createdAt", order: "asc" },
      { key: "id", order: "asc" },
    ],
  });

  test("forward order", () => {
    expect(toKeysetOrderBySql(keyset.orderBy("forward"), columns)).toBe("created_at ASC, id ASC");
  });

  test("backward flips direction", () => {
    expect(toKeysetOrderBySql(keyset.orderBy("backward"), columns)).toBe(
      "created_at DESC, id DESC",
    );
  });
});

describe("assertSqlIdentifier", () => {
  test("accepts valid identifiers", () => {
    expect(assertSqlIdentifier("created_at")).toBe("created_at");
    expect(assertSqlIdentifier("_private")).toBe("_private");
  });

  test("rejects injection attempts", () => {
    expect(() => assertSqlIdentifier("id; DROP TABLE")).toThrow(/invalid identifier/);
    expect(() => assertSqlIdentifier("")).toThrow(/invalid identifier/);
  });
});

describe("toKeysetRowComparison", () => {
  const desc = createKeysetSpec({
    sort: [
      { key: "publishedAt", order: "desc" },
      { key: "id", order: "desc" },
    ],
  });
  const notNull = ["publishedAt", "id"];

  test("one row comparison from the longest branch; forward desc → lt, backward → gt", () => {
    const cursor = { publishedAt: "2026-01-01", id: 7 };

    expect(toKeysetRowComparison(desc.where(cursor)!, { notNull })).toEqual({
      keys: ["publishedAt", "id"],
      op: "lt",
      values: ["2026-01-01", 7],
    });
    expect(toKeysetRowComparison(desc.where(cursor, "backward")!, { notNull }).op).toBe("gt");
  });

  test("three columns and a single column", () => {
    const three = createKeysetSpec({ sort: [{ key: "a" }, { key: "b" }, { key: "c" }] });
    expect(
      toKeysetRowComparison(three.where({ a: 1, b: 2, c: 3 })!, { notNull: ["a", "b", "c"] }),
    ).toEqual({ keys: ["a", "b", "c"], op: "gt", values: [1, 2, 3] });

    const one = createKeysetSpec({ sort: [{ key: "id" }] });
    expect(toKeysetRowComparison(one.where({ id: 1 })!, { notNull: ["id"] })).toEqual({
      keys: ["id"],
      op: "gt",
      values: [1],
    });
  });

  test("refuses mixed directions, naming the column", () => {
    const mixed = createKeysetSpec({
      sort: [
        { key: "publishedAt", order: "desc" },
        { key: "id", order: "asc" },
      ],
    });
    expect(() =>
      toKeysetRowComparison(mixed.where({ publishedAt: "x", id: 1 })!, { notNull, caller: "t" }),
    ).toThrow(
      't: compare: "row" needs every sort column in the same direction, but "id" sorts the other way from "publishedAt" (mixed asc/desc)',
    );
  });

  test("refuses a key that may be NULL: undeclared (unknown) or a nullable column", () => {
    const where = desc.where({ publishedAt: "x", id: 1 })!;

    expect(() => toKeysetRowComparison(where, { notNull: ["id"] })).toThrow(
      '"publishedAt" has no nullability information',
    );
    expect(() =>
      toKeysetRowComparison(where, {
        nullability: (key) => (key === "id" ? "notNull" : "nullable"),
      }),
    ).toThrow('"publishedAt" is a nullable column. Add "publishedAt" to notNull');
    // Declaring the key wins over a nullable column (the query filters IS NOT NULL).
    expect(
      toKeysetRowComparison(where, {
        notNull: ["publishedAt"],
        nullability: (key) => (key === "id" ? "notNull" : "nullable"),
      }).keys,
    ).toEqual(["publishedAt", "id"]);
  });

  test("refuses a hand-written where that is not the lexicographic OR", () => {
    const opts = { notNull: ["a", "b"] };
    expect(() =>
      toKeysetRowComparison(
        { or: [{ and: [{ key: "a", op: "gt", value: 1 }] }, { and: [] }] },
        opts,
      ),
    ).toThrow(/needs the KeysetWhere built by createKeysetSpec/);
    expect(() =>
      toKeysetRowComparison(
        {
          or: [
            { and: [{ key: "a", op: "gt", value: 1 }] },
            {
              and: [
                { key: "a", op: "eq", value: 2 }, // a different value than branch 1
                { key: "b", op: "gt", value: 3 },
              ],
            },
          ],
        },
        opts,
      ),
    ).toThrow(/does not repeat the cursor key\/value of "a"/);
    expect(() =>
      toKeysetRowComparison(
        {
          or: [
            { and: [{ key: "a", op: "gt", value: 1 }] },
            {
              and: [
                { key: "a", op: "gt", value: 1 },
                { key: "b", op: "gt", value: 3 },
              ],
            },
          ],
        },
        opts,
      ),
    ).toThrow(/compares "a" with "gt", expected "eq"/);
    expect(() => toKeysetRowComparison({ or: [] }, opts)).toThrow(/one OR branch per sort column/);
  });

  test("equal Dates in different objects are the same cursor value", () => {
    const where = {
      or: [
        { and: [{ key: "a", op: "gt" as const, value: new Date(0) }] },
        {
          and: [
            { key: "a", op: "eq" as const, value: new Date(0) },
            { key: "b", op: "gt" as const, value: 1 },
          ],
        },
      ],
    };
    expect(toKeysetRowComparison(where, { notNull: ["a", "b"] }).values).toEqual([new Date(0), 1]);
  });
});

describe("assertKeysetRowOrder", () => {
  test("passes one direction with declared keys; refuses mixed or undeclared", () => {
    const order = [
      { key: "a", order: "desc" as const },
      { key: "b", order: "desc" as const },
    ];
    expect(() => assertKeysetRowOrder(order, { notNull: ["a", "b"] })).not.toThrow();
    expect(() =>
      assertKeysetRowOrder([order[0]!, { key: "b", order: "asc" }], { notNull: ["a", "b"] }),
    ).toThrow(/"b" sorts the other way from "a"/);
    expect(() => assertKeysetRowOrder(order, { notNull: ["a"] })).toThrow(
      /"b" has no nullability information/,
    );
  });
});

describe('toKeysetWhereSql / toKeysetOrderBySql with compare: "row"', () => {
  const keyset = createKeysetSpec({
    sort: [
      { key: "createdAt", order: "asc" },
      { key: "id", order: "asc" },
    ],
  });
  const cols = { createdAt: "created_at", id: "id" };
  const row = { compare: "row", notNull: ["createdAt", "id"] } as const;
  const cursor = { createdAt: "2024-01-01", id: 42 };

  test("renders (a, b) > ($1, $2); backward flips to <", () => {
    expect(toKeysetWhereSql(keyset.where(cursor), cols, row)).toEqual({
      sql: "(created_at, id) > ($1, $2)",
      params: ["2024-01-01", 42],
    });
    expect(toKeysetWhereSql(keyset.where(cursor, "backward"), cols, row).sql).toBe(
      "(created_at, id) < ($1, $2)",
    );
    expect(toKeysetWhereSql(null, cols, row)).toEqual({ sql: "", params: [] });
  });

  test("placeholder + paramStart; expressions need a declaration", () => {
    expect(
      toKeysetWhereSql(keyset.where(cursor), cols, { ...row, placeholder: () => "?" }).sql,
    ).toBe("(created_at, id) > (?, ?)");
    expect(toKeysetWhereSql(keyset.where(cursor), cols, { ...row, paramStart: 4 }).sql).toBe(
      "(created_at, id) > ($4, $5)",
    );

    const expr = { createdAt: keysetSqlExpression("date_trunc('day', created_at)"), id: "id" };
    expect(() =>
      toKeysetWhereSql(keyset.where(cursor), expr, { compare: "row", notNull: ["id"] }),
    ).toThrow(
      'toKeysetWhereSql: compare: "row" needs columns that are never NULL, but "createdAt" has no nullability information',
    );
    expect(toKeysetWhereSql(keyset.where(cursor), expr, row).sql).toBe(
      "(date_trunc('day', created_at), id) > ($1, $2)",
    );
  });

  test('the default (and compare: "or") output is unchanged', () => {
    const or = "(created_at > $1) OR (created_at = $2 AND id > $3)";
    expect(toKeysetWhereSql(keyset.where(cursor), cols).sql).toBe(or);
    expect(toKeysetWhereSql(keyset.where(cursor), cols, { compare: "or" }).sql).toBe(or);
  });

  test("toKeysetOrderBySql checks the order in row mode (first page fails too)", () => {
    expect(toKeysetOrderBySql(keyset.orderBy(), cols, row)).toBe("created_at ASC, id ASC");
    const mixed = createKeysetSpec({ sort: [{ key: "createdAt", order: "desc" }, { key: "id" }] });
    expect(() => toKeysetOrderBySql(mixed.orderBy(), cols, row)).toThrow(
      'toKeysetOrderBySql: compare: "row" needs every sort column in the same direction',
    );
    expect(toKeysetOrderBySql(mixed.orderBy(), cols)).toBe("created_at DESC, id ASC");
  });
});
