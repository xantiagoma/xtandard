/**
 * Compile-time assertions: a condition field's `where` argument is typed from its `kind` and
 * `operators`, and its return type is the adapter's expression. Checked by `tsc --noEmit`.
 */
import type { Equal, Expect } from "type-testing";
import { sql, type SQL } from "drizzle-orm";

import type { ConditionCall } from "../src/filters/index.ts";
import { conditionField } from "../src/filters/drizzle/index.ts";
import * as memory from "../src/filters/memory.ts";
import * as mongo from "../src/filters/mongo.ts";
import * as sqlTag from "../src/filters/sql-tag.ts";
import type { SqlTag } from "../src/filters/sql-tag.ts";

// the argument per kind × operators
export type _BoolEq = Expect<
  Equal<ConditionCall<"boolean", "eq">, { operator: "eq"; value: boolean }>
>;
export type _Between = Expect<
  Equal<ConditionCall<"number", "between">, { operator: "gte" | "lte"; value: number }>
>;
export type _NotBetween = Expect<
  Equal<ConditionCall<"number", "notBetween">, { operator: "lt" | "gt"; value: number }>
>;
export type _DatePreset = Expect<
  Equal<ConditionCall<"date", "is">, { operator: "gte" | "lt"; value: Date }>
>;
export type _DateNull = Expect<Equal<ConditionCall<"date", "isNull">, { operator: "isNull" }>>;
export type _TextSet = Expect<
  Equal<ConditionCall<"text", "inArray">, { operator: "inArray"; values: string[] }>
>;
export type _ArrayOps = Expect<
  Equal<
    ConditionCall<"array", "arrayOverlaps">,
    { operator: "arrayOverlaps"; values: (string | number)[] }
  >
>;

// `where` is contextually typed from kind + operators
conditionField({
  kind: "boolean",
  operators: ["eq"],
  where: (call) => {
    type _ = Expect<Equal<typeof call, { operator: "eq"; value: boolean }>>;
    return call.value ? sql`true` : sql`false`;
  },
});
conditionField({
  kind: "number",
  operators: ["eq", "between", "isNull"],
  where: (call) => {
    type _ = Expect<
      Equal<
        typeof call,
        | { operator: "eq"; value: number }
        | { operator: "gte" | "lte"; value: number }
        | { operator: "isNull" }
      >
    >;
    return undefined;
  },
});

// an operator the kind doesn't have is a compile error
conditionField({
  kind: "boolean",
  // @ts-expect-error `contains` is not a boolean operator
  operators: ["contains"],
  where: () => sql`true`,
});

// the return type is the adapter's expression
conditionField({
  kind: "boolean",
  operators: ["eq"],
  // @ts-expect-error a Drizzle condition field answers with SQL, not a string
  where: () => "exists (select 1)",
});
export type _DrizzleWhere = Expect<
  Equal<
    ReturnType<typeof conditionField>["where"] extends (c: never) => infer R ? R : never,
    SQL | undefined
  >
>;

mongo.conditionField({
  kind: "enum",
  operators: ["inArray"],
  where: ({ values }) => ({ s: { $in: values } }),
});

// sql-tag hands its `sql` tag to `where`
sqlTag.conditionField({
  kind: "boolean",
  operators: ["eq"],
  where: (_call, tag) => {
    type _ = Expect<Equal<typeof tag, SqlTag>>;
    return tag`true`;
  },
});

// memory answers with a row test (true / false / null for UNKNOWN)
memory.conditionField({
  kind: "boolean",
  operators: ["eq"],
  // @ts-expect-error a memory condition is a row test, not a boolean
  where: ({ value }) => value,
});
