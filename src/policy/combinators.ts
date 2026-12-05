import type { MaybePromise } from "../types.ts";

import { isAsyncIterable } from "../is-async-iterable.ts";
import { isIterable } from "../is-iterable.ts";
import { isIterator } from "../is-iterator.ts";
import { isPromise } from "../is-promise.ts";

// ─── Types ─────────────────────────────────────────────────────────────────────────────────────

/** A synchronous predicate over the checked data. */
export type RulePredicateSync<TData> = (data: TData) => boolean;
/** A synchronous rule: a constant or a synchronous predicate. */
export type RuleSync<TData> = boolean | RulePredicateSync<TData>;
/** A predicate that may answer asynchronously. */
export type RulePredicateMaybeAsync<TData> = (data: TData) => MaybePromise<boolean>;
/** A rule that may be asynchronous: a constant, a pending answer, or a predicate. */
export type RuleMaybeAsync<TData> = boolean | PromiseLike<boolean> | RulePredicateMaybeAsync<TData>;

/** A synchronous source of rules for {@link and} / {@link or}. */
export type RuleSourceSync<TData> = Iterable<RuleSync<TData>> | Iterator<RuleSync<TData>>;
/** A source of rules that may be asynchronous for {@link and} / {@link or}. */
export type RuleSourceMaybeAsync<TData> =
  | Iterable<RuleMaybeAsync<TData>>
  | Iterator<RuleMaybeAsync<TData>>
  | AsyncIterable<RuleMaybeAsync<TData>>
  | AsyncIterator<RuleMaybeAsync<TData>>;

// ─── Internal ──────────────────────────────────────────────────────────────────────────────────

type AnyRule = RuleMaybeAsync<any>;

const evaluate = <TData>(rule: RuleMaybeAsync<TData>, data: TData): MaybePromise<boolean> =>
  typeof rule === "function" ? rule(data) : rule;

const isRuleSource = (value: unknown): value is RuleSourceMaybeAsync<unknown> =>
  !isPromise(value as MaybePromise<unknown>) &&
  (isAsyncIterable(value) || isIterable(value) || isIterator(value));

/** A pull-based cursor over rules: `next()` gives the next rule, `undefined` at the end. */
type Cursor = { next(): MaybePromise<{ rule: AnyRule } | undefined> };

const fromArray = (rules: readonly AnyRule[]): Cursor => {
  let index = 0;
  return { next: () => (index < rules.length ? { rule: rules[index++]! } : undefined) };
};

const step = (result: IteratorResult<AnyRule>) =>
  result.done ? undefined : { rule: result.value };

const fromSource = (source: RuleSourceMaybeAsync<unknown>): Cursor => {
  if (isAsyncIterable<AnyRule>(source)) {
    const iterator = source[Symbol.asyncIterator]();
    return { next: () => iterator.next().then(step) };
  }
  const iterator = (
    isIterable<AnyRule>(source) ? source[Symbol.iterator]() : source
  ) as Iterator<AnyRule>;
  // A bare iterator may be an AsyncIterator: its `next()` returns a Promise.
  return {
    next: () => {
      const result = iterator.next() as MaybePromise<IteratorResult<AnyRule>>;
      return isPromise(result) ? result.then(step) : step(result);
    },
  };
};

/**
 * Walk the rules in order and stop at the first one whose answer is `stop`. Stays synchronous
 * until a rule (or the source) answers with a Promise, then continues in an async closure, still
 * one rule at a time, so short-circuiting and evaluation order are the same in both colors.
 */
const firstMatching = <TData>(
  cursor: Cursor,
  data: TData,
  stop: boolean,
): MaybePromise<boolean> => {
  const continueAsync = async (
    pending: PromiseLike<unknown>,
    isRule: boolean,
  ): Promise<boolean> => {
    if (isRule) {
      if (Boolean(await pending) === stop) return stop;
    } else {
      const head = (await pending) as { rule: AnyRule } | undefined;
      if (!head) return !stop;
      if (Boolean(await evaluate(head.rule, data)) === stop) return stop;
    }
    for (let next = await cursor.next(); next; next = await cursor.next()) {
      if (Boolean(await evaluate(next.rule, data)) === stop) return stop;
    }
    return !stop;
  };

  for (;;) {
    const next = cursor.next();
    if (isPromise(next)) return continueAsync(next, false);
    if (!next) return !stop;
    const answer = evaluate(next.rule, data);
    if (isPromise(answer)) return continueAsync(answer, true);
    if (Boolean(answer) === stop) return stop;
  }
};

