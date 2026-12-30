import type { CursorDirection } from "./pagination.ts";

/** Sort direction for one keyset cursor column. */
export type KeysetOrder = "asc" | "desc";

/** One sort column in the keyset — last column must be unique (tiebreaker). */
export type KeysetSortColumn = {
  /** Logical cursor key. Usually matches the field emitted by `cursor.fromItem`. */
  key: string;
  /** Natural sort direction. Defaults to `"asc"`. */
  order?: KeysetOrder;
};

/** Normalized keyset sort column with `order` defaulted. */
export type KeysetSortKey = {
  /** Logical cursor key. */
  key: string;
  /** Normalized sort direction. */
  order: KeysetOrder;
};

/** Portable comparison operation used by keyset predicates. */
export type KeysetCompareOp = "eq" | "gt" | "lt";

/** One portable keyset comparison, e.g. `createdAt > $1`. */
export type KeysetPredicate = {
  /** Logical cursor key. Adapter code maps this to a column/expression. */
  key: string;
  /** Comparison operator. */
  op: KeysetCompareOp;
  /** Cursor value. SQL adapters must pass this as a bind parameter. */
  value: unknown;
};

/** Conjunction of column comparisons — one branch of the lexicographic OR. */
export type KeysetWhereClause = {
  /** Comparisons joined with `AND`. */
  and: KeysetPredicate[];
};

/**
 * Lexicographic seek predicate: `(a > x) OR (a = x AND b > y) OR ...`.
 * `null` means first page (no cursor position).
 */
export type KeysetWhere = {
  /** Branches joined with `OR`. */
  or: KeysetWhereClause[];
};

/** Options for {@link createKeysetSpec}. */
export type CreateKeysetSpecOptions = {
  /** Sort columns in order; the last must be unique. Default order: `"asc"`. */
  sort: KeysetSortColumn[];
};

/**
 * Portable keyset pagination description.
 *
 * The spec does not know about SQL, Drizzle, Prisma, Kysely, or Knex. It only
 * describes ordering and lexicographic seek predicates in a small AST that
 * adapters can render to their own query APIs.
 */
export type KeysetSpec = {
  /** Normalized sort keys (defaults applied). */
  readonly sort: KeysetSortKey[];
  /** Column keys in sort order — handy for `cursor.fromItem` validation. */
  keys(): string[];
  /**
   * Sort keys for a fetch direction. Backward flips each column's order so
   * fetchers can `ORDER BY ... DESC` while the paginator restores natural order.
   */
  orderBy(direction?: CursorDirection): KeysetSortKey[];
  /**
   * Lexicographic keyset `WHERE` for the given cursor position.
   * `null` cursor ⇒ `null` (first page). Matches drizzle-cursor's `where()`.
   */
  where(
    cursor: Record<string, unknown> | null | undefined,
    direction?: CursorDirection,
  ): KeysetWhere | null;
};

/** Parameterized SQL fragment — values are never interpolated into the string. */
export type KeysetSqlFragment = {
  /** SQL fragment with placeholders, without leading `WHERE`. */
  sql: string;
  /** Bind parameters corresponding to placeholders in `sql`. */
  params: unknown[];
};

/**
 * How an SQL keyset adapter writes the seek condition.
 *
 * - `"or"` (default): the lexicographic `OR` of growing prefixes,
 *   `(a > $1) OR (a = $2 AND b > $3)`. Works for any mix of directions.
 * - `"row"`: one row-value comparison, `(a, b) > ($1, $2)`. Same rows, but
 *   PostgreSQL (and SQLite) can use the whole condition as one range on an
 *   index on `(a, b)`. Only valid when every column sorts the same way and no
 *   column can be `NULL`; otherwise the adapter throws (it never falls back).
 */
export type KeysetCompare = "or" | "row";

/**
 * Options shared by the SQL keyset adapters for choosing {@link KeysetCompare}.
 *
 * `K` is the logical cursor key type (the adapter's column map keys).
 */
