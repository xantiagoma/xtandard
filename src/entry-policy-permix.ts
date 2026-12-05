/**
 * Roles, assignable permissions and per-role rules on top of [permix](https://permix.letstri.dev):
 * `defineAuthorization` builds each user's typed `Ability` (`can`, `cannot`, `checkUnknown` for
 * untyped HTTP input, `explain` for the reasons). Rules receive the user, role, assigned
 * permissions, app context and the `@xtandard/lib/policy` combinators.
 *
 * Rules are synchronous: permix evaluates `Boolean(rule(data))`, where a Promise would read as
 * "allowed". A rule that returns a Promise denies and throws `AsyncRuleError` instead.
 *
 * Import from `@xtandard/lib/policy/permix` (peer: `permix`).
 *
 * @example
 * ```ts
 * import { defineAuthorization } from "@xtandard/lib/policy/permix";
 *
 * const authorization = defineAuthorization<{ post: ["create", { name: "edit"; type: Post; required: true }] }>()({
 *   roles: ["guest", "member", "admin"],
 *   guestRole: "guest",
 *   defaultRole: "member",
 *   assignable: ["post:moderate"],
 *   rules: {
 *     guest: () => ({ post: { create: false, edit: false } }),
 *     member: ({ permissions }, { hasPermission }) => ({
 *       post: { create: true, edit: () => hasPermission(permissions, "post:moderate") },
 *     }),
 *     admin: () => ({ post: { create: true, edit: true } }),
 *   },
 * });
 *
 * authorization.createAbility(user, { permissions: ["post:moderate"] }).can("post.edit", post);
 * ```
 *
 * @module policy/permix
 */
export {
  AsyncRuleError,
  asyncRule,
  checkRulesAtPath,
  checkRulesAtPathAsync,
  isAsyncRule,
  defineAuthorization,
  hasAssignedPermission,
  hasPermission,
  toPermissionSet,
} from "./policy/permix.ts";
export type {
  DefaultUser,
  Ability,
  AbilityFacts,
  Authorization,
  AsyncRule,
  AuthorizationConfig,
  CheckExplanation,
  CheckerFn,
  Definition,
  PermissionPath,
  RuleContext,
  RuleHelpers,
  Rules,
  RulesPaths,
  UnknownCheckResult,
} from "./policy/permix.ts";
