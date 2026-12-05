import { describe, expect, test } from "vitest";

import {
  AsyncRuleError,
  asyncRule,
  checkRulesAtPath,
  checkRulesAtPathAsync,
  defineAuthorization,
  hasAssignedPermission,
  hasPermission,
  isAsyncRule,
  toPermissionSet,
} from "../src/entry-policy-permix.ts";

type Post = { id: string; authorId: string };
type Def = {
  post: [
    "create",
    { name: "edit"; type: Post; required: true },
    { name: "delete"; type: Post; required: true },
  ];
  report: ["export"];
};
type User = { id: string; role?: string };

const make = () =>
  defineAuthorization<Def>()({
    roles: ["guest", "member", "admin"],
    guestRole: "guest",
    defaultRole: "member",
    assignable: ["report:export", "post:moderate"],
    rules: {
      guest: () => ({
        post: { create: false, edit: () => false, delete: () => false },
        report: { export: false },
      }),
      member: ({ user, permissions }, { or, fieldEquals, hasPermission: has }) => ({
        post: {
          create: true,
          edit: or<Post>(
            fieldEquals(user!.id, { field: "authorId" }),
            has(permissions, "post:moderate"),
          ),
          delete: (post: Post) => post.authorId === user!.id,
        },
        report: { export: has(permissions, "report:export") },
      }),
      admin: () => ({
        post: { create: true, edit: () => true, delete: () => true },
        report: { export: true },
      }),
    },
  });

const alice: User = { id: "alice", role: "member" };
const post: Post = { id: "p1", authorId: "alice" };
const other: Post = { id: "p2", authorId: "bob" };

describe("permission sets", () => {
  test("toPermissionSet is always a Set", async () => {
    expect(toPermissionSet(undefined).size).toBe(0);
    expect([...toPermissionSet(["a", "b", "a"])]).toEqual(["a", "b"]);
    async function* rows() {
      yield "x";
    }
    expect([...(await toPermissionSet(rows()))]).toEqual(["x"]);
  });

  test("hasPermission / hasAssignedPermission", () => {
    expect(hasPermission(new Set(["a"]), "a")).toBe(true);
    expect(hasPermission(undefined, "a")).toBe(false);
    expect(hasAssignedPermission(["a"], "a")).toBe(true);
    expect(hasAssignedPermission(new Set(["b"]), "a")).toBe(false);
  });
});

describe("defineAuthorization", () => {
  test("roles, guests and grants", () => {
    const authz = make();
    const guest = authz.createAbility(undefined);
    expect(guest.role).toBe("guest");
    expect(guest.can("post.create")).toBe(false);

    const member = authz.createAbility(alice);
    expect(member.can("post.create")).toBe(true);
    expect(member.can("post.edit", post)).toBe(true);
    expect(member.can("post.edit", other)).toBe(false);
    expect(member.cannot("post.edit", other)).toBe(true);
    expect(member.can("report.export")).toBe(false);

    const moderator = authz.createAbility(alice, { permissions: ["post:moderate"] });
    expect(moderator.can("post.edit", other)).toBe(true);

    expect(authz.createAbility({ id: "root", role: "admin" }).can("post.delete", other)).toBe(true);
  });

  test("unknown permissions from storage are ignored", () => {
    const ability = make().createAbility(alice, { permissions: ["report:export", "rm:-rf"] });
    expect([...ability.permissions]).toEqual(["report:export"]);
    expect(ability.can("report.export")).toBe(true);
  });

  test("guests never get permissions", () => {
    expect(
      make().createAbility(undefined, { permissions: ["report:export"] }).permissions.size,
    ).toBe(0);
  });

  test("unknown, missing and prototype roles fall back to defaultRole", () => {
    const authz = make();
    expect(authz.roleOf({ id: "x", role: "superuser" })).toBe("member");
    expect(authz.roleOf({ id: "x" })).toBe("member");
    expect(authz.roleOf({ id: "x", role: "constructor" })).toBe("member");
    expect(authz.roleOf({ id: "x", role: "guest" })).toBe("member");
    expect(authz.isRole("toString")).toBe(false);
    expect(authz.parseRole("admin")).toBe("admin");
  });

  test("getRole and ctx", () => {
    type Ctx = { lockedPosts: ReadonlySet<string> };
    const authz = defineAuthorization<
      { post: [{ name: "edit"; type: Post; required: true }] },
      { id: string; kind: string },
      Ctx
    >()({
      roles: ["guest", "member"],
      guestRole: "guest",
      defaultRole: "member",
      assignable: [],
      getRole: (user) => user.kind,
      rules: {
        guest: () => ({ post: { edit: () => false } }),
        member: ({ ctx }) => ({
          post: { edit: (p: Post) => !ctx.lockedPosts.has(p.id) },
        }),
      },
    });
    const ability = authz.createAbility(
      { id: "a", kind: "member" },
      { ctx: { lockedPosts: new Set(["p2"]) } },
    );
    expect(ability.can("post.edit", post)).toBe(true);
    expect(ability.can("post.edit", other)).toBe(false);
  });

  test("misconfiguration throws", () => {
    expect(() =>
      defineAuthorization<{ a: ["b"] }>()({
        roles: ["guest", "member"],
        guestRole: "guest",
        // @ts-expect-error not a role
        defaultRole: "owner",
        assignable: [],
        rules: {
          guest: () => ({ a: { b: () => false } }),
          member: () => ({ a: { b: () => true } }),
        },
      }),
    ).toThrow(/defaultRole "owner" is not in roles/);
  });
});