export type KeysetCompareOptions<K extends string = string> = {
  /** Seek condition form. Default `"or"` (unchanged output). */
  compare?: KeysetCompare;
  /**
   * Logical keys you guarantee are never `NULL` in this query (a `NOT NULL`
   * column, or a nullable one your `WHERE` already filters with `IS NOT NULL`).
   * Needed by `compare: "row"` for every key whose nullability the adapter
   * cannot see: SQL expressions and string identifiers. Drizzle columns
   * declared `.notNull()` count without being listed. Ignored by `"or"`.
   */
  notNull?: readonly K[];
};

/** What an adapter knows about a key's nullability (see {@link toKeysetRowComparison}). */
export type KeysetNullability = "notNull" | "nullable" | "unknown";

/** Options for {@link toKeysetRowComparison}. */
export type ToKeysetRowComparisonOptions = {
  /** Keys declared non-null by the caller ({@link KeysetCompareOptions.notNull}). */
  notNull?: readonly string[];
  /** What the adapter knows about a key. Default: `"unknown"` for every key. */
  nullability?: (key: string) => KeysetNullability;
  /** Name used to prefix error messages, e.g. `"toDrizzleKeyset"`. */
  caller?: string;
};

/** A row-value seek: `(keys...) op (values...)`, see {@link toKeysetRowComparison}. */
export type KeysetRowComparison = {
  /** Logical keys, in sort order. */
  keys: string[];
  /** One operator for the whole row. */
  op: "gt" | "lt";
  /** Cursor values, aligned with `keys`. */
  values: unknown[];
};

/** Options for raw SQL keyset rendering helpers. */
export type ToKeysetSqlOptions = {
  /** First bind index (1-based). Default: `1`. */
  paramStart?: number;
  /** Placeholder for bind index `n`. Default: PostgreSQL `$n`. */
  placeholder?: (index: number) => string;
};

/** Options for {@link toKeysetWhereSql}: placeholders plus the {@link KeysetCompare} form. */
export type ToKeysetWhereSqlOptions<K extends string = string> = ToKeysetSqlOptions &
  KeysetCompareOptions<K>;

/** Trusted server-owned SQL expression used as a keyset column target. */
export type KeysetSqlExpression = {
  /** SQL expression emitted directly into the query. Must be server-owned. */
  readonly sql: string;
  readonly __keysetSqlExpression: true;
};

/** Logical key → SQL identifier or explicit server-owned SQL expression. */
export type KeysetSqlColumns = Record<string, string | KeysetSqlExpression>;

/**
 * Return every non-empty prefix of an array.
 *
 * This is the primitive behind lexicographic keyset comparison:
 * `[a, b, c]` becomes `[a]`, `[a, b]`, `[a, b, c]`, which maps to
 * `(a > x) OR (a = x AND b > y) OR (a = x AND b = y AND c > z)`.
 *
 * @example
 * ```ts
 * generateSubArrays(["createdAt", "id"]);
 * // [["createdAt"], ["createdAt", "id"]]
 * ```
 */
export function generateSubArrays<T>(arr: ReadonlyArray<T>): T[][] {
  const subArrays: T[][] = [];
  for (let i = 0; i < arr.length; i++) {
    subArrays.push(arr.slice(0, i + 1));
  }
  return subArrays;
}

const SQL_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const OP_SQL: Record<KeysetCompareOp, string> = {
  eq: "=",
  gt: ">",
  lt: "<",
};

const normalizeOrder = (order: KeysetOrder | undefined): KeysetOrder => order ?? "asc";

const flipOrder = (order: KeysetOrder): KeysetOrder => (order === "asc" ? "desc" : "asc");

const forwardOp = (order: KeysetOrder, isLastInBranch: boolean): KeysetCompareOp => {
  if (isLastInBranch) {
    return order === "asc" ? "gt" : "lt";
  }
  return "eq";
};