/**
 * Count passing rules in order, deciding as early as the bounds allow: `true` once `passed >= min`
 * and the remaining rules can no longer push the count above `max`, `false` once `passed > max` or
 * `passed + remaining < min`.
 */
const countBetween = <TData>(
  rules: readonly AnyRule[],
  data: TData,
  min: number,
  max: number,
): MaybePromise<boolean> => {
  let passed = 0;
  const decided = (index: number): boolean | undefined => {
    const remaining = rules.length - index - 1;
    if (passed > max || passed + remaining < min) return false;
    if (passed >= min && passed + remaining <= max) return true;
    return undefined;
  };
  const initial = decided(-1);
  if (initial !== undefined) return initial;

  for (let index = 0; index < rules.length; index++) {
    const answer = evaluate(rules[index]!, data);
    if (isPromise(answer)) {
      return (async () => {
        if (await answer) passed++;
        let verdict = decided(index);
        for (let rest = index + 1; verdict === undefined && rest < rules.length; rest++) {
          if (await evaluate(rules[rest]!, data)) passed++;
          verdict = decided(rest);
        }
        return verdict ?? (passed >= min && passed <= max);
      })();
    }
    if (answer) passed++;
    const verdict = decided(index);
    if (verdict !== undefined) return verdict;
  }
  return passed >= min && passed <= max;
};

