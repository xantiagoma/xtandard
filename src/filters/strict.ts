/**
 * Strictness and size limits for the portable compilers (`compileFilters`,
 * `compileFilterNode`), shared by every adapter, the URL codec and `parseSortParam`.
 *
 * Everything that walks untrusted input here is ITERATIVE (an explicit stack), so a hostile
 * tree (5,000 nested `not`) is measured and refused before any recursive code runs.
 */

import { OPERATORS_BY_KIND } from "./resource-metadata.ts";
import type {
  CompiledWhere,
  FieldKind,
  FilterIssue,
  FilterLimitProblem,
  FilterLimits,
  FilterPath,
  FilterProblem,
  FilterProblemKind,
  UnknownMode,
} from "./types.ts";

/**
 * The deepest filter tree any compiler accepts (a lone condition is depth 1). Past it a
 * compile refuses (`unknown: "refuse"` or `limits` given) or throws a {@link FilterLimitError}
 * (no error channel). Drizzle's own SQL builder overflows the Node stack near 1,000 levels;
 * no real filter UI nests past a handful. `limits.depth` can lower it, never raise it.
 *
 * @example
 * ```ts
 * import { MAX_FILTER_DEPTH } from "@xtandard/lib/filters";
 *
 * MAX_FILTER_DEPTH; // → 100
 * ```
 */
export const MAX_FILTER_DEPTH = 100;

/**
 * Thrown when a filter goes past a limit and the call has no error channel: a default-mode
 * compile (no `unknown: "refuse"`, no `limits`) past {@link MAX_FILTER_DEPTH}, or a renderer
 * (`toDrizzleWhere`, `toMongoFilter`, …) handed a hand-built AST deeper than that. `issue`
 * is the same {@link FilterLimitProblem} a `Result` would carry.
 *
 * @example
 * ```ts
 * import { compileFilterNode, FilterLimitError } from "@xtandard/lib/filters";
 *
 * let node = { type: "column", field: "a", filter: { kind: "boolean", operator: "isNull" } } as const;
 * let deep: any = node;
 * for (let i = 0; i < 200; i++) deep = { type: "not", node: deep };
 * try {
 *   compileFilterNode({ spec: { a: "boolean" }, node: deep });
 * } catch (error) {
 *   error instanceof FilterLimitError; // → true
 *   (error as FilterLimitError).issue; // → { path: [...], problem: "too_deep", limit: 100 }
 * }
 * ```
 */
export class FilterLimitError extends Error {
  readonly issue: FilterLimitProblem;

  constructor(issue: FilterLimitProblem) {
    super(
      `filter ${issue.problem.replaceAll("_", " ")}: limit ${issue.limit} at ${JSON.stringify(issue.path)}`,
    );
    this.name = "FilterLimitError";
    this.issue = issue;
  }
}

// ── shape checks (validation-library-free) ───────────────────────────────────

const DATE_UNIT_SET: ReadonlySet<unknown> = new Set([
  "millisecond",
  "second",
  "minute",
  "hour",
  "day",
  "week",
  "month",
  "quarter",
  "halfYear",
  "year",
]);

export const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isString = (x: unknown): x is string => typeof x === "string";
const isNumber = (x: unknown): x is number => typeof x === "number" && !Number.isNaN(x);
const isArrayOf = (x: unknown, guard: (item: unknown) => boolean): boolean =>
  Array.isArray(x) && x.every(guard);
const isStringOrNumber = (x: unknown): boolean => isString(x) || isNumber(x);

/** The JS type a scalar `value` / list element of each kind must have. */
function scalarGuard(kind: FieldKind): (x: unknown) => boolean {
  switch (kind) {
    case "number":
      return isNumber;
    case "boolean":
      return (x) => typeof x === "boolean";
    case "array":
      return isStringOrNumber;
    default:
      return isString;
  }
}

/** Whether a filter whose operator is valid for `kind` carries the arguments it needs. */
function argumentsOk(kind: FieldKind, filter: Record<string, unknown>): boolean {
  switch (filter.operator) {
    case "isNull":
    case "isNotNull":
      return true;
    case "inArray":
    case "notInArray":
    case "arrayContains":
    case "arrayContained":
    case "arrayOverlaps":
      return isArrayOf(filter.values, scalarGuard(kind));
    case "between":
    case "notBetween":
      if (kind === "date") return datePresetOk(filter);
      return isNumber(filter.from) && isNumber(filter.to);
    case "is":
    case "before":
    case "after":
      return datePresetOk(filter);
    case "within":
      return dateWithinOk(filter);
    default:
      return scalarGuard(kind)(filter.value);
  }
}

function datePresetOk(filter: Record<string, unknown>): boolean {
  return (
    DATE_UNIT_SET.has(filter.unit) &&
    isString(filter.timeZone) &&
    isString(filter.anchor) &&
    (filter.end === undefined || isString(filter.end)) &&
    (filter.weekStartsOn === undefined || isNumber(filter.weekStartsOn))
  );
}

