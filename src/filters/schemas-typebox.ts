/**
 * Ready-made **TypeBox** schemas that validate an untrusted request into the
 * `@xtandard/lib/filters` model types — the TypeBox counterpart of the valibot
 * `./schemas`. Optional, exposed at `@xtandard/lib/filters/typebox` (peer
 * `typebox` 1.x + `@js-temporal/polyfill`). A `*.test-d.ts` asserts each
 * schema's `Static` type **equals** the model type, so this can't drift.
 *
 * Each schema is a plain TypeBox (JSON Schema) value: validate it with
 * `Value.Check` / `Value.Parse` from `typebox/value`, or compile it once with
 * `Compile` from `typebox/compile`. The leaves are `Type.Union`s of objects (the
 * `kind` literal + the operator's extra field disambiguate), the operator vocab
 * comes from the core's exported `*_OPERATORS` constants, and the recursive
 * `FilterNodeSchema` is a `Type.Cyclic`. `timeZone`, `anchor` and `end` carry a
 * `Type.Refine` for parity with the valibot schemas: refinements are JavaScript
 * checks that TypeBox's own `Value` and `Compile` run, but a plain JSON Schema
 * validator (Ajv, …) only sees the `string` underneath.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { FiltersRequestSchema } from "@xtandard/lib/filters/typebox";
 *
 * const filters = Value.Parse(FiltersRequestSchema, await req.json()); // throws on invalid
 * ```
 */

import { Type } from "typebox";

import type { FilterNode } from "./types.ts";

import { DATE_UNITS, isIanaTimeZone, isPlainDateTimeString } from "./refine.ts";
import {
  ARRAY_COL_OPERATORS,
  DATE_PRESET_OPERATORS,
  EQUALITY_OPERATORS,
  NUMBER_SCALAR_OPERATORS,
  RANGE_OPERATORS,
  SET_OPERATORS,
  TEXT_SCALAR_OPERATORS,
  UNARY_OPERATORS,
} from "./operators.ts";

const TimeZone = Type.Refine(Type.String(), isIanaTimeZone, () => "Invalid IANA time zone");
const PlainDateTime = Type.Refine(
  Type.String(),
  isPlainDateTimeString,
  () => "Invalid plain date-time (YYYY-MM-DDTHH:MM[:SS])",
);

/**
 * Validates a `text`-kind field filter (the model's `TextFilter`): a single
 * `value` with a text operator (`TEXT_SCALAR_OPERATORS`), a `values[]` list with
 * `inArray`/`notInArray`, or a unary `isNull`/`isNotNull`.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { TextFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { kind: "text", operator: "contains", value: "ada" };
 * Value.Parse(TextFilterSchema, input);
 * // → `input`, typed as `TextFilter`
 * Value.Check(TextFilterSchema, { kind: "text", operator: "lt", value: "a" });
 * // → false (`lt` isn't a text operator)
 * ```
 */
export const TextFilterSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("text"),
    operator: Type.Enum(TEXT_SCALAR_OPERATORS),
    value: Type.String(),
  }),
  Type.Object({
    kind: Type.Literal("text"),
    operator: Type.Enum(SET_OPERATORS),
    values: Type.Array(Type.String()),
  }),
  Type.Object({ kind: Type.Literal("text"), operator: Type.Enum(UNARY_OPERATORS) }),
]);

/**
 * Validates a `number`-kind field filter (the model's `NumberFilter`): a
 * comparison `value`, a `from` + `to` range, a `values[]` list, or a unary
 * operator.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { NumberFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { kind: "number", operator: "between", from: 10, to: 100 };
 * Value.Parse(NumberFilterSchema, input);
 * // → `input`, typed as `NumberFilter`
 * Value.Check(NumberFilterSchema, { kind: "number", operator: "between", from: 10 });
 * // → false (a range needs `to`)
 * ```
 */
