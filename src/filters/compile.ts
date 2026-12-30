/**
 * The portable compiler: lower the filter model + a kind allow-list into a
 * driver-agnostic {@link CompiledWhere} AST that every adapter renders. No
 * validation library, no driver — pure data in, pure data out.
 *
 * Lowering rules: a non-allow-listed (or kind-mismatched) field is dropped; the
 * `date` preset is resolved to a half-open `[gte, lt)` window via the injected
 * `resolveDate`; `between` → `gte AND lte`, `notBetween` → `lt OR gt` (we never
 * emit SQL `BETWEEN`). Text-match ops stay SEMANTIC — each adapter renders
 * `contains`/`ilike`/… natively (SQL `ILIKE`, Mongo `$regex`, Prisma contains-mode).
 *
 * @example
 * ```ts
 * import { compileFilters } from "@xtandard/lib/filters";
 *
 * const { where } = compileFilters({
 *   spec: { status: "enum", amount: "number" }, // field → kind allow-list
 *   filters: [
 *     { field: "status", filter: { kind: "enum", operator: "inArray", values: ["open"] } },
 *     { field: "secret", filter: { kind: "text", operator: "eq", value: "x" } }, // dropped
 *   ],
 * });
 * // where → { type: "cond", cond: { field: "status", op: "inArray", values: ["open"] } }
 * ```
 */

import {
  checkListLimits,
  checkTreeLimits,
  fullCheck,
  isRecord,
  leafProblem,
  modelChildren,
  ruleOf,
  shapeOutcome,
  type StrictRun,
} from "./strict.ts";
import type {
  ColumnFilter,
  CompiledCond,
  CompiledWhere,
  DatePreset,
  DateWithin,
  FieldFilter,
  FieldKindSpec,
  FilterLimits,
  FilterNode,
  FilterOutcome,
  FilterPath,
  FilterProblem,
  UnknownMode,
} from "./types.ts";

/** Resolve a `date`-preset filter to half-open `[start, end)` instant bounds. */
export type DateFilterResolver = (input: { value: DatePreset }) => {
  start: Date | null;
  end: Date | null;
};

/**
 * Resolve a `within` period ({@link DateWithin}) to half-open `[start, end)` instant bounds.
 * It gets the period as it is and `now`, the clock of whoever compiles (the `now` option, or
 * the current time). One compile hands every period the same `now`.
 *
 * @example
 * ```ts
 * import type { DatePeriodResolver } from "@xtandard/lib/filters";
 *
 * // a sketch for days only; docs/FILTERS.md has a complete Temporal resolver for every unit
 * const DAY = 86_400_000;
 * const resolvePeriod: DatePeriodResolver = ({ value, now }) =>
 *   "last" in value && value.unit === "day"
 *     ? { start: new Date(now.getTime() - value.last * DAY), end: now }
 *     : { start: null, end: null };
 * ```
 */
export type DatePeriodResolver = (input: { value: DateWithin; now: Date }) => {
  start: Date | null;
  end: Date | null;
};

/** The compile's clock for `within` periods: a `Date`, or a function read once per compile. */
export type FilterClock = Date | (() => Date);

/** The date options every build function takes: the preset and period resolvers, and the clock. */
export type DateResolveOptions = {
  /** Resolves a `date` preset (`is` / `before` / `after` / `between` around an `anchor`). */
  resolveDate?: DateFilterResolver;
  /** Resolves a `within` period (`last: N` / `this` unit), with {@link now}. */
  resolvePeriod?: DatePeriodResolver;
  /** The clock `within` periods are resolved against. Default: the current time. */
  now?: FilterClock;
};

/** @internal The date resolvers of one compile, `now` read at most once. */
type DateCtx = {
  resolveDate: DateFilterResolver | undefined;
  resolvePeriod: DatePeriodResolver | undefined;
  now: () => Date;
};

function dateCtxOf(input: DateResolveOptions): DateCtx {
  let at: Date | undefined;

  return {
    resolveDate: input.resolveDate,
    resolvePeriod: input.resolvePeriod,
    now: () => {
      if (at === undefined) {
        const clock = input.now;
        at = clock === undefined ? new Date() : typeof clock === "function" ? clock() : clock;
      }

      return at;
    },
  };
}

