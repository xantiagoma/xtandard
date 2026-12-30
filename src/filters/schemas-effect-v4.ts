/**
 * Ready-made **Effect 4 Schema** schemas that validate an untrusted request into
 * the `@xtandard/lib/filters` model types — the effect 4 twin of
 * `./schemas-effect` (effect 3), with the same exports and behavior. Optional,
 * exposed at `@xtandard/lib/filters/effect/v4` (peer `effect` 4 +
 * `@js-temporal/polyfill`). A `*.test-d.ts` asserts each schema's
 * `Schema.Schema.Type` output **equals** the model type, so this can't drift.
 *
 * The operator vocab comes from the core's exported `*_OPERATORS` constants
 * (passed to `Schema.Literals`, which preserves the literal union). Effect
 * models data as `readonly` by default; the model types are mutable, so structs
 * and arrays go through the `struct`/`arr` helpers (`Schema.mutableKey` on every
 * field, `Schema.mutable` on arrays) to match exactly. Both are type-level
 * transforms — runtime decoding is unchanged.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { FiltersRequestSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const filters = Schema.decodeUnknownSync(FiltersRequestSchema)(await req.json());
 * ```
 */

// Imported as the `effect-v4` dev alias; the build rewrites it to `effect`.
import { Schema, Struct } from "effect-v4";

import type { FilterNode } from "./types.ts";
import { FILTER_DEPTH_MESSAGE, isWithinFilterDepth } from "./strict.ts";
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

const lit = <const A extends readonly string[]>(xs: A) => Schema.Literals(xs);
// Effect is readonly-by-default; the model types are mutable — flip both.
const struct = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct(fields).mapFields(Struct.map(Schema.mutableKey));
const arr = <S extends Schema.Constraint>(element: S) => Schema.mutable(Schema.Array(element));

const TimeZone = Schema.String.check(
  Schema.makeFilter(isIanaTimeZone, { message: "Invalid IANA time zone" }),
);
const PlainDateTime = Schema.String.check(
  Schema.makeFilter(isPlainDateTimeString, {
    message: "Invalid plain date-time (YYYY-MM-DDTHH:MM[:SS])",
  }),
);

/**
 * Validates a `text`-kind field filter (the model's `TextFilter`): a single
 * `value` with a text operator (`TEXT_SCALAR_OPERATORS`), a `values[]` list with
 * `inArray`/`notInArray`, or a unary `isNull`/`isNotNull`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { TextFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { kind: "text", operator: "contains", value: "ada" };
 * Schema.decodeUnknownSync(TextFilterSchema)(input);
 * // → `input`, typed as `TextFilter`
 * Schema.is(TextFilterSchema)({ kind: "text", operator: "lt", value: "a" });
 * // → false (`lt` isn't a text operator)
 * ```
 */
export const TextFilterSchema = Schema.Union([
  struct({
    kind: Schema.Literal("text"),
    operator: lit(TEXT_SCALAR_OPERATORS),
    value: Schema.String,
  }),
  struct({
    kind: Schema.Literal("text"),
    operator: lit(SET_OPERATORS),
    values: arr(Schema.String),
  }),
  struct({ kind: Schema.Literal("text"), operator: lit(UNARY_OPERATORS) }),
]);

/**
 * Validates a `number`-kind field filter (the model's `NumberFilter`): a
 * comparison `value`, a `from` + `to` range, a `values[]` list, or a unary
 * operator.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { NumberFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { kind: "number", operator: "between", from: 10, to: 100 };
 * Schema.decodeUnknownSync(NumberFilterSchema)(input);
 * // → `input`, typed as `NumberFilter`
 * Schema.is(NumberFilterSchema)({ kind: "number", operator: "between", from: 10 });
 * // → false (a range needs `to`)
 * ```
 */
export const NumberFilterSchema = Schema.Union([
  struct({
    kind: Schema.Literal("number"),
    operator: lit(NUMBER_SCALAR_OPERATORS),
    value: Schema.Number,
  }),
  struct({
    kind: Schema.Literal("number"),
    operator: lit(RANGE_OPERATORS),
    from: Schema.Number,
    to: Schema.Number,
  }),
  struct({
    kind: Schema.Literal("number"),
    operator: lit(SET_OPERATORS),
    values: arr(Schema.Number),
  }),
  struct({ kind: Schema.Literal("number"), operator: lit(UNARY_OPERATORS) }),
]);

/**
 * Validates an `enum`-kind field filter (the model's `EnumFilter`): `eq`/`ne`
 * with a string `value`, a `values[]` list, or a unary operator. Which enum
 * values are allowed is not checked here.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { EnumFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { kind: "enum", operator: "inArray", values: ["open", "done"] };
 * Schema.decodeUnknownSync(EnumFilterSchema)(input);
 * // → `input`, typed as `EnumFilter`
 * Schema.is(EnumFilterSchema)({ kind: "enum", operator: "contains", value: "op" });
 * // → false (no text matching on enums)
 * ```
 */