export const NumberFilterSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("number"),
    operator: Type.Enum(NUMBER_SCALAR_OPERATORS),
    value: Type.Number(),
  }),
  Type.Object({
    kind: Type.Literal("number"),
    operator: Type.Enum(RANGE_OPERATORS),
    from: Type.Number(),
    to: Type.Number(),
  }),
  Type.Object({
    kind: Type.Literal("number"),
    operator: Type.Enum(SET_OPERATORS),
    values: Type.Array(Type.Number()),
  }),
  Type.Object({ kind: Type.Literal("number"), operator: Type.Enum(UNARY_OPERATORS) }),
]);

/**
 * Validates an `enum`-kind field filter (the model's `EnumFilter`): `eq`/`ne`
 * with a string `value`, a `values[]` list, or a unary operator. Which enum
 * values are allowed is not checked here.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { EnumFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { kind: "enum", operator: "inArray", values: ["open", "done"] };
 * Value.Parse(EnumFilterSchema, input);
 * // → `input`, typed as `EnumFilter`
 * Value.Check(EnumFilterSchema, { kind: "enum", operator: "contains", value: "op" });
 * // → false (no text matching on enums)
 * ```
 */
export const EnumFilterSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("enum"),
    operator: Type.Enum(EQUALITY_OPERATORS),
    value: Type.String(),
  }),
  Type.Object({
    kind: Type.Literal("enum"),
    operator: Type.Enum(SET_OPERATORS),
    values: Type.Array(Type.String()),
  }),
  Type.Object({ kind: Type.Literal("enum"), operator: Type.Enum(UNARY_OPERATORS) }),
]);

/**
 * Validates a `boolean`-kind field filter (the model's `BooleanFilter`):
 * `eq`/`ne` with a boolean `value`, or a unary operator.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { BooleanFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { kind: "boolean", operator: "eq", value: true };
 * Value.Parse(BooleanFilterSchema, input);
 * // → `input`, typed as `BooleanFilter`
 * Value.Check(BooleanFilterSchema, { kind: "boolean", operator: "eq", value: "true" });
 * // → false (a string, not a boolean)
 * ```
 */
export const BooleanFilterSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("boolean"),
    operator: Type.Enum(EQUALITY_OPERATORS),
    value: Type.Boolean(),
  }),
  Type.Object({ kind: Type.Literal("boolean"), operator: Type.Enum(UNARY_OPERATORS) }),
]);

/**
 * Validates a `date` period preset (the model's `DatePreset`): `operator`
 * (`is`/`before`/`after`/`between`), `unit`, a real IANA `timeZone`, a
 * `Temporal.PlainDateTime` string `anchor` (and optional `end`), and an optional
 * `weekStartsOn` integer 0–6. The anchor is a wall-clock time read in
 * `timeZone`, not an instant (a `Z`-suffixed string is rejected); a date-only
 * `"2026-02-01"` is accepted as midnight.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { DatePresetSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = {
 *   kind: "date", operator: "is", unit: "month",
 *   timeZone: "America/Los_Angeles", anchor: "2026-02-01T00:00:00",
 * };
 * Value.Parse(DatePresetSchema, input);
 * // → `input`, typed as `DatePreset`
 * Value.Check(DatePresetSchema, { ...input, timeZone: "Mars/Olympus" });
 * // → false (not an IANA zone)
 * ```
 */
export const DatePresetSchema = Type.Object({
  kind: Type.Literal("date"),
  operator: Type.Enum(DATE_PRESET_OPERATORS),
  unit: Type.Enum(DATE_UNITS),
  timeZone: TimeZone,
  anchor: PlainDateTime,
  end: Type.Optional(PlainDateTime),
  weekStartsOn: Type.Optional(Type.Integer({ minimum: 0, maximum: 6 })),
});

const WeekStartsOn = Type.Optional(Type.Integer({ minimum: 0, maximum: 6 }));
const DateWithinLast = Type.Object({
  kind: Type.Literal("date"),
  operator: Type.Literal("within"),
  last: Type.Integer({ minimum: 1 }),
  unit: Type.Enum(DATE_UNITS),
  timeZone: TimeZone,
  weekStartsOn: WeekStartsOn,
});
const DateWithinThis = Type.Object({
  kind: Type.Literal("date"),
  operator: Type.Literal("within"),
  this: Type.Enum(DATE_UNITS),
  timeZone: TimeZone,
  weekStartsOn: WeekStartsOn,
});

