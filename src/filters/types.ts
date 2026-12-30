/**
 * The filter model as plain TypeScript types — the source of truth, **no
 * validation library**. Validate an untrusted request with whatever you use
 * (valibot/zod/arktype/effect/…); ready-made valibot schemas that produce these
 * exact shapes live at `@xtandard/lib/filters/valibot` (a `*.test-d.ts` asserts
 * they match). `compileFilters` + every adapter consume these plain objects, so
 * the core and the driver adapters never depend on a validation library.
 */

import type {
  ArrayOperator,
  BooleanOperator,
  DateOperator,
  EnumOperator,
  NumberOperator,
  TextOperator,
} from "./operators.ts";
import type { Result } from "../try-catch.ts";

export type FieldKind = "text" | "number" | "enum" | "boolean" | "date" | "array";

// A column data kind a public field maps to (the allow-list unit the core uses).
export type FieldKindSpec = Record<string, FieldKind>;

export type DateUnit =
  | "millisecond"
  | "second"
  | "minute"
  | "hour"
  | "day"
  | "week"
  | "month"
  | "quarter"
  | "halfYear"
  | "year";

// ── per-kind filter variants (discriminated on `operator` within each kind) ──

export type TextFilter =
  | {
      kind: "text";
      operator: Exclude<TextOperator, "inArray" | "notInArray" | "isNull" | "isNotNull">;
      value: string;
    }
  | { kind: "text"; operator: "inArray" | "notInArray"; values: string[] }
  | { kind: "text"; operator: "isNull" | "isNotNull" };

export type NumberFilter =
  | { kind: "number"; operator: "eq" | "ne" | "lt" | "gt" | "lte" | "gte"; value: number }
  | { kind: "number"; operator: "between" | "notBetween"; from: number; to: number }
  | { kind: "number"; operator: "inArray" | "notInArray"; values: number[] }
  | { kind: "number"; operator: "isNull" | "isNotNull" };

export type EnumFilter =
  | { kind: "enum"; operator: "eq" | "ne"; value: string }
  | { kind: "enum"; operator: "inArray" | "notInArray"; values: string[] }
  | { kind: "enum"; operator: "isNull" | "isNotNull" };

export type BooleanFilter =
  | { kind: "boolean"; operator: "eq" | "ne"; value: boolean }
  | { kind: "boolean"; operator: "isNull" | "isNotNull" };

/** The DST-aware period preset (resolved to a half-open instant window by an
 * injected resolver — see the adapters' `resolveDate`). `anchor`/`end` are
 * canonical `Temporal.PlainDateTime` strings; `timeZone` an IANA id. */
export type DatePreset = {
  kind: "date";
  operator: "is" | "before" | "after" | "between";
  unit: DateUnit;
  timeZone: string;
  anchor: string;
  end?: string;
  weekStartsOn?: number;
};

/**
 * A period that moves with the clock: `last: N` `unit`s up to now, or `this` `unit` (the
 * current day/week/month …), in `timeZone`. A saved view with it never grows old. It is
 * resolved when the filter is compiled: the compiler hands it, as it is, to the injected
 * `resolvePeriod` together with `now` (the caller's clock), and renders the returned
 * half-open `[start, end)` window like a preset's.
 *
 * @example
 * ```ts
 * const lastWeek: DateWithin = { kind: "date", operator: "within", last: 7, unit: "day", timeZone: "America/Bogota" };
 * const thisMonth: DateWithin = { kind: "date", operator: "within", this: "month", timeZone: "America/Bogota" };
 * ```
 */
export type DateWithin =
  | {
      kind: "date";
      operator: "within";
      /** How many `unit`s back from now (a positive integer). */
      last: number;
      unit: DateUnit;
      timeZone: string;
      weekStartsOn?: number;
    }
  | {
      kind: "date";
      operator: "within";
      /** The current period of this unit (today, this week, this month …). */
      this: DateUnit;
      timeZone: string;
      weekStartsOn?: number;
    };

export type DateFilter =
  | DatePreset
  | DateWithin
  | { kind: "date"; operator: "isNull" | "isNotNull" };

export type ArrayFilter =
  | {
      kind: "array";
      operator: "arrayContains" | "arrayContained" | "arrayOverlaps";
      values: (string | number)[];
    }
  | { kind: "array"; operator: "isNull" | "isNotNull" };

