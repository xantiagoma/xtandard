import type {
  KeysetCompareOptions,
  KeysetSortKey,
  KeysetSqlColumns,
  KeysetWhere,
  ToKeysetSqlOptions,
} from "./keyset.ts";
import { renderKeysetOrderBySql, renderKeysetWhereSql } from "./keyset.ts";

/**
 * Minimal structural subset of a Knex query builder used by
 * {@link applyKeysetToKnex}.
 *
 * `@xtandard/lib/pagination/knex` does not import `knex`; any object with these
 * methods works, which keeps Knex as your application's dependency rather than
 * a peer dependency of this package.
 */
export type KnexKeysetQuery = {
  /** Apply a raw `WHERE` clause with bind parameters. */
  whereRaw(sql: string, bindings?: unknown[]): unknown;
  /** Apply a raw `ORDER BY` clause. */
  orderByRaw(sql: string): unknown;
};

/** Options for {@link applyKeysetToKnex}. */
export type ApplyKeysetToKnexOptions<C extends KeysetSqlColumns = KeysetSqlColumns> =
  ToKeysetSqlOptions &
    KeysetCompareOptions<Extract<keyof C, string>> & {
      /** Logical key → SQL identifier/expression. Must be server-owned, not request data. */
      columns: C;
    };

/**
 * Apply a portable keyset `WHERE` + `ORDER BY` to a Knex query builder.
 * Values are passed as bindings; column identifiers are validated by the raw
 * SQL helpers before being rendered.
 *
 * This mutates and returns the provided Knex query builder, matching Knex's
 * chaining style. For first-page cursor requests (`where === null`), it skips
 * `whereRaw` and only applies `orderByRaw`.
 *
 * @example
 * ```ts
 * import { createKeysetSpec } from "@xtandard/lib/pagination";
 * import { applyKeysetToKnex } from "@xtandard/lib/pagination/knex";
 *
 * const keyset = createKeysetSpec({
 *   sort: [
 *     { key: "createdAt", order: "asc" },
 *     { key: "id", order: "asc" },
 *   ],
 * });
 *
 * const q = applyKeysetToKnex(
 *   knex("posts").select("*"),
 *   keyset.where(cursor, direction),
 *   keyset.orderBy(direction),
 *   { columns: { createdAt: "created_at", id: "id" } },
 * );
 *
 * const rows = await q.limit(limit);
 * ```
 *
 * With `compare: "row"` the seek is one row comparison, `(created_at, id) > (?, ?)`,
 * for sorts whose columns all go the same way. Column strings carry no
 * nullability, so list the keys that are never NULL in `notNull`; anything
 * else throws (mixed directions, an undeclared key), on the first page too.
 *
 * ```ts
 * applyKeysetToKnex(q, keyset.where(cursor, direction), keyset.orderBy(direction), {
 *   columns: { createdAt: "created_at", id: "id" },
 *   compare: "row",
 *   notNull: ["createdAt", "id"],
 * });
 * ```
 *
 * @throws If `options.columns` is missing a key or contains an unsafe SQL
 * identifier; with `compare: "row"`, on mixed directions or a key not declared
 * in `notNull`.
 */
export function applyKeysetToKnex<
  TQuery extends KnexKeysetQuery,
  C extends KeysetSqlColumns = KeysetSqlColumns,
>(
  query: TQuery,
  where: KeysetWhere | null,
  order: KeysetSortKey[],
  options: ApplyKeysetToKnexOptions<C>,
): TQuery {
  const compare = { compare: options.compare, notNull: options.notNull };
  const orderSql = renderKeysetOrderBySql(order, options.columns, compare, "applyKeysetToKnex");
  const whereSql = renderKeysetWhereSql(
    where,
    options.columns,
    { ...compare, paramStart: options.paramStart, placeholder: options.placeholder ?? (() => "?") },
    "applyKeysetToKnex",
  );
  if (whereSql.sql) {
    query.whereRaw(whereSql.sql, whereSql.params);
  }
  query.orderByRaw(orderSql);
  return query;
}