/**
 * SQL dialect for the SQL adapters (kysely/knex). Affects the ops with no
 * portable spelling (the `array` ops and case-insensitive `ilike`), the `LIKE`
 * `ESCAPE` clause, and knex's identifier quoting (backticks on MySQL). `postgres`
 * (default) uses native `@>`/`<@`/`&&` + `ILIKE`; `mysql` renders the array ops
 * as `JSON_CONTAINS`/`JSON_OVERLAPS` over JSON columns and lowers `ilike` →
 * `LIKE` (case-insensitive by collation); `sqlite` renders the array ops as
 * `json_each(…)` `EXISTS`/`NOT EXISTS` subqueries and lowers `ilike` → `LIKE`
 * (case-insensitive ASCII). MySQL needs JSON-typed columns (8.0.17+ for
 * `JSON_OVERLAPS`); SQLite needs the JSON1 extension (bundled since 3.38).
 */
export type SqlDialect = "postgres" | "mysql" | "sqlite";

/**
 * Escape the `LIKE`/`ILIKE` wildcards (`%`, `_`) and the escape character
 * itself (`\`) with a backslash, so a user's text matches literally — used by
 * the `contains`/`startsWith`/`endsWith` affordances. Backslash is Postgres's
 * default `LIKE` escape; the kysely/knex adapters add an `ESCAPE` clause on
 * SQLite (no default escape) and MySQL (none under `NO_BACKSLASH_ESCAPES`). Using
 * it yourself on SQLite, add `ESCAPE '\'` to your `LIKE`.
 *
 * @example
 * ```ts
 * import { escapeLike } from "@xtandard/lib/filters";
 *
 * escapeLike("50%_off"); // → "50\\%\\_off"  (prints as 50\%\_off)
 * const pattern = `%${escapeLike("50%")}%`; // a literal "50%" anywhere
 * ```
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Lower a semantic text-match op to a SQL `LIKE`/`ILIKE` `(op, pattern)` —
 * shared by the SQL adapters (drizzle/kysely/knex). `contains`/`startsWith`/
 * `endsWith` become `ilike` with an escaped `%` pattern; `like`/`ilike`/
 * `notIlike` pass the pattern through verbatim.
 *
 * @example
 * ```ts
 * import { sqlTextOp } from "@xtandard/lib/filters";
 *
 * sqlTextOp("startsWith", "ada"); // → { op: "ilike", pattern: "ada%" }
 * sqlTextOp("contains", "50%"); // → { op: "ilike", pattern: "%50\\%%" }  (escaped)
 * sqlTextOp("like", "A_%"); // → { op: "like", pattern: "A_%" }  (verbatim)
 * ```
 */
export function sqlTextOp(
  op: "contains" | "startsWith" | "endsWith" | "like" | "ilike" | "notIlike",
  value: string,
): { op: "like" | "ilike" | "notIlike"; pattern: string } {
  switch (op) {
    case "contains":
      return { op: "ilike", pattern: `%${escapeLike(value)}%` };
    case "startsWith":
      return { op: "ilike", pattern: `${escapeLike(value)}%` };
    case "endsWith":
      return { op: "ilike", pattern: `%${escapeLike(value)}` };
    case "like":
      return { op: "like", pattern: value };
    case "ilike":
      return { op: "ilike", pattern: value };
    case "notIlike":
      return { op: "notIlike", pattern: value };
  }
}

const leaf = (cond: CompiledCond): CompiledWhere => ({ type: "cond", cond });

const allOf = (nodes: CompiledWhere[]): CompiledWhere | null =>
  nodes.length === 0 ? null : nodes.length === 1 ? (nodes[0] ?? null) : { type: "and", nodes };

/**
 * Lower one column filter to a {@link CompiledWhere} sub-expression (or `null`).
 * Property-presence narrowing handles the `kind × variant` unions. `between`
 * becomes `gte AND lte` and `notBetween` becomes `lt OR gt` — we never emit SQL
 * `BETWEEN` (its inclusive upper bound is a footgun, especially for timestamps;
 * see https://wiki.postgresql.org/wiki/Don't_Do_This). The `date` preset is
 * resolved to a half-open `[gte, lt)` window via the injected resolver, a `within` period
 * the same way via `resolvePeriod` and the compile's `now`.
 */
