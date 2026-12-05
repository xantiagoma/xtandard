/**
 * Authorization rules as plain, composable predicates: `and`, `or`, `not`, `none`, `atLeast`,
 * `atMost`, `exactly`, `xor`, `when`, `unless`, plus `fieldEquals`, `within` (time windows in ms)
 * and `hasRole`. Zero dependencies; safe for the frontend.
 *
 * Every combinator is sync/async-adaptive: with synchronous rules it returns a synchronous
 * predicate; when a rule answers with a Promise, the predicate returns a Promise from that point.
 * Rules run one at a time, in order, and stop as soon as the answer is known, in both colors.
 *
 * Import from `@xtandard/lib/policy`. ISO durations and Temporal values: `@xtandard/lib/policy/temporal`.
 * Roles, assignable permissions and permix rules: `@xtandard/lib/policy/permix`.
 *
 * @example
 * ```ts
 * import { and, or, fieldEquals, within, hasRole } from "@xtandard/lib/policy";
 *
 * const canEditPost = (user: User) =>
 *   or<Post>(hasRole(user, "admin"), and(fieldEquals(user.id, { field: "authorId" }), within(2 * 3_600_000)));
 *
 * canEditPost(user)(post); // boolean
 * ```
 *
 * @module policy
 */
export {
  and,
  atLeast,
  atMost,
  exactly,
  fieldEquals,
  hasRole,
  none,
  not,
  or,
  unless,
  when,
  xor,
} from "./policy/combinators.ts";
export type {
  HasRoleSubject,
  RuleMaybeAsync,
  RulePredicateMaybeAsync,
  RulePredicateSync,
  RuleSourceMaybeAsync,
  RuleSourceSync,
  RuleSync,
} from "./policy/combinators.ts";
export { within } from "./policy/within.ts";
export type { InstantInput, WithinOptions } from "./policy/within.ts";