describe("unknown paths (HTTP input)", () => {
  test("checkUnknown and checkRulesAtPath", () => {
    const ability = make().createAbility(alice);
    expect(ability.checkUnknown({ path: "post.edit", data: post })).toEqual({ type: "allowed" });
    expect(ability.checkUnknown({ path: "post.edit", data: other })).toEqual({ type: "denied" });
    expect(ability.checkUnknown({ path: "post.nope" })).toEqual({ type: "unknown_path" });
    expect(ability.checkUnknown({ path: "post.__proto__" })).toEqual({ type: "unknown_path" });
    // A rule that throws on bad data denies.
    expect(ability.checkUnknown({ path: "post.delete", data: null })).toEqual({ type: "denied" });
    expect(checkRulesAtPath({ rules: { a: { b: () => true } }, path: "a.b" })).toEqual({
      type: "allowed",
    });
  });

  test("explain", () => {
    const ability = make().createAbility(alice, { permissions: ["report:export"] });
    expect(ability.explain({ path: "report.export" })).toMatchObject({
      type: "allowed",
      decidedBy: "constant",
      role: "member",
      permissions: ["report:export"],
    });
    expect(ability.explain({ path: "post.edit", data: other })).toMatchObject({
      type: "denied",
      decidedBy: "predicate",
    });
    expect(ability.explain({ path: "post.delete", data: null })).toMatchObject({
      type: "denied",
      decidedBy: "threw",
    });
    expect(ability.explain({ path: "x.y" })).toMatchObject({
      type: "unknown_path",
      decidedBy: "missing",
    });
  });
});

describe("async rules", () => {
  type AsyncDef = {
    post: [
      { name: "edit"; type: Post; required: true },
      { name: "view"; type: Post; required: true },
    ];
  };
  const editors = new Set(["p2"]);
  const lookups: string[] = [];
  const authz = defineAuthorization<AsyncDef>()({
    roles: ["guest", "member"],
    guestRole: "guest",
    defaultRole: "member",
    assignable: [],
    rules: {
      guest: () => ({ post: { edit: () => false, view: () => false } }),
      member: ({ user }, { asyncRule: ar }) => ({
        post: {
          edit: ar(async (p: Post) => {
            lookups.push(p.id);
            return p.authorId === (user as User).id || editors.has(p.id);
          }),
          view: () => true,
        },
      }),
    },
  });

  test("can() throws on an asyncRule without running it", () => {
    lookups.length = 0;
    const ability = authz.createAbility(alice);
    expect(() => ability.can("post.edit", other)).toThrow(AsyncRuleError);
    expect(() => ability.checkUnknown({ path: "post.edit", data: other })).toThrow(AsyncRuleError);
    expect(lookups).toEqual([]);
    // Other paths keep working after the error.
    expect(ability.can("post.view", other)).toBe(true);
  });

  test("canAsync awaits it", async () => {
    const ability = authz.createAbility(alice);
    expect(await ability.canAsync("post.edit", post)).toBe(true);
    expect(await ability.canAsync("post.edit", other)).toBe(true);
    expect(await ability.canAsync("post.edit", { id: "p3", authorId: "bob" })).toBe(false);
    expect(await ability.canAsync("post.view", other)).toBe(true);
  });

  test("checkUnknownAsync / explainAsync: unknown paths and rejections deny", async () => {
    const failing = defineAuthorization<{ a: ["b"] }>()({
      roles: ["guest", "member"],
      guestRole: "guest",
      defaultRole: "member",
      assignable: [],
      rules: {
        guest: () => ({ a: { b: () => false } }),
        member: (_ctx, { asyncRule: ar }) => ({
          a: { b: ar(() => Promise.reject(new Error("db down"))) },
        }),
      },
    }).createAbility(alice);
    expect(await failing.canAsync("a.b")).toBe(false);
    expect(await failing.checkUnknownAsync({ path: "a.b" })).toEqual({ type: "denied" });
    expect(await failing.checkUnknownAsync({ path: "a.zzz" })).toEqual({ type: "unknown_path" });
    expect(await failing.explainAsync({ path: "a.b" })).toMatchObject({
      type: "denied",
      decidedBy: "threw",
    });
  });

  test("an unmarked rule returning a Promise denies and throws", () => {
    const sneaky = defineAuthorization<{ a: [{ name: "b"; type: Post; required: true }] }>()({
      roles: ["guest", "member"],
      guestRole: "guest",
      defaultRole: "member",
      assignable: [],
      rules: {
        guest: () => ({ a: { b: () => false } }),
        // A plain async function is a type error in the rules tree; the guard covers JS callers.
        member: () => ({ a: { b: (async () => false) as unknown as (p: Post) => boolean } }),
      },
    }).createAbility(alice);
    expect(() => sneaky.can("a.b", post)).toThrow(AsyncRuleError);
  });

  test("isAsyncRule and checkRulesAtPathAsync", async () => {
    const rule = asyncRule(async () => true);
    expect(isAsyncRule(rule)).toBe(true);
    expect(isAsyncRule(() => true)).toBe(false);
    expect(await checkRulesAtPathAsync({ rules: { a: { b: rule } }, path: "a.b" })).toEqual({
      type: "allowed",
    });
    expect(() =>
      checkRulesAtPath({ rules: { a: { b: () => Promise.resolve(true) } }, path: "a.b" }),
    ).toThrow(AsyncRuleError);
  });
});
