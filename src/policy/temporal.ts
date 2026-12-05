import type { MaybePromise } from "../types.ts";
import type { RulePredicateMaybeAsync, RulePredicateSync } from "./combinators.ts";
import type { WithinOptions } from "./within.ts";

import { type DateLike, toInstant } from "../datetime-utils.ts";
import { type DurationLike, durationToMs } from "../duration-utils.ts";
import { tryCatchSync } from "../try-catch.ts";
import { createWithin } from "./within.ts";

const withinTemporal = createWithin<DateLike, DurationLike>({
  name: "within",
  instantMs: (value) => {
    const [instant] = tryCatchSync(() => toInstant(value as DateLike));
    return instant === null ? undefined : instant.epochMilliseconds;
  },
  nowMs: (value) => toInstant(value).epochMilliseconds,
  windowMs: (window, nowMs) => durationToMs(window, { relativeTo: nowMs }),
});

/**
 * True when `data[field]` (default `"createdAt"`) lies within `window` before "now":
 * `0 <= now - value <= window`. Values are any `DateLike` (`Date`, `Temporal.Instant`,
 * `ZonedDateTime`, `PlainDateTime`, `PlainDate`, epoch ms, ISO string); the window is any
 * `DurationLike` (ms, an ISO 8601 duration such as `"PT2H"`, or a `Temporal.Duration`).
 * Calendar units (`"P1M"`) are resolved relative to "now". A missing or unparseable value denies;
 * an invalid window or `now` is a configuration error and throws (or rejects, when async).
 *
 * Async when the window or `now` is a Promise.
 *
 * @example
 * ```ts
 * import { within } from "@xtandard/lib/policy/temporal";
 *
 * const editable = within<Comment>("PT15M");
 * const thisMonth = within<Invoice>("P1M", { field: "issuedAt", now: () => Temporal.Now.instant() });
 * ```
 */
export function within<TData extends object>(
  window: DurationLike,
  options?: WithinOptions<TData, DateLike>,
): RulePredicateSync<TData>;
export function within<TData extends object>(
  window: MaybePromise<DurationLike>,
  options?: WithinOptions<TData, MaybePromise<DateLike>>,
): RulePredicateMaybeAsync<TData>;
export function within(
  window: MaybePromise<DurationLike>,
  options?: WithinOptions<any, MaybePromise<DateLike>>,
): RulePredicateMaybeAsync<any> {
  return withinTemporal(window, options);
}
