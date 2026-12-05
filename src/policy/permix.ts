import type { CheckerFn, DataAtPath, Definition, Rules, RulesPaths } from "permix";

import { createPermix } from "permix";

import type { MaybePromise } from "../types.ts";
import type { RulePredicateSync, RuleSourceSync, RuleSync, HasRoleSubject } from "./combinators.ts";
import type { InstantInput, WithinOptions } from "./within.ts";

import { assertNotNull } from "../assert-not-null.ts";
import { isAsyncIterable } from "../is-async-iterable.ts";
import { isPromise } from "../is-promise.ts";
import * as combinators from "./combinators.ts";
import { within } from "./within.ts";

// ─── Permissions ───────────────────────────────────────────────────────────────────────────────

/**
 * Collect permissions into a `Set` (always a `Set`, empty when there are none). An
 * `AsyncIterable` (e.g. a streamed query) makes the result a Promise.
 *
 * @example
 * ```ts
 * const permissions = toPermissionSet(rows.map((row) => row.permission));
 * ```
 */
export function toPermissionSet<TPermission extends string>(
  permissions: Iterable<TPermission> | null | undefined,
): ReadonlySet<TPermission>;
export function toPermissionSet<TPermission extends string>(
  permissions: AsyncIterable<TPermission>,
): Promise<ReadonlySet<TPermission>>;
export function toPermissionSet<TPermission extends string>(
  permissions: Iterable<TPermission> | AsyncIterable<TPermission> | null | undefined,
): MaybePromise<ReadonlySet<TPermission>> {
  if (!permissions) return new Set<TPermission>();
  if (isAsyncIterable<TPermission>(permissions)) {
    return (async () => {
      const set = new Set<TPermission>();
      for await (const permission of permissions) set.add(permission);
      return set;
    })();
  }
  return new Set(permissions as Iterable<TPermission>);
}

/** True when `permission` is in the set. A missing set has no permissions. */
export const hasPermission = <TPermission extends string>(
  permissions: ReadonlySet<TPermission> | null | undefined,
  permission: NoInfer<TPermission>,
): boolean => permissions?.has(permission) ?? false;

/** True when `permission` is in the set or list. A missing collection has no permissions. */
export const hasAssignedPermission = <TPermission extends string>(
  permissions: ReadonlySet<TPermission> | readonly TPermission[] | null | undefined,
  permission: NoInfer<TPermission>,
): boolean => {
  if (!permissions) return false;
  return Array.isArray(permissions)
    ? permissions.includes(permission)
    : (permissions as ReadonlySet<TPermission>).has(permission);
};

// ─── Rule helpers (synchronous only) ───────────────────────────────────────────────────────────

/**
 * The helpers passed to every role's rules. Only the **synchronous** overloads: permix evaluates
 * a rule as `Boolean(rule(data))`, so a Promise would count as "allowed". Rules that need I/O
 * load the data first and pass it in `ctx` (see `createAbility`).
 */
