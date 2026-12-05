import { describe, expect, test } from "vitest";

import {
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
} from "../src/entry-policy.ts";

/** A rule that records its calls, answering `value` (or a Promise of it). */
const spy =
  (value: boolean, log: string[], name: string, async = false) =>
  () => {
    log.push(name);
    return async ? Promise.resolve(value) : value;
  };

const isPromiseLike = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { then?: unknown }).then === "function";

describe("and / or", () => {
  test("constants", () => {
    expect(and(true, true)(undefined)).toBe(true);
    expect(and(true, false, true)(undefined)).toBe(false);
    expect(and()(undefined)).toBe(true);
    expect(or(false, true)(undefined)).toBe(true);
    expect(or(false, false)(undefined)).toBe(false);
    expect(or()(undefined)).toBe(false);
  });

  test("predicates get the data", () => {
    expect(
      and<number>(
        (n) => n > 1,
        (n) => n < 5,
      )(3),
    ).toBe(true);
    expect(
      or<number>(
        (n) => n > 10,
        (n) => n === 3,
      )(3),
    ).toBe(true);
  });

  test("all-sync rules stay synchronous", () => {
    expect(isPromiseLike(and(true, () => true)(undefined))).toBe(false);
    expect(isPromiseLike(or(false, () => false)(undefined))).toBe(false);
  });

  test("sync short-circuit", () => {
    const log: string[] = [];
    expect(and(spy(true, log, "a"), spy(false, log, "b"), spy(true, log, "c"))(undefined)).toBe(
      false,
    );
    expect(log).toEqual(["a", "b"]);
    log.length = 0;
    expect(or(spy(false, log, "a"), spy(true, log, "b"), spy(true, log, "c"))(undefined)).toBe(
      true,
    );
    expect(log).toEqual(["a", "b"]);
  });

  test("async: one rule at a time, in order, and short-circuits", async () => {
    const log: string[] = [];
    const result = and(
      spy(true, log, "a"),
      spy(true, log, "b", true),
      spy(false, log, "c", true),
      spy(true, log, "d"),
    )(undefined);
    expect(isPromiseLike(result)).toBe(true);
    // Only the rules up to the first Promise ran synchronously.
    expect(log).toEqual(["a", "b"]);
    expect(await result).toBe(false);
    expect(log).toEqual(["a", "b", "c"]);
  });

  test("async or short-circuits on the first true", async () => {
    const log: string[] = [];
    const result = or(
      spy(false, log, "a", true),
      spy(true, log, "b", true),
      spy(true, log, "c"),
    )(undefined);
    expect(await result).toBe(true);
    expect(log).toEqual(["a", "b"]);
  });

  test("a pending constant (Promise) is awaited", async () => {
    expect(await and(true, Promise.resolve(false))(undefined)).toBe(false);
    expect(await or(false, Promise.resolve(true))(undefined)).toBe(true);
  });

  test("an iterable source is re-iterated on every check", () => {
    const rules = [true, (n: number) => n > 2];
    const check = and<number>(rules);
    expect(check(3)).toBe(true);
    expect(check(1)).toBe(false);
    expect(check(5)).toBe(true);
  });

  test("a generator source is lazy and short-circuits", () => {
    const log: string[] = [];
    function* rules() {
      log.push("first");
      yield false;
      log.push("second");
      yield true;
    }
    expect(and({ [Symbol.iterator]: rules })(undefined)).toBe(false);
    expect(log).toEqual(["first"]);
  });

  test("an async iterable source", async () => {
    async function* rules() {
      yield false;
      yield (n: number) => n > 1;
    }
    expect(await or<number>({ [Symbol.asyncIterator]: rules })(2)).toBe(true);
    expect(await or<number>({ [Symbol.asyncIterator]: rules })(0)).toBe(false);
  });

  test("a bare async iterator source", async () => {
    async function* rules() {
      yield true;
      yield false;
    }
    expect(await and(rules() as AsyncIterator<boolean>)(undefined)).toBe(false);
  });

  test("a bare iterator is consumed by the first check", () => {
    const check = or([false, true][Symbol.iterator]());
    expect(check(undefined)).toBe(true);
    expect(check(undefined)).toBe(false);
  });

  test("a rejected rule rejects the check", async () => {
    await expect(and(() => Promise.reject(new Error("db down")))(undefined)).rejects.toThrow(
      "db down",
    );
  });
});

describe("not / none", () => {
  test("sync and async", async () => {
    expect(not(false)(undefined)).toBe(true);
    expect(not<number>((n) => n > 1)(2)).toBe(false);
    expect(await not(() => Promise.resolve(false))(undefined)).toBe(true);
    expect(none(false, false)(undefined)).toBe(true);
    expect(none(false, true)(undefined)).toBe(false);
    expect(await none(false, () => Promise.resolve(true))(undefined)).toBe(false);
  });
});

