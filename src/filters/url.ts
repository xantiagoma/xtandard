/**
 * Compact URL codec — shrink a filter request for the address bar **without
 * touching the readable model**. The model stays self-documenting
 * (`{ kind, operator, value }`); `encode` drops what's redundant and abbreviates,
 * `decode` reconstructs the model using the `field → kind` allow-list the client
 * already has (e.g. a resource's `_metadata`). The compact form is plain JSON,
 * ready for Rison/JSON in a query param.
 *
 * **Spec-aware:** `kind` is NOT stored in the URL — it is recovered from `kinds`
 * on decode (the field name already implies its kind). Decode is defensive
 * (unknown field / bad code / wrong-typed arg → that leaf is dropped, mirroring
 * how `compileFilters` drops non-allow-listed fields); the caller still validates
 * the reconstructed model (valibot/zod/…) as the real guard.
 *
 * Transformations:
 * - the `filter` wrapper is flattened into the column node (`{ f, o, … }`);
 * - connectives become a single key — `{ and: [...] }` / `{ or: [...] }` /
 *   `{ not: … }` — instead of `{ type, nodes }`;
 * - keys abbreviate (`field`→`f`, `operator`→`o`, `value`→`v`, `values`→`vs`,
 *   `from`→`fr`/`to`→`to`; date `unit`→`u`/`timeZone`→`tz`/`anchor`→`a`/`end`→`e`/
 *   `weekStartsOn`→`ws`; a `within` period's `last`→`l`, `this`→`th` (a unit code));
 * - operators and date units map to short codes ({@link OPERATOR_CODE},
 *   {@link UNIT_CODE}).
 *
 * @example
 * ```ts
 * import { compactFilterNode, expandFilterNode } from "@xtandard/lib/filters";
 *
 * const kinds = { title: "text", status: "enum", priority: "number" } as const;
 * const { compact } = compactFilterNode({ node });
 * // → { or: [ { f: "title", o: "ct", v: "inves" }, … ] }
 * //   Rison: (or:!((f:title,o:ct,v:inves),(f:status,o:iA,vs:!(todo,in_progress)),(and:!((f:priority,o:eq,v:1)))))
 * const { node } = expandFilterNode({ compact, kinds }); // kind restored from `kinds`
 * ```
 */

import type {
  ArrayFilter,
  BooleanFilter,
  DateFilter,
  DatePreset,
  DateUnit,
  DateWithin,
  EnumFilter,
  FieldFilter,
  FieldKind,
  FieldKindSpec,
  FilterNode,
  FiltersRequest,
  NumberFilter,
  TextFilter,
} from "./types.ts";
import { OPERATORS_BY_KIND } from "./resource-metadata.ts";
import {
  checkListLimits,
  isRecord,
  checkTreeLimits,
  compactChildren,
  shapeOutcome,
  type StrictRun,
} from "./strict.ts";
import type {
  ColumnFilter,
  FilterLimits,
  FilterOutcome,
  FilterPath,
  FilterProblem,
  StrictnessOptions,
  UnknownMode,
} from "./types.ts";
import type {
  ArrayOperator,
  BooleanOperator,
  DateOperator,
  EnumOperator,
  NumberOperator,
  TextOperator,
  UnaryOperator,
} from "./operators.ts";

/** Any filter operator, across every field kind (text, number, enum, boolean, date, array). */
export type AnyOperator =
  | TextOperator
  | NumberOperator
  | EnumOperator
  | BooleanOperator
  | DateOperator
  | ArrayOperator;

/**
 * Model operator → short URL code (the inverse is {@link operatorFromCode}).
 * The compact codec writes these into each leaf's `o` key.
 *
 * @example
 * ```ts
 * import { OPERATOR_CODE } from "@xtandard/lib/filters";
 *
 * OPERATOR_CODE.contains; // → "ct"
 * OPERATOR_CODE.inArray; // → "iA"
 * OPERATOR_CODE.gte; // → "ge"
 * ```
 */