export interface RuleHelpers<TPermission extends string = string> {
  /** Logical AND; stops at the first `false`. */
  and: {
    <TData>(...rules: Array<RuleSync<TData>>): RulePredicateSync<TData>;
    <TData>(rules: RuleSourceSync<TData>): RulePredicateSync<TData>;
  };
  /** Logical OR; stops at the first `true`. */
  or: {
    <TData>(...rules: Array<RuleSync<TData>>): RulePredicateSync<TData>;
    <TData>(rules: RuleSourceSync<TData>): RulePredicateSync<TData>;
  };
  /** Negates a rule. */
  not: <TData>(rule: RuleSync<TData>) => RulePredicateSync<TData>;
  /** True when no rule passes. */
  none: <TData>(...rules: Array<RuleSync<TData>>) => RulePredicateSync<TData>;
  /** True when at least `min` rules pass. */
  atLeast: <TData>(min: number, ...rules: Array<RuleSync<TData>>) => RulePredicateSync<TData>;
  /** True when at most `max` rules pass. */
  atMost: <TData>(max: number, ...rules: Array<RuleSync<TData>>) => RulePredicateSync<TData>;
  /** True when exactly `count` rules pass. */
  exactly: <TData>(count: number, ...rules: Array<RuleSync<TData>>) => RulePredicateSync<TData>;
  /** True when exactly one rule passes. */
  xor: <TData>(...rules: Array<RuleSync<TData>>) => RulePredicateSync<TData>;
  /** When `condition` passes, `rule`'s answer; otherwise deny. */
  when: <TData>(condition: RuleSync<TData>, rule: RuleSync<TData>) => RulePredicateSync<TData>;
  /** When `condition` passes, deny; otherwise `rule`'s answer. */
  unless: <TData>(condition: RuleSync<TData>, rule: RuleSync<TData>) => RulePredicateSync<TData>;
  /** True when `data[field] === expected`; `null`/`undefined` never match. */
  fieldEquals: <TData extends object, K extends keyof TData & string>(
    expected: TData[K],
    options: { field: K },
  ) => RulePredicateSync<TData>;
  /** True when `data[field]` (default `createdAt`) is at most `windowMs` before now. */
  within: <TData extends object>(
    windowMs: number,
    options?: WithinOptions<TData, InstantInput>,
  ) => RulePredicateSync<TData>;
  /** True when the user has the role (or one of the roles). */
  hasRole: (user: HasRoleSubject, role: string | Iterable<string>) => boolean;
  /** True when the permission is in the set. */
  hasPermission: (
    permissions: ReadonlySet<TPermission> | null | undefined,
    permission: TPermission,
  ) => boolean;
  /** True when the permission is in the set or list. */
  hasAssignedPermission: (
    permissions: ReadonlySet<TPermission> | readonly TPermission[] | null | undefined,
    permission: TPermission,
  ) => boolean;
  /** Asserts a value is not `null`/`undefined` (throws `AssertError`; permix then denies). */
  assertNotNull: typeof assertNotNull;
  /** Marks an asynchronous rule, evaluated only by `canAsync` (see {@link asyncRule}). */
  asyncRule: typeof asyncRule;
}

const ruleHelpers: RuleHelpers<any> = {
  and: combinators.and,
  or: combinators.or,
  not: combinators.not,
  none: combinators.none,
  atLeast: combinators.atLeast,
  atMost: combinators.atMost,
  exactly: combinators.exactly,
  xor: combinators.xor,
  when: combinators.when,
  unless: combinators.unless,
  fieldEquals: combinators.fieldEquals,
  within,
  hasRole: combinators.hasRole,
  hasPermission,
  hasAssignedPermission,
  assertNotNull,
  asyncRule: ((rule: (data: unknown) => MaybePromise<boolean>) =>
    asyncRule(rule)) as typeof asyncRule,
};

// ─── Async rules (for canAsync only) ───────────────────────────────────────────────────────────

const ASYNC_RULE: unique symbol = Symbol.for("@xtandard/lib/policy/asyncRule");

/**
 * A rule that may answer asynchronously, made with {@link asyncRule}. Typed as a permix rule so it
 * fits the rules tree, but only `canAsync` / `checkUnknownAsync` / `explainAsync` evaluate it:
 * `can()` throws {@link AsyncRuleError} without calling it.
 */
export type AsyncRule<TData = void> = ((data: TData) => boolean) & {
  readonly [ASYNC_RULE]: (data: TData) => MaybePromise<boolean>;
};

/**
 * Mark a rule as asynchronous. An escape hatch: prefer loading data first and keeping rules pure
 * (async rules can't run in a render or in `dehydrate`, and hide a query per check). A plain
 * function that returns a Promise is a type error in the rules tree; wrap it in `asyncRule` and
 * check that path with `canAsync`.
 *
 * @example
 * ```ts
 * edit: asyncRule(async (post: Post) => post.authorId === user.id || (await db.isEditor(user.id, post.id))),
 * ```
 */
export function asyncRule(rule: () => MaybePromise<boolean>): AsyncRule<void>;
export function asyncRule<TData>(rule: (data: TData) => MaybePromise<boolean>): AsyncRule<TData>;
export function asyncRule<TData>(rule: (data: TData) => MaybePromise<boolean>): AsyncRule<TData> {
  const marked = (() => {
    throw new AsyncRuleError("(asyncRule)");
  }) as unknown as AsyncRule<TData>;
  Object.defineProperty(marked, ASYNC_RULE, { value: rule });
  return marked;
}

/** True when `value` was made by {@link asyncRule}. */
export const isAsyncRule = (value: unknown): value is AsyncRule<any> =>
  typeof value === "function" && ASYNC_RULE in value;

// ─── Async-rule guard ──────────────────────────────────────────────────────────────────────────

/**
 * A rule returned a Promise. permix evaluates rules synchronously (`Boolean(rule(data))`), where a
 * Promise would read as "allowed"; the check denies instead and this error reports the bug.
 */
