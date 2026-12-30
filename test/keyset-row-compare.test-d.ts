/**
 * Compile-time checks for `compare: "row"`: `notNull` only accepts the adapter's own logical
 * keys (a typo would otherwise silently leave a key undeclared and throw at runtime), and the
 * option types are the shared `KeysetCompareOptions`.
 * Checked by `tsc --noEmit` (via `bun run check`); not run by the test runner.
 */
import type { Equal, Expect } from "type-testing";

import { sql as kyselySql } from "kysely";
import { integer, pgTable, timestamp } from "drizzle-orm/pg-core";

import { createDrizzleKeyset } from "../src/filters/drizzle/pagination.ts";
import {
  type KeysetCompare,
  type KeysetCompareOptions,
  keysetSqlExpression,
  toKeysetOrderBySql,
  toKeysetWhereSql,
} from "../src/keyset.ts";
import { toDrizzleKeyset } from "../src/pagination-drizzle.ts";
import { applyKeysetToKnex, type ApplyKeysetToKnexOptions } from "../src/pagination-knex.ts";
import { toKyselyKeyset } from "../src/pagination-kysely.ts";
import { toSqlTagKeyset } from "../src/pagination-sql-tag.ts";
import type { SqlTag } from "../src/sql-tag.ts";

const spaces = pgTable("spaces", {
  id: integer("id").primaryKey(),
  publishedAt: timestamp("published_at").notNull(),
});

export type _Compare = Expect<Equal<KeysetCompare, "or" | "row">>;
export type _NotNullKeys = Expect<
  Equal<KeysetCompareOptions<"a" | "b">["notNull"], readonly ("a" | "b")[] | undefined>
>;

// Each adapter types `notNull` by its column map keys.
toDrizzleKeyset({ publishedAt: spaces.publishedAt, id: spaces.id }, { compare: "row" });
toDrizzleKeyset({ id: spaces.id }, { compare: "row", notNull: ["id"] });
// @ts-expect-error -- "publishedAt" is not a key of this column map
toDrizzleKeyset({ id: spaces.id }, { compare: "row", notNull: ["publishedAt"] });
// @ts-expect-error -- only "or" | "row"
toDrizzleKeyset({ id: spaces.id }, { compare: "tuple" });

createDrizzleKeyset({
  sort: [{ key: "id" }],
  columns: { id: spaces.id },
  compare: "row",
  notNull: ["id"],
});
createDrizzleKeyset({
  sort: [{ key: "id" }],
  columns: { id: spaces.id },
  compare: "row",
  // @ts-expect-error -- not a key of `columns`
  notNull: ["idd"],
});

toKyselyKeyset(
  { id: "posts.id", n: kyselySql`upper(name)` },
  { compare: "row", notNull: ["id", "n"] },
);
// @ts-expect-error -- not a key of the column map
toKyselyKeyset({ id: "posts.id" }, { compare: "row", notNull: ["name"] });

declare const tag: SqlTag;
toSqlTagKeyset(tag, { id: "id" }, { compare: "row", notNull: ["id"] });
// @ts-expect-error -- not a key of the column map
toSqlTagKeyset(tag, { id: "id" }, { compare: "row", notNull: ["name"] });

const columns = { id: "id", day: keysetSqlExpression("date_trunc('day', created_at)") };
toKeysetWhereSql(null, columns, { compare: "row", notNull: ["id", "day"] });
toKeysetOrderBySql([], columns, { compare: "row", notNull: ["day"] });
// @ts-expect-error -- not a key of `columns`
toKeysetWhereSql(null, columns, { compare: "row", notNull: ["nope"] });

declare const q: {
  whereRaw(sql: string, b?: unknown[]): unknown;
  orderByRaw(sql: string): unknown;
};
applyKeysetToKnex(q, null, [], { columns, compare: "row", notNull: ["id"] });
// @ts-expect-error -- not a key of `columns`
applyKeysetToKnex(q, null, [], { columns, compare: "row", notNull: ["nope"] });

// The default generic keeps the old, untyped option shape working.
export type _KnexDefault = Expect<
  Equal<ApplyKeysetToKnexOptions["notNull"], readonly string[] | undefined>
>;