export const OPERATOR_CODE: Record<AnyOperator, string> = {
  eq: "eq",
  ne: "ne",
  lt: "lt",
  gt: "gt",
  lte: "le",
  gte: "ge",
  contains: "ct",
  startsWith: "sw",
  endsWith: "ew",
  like: "lk",
  ilike: "il",
  notIlike: "nil",
  between: "bt",
  notBetween: "nbt",
  inArray: "iA",
  notInArray: "niA",
  arrayContains: "aC",
  arrayContained: "aD",
  arrayOverlaps: "aO",
  isNull: "nu",
  isNotNull: "nn",
  is: "is",
  before: "bf",
  after: "af",
  within: "wi",
};

/**
 * Short URL code → model operator (inverse of {@link OPERATOR_CODE}), or
 * `null` for an unknown code.
 *
 * @example
 * ```ts
 * import { operatorFromCode } from "@xtandard/lib/filters";
 *
 * operatorFromCode("ct"); // → "contains"
 * operatorFromCode("ge"); // → "gte"
 * operatorFromCode("zz"); // → null
 * ```
 */
export function operatorFromCode(code: string): AnyOperator | null {
  switch (code) {
    case "eq":
      return "eq";
    case "ne":
      return "ne";
    case "wi":
      return "within";
    case "lt":
      return "lt";
    case "gt":
      return "gt";
    case "le":
      return "lte";
    case "ge":
      return "gte";
    case "ct":
      return "contains";
    case "sw":
      return "startsWith";
    case "ew":
      return "endsWith";
    case "lk":
      return "like";
    case "il":
      return "ilike";
    case "nil":
      return "notIlike";
    case "bt":
      return "between";
    case "nbt":
      return "notBetween";
    case "iA":
      return "inArray";
    case "niA":
      return "notInArray";
    case "aC":
      return "arrayContains";
    case "aD":
      return "arrayContained";
    case "aO":
      return "arrayOverlaps";
    case "nu":
      return "isNull";
    case "nn":
      return "isNotNull";
    case "is":
      return "is";
    case "bf":
      return "before";
    case "af":
      return "after";
    default:
      return null;
  }
}

/**
 * Date unit → short URL code (the inverse is {@link unitFromCode}). The compact
 * codec writes these into a date-preset leaf's `u` key.
 *
 * @example
 * ```ts
 * import { UNIT_CODE } from "@xtandard/lib/filters";
 *
 * UNIT_CODE.month; // → "mo"
 * UNIT_CODE.halfYear; // → "hy"
 * ```
 */
export const UNIT_CODE: Record<DateUnit, string> = {
  millisecond: "ms",
  second: "s",
  minute: "min",
  hour: "h",
  day: "d",
  week: "w",
  month: "mo",
  quarter: "q",
  halfYear: "hy",
  year: "y",
};

/**
 * Short URL code → date unit (inverse of {@link UNIT_CODE}), or `null` for an
 * unknown code.
 *
 * @example
 * ```ts
 * import { unitFromCode } from "@xtandard/lib/filters";
 *
 * unitFromCode("mo"); // → "month"
 * unitFromCode("hy"); // → "halfYear"
 * unitFromCode("x"); // → null
 * ```
 */
export function unitFromCode(code: string): DateUnit | null {
  switch (code) {
    case "ms":
      return "millisecond";
    case "s":
      return "second";
    case "min":
      return "minute";
    case "h":
      return "hour";
    case "d":
      return "day";
    case "w":
      return "week";
    case "mo":
      return "month";
    case "q":
      return "quarter";
    case "hy":
      return "halfYear";
    case "y":
      return "year";
    default:
      return null;
  }
}

// ── compact wire shapes (plain JSON — what goes through Rison/JSON) ──────────

/** A flattened, kind-less column filter: `{ f, o, …args }`. */
export type CompactLeaf = {
  f: string;
  o: string;
  v?: string | number | boolean;
  vs?: (string | number)[];
  fr?: number;
  to?: number;
  u?: string;
  tz?: string;
  a?: string;
  e?: string;
  ws?: number;
  /** A `within` period's `last` (a count). */
  l?: number;
  /** A `within` period's `this` (a unit code). */
  th?: string;
};

/** A compact and/or/not tree — connectives are a single key. */
export type CompactNode =
  | CompactLeaf
  | { and: CompactNode[] }
  | { or: CompactNode[] }
  | { not: CompactNode };

// ── encode (model → compact) — total; `kind` is simply dropped ──────────────