const backwardOp = (order: KeysetOrder, isLastInBranch: boolean): KeysetCompareOp => {
  if (isLastInBranch) {
    return order === "asc" ? "lt" : "gt";
  }
  return "eq";
};

/**
 * Validate a SQL column identifier. Throws on unsafe input — identifiers must
 * come from your schema map, never from request data.
 *
 * This intentionally accepts only simple unquoted identifiers like `id` or
 * `created_at`. It rejects dotted paths, quoted identifiers, function calls,
 * whitespace, and semicolons. If you need computed expressions, wrap a
 * server-owned string with {@link keysetSqlExpression}.
 *
 * @example
 * ```ts
 * assertSqlIdentifier("created_at"); // ok
 * assertSqlIdentifier("created_at; DROP TABLE posts"); // throws
 * ```
 */
export function assertSqlIdentifier(identifier: string): string {
  if (!SQL_IDENTIFIER.test(identifier)) {
    throw new Error(
      `assertSqlIdentifier: invalid identifier "${identifier}" (use [a-zA-Z_][a-zA-Z0-9_]*)`,
    );
  }
  return identifier;
}

/**
 * Mark a server-owned SQL expression as safe for raw keyset SQL rendering.
 *
 * Use this for computed sort keys such as `upper(name)` or concatenated
 * values. Never pass request data here; cursor values still go through bind
 * parameters, but expressions are emitted directly into SQL.
 *
 * @example
 * ```ts
 * const columns = {
 *   normalizedName: keysetSqlExpression("upper(name)"),
 *   id: "id",
 * };
 * ```
 */
export function keysetSqlExpression(sql: string): KeysetSqlExpression {
  return { sql, __keysetSqlExpression: true };
}

const resolveColumn = (columns: KeysetSqlColumns, key: string): string => {
  const col = columns[key];
  if (col === undefined) {
    throw new Error(`toKeysetSql: missing column mapping for key "${key}"`);
  }
  if (typeof col !== "string") {
    return col.sql;
  }
  return assertSqlIdentifier(col);
};

const defaultPlaceholder = (index: number) => `$${index}`;

/**
 * Build a portable keyset pagination spec from sort columns. Returns a
 * structured `WHERE` AST and `ORDER BY` keys that ORM adapters (Drizzle,
 * Kysely, Prisma, Knex, raw SQL) translate into native queries.
 *
 * `sort` describes the natural order consumers should see. For backward
 * pagination, {@link KeysetSpec.orderBy} flips each sort direction so fetchers
 * can query in the opposite direction; `createPaginator` reverses those rows
 * back to natural order before returning them.
 *
 * The last sort key must be unique (usually `id`) to avoid skipped or
 * duplicated rows at page boundaries.
 *
 * @example
 * ```ts
 * const keyset = createKeysetSpec({
 *   sort: [
 *     { key: "createdAt", order: "asc" },
 *     { key: "id", order: "asc" },
 *   ],
 * });
 *
 * keyset.where({ createdAt: "2024-01-01", id: 42 }, "forward");
 * // { or: [
 * //   { and: [{ key: "createdAt", op: "gt", value: "2024-01-01" }] },
 * //   { and: [
 * //     { key: "createdAt", op: "eq", value: "2024-01-01" },
 * //     { key: "id", op: "gt", value: 42 },
 * //   ] },
 * // ] }
 * ```
 *
 * @throws If `sort` is empty.
 */
