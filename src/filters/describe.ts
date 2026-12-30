import type { ColumnFilter, DatePreset, DateUnit, DateWithin, FieldFilter } from "./types.ts";

/**
 * Frontend-safe human labels for active filters (chips, summaries). No drizzle,
 * no temporal/date dependency: the `date` kind's preset label is supplied by an
 * injected `describeDate` (the resolution of a DST-aware period preset to text
 * is app-specific — e.g. demi.casa wires its `@demi.casa/time`
 * `describeDateSelectorValue`). Without it, a date preset falls back to its
 * operator label.
 */

const OPERATOR_LABELS: Record<string, string> = {
  eq: "=",
  ne: "≠",
  lt: "<",
  gt: ">",
  lte: "≤",
  gte: "≥",
  contains: "contains",
  startsWith: "starts with",
  endsWith: "ends with",
  like: "like",
  ilike: "like",
  notIlike: "not like",
  inArray: "in",
  notInArray: "not in",
  between: "between",
  notBetween: "not between",
  isNull: "is empty",
  isNotNull: "is set",
  arrayContains: "contains all",
  arrayContained: "within",
  arrayOverlaps: "overlaps",
};

function label(operator: string): string {
  return OPERATOR_LABELS[operator] ?? operator;
}

function renderValue(value: string | number | boolean): string {
  return typeof value === "string" ? `"${value}"` : String(value);
}

/** Render a `date`-preset filter to text. Supply via {@link describeFieldFilter}. */
export type DescribeDate = (filter: DatePreset, locale?: string) => string;

/** Render a `within` period to text. Supply via {@link describeFieldFilter} to translate it. */
export type DescribePeriod = (filter: DateWithin, locale?: string) => string;

const UNIT_LABELS: Record<DateUnit, [one: string, many: string]> = {
  millisecond: ["millisecond", "milliseconds"],
  second: ["second", "seconds"],
  minute: ["minute", "minutes"],
  hour: ["hour", "hours"],
  day: ["day", "days"],
  week: ["week", "weeks"],
  month: ["month", "months"],
  quarter: ["quarter", "quarters"],
  halfYear: ["half-year", "half-years"],
  year: ["year", "years"],
};

/**
 * The built-in English label of a `within` period: `"in the last 7 days"`, `"in the last
 * day"`, `"this month"`. `describeFieldFilter` uses it unless given `describePeriod`.
 *
 * @example
 * ```ts
 * import { describePeriod } from "@xtandard/lib/filters";
 *
 * describePeriod({ kind: "date", operator: "within", last: 7, unit: "day", timeZone: "UTC" }); // → "in the last 7 days"
 * describePeriod({ kind: "date", operator: "within", this: "month", timeZone: "UTC" }); // → "this month"
 * ```
 */
export function describePeriod(filter: DateWithin): string {
  if ("last" in filter) {
    const [one, many] = UNIT_LABELS[filter.unit] ?? [filter.unit, filter.unit];

    return filter.last === 1 ? `in the last ${one}` : `in the last ${filter.last} ${many}`;
  }

  return `this ${(UNIT_LABELS[filter.this] ?? [filter.this])[0]}`;
}

/**
 * A short, human description of a single field filter (no field name), for
 * chips and summaries. A `date` preset uses `describeDate` when given;
 * without it the label is just the preset's operator (e.g. `"is"`).
 *
 * @example
 * ```ts
 * import { describeFieldFilter } from "@xtandard/lib/filters";
 *
 * describeFieldFilter({ filter: { kind: "number", operator: "between", from: 1, to: 9 } });
 * // → "between 1 – 9"
 * describeFieldFilter({ filter: { kind: "text", operator: "contains", value: "ada" } });
 * // → 'contains "ada"'
 * describeFieldFilter({ filter: { kind: "enum", operator: "inArray", values: ["open", "done"] } });
 * // → "in open, done"
 * describeFieldFilter({ filter: { kind: "date", operator: "isNull" } }); // → "is empty"
 * ```
 *
 * @example A `within` period (built-in English label, or your own `describePeriod`)
 * ```ts
 * describeFieldFilter({ filter: { kind: "date", operator: "within", last: 7, unit: "day", timeZone: "UTC" } });
 * // → "in the last 7 days"
 * ```
 *
 * @example A date preset with an injected label
 * ```ts
 * describeFieldFilter({
 *   filter: { kind: "date", operator: "is", unit: "month", timeZone: "UTC", anchor: "2026-02-01T00:00:00" },
 *   describeDate: (f) => `${f.unit} of ${f.anchor.slice(0, 7)}`,
 * }); // → "month of 2026-02"
 * ```
 */
export function describeFieldFilter(input: {
  filter: FieldFilter;
  locale?: string;
  describeDate?: DescribeDate;
  describePeriod?: DescribePeriod;
}): string {
  const f = input.filter;

  if (f.kind === "date") {
    if (f.operator === "within") {
      return input.describePeriod ? input.describePeriod(f, input.locale) : describePeriod(f);
    }
    if ("anchor" in f) {
      return input.describeDate ? input.describeDate(f, input.locale) : label(f.operator);
    }

    return label(f.operator);
  }

  if ("from" in f) return `${label(f.operator)} ${f.from} – ${f.to}`;
  if ("values" in f) return `${label(f.operator)} ${f.values.join(", ")}`;
  if ("value" in f) return `${label(f.operator)} ${renderValue(f.value)}`;

  return label(f.operator);
}

/**
 * `<field> <description>`, e.g. `createdAt is between Jun 1 and Jun 30`: the
 * {@link describeFieldFilter} text prefixed by `label` (or the field name).
 *
 * @example
 * ```ts
 * import { describeColumnFilter } from "@xtandard/lib/filters";
 *
 * describeColumnFilter({
 *   columnFilter: { field: "status", filter: { kind: "enum", operator: "ne", value: "done" } },
 * }); // → 'status ≠ "done"'
 *
 * describeColumnFilter({
 *   columnFilter: { field: "amount", filter: { kind: "number", operator: "gte", value: 10 } },
 *   label: "Amount",
 * }); // → "Amount ≥ 10"
 * ```
 */
export function describeColumnFilter(input: {
  columnFilter: ColumnFilter;
  label?: string;
  locale?: string;
  describeDate?: DescribeDate;
  describePeriod?: DescribePeriod;
}): string {
  const name = input.label ?? input.columnFilter.field;
  const desc = describeFieldFilter({
    filter: input.columnFilter.filter,
    locale: input.locale,
    describeDate: input.describeDate,
    describePeriod: input.describePeriod,
  });

  return `${name} ${desc}`;
}
