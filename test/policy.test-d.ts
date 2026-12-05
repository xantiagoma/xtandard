/**
 * Compile-time assertions for `@xtandard/lib/policy`, `/policy/temporal` and `/policy/permix`.
 * Checked by `tsc --noEmit` (via `bun run check`); not run by the test runner.
 */
import type { Equal, Expect } from "type-testing";

import {
  and,
  atLeast,
  hasRole,
  not,
  or,
  within,
  xor,
  type RulePredicateMaybeAsync,
  type RulePredicateSync,
} from "../src/entry-policy.ts";
import { within as withinTemporal } from "../src/entry-policy-temporal.ts";
import { asyncRule, defineAuthorization, type AsyncRule } from "../src/entry-policy-permix.ts";

type Post = { id: string; authorId: string; createdAt: Date };

// ─── Colors ───────────────────────────────────────────────────────────────────────────────────

const syncAnd = and<Post>(true, (post) => post.authorId === "a");
export type _SyncAnd = Expect<Equal<typeof syncAnd, RulePredicateSync<Post>>>;

const asyncAnd = and<Post>(true, async (post) => post.authorId === "a");
export type _AsyncAnd = Expect<Equal<typeof asyncAnd, RulePredicateMaybeAsync<Post>>>;

const syncSource = or<Post>([true, (post: Post) => post.id === "1"]);
export type _SyncSource = Expect<Equal<typeof syncSource, RulePredicateSync<Post>>>;

const syncNot = not<Post>((post) => post.id === "x");
export type _SyncNot = Expect<Equal<ReturnType<typeof syncNot>, boolean>>;

const syncCount = atLeast<Post>(1, true, false);
export type _SyncCount = Expect<Equal<typeof syncCount, RulePredicateSync<Post>>>;

const asyncXor = xor<Post>(Promise.resolve(true), false);
export type _AsyncXor = Expect<Equal<typeof asyncXor, RulePredicateMaybeAsync<Post>>>;

const syncWithin = within<Post>(60_000);
export type _SyncWithin = Expect<Equal<typeof syncWithin, RulePredicateSync<Post>>>;
const asyncWithin = within<Post>(60_000, { now: () => Promise.resolve(Date.now()) });
export type _AsyncWithin = Expect<Equal<typeof asyncWithin, RulePredicateMaybeAsync<Post>>>;
const temporalWithin = withinTemporal<Post>("PT2H", { field: "createdAt" });
export type _TemporalWithin = Expect<Equal<typeof temporalWithin, RulePredicateSync<Post>>>;
// @ts-expect-error not a field of Post
within<Post>(1000, { field: "updatedAt" });

const hasRoleSync = hasRole({ role: "a" }, ["a", "b"]);
export type _HasRoleSync = Expect<Equal<typeof hasRoleSync, boolean>>;
declare const roles: AsyncIterable<string>;
const hasRoleAsync = hasRole({ role: "a" }, roles);
export type _HasRoleAsync = Expect<Equal<typeof hasRoleAsync, Promise<boolean>>>;

// ─── permix ───────────────────────────────────────────────────────────────────────────────────

type Def = { post: ["create", { name: "edit"; type: Post; required: true }] };

const authz = defineAuthorization<Def>()({
  roles: ["guest", "member"],
  guestRole: "guest",
  defaultRole: "member",
  assignable: ["post:moderate", "report:export"],
  rules: {
    guest: () => ({ post: { create: false, edit: () => false } }),
    member: ({ permissions }, { hasPermission, and: all }) => {
      // The permission type comes from `assignable`.
      // @ts-expect-error not an assignable permission
      hasPermission(permissions, "post:moderat");
      return {
        post: {
          create: true,
          edit: all<Post>(
            () => hasPermission(permissions, "post:moderate"),
            (post) => post.id !== "",
          ),
        },
      };
    },
  },
});

export type _Role = Expect<Equal<ReturnType<typeof authz.roleOf>, "guest" | "member">>;
const ability = authz.createAbility({ id: "u1", role: "member" });
export type _Permissions = Expect<
  Equal<typeof ability.permissions, ReadonlySet<"post:moderate" | "report:export">>
>;
declare const post: Post;
const canResult = ability.can("post.edit", post);
export type _Can = Expect<Equal<typeof canResult, boolean>>;
const canAsyncResult = ability.canAsync("post.edit", post);
export type _CanAsync = Expect<Equal<typeof canAsyncResult, Promise<boolean>>>;
ability.can("post.edit", post);
// @ts-expect-error unknown path
ability.can("post.publish");

defineAuthorization<Def>()({
  roles: ["guest", "member"],
  guestRole: "guest",
  defaultRole: "member",
  assignable: [],
  rules: {
    guest: () => ({ post: { create: false, edit: () => false } }),
    member: () => ({
      post: {
        create: true,
        // @ts-expect-error a plain async function is not a permix rule: wrap it in asyncRule
        edit: async (p: Post) => p.id !== "",
      },
    }),
  },
});

const marked = asyncRule(async (p: Post) => p.id !== "");
export type _Marked = Expect<Equal<typeof marked, AsyncRule<Post>>>;
defineAuthorization<Def>()({
  roles: ["guest", "member"],
  guestRole: "guest",
  defaultRole: "member",
  assignable: [],
  rules: {
    guest: () => ({ post: { create: false, edit: () => false } }),
    member: () => ({ post: { create: true, edit: marked } }),
  },
});

// A context type that isn't undefined makes ctx required.
const withCtx = defineAuthorization<Def, { id: string }, { locked: boolean }>()({
  roles: ["guest", "member"],
  guestRole: "guest",
  defaultRole: "member",
  assignable: [],
  rules: {
    guest: () => ({ post: { create: false, edit: () => false } }),
    member: ({ ctx }) => ({
      post: { create: !ctx.locked, edit: () => false },
    }),
  },
});
withCtx.createAbility(undefined, { ctx: { locked: false } });
// @ts-expect-error ctx is required
withCtx.createAbility(undefined);

// Inside a rules tree the data type comes from the definition: no `<Post>` needed.
defineAuthorization<Def, { id: string }>()({
  roles: ["guest", "member"],
  guestRole: "guest",
  defaultRole: "member",
  assignable: ["post:moderate"],
  rules: {
    guest: () => ({ post: { create: false, edit: () => false } }),
    member: ({ user, permissions }, { or: anyOf, fieldEquals: eq, hasPermission }) => ({
      post: {
        create: true,
        edit: anyOf(eq(user!.id, { field: "authorId" }), () =>
          hasPermission(permissions, "post:moderate"),
        ),
      },
    }),
  },
});
// Outside one there is no context: the data is unknown.
// @ts-expect-error `post` is unknown without `<Post>` or a parameter annotation
and(true, (post) => post.authorId === "a");