export function createKeysetSpec(options: CreateKeysetSpecOptions): KeysetSpec {
  const sort = options.sort.map((col) => ({
    key: col.key,
    order: normalizeOrder(col.order),
  }));

  if (sort.length === 0) {
    throw new Error("createKeysetSpec: `sort` must contain at least one column");
  }

  const keys = () => sort.map((col) => col.key);

  const orderBy = (direction: CursorDirection = "forward"): KeysetSortKey[] => {
    if (direction === "forward") {
      return sort.map((col) => ({ key: col.key, order: col.order }));
    }
    return sort.map((col) => ({ key: col.key, order: flipOrder(col.order) }));
  };

  const where = (
    cursor: Record<string, unknown> | null | undefined,
    direction: CursorDirection = "forward",
  ): KeysetWhere | null => {
    if (cursor == null) {
      return null;
    }

    const opFor = direction === "forward" ? forwardOp : backwardOp;
    const branches: KeysetWhereClause[] = [];

    for (const prefix of generateSubArrays(sort)) {
      const predicates: KeysetPredicate[] = [];
      for (const col of prefix) {
        const isLast = col === prefix.at(-1);
        const value = cursor[col.key];
        if (value === undefined) {
          throw new Error(
            `createKeysetSpec: cursor missing key "${col.key}" (expected: ${keys().join(", ")})`,
          );
        }
        predicates.push({
          key: col.key,
          op: opFor(col.order, isLast ?? false),
          value,
        });
      }
      branches.push({ and: predicates });
    }

    return { or: branches };
  };

  return { sort, keys, orderBy, where };
}

/**
 * Render a `KeysetWhere` AST as a parameterized SQL `WHERE` clause.
 * Returns `{ sql: "", params: [] }` for first page (`where` is `null`).
 *
 * Column names are taken from `columns` (logical key → SQL identifier or
 * {@link keysetSqlExpression}); cursor values are always bind parameters.
 *
 * The returned `sql` does not include the leading `WHERE`, so callers can omit
 * it for first-page queries.
 *
 * @example PostgreSQL-style placeholders
 * ```ts
 * const where = toKeysetWhereSql(keyset.where(cursor), {
 *   createdAt: "created_at",
 *   id: "id",
 * });
 *
 * await pg.query(
 *   `SELECT * FROM posts WHERE ${where.sql} ORDER BY created_at ASC, id ASC`,
 *   where.params,
 * );
 * ```
 *
 * @example MySQL/SQLite-style placeholders
 * ```ts
 * toKeysetWhereSql(where, columns, { placeholder: () => "?" });
 * ```
 *
 * @example Row comparison (all columns one direction, none NULL)
 * ```ts
 * toKeysetWhereSql(keyset.where(cursor), { createdAt: "created_at", id: "id" }, {
 *   compare: "row",
 *   notNull: ["createdAt", "id"], // string identifiers carry no nullability
 * });
 * // { sql: "(created_at, id) > ($1, $2)", params: ["2024-01-01", 42] }
 * ```
 *
 * @throws If a key is missing from `columns` or a column identifier is unsafe;
 * with `compare: "row"`, on mixed directions or a key not declared non-null
 * (see {@link toKeysetRowComparison}).
 */
export function toKeysetWhereSql<C extends KeysetSqlColumns>(
  where: KeysetWhere | null,
  columns: C,
  options: ToKeysetWhereSqlOptions<Extract<keyof C, string>> = {},
): KeysetSqlFragment {
  return renderKeysetWhereSql(where, columns, options, "toKeysetWhereSql");
}

/** @internal {@link toKeysetWhereSql} with the caller name used in row-compare errors. */
export function renderKeysetWhereSql(
  where: KeysetWhere | null,
  columns: KeysetSqlColumns,
  options: ToKeysetWhereSqlOptions,
  caller: string,
): KeysetSqlFragment {
  if (where == null) {
    return { sql: "", params: [] };
  }

  const paramStart = options.paramStart ?? 1;
  const placeholder = options.placeholder ?? defaultPlaceholder;
  const params: unknown[] = [];
  let paramIndex = paramStart;

  const nextPlaceholder = () => {
    const p = placeholder(paramIndex);
    paramIndex += 1;
    return p;
  };

  if (options.compare === "row") {
    const row = toKeysetRowComparison(where, { notNull: options.notNull, caller });
    const cols = row.keys.map((key) => resolveColumn(columns, key));
    const placeholders = row.values.map((value) => {
      params.push(value);
      return nextPlaceholder();
    });
    return { sql: `(${cols.join(", ")}) ${OP_SQL[row.op]} (${placeholders.join(", ")})`, params };
  }

  const branches = where.or.map((branch) => {
    const parts = branch.and.map((pred) => {
      const col = resolveColumn(columns, pred.key);
      const op = OP_SQL[pred.op];
      params.push(pred.value);
      return `${col} ${op} ${nextPlaceholder()}`;
    });
    return `(${parts.join(" AND ")})`;
  });

  return { sql: branches.join(" OR "), params };
}