function compactLeaf(field: string, filter: FieldFilter): CompactLeaf {
  const o = OPERATOR_CODE[filter.operator];

  if (filter.kind === "date" && filter.operator === "within") {
    const ws = filter.weekStartsOn !== undefined ? { ws: filter.weekStartsOn } : {};

    return "last" in filter
      ? { f: field, o, l: filter.last, u: UNIT_CODE[filter.unit], tz: filter.timeZone, ...ws }
      : { f: field, o, th: UNIT_CODE[filter.this], tz: filter.timeZone, ...ws };
  }
  if ("anchor" in filter) {
    return {
      f: field,
      o,
      u: UNIT_CODE[filter.unit],
      tz: filter.timeZone,
      a: filter.anchor,
      ...(filter.end !== undefined ? { e: filter.end } : {}),
      ...(filter.weekStartsOn !== undefined ? { ws: filter.weekStartsOn } : {}),
    };
  }
  if ("from" in filter) return { f: field, o, fr: filter.from, to: filter.to };
  if ("values" in filter) return { f: field, o, vs: filter.values };
  if ("value" in filter) return { f: field, o, v: filter.value };

  return { f: field, o };
}

function compactNode(node: FilterNode): CompactNode {
  switch (node.type) {
    case "column":
      return compactLeaf(node.field, node.filter);
    case "and":
      return { and: node.nodes.map(compactNode) };
    case "or":
      return { or: node.nodes.map(compactNode) };
    case "not":
      return { not: compactNode(node.node) };
  }
}

// ── decode (compact → model) — defensive; narrows by shape, no casts ─────────

const isString = (x: unknown): x is string => typeof x === "string";
const isNumber = (x: unknown): x is number => typeof x === "number";
const isStringOrNumber = (x: unknown): x is string | number =>
  typeof x === "string" || typeof x === "number";
/** An array whose every element passes `guard` (a single bad element fails it,
 * so the caller drops the whole leaf instead of decoding a partial list). */
const isArrayOf = <T>(x: unknown, guard: (item: unknown) => item is T): x is T[] =>
  Array.isArray(x) && x.every(guard);

function asUnary(o: string): UnaryOperator | null {
  switch (o) {
    case "isNull":
    case "isNotNull":
      return o;
    default:
      return null;
  }
}

function asSet(o: string): "inArray" | "notInArray" | null {
  switch (o) {
    case "inArray":
    case "notInArray":
      return o;
    default:
      return null;
  }
}

function asArrayCol(o: string): "arrayContains" | "arrayContained" | "arrayOverlaps" | null {
  switch (o) {
    case "arrayContains":
    case "arrayContained":
    case "arrayOverlaps":
      return o;
    default:
      return null;
  }
}

function asTextScalar(
  o: string,
): "eq" | "ne" | "contains" | "startsWith" | "endsWith" | "like" | "ilike" | "notIlike" | null {
  switch (o) {
    case "eq":
    case "ne":
    case "contains":
    case "startsWith":
    case "endsWith":
    case "like":
    case "ilike":
    case "notIlike":
      return o;
    default:
      return null;
  }
}

function asNumberScalar(o: string): "eq" | "ne" | "lt" | "gt" | "lte" | "gte" | null {
  switch (o) {
    case "eq":
    case "ne":
    case "lt":
    case "gt":
    case "lte":
    case "gte":
      return o;
    default:
      return null;
  }
}

function asEquality(o: string): "eq" | "ne" | null {
  switch (o) {
    case "eq":
    case "ne":
      return o;
    default:
      return null;
  }
}

function asDatePreset(o: string): "is" | "before" | "after" | "between" | null {
  switch (o) {
    case "is":
    case "before":
    case "after":
    case "between":
      return o;
    default:
      return null;
  }
}

function textFilter(o: string, x: Record<string, unknown>): TextFilter | null {
  const unary = asUnary(o);
  if (unary) return { kind: "text", operator: unary };

  const set = asSet(o);
  if (set && isArrayOf(x.vs, isString)) return { kind: "text", operator: set, values: x.vs };

  const scalar = asTextScalar(o);
  if (scalar && isString(x.v)) return { kind: "text", operator: scalar, value: x.v };

  return null;
}