/**
 * One field filter — a discriminated union on `kind` (the column data kind),
 * each kind a sub-union on `operator` (the argument shape). Narrow by `kind`
 * then by an operator/property check (`"value" in f`, `"from" in f`, …).
 */
export type FieldFilter =
  | TextFilter
  | NumberFilter
  | EnumFilter
  | BooleanFilter
  | DateFilter
  | ArrayFilter;

/** A {@link FieldFilter} bound to a public field name (the allow-list key). */
export type ColumnFilter = { field: string; filter: FieldFilter };

/** Flat AND-combined list of column filters (the common case). */
export type FiltersRequest = ColumnFilter[];

/** Recursive and/or/not tree of column filters. */
export type FilterNode =
  | { type: "column"; field: string; filter: FieldFilter }
  | { type: "and"; nodes: FilterNode[] }
  | { type: "or"; nodes: FilterNode[] }
  | { type: "not"; node: FilterNode };

// ── sort ──
export type SortDirection = "asc" | "desc";
export type SortItem = { field: string; dir: SortDirection };
/** An ordered list of `{ field, dir }` (applied in order; allow-listed per adapter). */
export type Sort = SortItem[];

// these are referenced only to keep the per-kind operator unions honest:
export type {
  ArrayOperator,
  BooleanOperator,
  DateOperator,
  EnumOperator,
  NumberOperator,
  TextOperator,
};

// ── the portable compiled WHERE (what every adapter renders) ──

export type ScalarValue = string | number | boolean | Date;

/**
 * A normalized leaf condition — driver-agnostic. `compileFilters` lowers the
 * model into these: date presets become `gte`/`lt` (resolved `Date`s), `between`
 * becomes `gte`/`lte`. Text-match ops stay SEMANTIC (each adapter renders them).
 */
/** Text-matching ops kept SEMANTIC (not lowered) so each adapter renders them
 * natively: SQL → ilike/escape, Mongo → `$regex`, Prisma → contains/mode. */
export type TextMatchOp = "contains" | "startsWith" | "endsWith" | "like" | "ilike" | "notIlike";

export type CompiledCond =
  | { field: string; op: "eq" | "ne" | "lt" | "gt" | "lte" | "gte"; value: ScalarValue }
  | { field: string; op: TextMatchOp; value: string }
  | { field: string; op: "inArray" | "notInArray"; values: ScalarValue[] }
  | {
      field: string;
      op: "arrayContains" | "arrayContained" | "arrayOverlaps";
      values: (string | number)[];
    }
  | { field: string; op: "isNull" | "isNotNull" };

export type CompiledOp = CompiledCond["op"];

/** The portable WHERE AST: an and/or/not tree of normalized conditions. */
export type CompiledWhere =
  | { type: "cond"; cond: CompiledCond }
  | { type: "and"; nodes: CompiledWhere[] }
  | { type: "or"; nodes: CompiledWhere[] }
  | { type: "not"; node: CompiledWhere };

// ── strictness + limits (what `unknown: "report" | "refuse"` and `limits` return) ──

/**
 * What a compiler does with a condition it cannot use: `"drop"` (the default, the 0.10
 * behaviour) leaves it out without a word; `"report"` leaves it out and lists it in
 * `dropped`; `"refuse"` turns the whole call into an error {@link Result} listing every
 * problem. For filters a user can send, `"refuse"` is the safe choice: a typo can never widen
 * a query to every row.
 */
export type UnknownMode = "drop" | "report" | "refuse";

/** Why a condition was not used. */
export type FilterProblemKind = "unknown_field" | "wrong_kind" | "wrong_operator" | "wrong_value";

/** A path into the input (`["filters", 0]`, `["node", "nodes", 1, "node"]`). */
export type FilterPath = (string | number)[];

/** A condition left out by `unknown: "report"` (in `dropped`) or refused by `"refuse"`. */
export type FilterProblem = {
  /** Where the condition is in the input. */
  path: FilterPath;
  /** The field it names (`""` when the node has no usable field, such as a malformed group). */
  field: string;
  problem: FilterProblemKind;
};

/** A {@link FilterLimits} limit the input goes past. */
export type FilterLimitProblem = {
  /** Where the limit was crossed: the first node too deep, or the condition that went past a count. */
  path: FilterPath;
  problem: "too_deep" | "too_many_conditions" | "too_many_values";
  /** The limit that applied. */
  limit: number;
};