/** `{ last: N, unit }` (N a positive integer) or `{ this: unit }`, never both, in a `timeZone`. */
function dateWithinOk(filter: Record<string, unknown>): boolean {
  const last =
    Number.isInteger(filter.last) &&
    (filter.last as number) >= 1 &&
    DATE_UNIT_SET.has(filter.unit) &&
    filter.this === undefined;
  const current =
    DATE_UNIT_SET.has(filter.this) && filter.last === undefined && filter.unit === undefined;

  return (
    (last || current) &&
    isString(filter.timeZone) &&
    (filter.weekStartsOn === undefined || isNumber(filter.weekStartsOn))
  );
}

/** A field's allow-list entry as the compiler sees it: its kind, and (for a condition
 * field) the operators it accepts. */
export type FieldRule = { kind: FieldKind; operators?: readonly string[] };

/**
 * Check one `{ field, filter }` against the allow-list. Returns the problem, or `null` when
 * the condition can be compiled. `full` = also check the operator and the arguments (the
 * `"report"`/`"refuse"` modes); without it only the field and the kind are checked, which is
 * exactly what 0.10 did in its default mode.
 */
export function leafProblem(
  rule: FieldRule | undefined,
  filter: unknown,
  full: boolean,
): FilterProblemKind | null {
  if (!rule) return "unknown_field";
  if (!isRecord(filter) || filter.kind !== rule.kind) return "wrong_kind";
  // A condition field's own operator list always applies (there is no 0.10 behaviour to keep).
  if (rule.operators && !rule.operators.includes(filter.operator as string)) {
    return "wrong_operator";
  }
  if (!full) return null;
  if (!OPERATORS_BY_KIND[rule.kind].includes(filter.operator as string)) return "wrong_operator";
  if (!argumentsOk(rule.kind, filter)) return "wrong_value";

  return null;
}

/** The allow-list entry for `field`, own keys only (`"toString"` is not a field). */
export function ruleOf(
  spec: Record<string, FieldKind>,
  operators: Record<string, readonly string[]> | undefined,
  field: unknown,
): FieldRule | undefined {
  if (!isString(field) || !Object.hasOwn(spec, field)) return undefined;

  const kind = spec[field]!;
  const ops = operators && Object.hasOwn(operators, field) ? operators[field] : undefined;

  return ops ? { kind, operators: ops } : { kind };
}

// ── limits (iterative) ───────────────────────────────────────────────────────

/** Effective limits: `depth` is capped by {@link MAX_FILTER_DEPTH}. */
function effectiveLimits(limits: FilterLimits | undefined): Required<FilterLimits> {
  return {
    depth: Math.min(limits?.depth ?? MAX_FILTER_DEPTH, MAX_FILTER_DEPTH),
    conditions: limits?.conditions ?? Number.POSITIVE_INFINITY,
    values: limits?.values ?? Number.POSITIVE_INFINITY,
  };
}

/** How a tree shape is read: the model tree (`{ type: "and", nodes }`) or the compact URL
 * tree (`{ and: [...] }`). Returns the children with their path step, or `null` for a leaf. */
type ChildrenOf = (node: Record<string, unknown>) => [unknown, FilterPath][] | null;

export const modelChildren: ChildrenOf = (node) => {
  if (node.type === "and" || node.type === "or") {
    return Array.isArray(node.nodes) ? node.nodes.map((n, i) => [n, ["nodes", i]]) : [];
  }
  if (node.type === "not") return [[node.node, ["node"]]];

  return null;
};

export const compactChildren: ChildrenOf = (node) => {
  if (Array.isArray(node.and)) return node.and.map((n, i) => [n, ["and", i]]);
  if (Array.isArray(node.or)) return node.or.map((n, i) => [n, ["or", i]]);
  if ("not" in node) return [[node.not, ["not"]]];

  return null;
};

/** The list a leaf carries, for the `values` count (model `values`, compact `vs`). */
const leafValues = (node: Record<string, unknown>): number => {
  const filter = isRecord(node.filter) ? node.filter : node;
  const list = Array.isArray(filter.values) ? filter.values : filter.vs;

  return Array.isArray(list) ? list.length : 0;
};

/**
 * Measure a tree against the limits without recursion. Returns the first limit crossed, or
 * `null`. Malformed nodes are skipped here (the compiler reports them).
 */
export function checkTreeLimits(
  root: unknown,
  rootPath: FilterPath,
  limits: FilterLimits | undefined,
  children: ChildrenOf,
): FilterLimitProblem | null {
  const max = effectiveLimits(limits);
  let conditions = 0;
  let values = 0;
  const stack: [unknown, number, FilterPath][] = [[root, 1, rootPath]];

  while (stack.length > 0) {
    const [node, depth, path] = stack.pop()!;
    if (!isRecord(node)) continue;
    if (depth > max.depth) return { path, problem: "too_deep", limit: max.depth };

    const kids = children(node);
    if (kids) {
      for (let i = kids.length - 1; i >= 0; i -= 1) {
        const [child, step] = kids[i]!;
        stack.push([child, depth + 1, [...path, ...step]]);
      }
      continue;
    }

    conditions += 1;
    if (conditions > max.conditions) {
      return { path, problem: "too_many_conditions", limit: max.conditions };
    }
    values += leafValues(node);
    if (values > max.values) return { path, problem: "too_many_values", limit: max.values };
  }

  return null;
}