describe("atLeast / atMost / exactly / xor", () => {
  test("atLeast", () => {
    expect(atLeast(2, true, false, true)(undefined)).toBe(true);
    expect(atLeast(2, true, false, false)(undefined)).toBe(false);
    expect(atLeast(0)(undefined)).toBe(true);
  });

  test("atLeast stops once the minimum is reached or out of reach", () => {
    const log: string[] = [];
    expect(atLeast(1, spy(true, log, "a"), spy(true, log, "b"))(undefined)).toBe(true);
    expect(log).toEqual(["a"]);
    log.length = 0;
    expect(
      atLeast(2, spy(false, log, "a"), spy(false, log, "b"), spy(true, log, "c"))(undefined),
    ).toBe(false);
    expect(log).toEqual(["a", "b"]);
  });

  test("atLeast async stays sequential", async () => {
    const log: string[] = [];
    const result = atLeast(
      2,
      spy(true, log, "a", true),
      spy(true, log, "b", true),
      spy(true, log, "c", true),
    )(undefined);
    expect(await result).toBe(true);
    expect(log).toEqual(["a", "b"]);
  });

  test("atMost and exactly", async () => {
    expect(atMost(1, true, false, false)(undefined)).toBe(true);
    expect(atMost(1, true, true, false)(undefined)).toBe(false);
    expect(exactly(2, true, true, false)(undefined)).toBe(true);
    expect(exactly(2, true, true, true)(undefined)).toBe(false);
    expect(await exactly(1, () => Promise.resolve(true), false)(undefined)).toBe(true);
  });

  test("xor is exactly one", async () => {
    expect(xor(true, false)(undefined)).toBe(true);
    expect(xor(false, true, false)(undefined)).toBe(true);
    expect(xor(true, true)(undefined)).toBe(false);
    expect(xor(false, false)(undefined)).toBe(false);
    expect(await xor(() => Promise.resolve(true), true)(undefined)).toBe(false);
  });

  test("xor stops at the second passing rule", () => {
    const log: string[] = [];
    expect(xor(spy(true, log, "a"), spy(true, log, "b"), spy(true, log, "c"))(undefined)).toBe(
      false,
    );
    expect(log).toEqual(["a", "b"]);
  });

  test("invalid counts throw at construction", () => {
    expect(() => atLeast(-1, true)).toThrow(RangeError);
    expect(() => atMost(1.5, true)).toThrow(RangeError);
    expect(() => exactly(Number.NaN, true)).toThrow(RangeError);
  });
});

describe("when / unless", () => {
  test("when", async () => {
    const log: string[] = [];
    expect(when(spy(false, log, "cond"), spy(true, log, "rule"))(undefined)).toBe(false);
    expect(log).toEqual(["cond"]);
    expect(when<number>(true, (n) => n > 5)(10)).toBe(true);
    expect(await when(() => Promise.resolve(true), false)(undefined)).toBe(false);
  });

  test("unless", async () => {
    expect(unless(true, true)(undefined)).toBe(false);
    expect(unless<number>(false, (n) => n > 5)(10)).toBe(true);
    expect(await unless(() => Promise.resolve(false), true)(undefined)).toBe(true);
  });
});

describe("fieldEquals", () => {
  type Post = { ownerId: string | null };
  test("strict equality; null/undefined never match", async () => {
    expect(fieldEquals<Post, "ownerId">("u1", { field: "ownerId" })({ ownerId: "u1" })).toBe(true);
    expect(fieldEquals<Post, "ownerId">("u1", { field: "ownerId" })({ ownerId: "u2" })).toBe(false);
    expect(fieldEquals<Post, "ownerId">(null, { field: "ownerId" })({ ownerId: null })).toBe(false);
    expect(
      await fieldEquals<Post, "ownerId">(Promise.resolve("u1"), { field: "ownerId" })({
        ownerId: "u1",
      }),
    ).toBe(true);
  });
});

describe("hasRole", () => {
  test("one role, many roles, no user", async () => {
    expect(hasRole({ role: "admin" }, "admin")).toBe(true);
    expect(hasRole({ role: "user" }, ["admin", "user"])).toBe(true);
    expect(hasRole({ role: "user" }, new Set(["admin"]))).toBe(false);
    expect(hasRole(undefined, "admin")).toBe(false);
    async function* roles() {
      yield "admin";
      yield "user";
    }
    expect(await hasRole({ role: "user" }, roles())).toBe(true);
    expect(await hasRole(undefined, roles())).toBe(false);
  });
});