/** Anything a strict compile can refuse: a {@link FilterProblem} or a {@link FilterLimitProblem}. */
export type FilterIssue = FilterProblem | FilterLimitProblem;

/**
 * Size limits checked before anything recursive runs (iteratively, so a hostile input cannot
 * blow the stack while being checked). `depth`: nesting levels, a lone condition is 1 and each
 * `and`/`or`/`not` around it adds 1; `conditions`: column conditions in total; `values`: list
 * elements (`values: [...]`) in total. `depth` is also capped by `MAX_FILTER_DEPTH` (100).
 */
export type FilterLimits = { depth?: number; conditions?: number; values?: number };

/** Re-exported from the core: `[value, null]` on success, `[null, error]` on failure. */
export type { Result } from "../try-catch.ts";

/**
 * The return type of a compile call, following its options. `T` is the plain result
 * (`{ where }`, `{ filter }`, `{ sort }`, …):
 *
 * - default (`unknown` omitted or `"drop"`, no `limits`) → `T`, as in 0.10;
 * - `unknown: "report"` → `T & { dropped }`;
 * - `unknown: "refuse"` → `Result<T, FilterIssue[]>`;
 * - `limits` given → a `Result` too (of `T`, or of `T & { dropped }` with `"report"`).
 */
export type FilterOutcome<
  T,
  M extends UnknownMode = "drop",
  L extends FilterLimits | undefined = undefined,
> = M extends "refuse"
  ? Result<T, FilterIssue[]>
  : L extends FilterLimits
    ? Result<M extends "report" ? T & { dropped: FilterProblem[] } : T, FilterIssue[]>
    : M extends "report"
      ? T & { dropped: FilterProblem[] }
      : T;

/** The strictness options every compile and build call accepts. */
export type StrictnessOptions<
  M extends UnknownMode = UnknownMode,
  L extends FilterLimits | undefined = FilterLimits | undefined,
> = {
  /** What to do with a condition that cannot be used. Default `"drop"`. */
  unknown?: M;
  /** Size limits; giving them makes the call return a `Result`. */
  limits?: L;
};

// ── condition fields (a field whose condition is computed, not a column) ──

/** The operators a `kind` accepts (`OperatorOf<"boolean">` → `"eq" | "ne" | "isNull" | "isNotNull"`). */
export type OperatorOf<K extends FieldKind> = Extract<FieldFilter, { kind: K }>["operator"];

type ScalarOf<K extends FieldKind> = K extends "number"
  ? number
  : K extends "boolean"
    ? boolean
    : K extends "date"
      ? Date
      : string;
type ElementOf<K extends FieldKind> = K extends "number"
  ? number
  : K extends "array"
    ? string | number
    : string;

/**
 * What a condition field's `where` receives for one model operator `O` of kind `K`: the
 * condition as the portable compiler lowered it, without its field. Most operators arrive as
 * themselves (`{ operator: "eq", value: true }`); `between` arrives as two calls
 * (`gte` and `lte`, ANDed), `notBetween` as `lt` / `gt` (ORed), and a `date` preset as `gte` /
 * `lt` with the resolved `Date`s (the same lowering every column gets).
 */
export type ConditionCall<K extends FieldKind, O extends string = OperatorOf<K>> = O extends
  | "isNull"
  | "isNotNull"
  ? { operator: O }
  : K extends "date"
    ? { operator: "gte" | "lt"; value: Date }
    : O extends "inArray" | "notInArray" | "arrayContains" | "arrayContained" | "arrayOverlaps"
      ? { operator: O; values: ElementOf<K>[] }
      : O extends "between"
        ? { operator: "gte" | "lte"; value: number }
        : O extends "notBetween"
          ? { operator: "lt" | "gt"; value: number }
          : { operator: O; value: ScalarOf<K> };

/** Any {@link ConditionCall}: what a renderer hands a condition field, before narrowing. */
export type AnyConditionCall = {
  operator: CompiledOp;
  value?: ScalarValue;
  values?: (string | number | boolean | Date)[];
};

/**
 * The renderer-independent part of a condition field: its `kind` (what filters it accepts) and
 * the `operators` it allows (anything else is `wrong_operator`, in every `unknown` mode, since
 * no column backs it). Each adapter's `conditionField` adds a `where` typed to its expression.
 */
export type ConditionFieldBase<K extends FieldKind = FieldKind> = {
  kind: K;
  operators: readonly OperatorOf<K>[];
};
