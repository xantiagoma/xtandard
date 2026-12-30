import {
  and,
  asc,
  bindIfParam,
  Column,
  desc,
  eq,
  gt,
  is,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type {
  KeysetCompareOptions,
  KeysetNullability,
  KeysetSortKey,
  KeysetWhere,
} from "./keyset.ts";
import { assertKeysetRowOrder, toKeysetRowComparison } from "./keyset.ts";

export type DrizzleKeysetTarget = Parameters<typeof asc>[0];

export type DrizzleKeysetColumns = Record<string, DrizzleKeysetTarget>;

export type DrizzleKeyset = {
  /** Render a portable keyset where AST to Drizzle SQL. `null` means first page. */
  where(where: KeysetWhere | null): SQL | undefined;
  /** Render portable keyset order keys to Drizzle `orderBy(...values)`. */
  orderBy(order: KeysetSortKey[]): SQL[];
};

const resolveColumn = (columns: DrizzleKeysetColumns, key: string): DrizzleKeysetTarget => {
  const col = columns[key];
  if (col === undefined) {
    throw new Error(`toDrizzleKeyset: missing column mapping for key "${key}"`);
  }
  return col;
};

/** A Drizzle column reports `notNull`; an `sql` expression reports nothing. */
const drizzleNullability = (target: DrizzleKeysetTarget | undefined): KeysetNullability => {
  if (target === undefined || !is(target, Column)) return "unknown";
  return target.notNull ? "notNull" : "nullable";
};

/** Render `(a, b) > ($1, $2)`, values bound through each column's driver mapping like `gt()`. */
const drizzleRowCompare = (
  targets: DrizzleKeysetTarget[],
  op: "gt" | "lt",
  values: unknown[],
): SQL => {
  const cols = sql.join(
    targets.map((t) => sql`${t}`),
    sql`, `,
  );
  const params = sql.join(
    targets.map((t, i) => sql`${bindIfParam(values[i], t)}`),
    sql`, `,
  );
  return op === "gt" ? sql`(${cols}) > (${params})` : sql`(${cols}) < (${params})`;
};

/**
 * Create a Drizzle adapter for portable keyset predicates and ordering.
 *
 * The mapping values can be Drizzle columns or SQL expressions. Keys are the
 * logical cursor keys used by `createKeysetSpec`; they do not need to match
 * database column names.
 *
 * @example
 * ```ts
 * import { toDrizzleKeyset } from "@xtandard/lib/pagination/drizzle";
 *
 * const drizzleKeyset = toDrizzleKeyset({
 *   createdAt: posts.createdAt,
 *   id: posts.id,
 * });
 *
 * await db
 *   .select()
 *   .from(posts)
 *   .where(drizzleKeyset.where(keyset.where(cursor, direction)))
 *   .orderBy(...drizzleKeyset.orderBy(keyset.orderBy(direction)))
 *   .limit(limit);
 * ```
 *
 * @example Row comparison: `(published_at, id) < ($1, $2)`
 * ```ts
 * // One condition PostgreSQL can use as a single range on an index on (published_at, id).
 * // Needs every sort column in the same direction and no NULLs: `.notNull()` columns count
 * // as non-null; list the others (a nullable column the query filters IS NOT NULL, an `sql`
 * // expression) in `notNull`. Otherwise `where`/`orderBy` throw, naming the key.
 * const rowKeyset = toDrizzleKeyset(
 *   { publishedAt: spaces.publishedAt, id: spaces.id },
 *   { compare: "row" },
 * );
 * ```
 *
 * @throws From `where`/`orderBy`: a key without a column mapping; with
 * `compare: "row"`, mixed directions or a key that may be NULL.
 */
export function toDrizzleKeyset<C extends DrizzleKeysetColumns>(
  columns: C,
  options: KeysetCompareOptions<Extract<keyof C, string>> = {},
): DrizzleKeyset {
  const row = {
    notNull: options.notNull,
    nullability: (key: string) => drizzleNullability(columns[key]),
    caller: "toDrizzleKeyset",
  };

  const where = (keysetWhere: KeysetWhere | null): SQL | undefined => {
    if (keysetWhere == null) {
      return undefined;
    }

    if (options.compare === "row") {
      const cmp = toKeysetRowComparison(keysetWhere, row);
      return drizzleRowCompare(
        cmp.keys.map((key) => resolveColumn(columns, key)),
        cmp.op,
        cmp.values,
      );
    }

    const branches = keysetWhere.or.flatMap((branch) => {
      const predicates = branch.and.map((pred) => {
        const col = resolveColumn(columns, pred.key);
        switch (pred.op) {
          case "eq":
            return eq(col, pred.value);
          case "gt":
            return gt(col, pred.value);
          case "lt":
            return lt(col, pred.value);
        }
      });
      const combined = and(...predicates);
      return combined === undefined ? [] : [combined];
    });

    return or(...branches);
  };

  const orderBy = (order: KeysetSortKey[]): SQL[] => {
    if (options.compare === "row") assertKeysetRowOrder(order, row);
    return order.map((col) => {
      const target = resolveColumn(columns, col.key);
      return col.order === "asc" ? asc(target) : desc(target);
    });
  };

  return { where, orderBy };
}