/**
 * Render {@link KeysetSpec.orderBy} output as an SQL `ORDER BY` fragment.
 *
 * The returned string does not include the leading `ORDER BY`. Column
 * identifiers/expressions are resolved from `columns`. Plain strings are
 * validated with {@link assertSqlIdentifier}; computed expressions must be
 * explicitly wrapped with {@link keysetSqlExpression}. No request data should
 * ever be used for column mappings.
 *
 * @example
 * ```ts
 * toKeysetOrderBySql(keyset.orderBy("backward"), {
 *   createdAt: "created_at",
 *   id: "id",
 * });
 * // "created_at DESC, id DESC"
 * ```
 *
 * Pass the same `{ compare: "row", notNull }` you give {@link toKeysetWhereSql}
 * to check the order up front: it throws on mixed directions or a
 * possibly-NULL key, so a wrong setup fails on the first page too.
 *
 * @throws If a key is missing from `columns` or a column identifier is unsafe;
 * with `compare: "row"`, on mixed directions or a key not declared non-null.
 */
export function toKeysetOrderBySql<C extends KeysetSqlColumns>(
  order: KeysetSortKey[],
  columns: C,
  options: KeysetCompareOptions<Extract<keyof C, string>> = {},
): string {
  return renderKeysetOrderBySql(order, columns, options, "toKeysetOrderBySql");
}

/** @internal {@link toKeysetOrderBySql} with the caller name used in row-compare errors. */
export function renderKeysetOrderBySql(
  order: KeysetSortKey[],
  columns: KeysetSqlColumns,
  options: KeysetCompareOptions,
  caller: string,
): string {
  if (options.compare === "row") {
    assertKeysetRowOrder(order, { notNull: options.notNull, caller });
  }
  return order
    .map((col) => {
      const sqlCol = resolveColumn(columns, col.key);
      const dir = col.order === "asc" ? "ASC" : "DESC";
      return `${sqlCol} ${dir}`;
    })
    .join(", ");
}

const sameCursorValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || (a instanceof Date && b instanceof Date && a.getTime() === b.getTime());

const rowCaller = (options: ToKeysetRowComparisonOptions) =>
  options.caller ?? "toKeysetRowComparison";

const assertRowKeysNotNull = (keys: readonly string[], options: ToKeysetRowComparisonOptions) => {
  const declared = new Set(options.notNull ?? []);
  for (const key of keys) {
    if (declared.has(key)) continue;
    const nullability = options.nullability?.(key) ?? "unknown";
    if (nullability === "notNull") continue;
    const why =
      nullability === "nullable"
        ? `"${key}" is a nullable column`
        : `"${key}" has no nullability information (an SQL expression or a column name string)`;
    throw new Error(
      `${rowCaller(options)}: compare: "row" needs columns that are never NULL, but ${why}. ` +
        `Add "${key}" to notNull if this query never yields NULL there (a NOT NULL column, or ` +
        `the query filters IS NOT NULL), or use compare: "or".`,
    );
  }
};

const mixedDirectionsError = (options: ToKeysetRowComparisonOptions, key: string, first: string) =>
  new Error(
    `${rowCaller(options)}: compare: "row" needs every sort column in the same direction, but ` +
      `"${key}" sorts the other way from "${first}" (mixed asc/desc). Use compare: "or" for ` +
      `mixed directions.`,
  );