function fieldWhere(input: {
  field: string;
  filter: FieldFilter;
  dates: DateCtx;
}): CompiledWhere | null {
  const { field, filter, dates } = input;

  switch (filter.kind) {
    case "text": {
      if ("values" in filter) return leaf({ field, op: filter.operator, values: filter.values });
      if ("value" in filter) {
        // eq/ne are scalar; contains/startsWith/endsWith/like/ilike/notIlike stay
        // SEMANTIC in the AST (each adapter renders them natively).
        if (filter.operator === "eq" || filter.operator === "ne") {
          return leaf({ field, op: filter.operator, value: filter.value });
        }

        return leaf({ field, op: filter.operator, value: filter.value });
      }

      return leaf({ field, op: filter.operator });
    }
    case "number": {
      if ("from" in filter) {
        return filter.operator === "between"
          ? allOf([
              leaf({ field, op: "gte", value: filter.from }),
              leaf({ field, op: "lte", value: filter.to }),
            ])
          : {
              type: "or",
              nodes: [
                leaf({ field, op: "lt", value: filter.from }),
                leaf({ field, op: "gt", value: filter.to }),
              ],
            };
      }
      if ("values" in filter) return leaf({ field, op: filter.operator, values: filter.values });
      if ("value" in filter) return leaf({ field, op: filter.operator, value: filter.value });
      return leaf({ field, op: filter.operator });
    }
    case "enum": {
      if ("values" in filter) return leaf({ field, op: filter.operator, values: filter.values });
      if ("value" in filter) return leaf({ field, op: filter.operator, value: filter.value });
      return leaf({ field, op: filter.operator });
    }
    case "boolean": {
      if ("value" in filter) return leaf({ field, op: filter.operator, value: filter.value });
      return leaf({ field, op: filter.operator });
    }
    case "array": {
      if ("values" in filter) return leaf({ field, op: filter.operator, values: filter.values });
      return leaf({ field, op: filter.operator });
    }
    case "date": {
      let window: { start: Date | null; end: Date | null };
      if (filter.operator === "within") {
        if (!dates.resolvePeriod) {
          throw new Error(
            "compileFilters: a `date` `within` filter requires a `resolvePeriod` resolver (none provided).",
          );
        }
        window = dates.resolvePeriod({ value: filter, now: dates.now() });
      } else if ("anchor" in filter) {
        if (!dates.resolveDate) {
          throw new Error(
            "compileFilters: a `date` preset filter requires a `resolveDate` resolver (none provided).",
          );
        }
        window = dates.resolveDate({ value: filter });
      } else {
        return leaf({ field, op: filter.operator });
      }

      const { start, end } = window;
      const nodes: CompiledWhere[] = [];
      if (start) nodes.push(leaf({ field, op: "gte", value: start }));
      if (end) nodes.push(leaf({ field, op: "lt", value: end }));

      return allOf(nodes);
    }
  }
}

/** Lower one allow-listed leaf, or record why it can't be used (and drop it). */
function leafWhere(
  ctx: CompileCtx,
  field: unknown,
  filter: unknown,
  path: FilterPath,
): CompiledWhere | null {
  const problem = leafProblem(ruleOf(ctx.spec, ctx.operators, field), filter, ctx.full);
  if (problem) {
    ctx.problems.push({ path, field: typeof field === "string" ? field : "", problem });

    return null;
  }

  return fieldWhere({
    field: field as string,
    filter: filter as FieldFilter,
    dates: ctx.dates,
  });
}

type CompileCtx = {
  spec: FieldKindSpec;
  operators: Record<string, readonly string[]> | undefined;
  dates: DateCtx;
  full: boolean;
  problems: FilterProblem[];
};

function contextOf(input: CompileInput): CompileCtx {
  return {
    spec: input.spec,
    operators: input.operators,
    dates: dateCtxOf(input),
    full: fullCheck(input.unknown),
    problems: [],
  };
}

/** The options `compileFilters` / `compileFilterNode` share. */
export type CompileInput = DateResolveOptions & {
  spec: FieldKindSpec;
  /** Per-field operator allow-lists (condition fields); a field not listed accepts its kind's. */
  operators?: Record<string, readonly string[]>;
  unknown?: UnknownMode;
  limits?: FilterLimits;
};

/** @internal The strict compile of a flat list, unshaped (adapters shape it per mode). */
export function runCompileFilters(
  input: CompileInput & { filters: readonly unknown[] },
): StrictRun<CompiledWhere | null> {
  const limit = checkListLimits(input.filters, ["filters"], input.limits);
  if (limit) return { value: null, problems: [], limit };

  const ctx = contextOf(input);
  const nodes: CompiledWhere[] = [];
  input.filters.forEach((item, i) => {
    const path: FilterPath = ["filters", i];
    if (!isRecord(item)) {
      ctx.problems.push({ path, field: "", problem: "wrong_value" });
      return;
    }
    const where = leafWhere(ctx, item.field, item.filter, path);
    if (where) nodes.push(where);
  });

  return { value: allOf(nodes), problems: ctx.problems, limit: null };
}

