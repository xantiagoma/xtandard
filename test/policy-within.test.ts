import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, test } from "vitest";

import { within } from "../src/entry-policy.ts";
import { within as withinTemporal } from "../src/entry-policy-temporal.ts";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const HOUR = 3_600_000;

type Post = { createdAt?: unknown; publishedAt?: unknown };

describe("within (zero-dep)", () => {
  test("inside, outside, in the future", () => {
    const rule = within<Post>(2 * HOUR, { now: NOW });
    expect(rule({ createdAt: new Date(NOW - HOUR) })).toBe(true);
    expect(rule({ createdAt: NOW - 2 * HOUR })).toBe(true);
    expect(rule({ createdAt: new Date(NOW - 3 * HOUR).toISOString() })).toBe(false);
    expect(rule({ createdAt: NOW + 1 })).toBe(false);
  });

  test("missing or unparseable values deny", () => {
    const rule = within<Post>(HOUR, { now: NOW });
    expect(rule({})).toBe(false);
    expect(rule({ createdAt: null })).toBe(false);
    expect(rule({ createdAt: "not a date" })).toBe(false);
    expect(rule({ createdAt: new Date("x") })).toBe(false);
  });

  test("another field, now as a function", () => {
    const rule = within<Post>(HOUR, { field: "publishedAt", now: () => NOW });
    expect(rule({ publishedAt: NOW - 1000 })).toBe(true);
  });

  test("async window and now", async () => {
    const rule = within<Post>(Promise.resolve(HOUR), { now: () => Promise.resolve(NOW) });
    expect(await rule({ createdAt: NOW - 1000 })).toBe(true);
    expect(await rule({ createdAt: NOW - 2 * HOUR })).toBe(false);
  });

  test("an invalid window or now is a configuration error", async () => {
    expect(() => within<Post>(-1, { now: NOW })({ createdAt: NOW })).toThrow(RangeError);
    expect(() => within<Post>(HOUR, { now: "nope" })({ createdAt: NOW })).toThrow(RangeError);
    await expect(
      within<Post>(Promise.resolve(Number.NaN), { now: NOW })({ createdAt: NOW }),
    ).rejects.toThrow(RangeError);
  });
});

describe("within (Temporal)", () => {
  test("ISO durations and Temporal values", () => {
    const rule = withinTemporal<Post>("PT2H", { now: Temporal.Instant.fromEpochMilliseconds(NOW) });
    expect(rule({ createdAt: Temporal.Instant.fromEpochMilliseconds(NOW - HOUR) })).toBe(true);
    expect(rule({ createdAt: "2026-12-01T09:00:00Z" })).toBe(false);
    expect(rule({ createdAt: "garbage" })).toBe(false);
  });

  test("calendar units are resolved relative to now", () => {
    const rule = withinTemporal<Post>("P1D", { now: NOW });
    expect(rule({ createdAt: NOW - 23 * HOUR })).toBe(true);
    expect(rule({ createdAt: NOW - 25 * HOUR })).toBe(false);
  });

  test("an async now is awaited", async () => {
    const rule = withinTemporal<Post>(HOUR, { now: () => Promise.resolve(NOW) });
    expect(await rule({ createdAt: NOW - 1000 })).toBe(true);
  });

  test("an invalid window throws", () => {
    expect(() => withinTemporal<Post>("two hours", { now: NOW })({ createdAt: NOW })).toThrow(
      RangeError,
    );
  });
});
