import type { MaybePromise } from "../types.ts";
import type { RulePredicateMaybeAsync, RulePredicateSync } from "./combinators.ts";

import { isPromise } from "../is-promise.ts";

/** An instant without Temporal: a `Date`, epoch milliseconds, or a string `Date.parse` accepts. */
export type InstantInput = Date | number | string;

/** Options of {@link within}. */
export interface WithinOptions<TData, TNow> {
  /** The field holding the instant to test. Default `"createdAt"`. */
  field?: keyof TData & string;
  /** "Now", or a function returning it, evaluated on every check. Default `Date.now()`. */
  now?: TNow | (() => TNow);
}

/** @internal How a `within` flavour reads instants and windows. */
export interface WithinCodec<TInstant, TWindow> {
  name: string;
  /** Epoch ms of a data value, or `undefined` when it is not an instant (→ the rule denies). */
  instantMs(value: unknown): number | undefined;
  /** Epoch ms of the configured "now"; throws on an invalid value (a configuration error). */
  nowMs(value: TInstant): number;
  /** The window in ms, relative to "now"; throws on an invalid value (a configuration error). */
  windowMs(window: TWindow, nowMs: number): number;
}

/** @internal Shared by `within` here and in `@xtandard/lib/policy/temporal`. */
export const createWithin =
  <TInstant, TWindow>(codec: WithinCodec<TInstant, TWindow>) =>
  (
    window: MaybePromise<TWindow>,
    options: WithinOptions<any, MaybePromise<TInstant>> = {},
  ): RulePredicateMaybeAsync<Record<string, unknown>> => {
    const field = options.field ?? "createdAt";
    const decide = (valueMs: number, now: TInstant | undefined, resolved: TWindow): boolean => {
      const nowMs = now === undefined ? Date.now() : codec.nowMs(now);
      const age = nowMs - valueMs;
      return age >= 0 && age <= codec.windowMs(resolved, nowMs);
    };
    return (data) => {
      const value = data[field];
      if (value === null || value === undefined) return false;
      const valueMs = codec.instantMs(value);
      if (valueMs === undefined) return false;
      const now =
        typeof options.now === "function" ? (options.now as () => unknown)() : options.now;
      if (isPromise(now) || isPromise(window)) {
        return Promise.all([now, window]).then(([resolvedNow, resolvedWindow]) =>
          decide(valueMs, resolvedNow as TInstant | undefined, resolvedWindow as TWindow),
        );
      }
      return decide(valueMs, now as TInstant | undefined, window as TWindow);
    };
  };

const epochMs = (value: unknown): number | undefined => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? undefined : ms;
  }
  return undefined;
};

const withinMs = createWithin<InstantInput, number>({
  name: "within",
  instantMs: epochMs,
  nowMs: (value) => {
    const ms = epochMs(value);
    if (ms === undefined) throw new RangeError(`within: invalid "now": ${String(value)}`);
    return ms;
  },
  windowMs: (window) => {
    if (typeof window !== "number" || !(window >= 0)) {
      throw new RangeError(
        `within: the window must be a non-negative number of ms, got ${String(window)}`,
      );
    }
    return window;
  },
});

/**
 * True when `data[field]` (default `"createdAt"`) lies within `windowMs` milliseconds before
 * "now": `0 <= now - value <= windowMs`. Zero dependencies: values are `Date`s, epoch ms or
 * strings `Date.parse` accepts. A missing or unparseable value denies; an invalid window or
 * `now` is a configuration error and throws. For Temporal values and ISO durations (`"PT2H"`,
 * `"P1M"`), use `within` from `@xtandard/lib/policy/temporal`.
 *
 * Async when the window or `now` is a Promise.
 *
 * @example
 * ```ts
 * const editable = within<Comment>(15 * 60_000); // created in the last 15 minutes
 * const recent = within<Post>(86_400_000, { field: "publishedAt", now: () => clock.now() });
 * ```
 */
export function within<TData extends object>(
  windowMs: number,
  options?: WithinOptions<TData, InstantInput>,
): RulePredicateSync<TData>;
export function within<TData extends object>(
  windowMs: MaybePromise<number>,
  options?: WithinOptions<TData, MaybePromise<InstantInput>>,
): RulePredicateMaybeAsync<TData>;
export function within(
  windowMs: MaybePromise<number>,
  options?: WithinOptions<any, MaybePromise<InstantInput>>,
): RulePredicateMaybeAsync<any> {
  return withinMs(windowMs, options);
}