/**
 * Compile a flat AND-combined list of column filters into a {@link CompiledWhere}
 * (or `null` when nothing is allow-listed). `spec` is the per-field kind
 * allow-list — a field not in `spec`, or whose filter kind doesn't match, is
 * dropped. A `date` preset needs `resolveDate` (it throws without one).
 *
 * `unknown` chooses what happens to a condition that can't be used (see
 * {@link UnknownMode}): `"drop"` (default) as above; `"report"` also returns the
 * {@link FilterProblem}s in `dropped`; `"refuse"` returns an error `Result` listing
 * them. `"report"`/`"refuse"` also check the operator and the arguments
 * (`wrong_operator`, `wrong_value`). `limits` caps the size (see {@link FilterLimits})
 * and makes the call return a `Result`. The return type follows the options
 * ({@link FilterOutcome}).
 *
 * @example
 * ```ts
 * import { compileFilters } from "@xtandard/lib/filters";
 *
 * const { where } = compileFilters({
 *   spec: { status: "enum", amount: "number" }, // field → kind allow-list
 *   filters: [
 *     { field: "status", filter: { kind: "enum", operator: "eq", value: "open" } },
 *     { field: "amount", filter: { kind: "number", operator: "between", from: 10, to: 100 } },
 *     { field: "secret", filter: { kind: "text", operator: "eq", value: "x" } }, // dropped
 *   ],
 * });
 * // where → { type: "and", nodes: [
 * //   { type: "cond", cond: { field: "status", op: "eq", value: "open" } },
 * //   { type: "and", nodes: [
 * //     { type: "cond", cond: { field: "amount", op: "gte", value: 10 } },
 * //     { type: "cond", cond: { field: "amount", op: "lte", value: 100 } },
 * //   ] },
 * // ] }
 * ```
 *
 * @example Refuse what can't be used (the safe mode for user input)
 * ```ts
 * const [ok, problems] = compileFilters({
 *   spec: { state: "text" },
 *   filters: [{ field: "sate", filter: { kind: "text", operator: "eq", value: "public" } }],
 *   unknown: "refuse",
 * });
 * // ok → null
 * // problems → [{ path: ["filters", 0], field: "sate", problem: "unknown_field" }]
 * ```
 *
 * @example A date preset, resolved by an injected resolver
 * ```ts
 * const { where } = compileFilters({
 *   spec: { createdAt: "date" },
 *   filters: [{ field: "createdAt", filter: {
 *     kind: "date", operator: "is", unit: "month", timeZone: "UTC", anchor: "2026-02-01T00:00:00",
 *   } }],
 *   resolveDate: () => ({ start: new Date("2026-02-01T00:00:00Z"), end: new Date("2026-03-01T00:00:00Z") }),
 * });
 * // where → { type: "and", nodes: [
 * //   { type: "cond", cond: { field: "createdAt", op: "gte", value: 2026-02-01T00:00:00.000Z } },
 * //   { type: "cond", cond: { field: "createdAt", op: "lt", value: 2026-03-01T00:00:00.000Z } },
 * // ] }
 * ```
 */
export function compileFilters<
  M extends UnknownMode,
  L extends FilterLimits | undefined = undefined,
>(
  input: CompileInput & { filters: ColumnFilter[]; unknown: M; limits?: L },
): FilterOutcome<{ where: CompiledWhere | null }, M, L>;
export function compileFilters<L extends FilterLimits | undefined>(
  input: CompileInput & { filters: ColumnFilter[]; unknown?: "drop"; limits: L },
): FilterOutcome<{ where: CompiledWhere | null }, "drop", L>;
export function compileFilters(
  input: CompileInput & { filters: ColumnFilter[]; unknown?: "drop"; limits?: undefined },
): { where: CompiledWhere | null };
export function compileFilters(input: CompileInput & { filters: ColumnFilter[] }): unknown {
  return shapeOutcome(input, runCompileFilters(input), (where) => ({ where }));
}