/**
 * Whether `input` (an untrusted `FilterNode`-shaped value) nests at most
 * {@link MAX_FILTER_DEPTH} levels, checked iteratively, without validating anything else.
 * The ready-made valibot/zod/effect/typebox `FilterNodeSchema`s run it before their
 * (recursive) validation, so a 5,000-level body fails validation instead of overflowing the
 * stack. arktype clones its input recursively before any check can run: call this first.
 *
 * @example
 * ```ts
 * import { isWithinFilterDepth } from "@xtandard/lib/filters";
 * import { FilterNodeSchema } from "@xtandard/lib/filters/arktype";
 *
 * const body: unknown = JSON.parse(raw);
 * if (!isWithinFilterDepth(body)) throw new Error("filter too deep");
 * const node = FilterNodeSchema(body);
 * ```
 */
export function isWithinFilterDepth(input: unknown): boolean {
  return checkTreeLimits(input, [], undefined, modelChildren) === null;
}

/** The message the ready-made schemas fail with past {@link MAX_FILTER_DEPTH}. */
export const FILTER_DEPTH_MESSAGE = `a filter nested at most ${MAX_FILTER_DEPTH} levels`;

/** The same check for a flat list of `{ field, filter }` (depth is always fine). */
export function checkListLimits(
  list: readonly unknown[],
  rootPath: FilterPath,
  limits: FilterLimits | undefined,
): FilterLimitProblem | null {
  const max = effectiveLimits(limits);
  let values = 0;
  for (let i = 0; i < list.length; i += 1) {
    const path = [...rootPath, i];
    if (i + 1 > max.conditions) {
      return { path, problem: "too_many_conditions", limit: max.conditions };
    }
    const item = list[i];
    values += isRecord(item) ? leafValues(item) : 0;
    if (values > max.values) return { path, problem: "too_many_values", limit: max.values };
  }

  return null;
}

/**
 * Throw a {@link FilterLimitError} when a compiled AST is deeper than any compile can produce
 * (`MAX_FILTER_DEPTH` plus the levels lowering adds). The renderers call it first, so a
 * hand-built AST cannot blow the stack either.
 */
export function assertCompiledDepth(where: CompiledWhere | null, renderer: string): void {
  if (!where) return;

  const limit = MAX_FILTER_DEPTH + 2; // `notBetween` lowers to an `or`, a date to an `and`
  const stack: [CompiledWhere, number, FilterPath][] = [[where, 1, ["where"]]];
  while (stack.length > 0) {
    const [node, depth, path] = stack.pop()!;
    if (depth > limit) {
      const error = new FilterLimitError({ path, problem: "too_deep", limit });
      error.message = `${renderer}: ${error.message}`;
      throw error;
    }
    if (node.type === "and" || node.type === "or") {
      node.nodes.forEach((n, i) => stack.push([n, depth + 1, [...path, "nodes", i]]));
    } else if (node.type === "not") {
      stack.push([node.node, depth + 1, [...path, "node"]]);
    }
  }
}

// ── shaping the result for the mode ──────────────────────────────────────────

/** What a strict compile found, before it is shaped for the caller's mode. */
export type StrictRun<W> = {
  value: W;
  problems: FilterProblem[];
  limit: FilterLimitProblem | null;
};

/** Whether the call has an error channel (returns a `Result`). */
export const returnsResult = (input: { unknown?: UnknownMode; limits?: unknown }): boolean =>
  input.unknown === "refuse" || input.limits !== undefined;

/**
 * Shape a run for the caller: the plain value, `+ dropped`, or a `Result`. `build` turns the
 * compiled value into the adapter's output (`{ where }`, `{ filter }`, …) and only runs when
 * there is something to return. Typed by the caller (see `FilterOutcome`).
 */
export function shapeOutcome<W, T extends object>(
  input: { unknown?: UnknownMode; limits?: unknown },
  run: StrictRun<W>,
  build: (value: W) => T,
): unknown {
  const result = returnsResult(input);

  if (run.limit) {
    if (result) return [null, [run.limit] satisfies FilterIssue[]];
    throw new FilterLimitError(run.limit);
  }
  if (input.unknown === "refuse" && run.problems.length > 0) return [null, run.problems];

  const built = build(run.value);
  const value = input.unknown === "report" ? { ...built, dropped: run.problems } : built;

  return result ? [value, null] : value;
}

/** Whether the mode checks operators and arguments too (not just field + kind). */
export const fullCheck = (mode: UnknownMode | undefined): boolean =>
  mode === "report" || mode === "refuse";
