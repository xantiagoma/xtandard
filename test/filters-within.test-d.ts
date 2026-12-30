/**
 * Compile-time assertions for `within` periods: the model union, the resolver's contextual
 * typing, 0.10 resolvers still compiling, and the TanStack `dateColumn` overloads.
 */
import type { Equal, Expect } from "type-testing";

import {
  compileFilters,
  type ConditionCall,
  type DateFilter,
  type DatePreset,
  type DateUnit,
  type DateWithin,
} from "../src/filters/index.ts";
import { buildWhere, dateField } from "../src/filters/kysely.ts";
import {
  dateColumn,
  type DatePeriodValue,
  type DatePresetValue,
  type TableColumnSpec,
} from "../src/filters/tanstack-table.ts";

export type _InFilter = Expect<Equal<Extract<DateFilter, { operator: "within" }>, DateWithin>>;
export type _Narrow = Expect<Equal<Extract<DateWithin, { last: number }>["unit"], DateUnit>>;
export type _CondCall = Expect<
  Equal<ConditionCall<"date", "within">, { operator: "gte" | "lt"; value: Date }>
>;

// resolvePeriod is contextually typed; `now` is a Date
compileFilters({
  spec: { created: "date" },
  filters: [],
  now: () => new Date(),
  resolvePeriod: ({ value, now }) => {
    type _V = Expect<Equal<typeof value, DateWithin>>;
    type _N = Expect<Equal<typeof now, Date>>;
    return "last" in value ? { start: now, end: null } : { start: null, end: now };
  },
});

// a 0.10 resolver (inline, reading the preset) still compiles unchanged
buildWhere({
  spec: { created: dateField({ column: "created" }) },
  filters: [],
  resolveDate: ({ value }) => {
    type _V = Expect<Equal<typeof value, DatePreset>>;
    return { start: new Date(value.anchor), end: null };
  },
});

// `now` takes a Date or a clock, nothing else
compileFilters({ spec: {}, filters: [], now: new Date() });
// @ts-expect-error `now` is a Date or () => Date
compileFilters({ spec: {}, filters: [], now: "2026-12-29" });

// dateColumn: 0.10 type unless `within: true`
const presets = dateColumn({ timeZone: "UTC" });
const periods = dateColumn({ timeZone: "UTC", within: true });
export type _Presets = Expect<
  Equal<typeof presets, TableColumnSpec<DatePresetValue, "date", undefined>>
>;
export type _Periods = Expect<
  Equal<typeof periods, TableColumnSpec<DatePresetValue | DatePeriodValue, "date", undefined>>
>;