function nodeToWhere(ctx: CompileCtx, node: unknown, path: FilterPath): CompiledWhere | null {
  if (!isRecord(node)) {
    ctx.problems.push({ path, field: "", problem: "wrong_value" });
    return null;
  }

  switch (node.type) {
    case "column":
      return leafWhere(ctx, node.field, node.filter, path);
    case "and":
    case "or": {
      if (!Array.isArray(node.nodes)) {
        ctx.problems.push({ path, field: "", problem: "wrong_value" });
        return null;
      }
      const nodes = node.nodes
        .map((n, i) => nodeToWhere(ctx, n, [...path, "nodes", i]))
        .filter((w): w is CompiledWhere => w !== null);

      return nodes.length > 0 ? { type: node.type, nodes } : null;
    }
    case "not": {
      const inner = nodeToWhere(ctx, node.node, [...path, "node"]);

      return inner ? { type: "not", node: inner } : null;
    }
    default:
      ctx.problems.push({ path, field: "", problem: "wrong_value" });
      return null;
  }
}

/** @internal The strict compile of a tree, unshaped (adapters shape it per mode). The limits
 * are checked iteratively first; the recursive lowering only runs on a tree within them. */
export function runCompileFilterNode(
  input: CompileInput & { node: unknown },
): StrictRun<CompiledWhere | null> {
  const limit = checkTreeLimits(input.node, ["node"], input.limits, modelChildren);
  if (limit) return { value: null, problems: [], limit };

  const ctx = contextOf(input);
  const value = nodeToWhere(ctx, input.node, ["node"]);

  return { value, problems: ctx.problems, limit: null };
}

/**
 * Compile a recursive and/or/not tree into a {@link CompiledWhere} (or `null`).
 * Non-allow-listed leaves are dropped the same way as in
 * {@link compileFilters}; a group left with no children is dropped too, and a
 * `not` around nothing disappears. `unknown` and `limits` work as in
 * {@link compileFilters}; problem paths start at `["node"]`
 * (`["node", "nodes", 1, "node"]`). The tree is measured iteratively before
 * anything recursive runs: past `limits` (or {@link MAX_FILTER_DEPTH}, always
 * applied) the call refuses, or throws a {@link FilterLimitError} when it has no
 * error channel (default mode, no `limits`).
 *
 * @example
 * ```ts
 * import { compileFilterNode } from "@xtandard/lib/filters";
 *
 * const { where } = compileFilterNode({
 *   spec: { status: "enum", amount: "number" },
 *   node: {
 *     type: "or",
 *     nodes: [
 *       { type: "column", field: "status", filter: { kind: "enum", operator: "eq", value: "open" } },
 *       { type: "column", field: "amount", filter: { kind: "number", operator: "notBetween", from: 0, to: 10 } },
 *     ],
 *   },
 * });
 * // where → { type: "or", nodes: [
 * //   { type: "cond", cond: { field: "status", op: "eq", value: "open" } },
 * //   { type: "or", nodes: [
 * //     { type: "cond", cond: { field: "amount", op: "lt", value: 0 } },
 * //     { type: "cond", cond: { field: "amount", op: "gt", value: 10 } },
 * //   ] },
 * // ] }
 * ```
 *
 * @example Limits, checked before compiling
 * ```ts
 * const [ok, problems] = compileFilterNode({
 *   spec: { status: "enum" },
 *   node: { type: "not", node: { type: "not", node: { type: "column", field: "status", filter: { kind: "enum", operator: "isNull" } } } },
 *   limits: { depth: 2 },
 * });
 * // problems → [{ path: ["node", "node", "node"], problem: "too_deep", limit: 2 }]
 * ```
 */
export function compileFilterNode<
  M extends UnknownMode,
  L extends FilterLimits | undefined = undefined,
>(
  input: CompileInput & { node: FilterNode; unknown: M; limits?: L },
): FilterOutcome<{ where: CompiledWhere | null }, M, L>;
export function compileFilterNode<L extends FilterLimits | undefined>(
  input: CompileInput & { node: FilterNode; unknown?: "drop"; limits: L },
): FilterOutcome<{ where: CompiledWhere | null }, "drop", L>;
export function compileFilterNode(
  input: CompileInput & { node: FilterNode; unknown?: "drop"; limits?: undefined },
): { where: CompiledWhere | null };
export function compileFilterNode(input: CompileInput & { node: FilterNode }): unknown {
  return shapeOutcome(input, runCompileFilterNode(input), (where) => ({ where }));
}