const assertCount = (name: string, value: number) => {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name}: expected a non-negative integer, got ${String(value)}`);
  }
};

const cursorFor = (args: readonly unknown[]): Cursor =>
  args.length === 1 && isRuleSource(args[0])
    ? fromSource(args[0])
    : fromArray(args as readonly AnyRule[]);

// ─── Combinators ───────────────────────────────────────────────────────────────────────────────

/**
 * Logical AND. Evaluates the rules in order and stops at the first `false`; no rules → `true`.
 *
 * Takes the rules as arguments or as one iterable/iterator (sync or async). An `Iterable` is
 * re-iterated on every check; a bare `Iterator` is consumed by the first check.
 *
 * Sync when every rule is sync; a Promise-returning rule makes the predicate return a Promise
 * from that point on (the rules after it still run one at a time).
 *
 * @example
 * ```ts
 * const canEdit = and<Post>(isSignedIn, (post) => post.ownerId === user.id);
 * canEdit(post); // boolean
 * ```
 */
export function and<TData>(...rules: Array<RuleSync<TData>>): RulePredicateSync<TData>;
export function and<TData>(...rules: Array<RuleMaybeAsync<TData>>): RulePredicateMaybeAsync<TData>;
export function and<TData>(rules: RuleSourceSync<TData>): RulePredicateSync<TData>;
export function and<TData>(rules: RuleSourceMaybeAsync<TData>): RulePredicateMaybeAsync<TData>;
export function and<TData>(...args: unknown[]): RulePredicateMaybeAsync<TData> {
  return (data) => firstMatching(cursorFor(args), data, false);
}

/**
 * Logical OR. Evaluates the rules in order and stops at the first `true`; no rules → `false`.
 * Same inputs and color rules as {@link and}.
 *
 * @example
 * ```ts
 * const canDelete = or<Post>(isAdmin, (post) => post.ownerId === user.id);
 * ```
 */
export function or<TData>(...rules: Array<RuleSync<TData>>): RulePredicateSync<TData>;
export function or<TData>(...rules: Array<RuleMaybeAsync<TData>>): RulePredicateMaybeAsync<TData>;
export function or<TData>(rules: RuleSourceSync<TData>): RulePredicateSync<TData>;
export function or<TData>(rules: RuleSourceMaybeAsync<TData>): RulePredicateMaybeAsync<TData>;
export function or<TData>(...args: unknown[]): RulePredicateMaybeAsync<TData> {
  return (data) => firstMatching(cursorFor(args), data, true);
}

/**
 * Negates a rule.
 *
 * @example
 * ```ts
 * const isActive = not<User>((user) => user.bannedAt != null);
 * ```
 */
export function not<TData>(rule: RuleSync<TData>): RulePredicateSync<TData>;
export function not<TData>(rule: RuleMaybeAsync<TData>): RulePredicateMaybeAsync<TData>;
export function not<TData>(rule: RuleMaybeAsync<TData>): RulePredicateMaybeAsync<TData> {
  return (data) => {
    const answer = evaluate(rule, data);
    return isPromise(answer) ? answer.then((value) => !value) : !answer;
  };
}

/**
 * True when none of the rules pass: `not(or(...rules))`, stopping at the first `true`.
 *
 * @example
 * ```ts
 * const isPlainUser = none<User>(isAdmin, isModerator);
 * ```
 */
export function none<TData>(...rules: Array<RuleSync<TData>>): RulePredicateSync<TData>;
export function none<TData>(...rules: Array<RuleMaybeAsync<TData>>): RulePredicateMaybeAsync<TData>;
export function none<TData>(
  ...rules: Array<RuleMaybeAsync<TData>>
): RulePredicateMaybeAsync<TData> {
  return not<TData>(or<TData>(...rules));
}

/**
 * True when at least `min` rules pass. Evaluates in order and stops as soon as the answer is
 * known (`min` passed, or too few rules left to reach it).
 *
 * @throws {RangeError} If `min` is not a non-negative integer.
 *
 * @example
 * ```ts
 * const approved = atLeast<Request>(2, approvedBy("alice"), approvedBy("bob"), approvedBy("carol"));
 * ```
 */
export function atLeast<TData>(
  min: number,
  ...rules: Array<RuleSync<TData>>
): RulePredicateSync<TData>;
export function atLeast<TData>(
  min: number,
  ...rules: Array<RuleMaybeAsync<TData>>
): RulePredicateMaybeAsync<TData>;
export function atLeast<TData>(
  min: number,
  ...rules: Array<RuleMaybeAsync<TData>>
): RulePredicateMaybeAsync<TData> {
  assertCount("atLeast", min);
  return (data) => countBetween(rules, data, min, Number.POSITIVE_INFINITY);
}

/**
 * True when at most `max` rules pass. Evaluates in order and stops as soon as the answer is
 * known (more than `max` passed, or too few rules left to exceed it).
 *
 * @throws {RangeError} If `max` is not a non-negative integer.
 */
export function atMost<TData>(
  max: number,
  ...rules: Array<RuleSync<TData>>
): RulePredicateSync<TData>;
export function atMost<TData>(
  max: number,
  ...rules: Array<RuleMaybeAsync<TData>>
): RulePredicateMaybeAsync<TData>;
export function atMost<TData>(
  max: number,
  ...rules: Array<RuleMaybeAsync<TData>>
): RulePredicateMaybeAsync<TData> {
  assertCount("atMost", max);
  return (data) => countBetween(rules, data, 0, max);
}

/**
 * True when exactly `count` rules pass. Evaluates in order and stops as soon as the answer is
 * known.
 *
 * @throws {RangeError} If `count` is not a non-negative integer.
 */
export function exactly<TData>(
  count: number,
  ...rules: Array<RuleSync<TData>>
): RulePredicateSync<TData>;
export function exactly<TData>(
  count: number,
  ...rules: Array<RuleMaybeAsync<TData>>
): RulePredicateMaybeAsync<TData>;
export function exactly<TData>(
  count: number,
  ...rules: Array<RuleMaybeAsync<TData>>
): RulePredicateMaybeAsync<TData> {
  assertCount("exactly", count);
  return (data) => countBetween(rules, data, count, count);
}

/**
 * Exclusive OR: true when exactly one rule passes (`exactly(1, ...rules)`). Stops at the second
 * passing rule.
 *
 * @example
 * ```ts
 * xor(true, false)(undefined); // true
 * xor(true, true)(undefined); // false
 * ```
 */
export function xor<TData>(...rules: Array<RuleSync<TData>>): RulePredicateSync<TData>;
export function xor<TData>(...rules: Array<RuleMaybeAsync<TData>>): RulePredicateMaybeAsync<TData>;
export function xor<TData>(...rules: Array<RuleMaybeAsync<TData>>): RulePredicateMaybeAsync<TData> {
  return (data) => countBetween(rules, data, 1, 1);
}

/**
 * Conditional: when `condition` passes, the answer is `rule`'s; otherwise deny. `rule` is not
 * evaluated when `condition` fails.
 *
 * @example
 * ```ts
 * const canPublish = when<Post>((post) => post.status === "draft", isOwner);
 * ```
 */
export function when<TData>(
  condition: RuleSync<TData>,
  rule: RuleSync<TData>,
): RulePredicateSync<TData>;
export function when<TData>(
  condition: RuleMaybeAsync<TData>,
  rule: RuleMaybeAsync<TData>,
): RulePredicateMaybeAsync<TData>;
export function when<TData>(
  condition: RuleMaybeAsync<TData>,
  rule: RuleMaybeAsync<TData>,
): RulePredicateMaybeAsync<TData> {
  return and<TData>(condition, rule);
}

/**
 * Inverse conditional: when `condition` passes, deny; otherwise the answer is `rule`'s.
 *
 * @example
 * ```ts
 * const canComment = unless<Post>((post) => post.locked, isSignedIn);
 * ```
 */
export function unless<TData>(
  condition: RuleSync<TData>,
  rule: RuleSync<TData>,
): RulePredicateSync<TData>;
export function unless<TData>(
  condition: RuleMaybeAsync<TData>,
  rule: RuleMaybeAsync<TData>,
): RulePredicateMaybeAsync<TData>;
export function unless<TData>(
  condition: RuleMaybeAsync<TData>,
  rule: RuleMaybeAsync<TData>,
): RulePredicateMaybeAsync<TData> {
  return and<TData>(not<TData>(condition), rule);
}

// ─── Attribute helpers ─────────────────────────────────────────────────────────────────────────

/**
 * True when `data[field]` strictly equals `expected` (`===`). A `null`/`undefined` field never
 * matches. `expected` may be a Promise (then the predicate is async).
 *
 * @example
 * ```ts
 * const isOwner = fieldEquals<Post, "ownerId">(user.id, { field: "ownerId" });
 * ```
 */
export function fieldEquals<TData extends object, K extends keyof TData & string>(
  expected: TData[K],
  options: { field: K },
): RulePredicateSync<TData>;
export function fieldEquals<TData extends object, K extends keyof TData & string>(
  expected: MaybePromise<TData[K]>,
  options: { field: K },
): RulePredicateMaybeAsync<TData>;
export function fieldEquals(
  expected: MaybePromise<unknown>,
  options: { field: string },
): RulePredicateMaybeAsync<Record<string, unknown>> {
  return (data) => {
    const value = data[options.field];
    if (value === null || value === undefined) return false;
    return isPromise(expected)
      ? expected.then((resolved) => value === resolved)
      : value === expected;
  };
}

/** Anything that carries a role. */
export type HasRoleSubject = { role: string } | null | undefined;

/**
 * True when `user.role` is `role`, or one of `roles`. No user → `false`. An `AsyncIterable` of
 * roles makes the answer a Promise.
 *
 * @example
 * ```ts
 * hasRole(user, "admin"); // boolean
 * hasRole(user, ["admin", "editor"]); // boolean
 * ```
 */
export function hasRole(user: HasRoleSubject, role: string | Iterable<string>): boolean;
export function hasRole(user: HasRoleSubject, roles: AsyncIterable<string>): Promise<boolean>;
export function hasRole(
  user: HasRoleSubject,
  roles: string | Iterable<string> | AsyncIterable<string>,
): MaybePromise<boolean> {
  if (isAsyncIterable<string>(roles)) {
    if (!user) return Promise.resolve(false);
    return (async () => {
      for await (const role of roles) if (role === user.role) return true;
      return false;
    })();
  }
  if (!user) return false;
  if (typeof roles === "string") return user.role === roles;
  for (const role of roles) if (role === user.role) return true;
  return false;
}