function numberFilter(o: string, x: Record<string, unknown>): NumberFilter | null {
  const unary = asUnary(o);
  if (unary) return { kind: "number", operator: unary };

  if ((o === "between" || o === "notBetween") && isNumber(x.fr) && isNumber(x.to)) {
    return { kind: "number", operator: o, from: x.fr, to: x.to };
  }

  const set = asSet(o);
  if (set && isArrayOf(x.vs, isNumber)) return { kind: "number", operator: set, values: x.vs };

  const scalar = asNumberScalar(o);
  if (scalar && isNumber(x.v)) return { kind: "number", operator: scalar, value: x.v };

  return null;
}

function enumFilter(o: string, x: Record<string, unknown>): EnumFilter | null {
  const unary = asUnary(o);
  if (unary) return { kind: "enum", operator: unary };

  const set = asSet(o);
  if (set && isArrayOf(x.vs, isString)) return { kind: "enum", operator: set, values: x.vs };

  const eq = asEquality(o);
  if (eq && isString(x.v)) return { kind: "enum", operator: eq, value: x.v };

  return null;
}

function booleanFilter(o: string, x: Record<string, unknown>): BooleanFilter | null {
  const unary = asUnary(o);
  if (unary) return { kind: "boolean", operator: unary };

  const eq = asEquality(o);
  if (eq && typeof x.v === "boolean") return { kind: "boolean", operator: eq, value: x.v };

  return null;
}

function arrayFilter(o: string, x: Record<string, unknown>): ArrayFilter | null {
  const unary = asUnary(o);
  if (unary) return { kind: "array", operator: unary };

  const arr = asArrayCol(o);
  if (arr && isArrayOf(x.vs, isStringOrNumber)) {
    return { kind: "array", operator: arr, values: x.vs };
  }

  return null;
}

function dateFilter(o: string, x: Record<string, unknown>): DateFilter | null {
  const unary = asUnary(o);
  if (unary) return { kind: "date", operator: unary };

  if (o === "within") return dateWithin(x);

  const preset = asDatePreset(o);
  if (!preset) return null;

  const unit = isString(x.u) ? unitFromCode(x.u) : null;
  if (!unit || !isString(x.tz) || !isString(x.a)) return null;
  // optional args: absent is fine, present-but-wrong-typed drops the leaf
  if (x.e !== undefined && !isString(x.e)) return null;
  if (x.ws !== undefined && !isNumber(x.ws)) return null;

  const base: DatePreset = { kind: "date", operator: preset, unit, timeZone: x.tz, anchor: x.a };
  if (x.e !== undefined) base.end = x.e;
  if (x.ws !== undefined) base.weekStartsOn = x.ws;

  return base;
}

function dateWithin(x: Record<string, unknown>): DateWithin | null {
  if (!isString(x.tz)) return null;
  if (x.ws !== undefined && !isNumber(x.ws)) return null;
  const ws = x.ws !== undefined ? { weekStartsOn: x.ws } : {};

  if (x.l !== undefined) {
    const unit = isString(x.u) ? unitFromCode(x.u) : null;
    if (!Number.isInteger(x.l) || (x.l as number) < 1 || !unit || x.th !== undefined) return null;

    return { kind: "date", operator: "within", last: x.l as number, unit, timeZone: x.tz, ...ws };
  }
  const current = isString(x.th) ? unitFromCode(x.th) : null;
  if (!current || x.u !== undefined) return null;

  return { kind: "date", operator: "within", this: current, timeZone: x.tz, ...ws };
}

function expandLeaf(x: Record<string, unknown>, kind: FieldKind, o: string): FieldFilter | null {
  switch (kind) {
    case "text":
      return textFilter(o, x);
    case "number":
      return numberFilter(o, x);
    case "enum":
      return enumFilter(o, x);
    case "boolean":
      return booleanFilter(o, x);
    case "date":
      return dateFilter(o, x);
    case "array":
      return arrayFilter(o, x);
  }
}

type DecodeCtx = {
  kinds: FieldKindSpec;
  keepEmptyGroups: boolean;
  problems: FilterProblem[];
};