/**
 * Turn a lexicographic {@link KeysetWhere} into one row-value comparison,
 * `(a, b) > ($1, $2)` — the building block of `compare: "row"` in every SQL
 * keyset adapter, exported for writing your own.
 *
 * The result means exactly what the `OR` form means, or the function throws:
 * - when the columns do not all sort the same way (the `OR` branches end in
 *   different operators), since a row comparison has one operator;
 * - when a key may be `NULL` (a `NULL` sort key makes the seek `NULL` and the
 *   row is skipped, so row mode only accepts keys known to be non-null): keys
 *   must be declared in `notNull` or reported `"notNull"` by `nullability`;
 * - when `where` is not the shape `createKeysetSpec().where()` builds
 *   (branch `i` = equalities on the first `i` keys, then one `gt`/`lt`).
 *
 * Values are taken from the longest branch.
 *
 * @example
 * ```ts
 * const keyset = createKeysetSpec({ sort: [{ key: "publishedAt", order: "desc" }, { key: "id", order: "desc" }] });
 * toKeysetRowComparison(keyset.where({ publishedAt: "2026-01-01", id: 7 })!, { notNull: ["publishedAt", "id"] });
 * // { keys: ["publishedAt", "id"], op: "lt", values: ["2026-01-01", 7] }
 * ```
 *
 * @throws On mixed directions, a possibly-NULL key, or a malformed `where`.
 */
export function toKeysetRowComparison(
  where: KeysetWhere,
  options: ToKeysetRowComparisonOptions = {},
): KeysetRowComparison {
  const longest = where.or.at(-1)?.and ?? [];
  const malformed = (detail: string) =>
    new Error(
      `${rowCaller(options)}: compare: "row" needs the KeysetWhere built by ` +
        `createKeysetSpec().where(...); ${detail}`,
    );
  if (longest.length === 0 || where.or.length !== longest.length) {
    throw malformed(
      `expected one OR branch per sort column, got ${where.or.length} branch(es) for ${longest.length} column(s)`,
    );
  }

  let op: "gt" | "lt" | undefined;
  let firstKey = "";
  where.or.forEach((branch, i) => {
    if (branch.and.length !== i + 1) {
      throw malformed(`branch ${i + 1} has ${branch.and.length} comparison(s), expected ${i + 1}`);
    }
    branch.and.forEach((pred, j) => {
      const ref = longest[j];
      if (ref === undefined || pred.key !== ref.key || !sameCursorValue(pred.value, ref.value)) {
        throw malformed(`branch ${i + 1} does not repeat the cursor key/value of "${ref?.key}"`);
      }
      const isLast = j === i;
      if (!isLast && pred.op !== "eq") {
        throw malformed(`branch ${i + 1} compares "${pred.key}" with "${pred.op}", expected "eq"`);
      }
    });
    const last = branch.and[i];
    if (last === undefined || last.op === "eq") {
      throw malformed(`branch ${i + 1} must end in "gt" or "lt"`);
    }
    if (op === undefined) {
      op = last.op;
      firstKey = last.key;
    } else if (last.op !== op) {
      throw mixedDirectionsError(options, last.key, firstKey);
    }
  });

  const keys = longest.map((pred) => pred.key);
  assertRowKeysNotNull(keys, options);

  return { keys, op: op ?? "gt", values: longest.map((pred) => pred.value) };
}

/**
 * Check that an `ORDER BY` can be paged with `compare: "row"`: every key in
 * the same direction and none possibly `NULL` (same rules and messages as
 * {@link toKeysetRowComparison}). The SQL adapters call it from `orderBy` in
 * row mode, so a wrong setup fails on the first page, not only once a cursor
 * exists.
 *
 * @throws On mixed directions or a possibly-NULL key.
 */
export function assertKeysetRowOrder(
  order: readonly KeysetSortKey[],
  options: ToKeysetRowComparisonOptions = {},
): void {
  const first = order[0];
  if (first !== undefined) {
    for (const col of order) {
      if (col.order !== first.order) throw mixedDirectionsError(options, col.key, first.key);
    }
  }
  assertRowKeysNotNull(
    order.map((col) => col.key),
    options,
  );
}