export class AsyncRuleError extends Error {
  override readonly name = "AsyncRuleError";
  /** The dot-path of the rule that returned a Promise. */
  readonly path: string;
  constructor(path: string) {
    super(
      `The permission rule at "${path}" returned a Promise. Rules must be synchronous: load the data first and pass it in ctx or as the checked data.`,
    );
    this.path = path;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Wrap every function leaf so a Promise result denies and records an {@link AsyncRuleError}. */
const guardRules = (
  node: unknown,
  path: string,
  onAsync: (error: AsyncRuleError) => void,
): unknown => {
  if (isAsyncRule(node)) {
    return () => {
      onAsync(new AsyncRuleError(path));
      return false;
    };
  }
  if (typeof node === "function") {
    return (...args: unknown[]) => {
      const result = (node as (...a: unknown[]) => unknown)(...args);
      if (isPromise(result as MaybePromise<unknown>)) {
        // Keep a rejected rule from surfacing as an unhandled rejection.
        Promise.resolve(result).catch(() => {});
        onAsync(new AsyncRuleError(path));
        return false;
      }
      return result;
    };
  }
  if (!isRecord(node)) return node;
  const guarded: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    guarded[key] = guardRules(node[key], path ? `${path}.${key}` : key, onAsync);
  }
  return guarded;
};

// ─── Unknown paths (HTTP input) ────────────────────────────────────────────────────────────────

/** The result of checking a path that arrived untyped (e.g. from an HTTP request). */
export type UnknownCheckResult =
  | { type: "allowed" }
  | { type: "denied" }
  | { type: "unknown_path" };

/** Why a check came out the way it did (see {@link Ability.explain}). */
export interface CheckExplanation<
  TRole extends string = string,
  TPermission extends string = string,
> {
  /** The outcome. */
  type: UnknownCheckResult["type"];
  /** The checked path. */
  path: string;
  /** The role whose rules were evaluated. */
  role: TRole;
  /** The assigned permissions the rules saw. */
  permissions: readonly TPermission[];
  /**
   * What decided: `"constant"` (the rule is `true`/`false`), `"predicate"` (a function rule
   * returned a value), `"threw"` (a function rule threw: denied), or `"missing"` (unknown path).
   */
  decidedBy: "constant" | "predicate" | "threw" | "missing";
  /** The error a throwing rule raised, when `decidedBy` is `"threw"`. */
  error?: unknown;
}

const explainAtPath = (rules: unknown, path: string, data: unknown) => {
  let node: unknown = rules;
  for (const key of path.split(".")) {
    if (!isRecord(node) || !Object.hasOwn(node, key)) {
      return { type: "unknown_path", decidedBy: "missing" } as const;
    }
    node = node[key];
  }
  if (typeof node === "boolean") {
    return { type: node ? "allowed" : "denied", decidedBy: "constant" } as const;
  }
  if (typeof node !== "function") return { type: "unknown_path", decidedBy: "missing" } as const;
  let result: unknown;
  try {
    result = (node as (value: unknown) => unknown)(data);
  } catch (error) {
    return { type: "denied", decidedBy: "threw", error } as const;
  }
  if (isPromise(result as MaybePromise<unknown>)) {
    Promise.resolve(result).catch(() => {});
    throw new AsyncRuleError(path);
  }
  return { type: result === true ? "allowed" : "denied", decidedBy: "predicate" } as const;
};

const explainAtPathAsync = async (rules: unknown, path: string, data: unknown) => {
  let node: unknown = rules;
  for (const key of path.split(".")) {
    if (!isRecord(node) || !Object.hasOwn(node, key)) {
      return { type: "unknown_path", decidedBy: "missing" } as const;
    }
    node = node[key];
  }
  if (typeof node === "boolean") {
    return { type: node ? "allowed" : "denied", decidedBy: "constant" } as const;
  }
  if (typeof node !== "function") return { type: "unknown_path", decidedBy: "missing" } as const;
  const rule = isAsyncRule(node) ? node[ASYNC_RULE] : (node as (value: unknown) => unknown);
  try {
    const result = await rule(data);
    return { type: result === true ? "allowed" : "denied", decidedBy: "predicate" } as const;
  } catch (error) {
    return { type: "denied", decidedBy: "threw", error } as const;
  }
};

/**
 * Walk a rules tree by dot-path and evaluate the leaf with `data`. Never throws for bad input:
 * an unknown path is `unknown_path`, a rule that throws (e.g. on malformed data) is `denied`, and
 * only `true` allows. A rule that returns a Promise throws {@link AsyncRuleError} (a programming
 * error).
 *
 * @example
 * ```ts
 * checkRulesAtPath({ rules, path: body.path, data: body.data }); // { type: "allowed" | "denied" | "unknown_path" }
 * ```
 */
export function checkRulesAtPath(input: {
  rules: unknown;
  path: string;
  data?: unknown;
}): UnknownCheckResult {
  return { type: explainAtPath(input.rules, input.path, input.data).type };
}

/**
 * Like {@link checkRulesAtPath}, awaiting the rule: evaluates {@link asyncRule}s and rules that
 * return a Promise. An unknown path, a rule that throws or rejects, and anything but `true` deny.
 */
export async function checkRulesAtPathAsync(input: {
  rules: unknown;
  path: string;
  data?: unknown;
}): Promise<UnknownCheckResult> {
  return { type: (await explainAtPathAsync(input.rules, input.path, input.data)).type };
}

// ─── defineAuthorization ───────────────────────────────────────────────────────────────────────

/** What a role's rules receive. */
export interface RuleContext<TRole extends string, TPermission extends string, TUser, TCtx> {
  /** The signed-in user, or `undefined` for a guest. */
  user: TUser | undefined;
  /** The role the rules run as (the guest role for guests). */
  role: TRole;
  /** The user's assigned permissions (only those in `assignable`; empty for guests). */
  permissions: ReadonlySet<TPermission>;
  /** App context (db rows, services, feature state…) passed to `createAbility`. */
  ctx: TCtx;
}

/** The configuration of {@link defineAuthorization}. */
export interface AuthorizationConfig<
  TDefinition extends Definition,
  TRole extends string,
  TPermission extends string,
  TUser,
  TCtx,
> {
  /** Every role. */
  roles: readonly TRole[];
  /** The role of a request without a user. */
  guestRole: NoInfer<TRole>;
  /**
   * The role of a signed-in user whose role is missing or not in `roles` (e.g. stale data). Pick
   * the least privileged signed-in role.
   */
  defaultRole: NoInfer<TRole>;
  /** The permissions that can be assigned to a user. The `TPermission` type comes from it. */
  assignable: readonly TPermission[];
  /** Reads the role from a user. Default: `user.role`. */
  getRole?: (user: TUser) => unknown;
  /** The rules of each role. Must be synchronous (see {@link RuleHelpers}). */
  rules: {
    [R in NoInfer<TRole>]: (
      context: RuleContext<TRole, TPermission, TUser, TCtx>,
      helpers: RuleHelpers<TPermission>,
    ) => Rules<TDefinition>;
  };
}

/** The user shape {@link defineAuthorization} assumes unless you pass your own `TUser`. */
export type DefaultUser = { id: string; role?: unknown };

/** The facts an ability is built from: assigned permissions and app context. */
export type AbilityFacts<TPermission extends string, TCtx> = {
  /** Assigned permissions; anything not in `assignable` is ignored. */
  permissions?: Iterable<TPermission | (string & {})> | null;
} & (undefined extends TCtx ? { ctx?: TCtx } : { ctx: TCtx });

type FactsArgs<TPermission extends string, TCtx> = undefined extends TCtx
  ? [facts?: AbilityFacts<TPermission, TCtx>]
  : [facts: AbilityFacts<TPermission, TCtx>];

/** What a user can do. */
export interface Ability<
  TDefinition extends Definition,
  TRole extends string = string,
  TPermission extends string = string,
  TUser = unknown,
> {
  /**
   * `can("post.edit", post)`: typed path and data. Throws {@link AsyncRuleError} when the rule it
   * reaches returns a Promise.
   */
  can: CheckerFn<TDefinition>;
  /** `!can(...)`, same signature. */
  cannot: CheckerFn<TDefinition>;
  /** Check a path that arrived untyped (see {@link checkRulesAtPath}); never throws on bad input. */
  checkUnknown: (input: { path: string; data?: unknown }) => UnknownCheckResult;
  /**
   * Like `checkUnknown`, with the reasons: the role, the permissions the rules saw, and whether a
   * constant, a predicate, a throwing predicate or a missing path decided. For admin "check"
   * playgrounds and audit logs.
   */
  explain: (input: { path: string; data?: unknown }) => CheckExplanation<TRole, TPermission>;
  /**
   * Async check: walks the rules like `checkUnknown` but awaits the rule, so {@link asyncRule}s
   * are evaluated. An unknown path or a rule that throws/rejects → `false`. Special paths
   * (`~any`/`~all`) are not supported (→ `false`). An escape hatch: prefer `can` over data you
   * loaded first.
   */
  canAsync: <P extends RulesPaths<TDefinition>>(
    path: P,
    ...data: DataAtPath<TDefinition, P>
  ) => Promise<boolean>;
  /** `checkUnknown` that awaits the rule (evaluates {@link asyncRule}s). Never rejects on bad input. */
  checkUnknownAsync: (input: { path: string; data?: unknown }) => Promise<UnknownCheckResult>;
  /** `explain` that awaits the rule (evaluates {@link asyncRule}s). */
  explainAsync: (input: {
    path: string;
    data?: unknown;
  }) => Promise<CheckExplanation<TRole, TPermission>>;
  /** The user, or `undefined` for a guest. */
  user: TUser | undefined;
  /** The resolved role. */
  role: TRole;
  /** The assigned permissions that are in `assignable`. */
  permissions: ReadonlySet<TPermission>;
  /** The rules tree (e.g. for `permix.dehydrate` or a client-side permix instance). */
  rules: Rules<TDefinition>;
}

/** What {@link defineAuthorization} returns. */
export interface Authorization<
  TDefinition extends Definition,
  TRole extends string,
  TPermission extends string,
  TUser,
  TCtx,
> {
  /** The configuration. */
  config: AuthorizationConfig<TDefinition, TRole, TPermission, TUser, TCtx>;
  /** The rules tree for a user (`undefined` = guest). */
  createRules: (
    user: TUser | undefined,
    ...facts: FactsArgs<TPermission, TCtx>
  ) => Rules<TDefinition>;
  /** The ability of a user (`undefined` = guest). */
  createAbility: (
    user: TUser | undefined,
    ...facts: FactsArgs<TPermission, TCtx>
  ) => Ability<TDefinition, TRole, TPermission, TUser>;
  /** True when `value` is one of `roles`. */
  isRole: (value: unknown) => value is TRole;
  /** A signed-in user's role: `value` when it is a known non-guest role, else `defaultRole`. */
  parseRole: (value: unknown) => TRole;
  /** True when `value` is one of `assignable`. */
  isAssignable: (value: unknown) => value is TPermission;
  /** The role a user resolves to (`guestRole` for `undefined`). */
  roleOf: (user: TUser | undefined) => TRole;
}

/**
 * Define an app's authorization once: roles, assignable permissions and the permix rules of each
 * role. Returns factories for a user's rules and ability.
 *
 * Curried: the first call takes the explicit types (the permix definition, then optionally the
 * user type, default `{ id: string; role?: unknown }`, and the app context type, default none);
 * the second call infers roles and permissions from `roles` and `assignable`:
 * `defineAuthorization<MyDefinition, User, { db: Db }>()({ ... })`.
 *
 * Rules must be synchronous; a rule that returns a Promise denies and throws
 * {@link AsyncRuleError}. Load what rules need first and pass it as `ctx`.
 *
 * @throws {Error} If `guestRole` or `defaultRole` is not in `roles`.
 *
 * @example
 * ```ts
 * type Definition = { post: ["create", { name: "edit"; type: Post; required: true }] };
 *
 * export const authorization = defineAuthorization<Definition, User>()({
 *   roles: ["guest", "member", "admin"],
 *   guestRole: "guest",
 *   defaultRole: "member",
 *   assignable: ["post:moderate"],
 *   getRole: (user) => user.role,
 *   rules: {
 *     guest: () => ({ post: { create: false, edit: false } }),
 *     member: ({ user, permissions }, { or, fieldEquals, hasPermission }) => ({
 *       post: {
 *         create: true,
 *         edit: or<Post>(fieldEquals(user!.id, { field: "authorId" }), hasPermission(permissions, "post:moderate")),
 *       },
 *     }),
 *     admin: () => ({ post: { create: true, edit: true } }),
 *   },
 * });
 *
 * const ability = authorization.createAbility(user, { permissions: grants });
 * ability.can("post.edit", post);
 * ```
 */
export function defineAuthorization<
  TDefinition extends Definition,
  TUser extends object = DefaultUser,
  TCtx = undefined,
>() {
  return <const TRole extends string, const TPermission extends string>(
    config: AuthorizationConfig<TDefinition, TRole, TPermission, TUser, TCtx>,
  ): Authorization<TDefinition, TRole, TPermission, TUser, TCtx> => {
    const roleSet = new Set<string>(config.roles);
    for (const [option, role] of [
      ["guestRole", config.guestRole],
      ["defaultRole", config.defaultRole],
    ] as const) {
      if (!roleSet.has(role)) {
        throw new Error(`defineAuthorization: ${option} "${role}" is not in roles`);
      }
    }
    for (const role of config.roles) {
      if (!Object.hasOwn(config.rules, role) || typeof config.rules[role] !== "function") {
        throw new Error(`defineAuthorization: no rules for role "${role}"`);
      }
    }
    const assignableSet = new Set<string>(config.assignable);
    const getRole = config.getRole ?? ((user: TUser) => (user as { role?: unknown }).role);

    const isRole = (value: unknown): value is TRole =>
      typeof value === "string" && roleSet.has(value);
    const isAssignable = (value: unknown): value is TPermission =>
      typeof value === "string" && assignableSet.has(value);
    const parseRole = (value: unknown): TRole =>
      isRole(value) && value !== config.guestRole ? value : config.defaultRole;
    const roleOf = (user: TUser | undefined): TRole =>
      user === undefined ? config.guestRole : parseRole(getRole(user));

    const build = (
      user: TUser | undefined,
      facts: AbilityFacts<TPermission, TCtx> | undefined,
      onAsync: (error: AsyncRuleError) => void,
    ) => {
      const role = roleOf(user);
      const permissions = new Set<TPermission>();
      if (user !== undefined) {
        for (const permission of facts?.permissions ?? []) {
          if (isAssignable(permission)) permissions.add(permission);
        }
      }
      const rules = config.rules[role](
        { user, role, permissions, ctx: facts?.ctx as TCtx },
        ruleHelpers as RuleHelpers<TPermission>,
      );
      return {
        role,
        permissions: permissions as ReadonlySet<TPermission>,
        rules: guardRules(rules, "", onAsync) as Rules<TDefinition>,
        rawRules: rules,
      };
    };

    const createRules = (user: TUser | undefined, ...[facts]: FactsArgs<TPermission, TCtx>) =>
      build(user, facts, (error) => {
        throw error;
      }).rules;

    const createAbility = (
      user: TUser | undefined,
      ...[facts]: FactsArgs<TPermission, TCtx>
    ): Ability<TDefinition, TRole, TPermission, TUser> => {
      let asyncError: AsyncRuleError | undefined;
      const built = build(user, facts, (error) => {
        asyncError ??= error;
      });
      const permix = createPermix<TDefinition>();
      permix.setup(built.rules);

      const can = ((path: string, ...data: unknown[]) => {
        asyncError = undefined;
        const allowed = (permix.check as (...args: unknown[]) => boolean)(path, ...data);
        if (asyncError) {
          const error = asyncError;
          asyncError = undefined;
          throw error;
        }
        return allowed;
      }) as CheckerFn<TDefinition>;
      const cannot = ((path: string, ...data: unknown[]) =>
        !(can as (...args: unknown[]) => boolean)(path, ...data)) as CheckerFn<TDefinition>;

      const explain = ({ path, data }: { path: string; data?: unknown }) => {
        asyncError = undefined;
        const outcome = explainAtPath(built.rules, path, data);
        if (asyncError) {
          const error = asyncError;
          asyncError = undefined;
          throw error;
        }
        return { ...outcome, path, role: built.role, permissions: [...built.permissions] };
      };

      return {
        can,
        cannot,
        checkUnknown: ({ path, data }) => ({ type: explain({ path, data }).type }),
        explain,
        canAsync: async (path, ...data) =>
          (await explainAtPathAsync(built.rawRules, path, (data as unknown[])[0])).type ===
          "allowed",
        checkUnknownAsync: async ({ path, data }) => ({
          type: (await explainAtPathAsync(built.rawRules, path, data)).type,
        }),
        explainAsync: async ({ path, data }) => ({
          ...(await explainAtPathAsync(built.rawRules, path, data)),
          path,
          role: built.role,
          permissions: [...built.permissions],
        }),
        user,
        role: built.role,
        permissions: built.permissions,
        rules: built.rules,
      };
    };

    return { config, createRules, createAbility, isRole, parseRole, isAssignable, roleOf };
  };
}

/** Every checkable dot-path of a permix definition (e.g. `"post.edit"`). */
export type PermissionPath<TDefinition extends Definition> = RulesPaths<TDefinition>;

export type { CheckerFn, Definition, Rules, RulesPaths } from "permix";