/** Decode one compact leaf, or record why it can't be (and drop it). */
function expandCompactLeaf(
  ctx: DecodeCtx,
  x: Record<string, unknown>,
  path: FilterPath,
): ColumnFilter | null {
  const problem = (field: string, kind: FilterProblem["problem"]): null => {
    ctx.problems.push({ path, field, problem: kind });
    return null;
  };
  if (!isString(x.f) || !isString(x.o)) return problem(isString(x.f) ? x.f : "", "wrong_value");
  if (!Object.hasOwn(ctx.kinds, x.f)) return problem(x.f, "unknown_field");

  const kind = ctx.kinds[x.f]!;
  const operator = operatorFromCode(x.o);
  if (!operator || !OPERATORS_BY_KIND[kind].includes(operator)) {
    return problem(x.f, "wrong_operator");
  }

  const filter = expandLeaf(x, kind, operator);

  return filter ? { field: x.f, filter } : problem(x.f, "wrong_value");
}

function expandNode(ctx: DecodeCtx, x: unknown, path: FilterPath): FilterNode | null {
  if (!isRecord(x)) {
    ctx.problems.push({ path, field: "", problem: "wrong_value" });
    return null;
  }

  for (const type of ["and", "or"] as const) {
    const list = x[type];
    if (!Array.isArray(list)) continue;

    const nodes = list
      .map((c, i) => expandNode(ctx, c, [...path, type, i]))
      .filter((n): n is FilterNode => n !== null);

    return ctx.keepEmptyGroups || nodes.length > 0 ? { type, nodes } : null;
  }
  if ("not" in x) {
    const inner = expandNode(ctx, x.not, [...path, "not"]);

    return inner ? { type: "not", node: inner } : null;
  }

  const leaf = expandCompactLeaf(ctx, x, path);

  return leaf ? { type: "column", ...leaf } : null;
}

/** @internal The strict decode of a compact tree, unshaped. Limits are measured iteratively
 * first; the recursive decode only runs on a tree within them. */
function runExpandNode(input: {
  compact: unknown;
  kinds: FieldKindSpec;
  keepEmptyGroups?: boolean;
  limits?: FilterLimits;
}): StrictRun<FilterNode | null> {
  const limit = checkTreeLimits(input.compact, ["compact"], input.limits, compactChildren);
  if (limit) return { value: null, problems: [], limit };

  const ctx: DecodeCtx = {
    kinds: input.kinds,
    keepEmptyGroups: input.keepEmptyGroups ?? false,
    problems: [],
  };
  const value = expandNode(ctx, input.compact, ["compact"]);

  return { value, problems: ctx.problems, limit: null };
}

function runExpandFilters(input: {
  compact: unknown;
  kinds: FieldKindSpec;
  limits?: FilterLimits;
}): StrictRun<FiltersRequest> {
  if (!Array.isArray(input.compact)) return { value: [], problems: [], limit: null };

  const limit = checkListLimits(input.compact, ["compact"], input.limits);
  if (limit) return { value: [], problems: [], limit };

  const ctx: DecodeCtx = { kinds: input.kinds, keepEmptyGroups: false, problems: [] };
  const filters: FiltersRequest = [];
  input.compact.forEach((item, i) => {
    const path: FilterPath = ["compact", i];
    if (!isRecord(item)) {
      ctx.problems.push({ path, field: "", problem: "wrong_value" });
      return;
    }
    const leaf = expandCompactLeaf(ctx, item, path);
    if (leaf) filters.push(leaf);
  });

  return { value: filters, problems: ctx.problems, limit: null };
}

// ── public surface ──────────────────────────────────────────────────────────

/**
 * Encode a recursive and/or/not tree to its compact (Rison-ready) form: `kind`
 * is dropped, keys and operators are abbreviated, and connectives become a
 * single key. Total — every valid `FilterNode` encodes.
 *
 * @example
 * ```ts
 * import { compactFilterNode } from "@xtandard/lib/filters";
 *
 * const { compact } = compactFilterNode({
 *   node: {
 *     type: "or",
 *     nodes: [
 *       { type: "column", field: "title", filter: { kind: "text", operator: "contains", value: "inves" } },
 *       { type: "column", field: "status", filter: { kind: "enum", operator: "inArray", values: ["todo", "doing"] } },
 *     ],
 *   },
 * });
 * // compact → { or: [{ f: "title", o: "ct", v: "inves" }, { f: "status", o: "iA", vs: ["todo", "doing"] }] }
 * ```
 */
export function compactFilterNode(input: { node: FilterNode }): { compact: CompactNode } {
  return { compact: compactNode(input.node) };
}