/**
 * Validates a `within` period (the model's `DateWithin`): `{ last: N, unit }` (N a positive
 * integer) or `{ this: unit }`, a real IANA `timeZone`, and an optional `weekStartsOn`
 * integer 0–6. It is resolved when the filter is compiled, against the caller's clock.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { DateWithinSchema } from "@xtandard/lib/filters/typebox";
 *
 * Value.Check(DateWithinSchema, { kind: "date", operator: "within", last: 7, unit: "day", timeZone: "UTC" }); // → true
 * Value.Check(DateWithinSchema, { kind: "date", operator: "within", last: 0, unit: "day", timeZone: "UTC" }); // → false
 * ```
 */
export const DateWithinSchema = Type.Union([DateWithinLast, DateWithinThis]);

/**
 * Validates a `date`-kind field filter (the model's `DateFilter`): a period
 * preset (see `DatePresetSchema`), a `within` period (see `DateWithinSchema`) or a unary
 * `isNull`/`isNotNull`.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { DateFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { kind: "date", operator: "isNull" };
 * Value.Parse(DateFilterSchema, input);
 * // → `input`, typed as `DateFilter`
 * Value.Check(DateFilterSchema, { kind: "date", operator: "eq", value: "2026-02-01" });
 * // → false (dates use presets, not `eq`)
 * ```
 */
export const DateFilterSchema = Type.Union([
  DatePresetSchema,
  DateWithinLast,
  DateWithinThis,
  Type.Object({ kind: Type.Literal("date"), operator: Type.Enum(UNARY_OPERATORS) }),
]);

/**
 * Validates an `array`-kind field filter (the model's `ArrayFilter`): an
 * array-column operator (`arrayContains`/`arrayContained`/`arrayOverlaps`) with a
 * `values[]` list of strings/numbers, or a unary operator.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { ArrayFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { kind: "array", operator: "arrayOverlaps", values: ["a", 1] };
 * Value.Parse(ArrayFilterSchema, input);
 * // → `input`, typed as `ArrayFilter`
 * Value.Check(ArrayFilterSchema, { kind: "array", operator: "inArray", values: ["a"] });
 * // → false (use the array operators)
 * ```
 */
export const ArrayFilterSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("array"),
    operator: Type.Enum(ARRAY_COL_OPERATORS),
    values: Type.Array(Type.Union([Type.String(), Type.Number()])),
  }),
  Type.Object({ kind: Type.Literal("array"), operator: Type.Enum(UNARY_OPERATORS) }),
]);

/**
 * Validates any field filter (the model's `FieldFilter`): the union of the six
 * per-kind schemas, so the `operator` must be valid for the `kind`.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { FieldFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { kind: "number", operator: "gte", value: 10 };
 * Value.Parse(FieldFilterSchema, input);
 * // → `input`, typed as `FieldFilter`
 * Value.Check(FieldFilterSchema, { kind: "number", operator: "contains", value: "1" });
 * // → false (`contains` isn't a number operator)
 * ```
 */
export const FieldFilterSchema = Type.Union([
  TextFilterSchema,
  NumberFilterSchema,
  EnumFilterSchema,
  BooleanFilterSchema,
  DateFilterSchema,
  ArrayFilterSchema,
]);

/**
 * Validates one `ColumnFilter`: a public `field` name plus its `filter`. The
 * field name is not checked against an allow-list here; the adapters' `spec`
 * does that.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { ColumnFilterSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { field: "status", filter: { kind: "enum", operator: "eq", value: "open" } };
 * Value.Parse(ColumnFilterSchema, input);
 * // → `input`, typed as `ColumnFilter`
 * const bad = { field: "status", filter: { kind: "enum", operator: "eq" } };
 * Value.Check(ColumnFilterSchema, bad);
 * // → false (`eq` needs a `value`)
 * ```
 */
export const ColumnFilterSchema = Type.Object({ field: Type.String(), filter: FieldFilterSchema });

