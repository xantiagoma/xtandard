/**
 * Condition fields: a field whose condition is computed (an `exists (…)` semi-join, a rule,
 * a relation filter) instead of read from a column. The portable AST does not change: the
 * compiler lowers a condition field's filter like any other (`between` → `gte`/`lte`, a date
 * preset → `gte`/`lt` …) and each renderer, on reaching a leaf whose field is a condition
 * field, hands that lowered condition to the field's `where` instead of a column. So the
 * expression type stays the renderer's own (Drizzle `SQL`, a Kysely expression, a Mongo
 * object …) and the field works inside `not`/`and`/`or`, with strictness and `describe*`.
 */

import type {
  AnyConditionCall,
  CompiledCond,
  ConditionCall,
  FieldKind,
  OperatorOf,
} from "./types.ts";

/** An adapter's condition-field spec entry: kind + allowed operators + a `where`. */
export type ConditionFieldOf<E, Extra extends unknown[] = []> = {
  kind: FieldKind;
  operators: readonly string[];
  where: (call: AnyConditionCall, ...extra: Extra) => E;
};

/** Whether a spec entry is a condition field (it has a `where`, not a column). */
export function isConditionField<E, Extra extends unknown[] = []>(
  entry: object,
): entry is ConditionFieldOf<E, Extra> {
  return typeof (entry as { where?: unknown }).where === "function";
}

/**
 * The call a condition field's `where` receives for one lowered condition: the compiled
 * condition without its `field`, with `op` named `operator`.
 *
 * @example
 * ```ts
 * import { conditionCall } from "@xtandard/lib/filters";
 *
 * conditionCall({ field: "hasReport", op: "eq", value: true }); // → { operator: "eq", value: true }
 * conditionCall({ field: "tags", op: "inArray", values: ["a"] }); // → { operator: "inArray", values: ["a"] }
 * ```
 */
export function conditionCall(cond: CompiledCond): AnyConditionCall {
  if ("values" in cond) return { operator: cond.op, values: cond.values };
  if ("value" in cond) return { operator: cond.op, value: cond.value };

  return { operator: cond.op };
}

/**
 * Split a spec into what the compiler needs (`kinds`, and `operators` for condition fields)
 * and the condition fields' `where`s (for the renderer). Column entries are left to the
 * adapter's own `columnsOf`.
 */
export function splitConditions<E, Extra extends unknown[] = []>(
  spec: Record<string, { kind: FieldKind }>,
): {
  kinds: Record<string, FieldKind>;
  operators: Record<string, readonly string[]>;
  conditions: Record<string, (call: AnyConditionCall, ...extra: Extra) => E>;
} {
  const kinds: Record<string, FieldKind> = {};
  const operators: Record<string, readonly string[]> = {};
  const conditions: Record<string, (call: AnyConditionCall, ...extra: Extra) => E> = {};
  for (const [field, entry] of Object.entries(spec)) {
    kinds[field] = entry.kind;
    if (isConditionField<E, Extra>(entry)) {
      operators[field] = entry.operators;
      conditions[field] = entry.where;
    }
  }

  return { kinds, operators, conditions };
}

/** The condition field's `where` for `field`, own keys only. */
export function conditionFor<F>(
  conditions: Record<string, F> | undefined,
  field: string,
): F | undefined {
  return conditions && Object.hasOwn(conditions, field) ? conditions[field] : undefined;
}

/**
 * Build an adapter's typed `conditionField`: the `where` argument is typed from `kind` and
 * `operators` ({@link ConditionCall}), the result is the adapter's spec entry. `Extra` are
 * arguments the renderer passes after the call (sql-tag passes its `sql` tag).
 */
export function makeConditionField<E, Extra extends unknown[] = []>() {
  return <K extends FieldKind, const O extends readonly OperatorOf<K>[]>(input: {
    kind: K;
    operators: O;
    where: (call: ConditionCall<K, O[number]>, ...extra: Extra) => E;
  }): ConditionFieldOf<E, Extra> => ({
    kind: input.kind,
    operators: input.operators,
    where: input.where as (call: AnyConditionCall, ...extra: Extra) => E,
  });
}

/** The compiler's view of an adapter spec: `{ spec: kinds, operators }` to spread into a compile. */
export function compileSpecOf(spec: Record<string, { kind: FieldKind }>): {
  spec: Record<string, FieldKind>;
  operators: Record<string, readonly string[]>;
} {
  const { kinds, operators } = splitConditions(spec);

  return { spec: kinds, operators };
}

/** The condition fields' `where`s of an adapter spec, for its renderer. */
export function conditionsOf<E, Extra extends unknown[] = []>(
  spec: Record<string, { kind: FieldKind }>,
): Record<string, (call: AnyConditionCall, ...extra: Extra) => E> {
  return splitConditions<E, Extra>(spec).conditions;
}