/** Decode a compact tree back to a `FilterNode`, restoring `kind` from `kinds`
 * (a field → kind allow-list, e.g. from `_metadata`). Returns `null` if nothing
 * allow-listed survives.
 *
 * `keepEmptyGroups` (default `false`) controls whether an `and`/`or` container
 * that decodes to zero children survives. The default prunes empty groups
 * (defensive — a stale/hand-edited URL collapses to a valid subset). Set it
 * `true` when the URL is the source of truth for a tree **being edited** in an
 * interactive filter-builder, so a just-added still-empty group (the "Add group"
 * → empty box pattern) survives the encode→URL→decode round-trip instead of
 * vanishing before you can fill it. Invalid LEAVES (non-allow-listed field,
 * unknown operator, bad value) are still dropped in both modes, and `not` is
 * resolved the same way — only the empty-container collapse changes. A
 * `vs` list with even one wrong-typed element counts as a bad value, so
 * `{ o: "iA", vs: ["1", 2] }` on a `number` field drops the whole leaf.
 *
 * `unknown` / `limits` work as in `compileFilters`: `"report"` adds `dropped`
 * (paths start at `["compact"]`, e.g. `["compact", "or", 0]`), `"refuse"` returns
 * an error `Result`, and the tree is measured iteratively before decoding (past
 * `MAX_FILTER_DEPTH` a plain call throws a `FilterLimitError`). A leaf on a field
 * not in `kinds` is `unknown_field`, an unknown or kind-invalid operator code
 * `wrong_operator`, a bad argument `wrong_value`.
 *
 * @example
 * ```ts
 * import { expandFilterNode } from "@xtandard/lib/filters";
 *
 * const kinds = { title: "text", status: "enum", priority: "number" } as const;
 *
 * expandFilterNode({
 *   compact: { or: [{ f: "secret", o: "eq", v: "x" }, { f: "priority", o: "ge", v: 2 }] },
 *   kinds,
 * });
 * // → { node: { type: "or", nodes: [
 * //     { type: "column", field: "priority", filter: { kind: "number", operator: "gte", value: 2 } },
 * //   ] } }   ("secret" isn't in `kinds`, so it is dropped)
 *
 * expandFilterNode({ compact: { and: [] }, kinds }); // → { node: null }
 * expandFilterNode({ compact: { f: "secret", o: "eq", v: "x" }, kinds, unknown: "refuse" });
 * // → [null, [{ path: ["compact"], field: "secret", problem: "unknown_field" }]]
 * expandFilterNode({ compact: { and: [] }, kinds, keepEmptyGroups: true });
 * // → { node: { type: "and", nodes: [] } }
 * ```
 */
export function expandFilterNode<
  M extends UnknownMode,
  L extends FilterLimits | undefined = undefined,
>(
  input: { compact: unknown; kinds: FieldKindSpec; keepEmptyGroups?: boolean } & {
    unknown: M;
    limits?: L;
  },
): FilterOutcome<{ node: FilterNode | null }, M, L>;
export function expandFilterNode<L extends FilterLimits | undefined>(
  input: { compact: unknown; kinds: FieldKindSpec; keepEmptyGroups?: boolean } & {
    unknown?: "drop";
    limits: L;
  },
): FilterOutcome<{ node: FilterNode | null }, "drop", L>;
export function expandFilterNode(
  input: { compact: unknown; kinds: FieldKindSpec; keepEmptyGroups?: boolean } & {
    unknown?: "drop";
    limits?: undefined;
  },
): { node: FilterNode | null };
export function expandFilterNode(
  input: { compact: unknown; kinds: FieldKindSpec; keepEmptyGroups?: boolean } & StrictnessOptions,
): unknown {
  return shapeOutcome(input, runExpandNode(input), (node) => ({ node }));
}

/**
 * Encode a flat AND list of column filters to compact leaves (`kind` dropped,
 * keys and operators abbreviated).
 *
 * @example
 * ```ts
 * import { compactFilters } from "@xtandard/lib/filters";
 *
 * compactFilters({
 *   filters: [
 *     { field: "priority", filter: { kind: "number", operator: "between", from: 1, to: 3 } },
 *     { field: "status", filter: { kind: "enum", operator: "isNull" } },
 *   ],
 * });
 * // → { compact: [{ f: "priority", o: "bt", fr: 1, to: 3 }, { f: "status", o: "nu" }] }
 * ```
 */