/**
 * Flat AND-combined list of column filters (the common case): validates a
 * `FiltersRequest` (`ColumnFilter[]`), e.g. a request body, before it reaches an
 * adapter.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { FiltersRequestSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = [
 *   { field: "name", filter: { kind: "text", operator: "contains", value: "ada" } },
 *   { field: "amount", filter: { kind: "number", operator: "gte", value: 10 } },
 * ];
 * Value.Parse(FiltersRequestSchema, input);
 * // → `input`, typed as `FiltersRequest`
 * Value.Check(FiltersRequestSchema, [{ field: "name" }]);
 * // → false (missing `filter`)
 * ```
 */
export const FiltersRequestSchema = Type.Array(ColumnFilterSchema);

/**
 * Validates one sort entry `{ field, dir }` (the model's `SortItem`); `dir` is
 * `"asc"` or `"desc"`.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { SortItemSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = { field: "createdAt", dir: "desc" };
 * Value.Parse(SortItemSchema, input);
 * // → `input`, typed as `SortItem`
 * Value.Check(SortItemSchema, { field: "createdAt", dir: "down" });
 * // → false (`dir` must be "asc" or "desc")
 * ```
 */
export const SortItemSchema = Type.Object({
  field: Type.String(),
  dir: Type.Enum(["asc", "desc"]),
});

/**
 * A `{ field, dir }[]` sort list (the model's `Sort`), applied in order.
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { SortSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = [
 *   { field: "createdAt", dir: "desc" },
 *   { field: "name", dir: "asc" },
 * ];
 * Value.Parse(SortSchema, input);
 * // → `input`, typed as `Sort`
 * Value.Check(SortSchema, [{ field: "name" }]);
 * // → false (missing `dir`)
 * ```
 */
export const SortSchema = Type.Array(SortItemSchema);

/**
 * Recursive and/or/not tree (the model's `FilterNode`): a `Type.Cyclic` whose
 * `FilterNode` definition references itself with `Type.Ref("FilterNode")`,
 * wrapped in `Type.Unsafe<FilterNode>` so its `Static` type is exactly the
 * model's `FilterNode` (the inferred cyclic type unrolls one level at a time and
 * is only assignable to it). `Type.Unsafe` changes the type, not the schema.
 *
 * TypeBox walks its input recursively before any check of ours could run (`Value.Parse`
 * clones it, `Value.Check` recurses), so a very deep body overflows the stack inside TypeBox:
 * run `isWithinFilterDepth(input)` (from `@xtandard/lib/filters`) first on untrusted input.
 *
 * @example Untrusted input: check the depth first
 * ```ts
 * import { isWithinFilterDepth } from "@xtandard/lib/filters";
 *
 * const body: unknown = await req.json();
 * if (!isWithinFilterDepth(body)) return new Response("filter too deep", { status: 400 });
 * const node = Value.Parse(FilterNodeSchema, body);
 * ```
 *
 * @example
 * ```ts
 * import { Value } from "typebox/value";
 * import { FilterNodeSchema } from "@xtandard/lib/filters/typebox";
 *
 * const input = {
 *   type: "or",
 *   nodes: [
 *     { type: "column", field: "status", filter: { kind: "enum", operator: "eq", value: "open" } },
 *     {
 *       type: "not",
 *       node: { type: "column", field: "name", filter: { kind: "text", operator: "isNull" } },
 *     },
 *   ],
 * };
 * Value.Parse(FilterNodeSchema, input);
 * // → `input`, typed as `FilterNode`
 * Value.Check(FilterNodeSchema, { type: "xor", nodes: [] });
 * // → false (unknown connective)
 * ```
 */
export const FilterNodeSchema = Type.Unsafe<FilterNode>(
  Type.Cyclic(
    {
      FilterNode: Type.Union([
        Type.Object({
          type: Type.Literal("column"),
          field: Type.String(),
          filter: FieldFilterSchema,
        }),
        Type.Object({ type: Type.Literal("and"), nodes: Type.Array(Type.Ref("FilterNode")) }),
        Type.Object({ type: Type.Literal("or"), nodes: Type.Array(Type.Ref("FilterNode")) }),
        Type.Object({ type: Type.Literal("not"), node: Type.Ref("FilterNode") }),
      ]),
    },
    "FilterNode",
  ),
);