export const EnumFilterSchema = Schema.Union([
  struct({ kind: Schema.Literal("enum"), operator: lit(EQUALITY_OPERATORS), value: Schema.String }),
  struct({
    kind: Schema.Literal("enum"),
    operator: lit(SET_OPERATORS),
    values: arr(Schema.String),
  }),
  struct({ kind: Schema.Literal("enum"), operator: lit(UNARY_OPERATORS) }),
]);

/**
 * Validates a `boolean`-kind field filter (the model's `BooleanFilter`):
 * `eq`/`ne` with a boolean `value`, or a unary operator.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { BooleanFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { kind: "boolean", operator: "eq", value: true };
 * Schema.decodeUnknownSync(BooleanFilterSchema)(input);
 * // → `input`, typed as `BooleanFilter`
 * Schema.is(BooleanFilterSchema)({ kind: "boolean", operator: "eq", value: "true" });
 * // → false (a string, not a boolean)
 * ```
 */
export const BooleanFilterSchema = Schema.Union([
  struct({
    kind: Schema.Literal("boolean"),
    operator: lit(EQUALITY_OPERATORS),
    value: Schema.Boolean,
  }),
  struct({ kind: Schema.Literal("boolean"), operator: lit(UNARY_OPERATORS) }),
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
 * import { Schema } from "effect";
 * import { DatePresetSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = {
 *   kind: "date", operator: "is", unit: "month",
 *   timeZone: "America/Los_Angeles", anchor: "2026-02-01T00:00:00",
 * };
 * Schema.decodeUnknownSync(DatePresetSchema)(input);
 * // → `input`, typed as `DatePreset`
 * Schema.is(DatePresetSchema)({ ...input, timeZone: "Mars/Olympus" });
 * // → false (not an IANA zone)
 * ```
 */
export const DatePresetSchema = struct({
  kind: Schema.Literal("date"),
  operator: lit(DATE_PRESET_OPERATORS),
  unit: lit(DATE_UNITS),
  timeZone: TimeZone,
  anchor: PlainDateTime,
  end: Schema.optionalKey(PlainDateTime),
  weekStartsOn: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 6 })),
  ),
});

const WeekStartsOn = Schema.optionalKey(
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 6 })),
);
const DateWithinLast = struct({
  kind: Schema.Literal("date"),
  operator: Schema.Literal("within"),
  last: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  unit: lit(DATE_UNITS),
  timeZone: TimeZone,
  weekStartsOn: WeekStartsOn,
});
const DateWithinThis = struct({
  kind: Schema.Literal("date"),
  operator: Schema.Literal("within"),
  this: lit(DATE_UNITS),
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
 * import { Schema } from "effect";
 * import { DateWithinSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * Schema.is(DateWithinSchema)({ kind: "date", operator: "within", this: "week", timeZone: "UTC" }); // → true
 * Schema.is(DateWithinSchema)({ kind: "date", operator: "within", last: 0, unit: "day", timeZone: "UTC" }); // → false
 * ```
 */
export const DateWithinSchema = Schema.Union([DateWithinLast, DateWithinThis]);

/**
 * Validates a `date`-kind field filter (the model's `DateFilter`): a period
 * preset (see `DatePresetSchema`), a `within` period (see `DateWithinSchema`) or a unary
 * `isNull`/`isNotNull`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { DateFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { kind: "date", operator: "isNull" };
 * Schema.decodeUnknownSync(DateFilterSchema)(input);
 * // → `input`, typed as `DateFilter`
 * Schema.is(DateFilterSchema)({ kind: "date", operator: "eq", value: "2026-02-01" });
 * // → false (dates use presets, not `eq`)
 * ```
 */
export const DateFilterSchema = Schema.Union([
  DatePresetSchema,
  DateWithinLast,
  DateWithinThis,
  struct({ kind: Schema.Literal("date"), operator: lit(UNARY_OPERATORS) }),
]);

/**
 * Validates an `array`-kind field filter (the model's `ArrayFilter`): an
 * array-column operator (`arrayContains`/`arrayContained`/`arrayOverlaps`) with a
 * `values[]` list of strings/numbers, or a unary operator.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { ArrayFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { kind: "array", operator: "arrayOverlaps", values: ["a", 1] };
 * Schema.decodeUnknownSync(ArrayFilterSchema)(input);
 * // → `input`, typed as `ArrayFilter`
 * Schema.is(ArrayFilterSchema)({ kind: "array", operator: "inArray", values: ["a"] });
 * // → false (use the array operators)
 * ```
 */
export const ArrayFilterSchema = Schema.Union([
  struct({
    kind: Schema.Literal("array"),
    operator: lit(ARRAY_COL_OPERATORS),
    values: arr(Schema.Union([Schema.String, Schema.Number])),
  }),
  struct({ kind: Schema.Literal("array"), operator: lit(UNARY_OPERATORS) }),
]);

/**
 * Validates any field filter (the model's `FieldFilter`): the union of the six
 * per-kind schemas, so the `operator` must be valid for the `kind`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { FieldFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { kind: "number", operator: "gte", value: 10 };
 * Schema.decodeUnknownSync(FieldFilterSchema)(input);
 * // → `input`, typed as `FieldFilter`
 * Schema.is(FieldFilterSchema)({ kind: "number", operator: "contains", value: "1" });
 * // → false (`contains` isn't a number operator)
 * ```
 */
export const FieldFilterSchema = Schema.Union([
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
 * import { Schema } from "effect";
 * import { ColumnFilterSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { field: "status", filter: { kind: "enum", operator: "eq", value: "open" } };
 * Schema.decodeUnknownSync(ColumnFilterSchema)(input);
 * // → `input`, typed as `ColumnFilter`
 * Schema.is(ColumnFilterSchema)({ field: "status", filter: { kind: "enum", operator: "eq" } });
 * // → false (`eq` needs a `value`)
 * ```
 */
export const ColumnFilterSchema = struct({ field: Schema.String, filter: FieldFilterSchema });

/**
 * Flat AND-combined list of column filters (the common case): validates a
 * `FiltersRequest` (`ColumnFilter[]`), e.g. a request body, before it reaches an
 * adapter.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { FiltersRequestSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = [
 *   { field: "name", filter: { kind: "text", operator: "contains", value: "ada" } },
 *   { field: "amount", filter: { kind: "number", operator: "gte", value: 10 } },
 * ];
 * Schema.decodeUnknownSync(FiltersRequestSchema)(input);
 * // → `input`, typed as `FiltersRequest`
 * Schema.is(FiltersRequestSchema)([{ field: "name" }]);
 * // → false (missing `filter`)
 * ```
 */
export const FiltersRequestSchema = arr(ColumnFilterSchema);

/**
 * Validates one sort entry `{ field, dir }` (the model's `SortItem`); `dir` is
 * `"asc"` or `"desc"`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { SortItemSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = { field: "createdAt", dir: "desc" };
 * Schema.decodeUnknownSync(SortItemSchema)(input);
 * // → `input`, typed as `SortItem`
 * Schema.is(SortItemSchema)({ field: "createdAt", dir: "down" });
 * // → false (`dir` must be "asc" or "desc")
 * ```
 */
export const SortItemSchema = struct({
  field: Schema.String,
  dir: Schema.Literals(["asc", "desc"]),
});

/**
 * A `{ field, dir }[]` sort list (the model's `Sort`), applied in order.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { SortSchema } from "@xtandard/lib/filters/effect/v4";
 *
 * const input = [
 *   { field: "createdAt", dir: "desc" },
 *   { field: "name", dir: "asc" },
 * ];
 * Schema.decodeUnknownSync(SortSchema)(input);
 * // → `input`, typed as `Sort`
 * Schema.is(SortSchema)([{ field: "name" }]);
 * // → false (missing `dir`)
 * ```
 */
export const SortSchema = arr(SortItemSchema);

const FilterNodeTree: Schema.Codec<FilterNode> = Schema.Union([
  struct({ type: Schema.Literal("column"), field: Schema.String, filter: FieldFilterSchema }),
  struct({ type: Schema.Literal("and"), nodes: arr(Schema.suspend(() => FilterNodeTree)) }),
  struct({ type: Schema.Literal("or"), nodes: arr(Schema.suspend(() => FilterNodeTree)) }),
  struct({ type: Schema.Literal("not"), node: Schema.suspend(() => FilterNodeTree) }),
]);

// Measured iteratively first: past MAX_FILTER_DEPTH the recursive tree never runs. The cast
// only restates the encoded side, the same `FilterNode` shape (`decodeTo` types it `unknown`).
/**
 * Recursive and/or/not tree (the model's `FilterNode`), annotated for recursion
 * via `Schema.suspend`.
 * A tree nested deeper than `MAX_FILTER_DEPTH` (100) levels fails validation
 * before the recursive part runs, so a hostile body can't overflow the stack.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { FilterNodeSchema } from "@xtandard/lib/filters/effect/v4";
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
 * Schema.decodeUnknownSync(FilterNodeSchema)(input);
 * // → `input`, typed as `FilterNode`
 * Schema.is(FilterNodeSchema)({ type: "xor", nodes: [] });
 * // → false (unknown connective)
 * ```
 */
export const FilterNodeSchema: Schema.Codec<FilterNode> = Schema.Unknown.check(
  Schema.makeFilter((x) => isWithinFilterDepth(x) || FILTER_DEPTH_MESSAGE),
).pipe(Schema.decodeTo(FilterNodeTree)) as unknown as Schema.Codec<FilterNode>;