export function compactFilters(input: { filters: FiltersRequest }): { compact: CompactLeaf[] } {
  return { compact: input.filters.map((c) => compactLeaf(c.field, c.filter)) };
}

/**
 * Decode compact leaves back to a flat `FiltersRequest` (non-allow-listed /
 * malformed leaves are dropped), restoring `kind` from `kinds`. A non-array
 * `compact` decodes to `[]`. Accepts `unknown` / `limits` like
 * {@link expandFilterNode} (paths `["compact", i]`).
 *
 * @example
 * ```ts
 * import { expandFilters } from "@xtandard/lib/filters";
 *
 * expandFilters({
 *   compact: [
 *     { f: "priority", o: "bt", fr: 1, to: 3 },
 *     { f: "nope", o: "eq", v: 1 }, // not in `kinds` → dropped
 *     { f: "priority", o: "eq", v: "1" }, // string for a number field → dropped
 *   ],
 *   kinds: { priority: "number" },
 * });
 * // → { filters: [{ field: "priority", filter: { kind: "number", operator: "between", from: 1, to: 3 } }] }
 * ```
 */
export function expandFilters<
  M extends UnknownMode,
  L extends FilterLimits | undefined = undefined,
>(
  input: { compact: unknown; kinds: FieldKindSpec } & { unknown: M; limits?: L },
): FilterOutcome<{ filters: FiltersRequest }, M, L>;
export function expandFilters<L extends FilterLimits | undefined>(
  input: { compact: unknown; kinds: FieldKindSpec } & { unknown?: "drop"; limits: L },
): FilterOutcome<{ filters: FiltersRequest }, "drop", L>;
export function expandFilters(
  input: { compact: unknown; kinds: FieldKindSpec } & { unknown?: "drop"; limits?: undefined },
): { filters: FiltersRequest };
export function expandFilters(
  input: { compact: unknown; kinds: FieldKindSpec } & StrictnessOptions,
): unknown {
  return shapeOutcome(input, runExpandFilters(input), (filters) => ({ filters }));
}

/** Bind a `field → kind` allow-list once and get encode/decode pairs — sugar for
 * composing with a URL-state codec (e.g. `parseAsCodec(risonCodec(...))`).
 *
 * `keepEmptyGroups` (default `false`) is forwarded to `decodeNode` — set it
 * `true` for an interactive filter-builder whose tree lives in the URL, so a
 * freshly-added empty `and`/`or` group survives the round-trip (see
 * {@link expandFilterNode}). It does not affect `decodeFilters` (a flat list has
 * no groups).
 *
 * @example
 * ```ts
 * import { createFilterUrlCodec } from "@xtandard/lib/filters";
 *
 * const codec = createFilterUrlCodec({ kinds: { title: "text", status: "enum" } });
 *
 * const compact = codec.encodeFilters([
 *   { field: "title", filter: { kind: "text", operator: "startsWith", value: "Q3" } },
 * ]); // → [{ f: "title", o: "sw", v: "Q3" }]
 * codec.decodeFilters(compact);
 * // → [{ field: "title", filter: { kind: "text", operator: "startsWith", value: "Q3" } }]
 *
 * codec.decodeNode({ not: { f: "status", o: "eq", v: "done" } });
 * // → { type: "not", node: { type: "column", field: "status", filter: { kind: "enum", operator: "eq", value: "done" } } }
 * ```
 */
export function createFilterUrlCodec(input: { kinds: FieldKindSpec; keepEmptyGroups?: boolean }): {
  encodeNode: (node: FilterNode) => CompactNode;
  decodeNode: (compact: unknown) => FilterNode | null;
  encodeFilters: (filters: FiltersRequest) => CompactLeaf[];
  decodeFilters: (compact: unknown) => FiltersRequest;
} {
  const keepEmptyGroups = input.keepEmptyGroups ?? false;

  return {
    encodeNode: (node) => compactNode(node),
    decodeNode: (compact) =>
      expandFilterNode({ compact, kinds: input.kinds, keepEmptyGroups }).node,
    encodeFilters: (filters) => filters.map((c) => compactLeaf(c.field, c.filter)),
    decodeFilters: (compact) => expandFilters({ compact, kinds: input.kinds }).filters,
  };
}
