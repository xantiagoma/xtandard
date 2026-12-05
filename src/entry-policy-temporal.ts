/**
 * `within` for Temporal: is `data[field]` inside a time window before "now"? Values are any
 * `DateLike` (`Date`, `Temporal.Instant`, `ZonedDateTime`, `PlainDateTime`, `PlainDate`, epoch
 * ms, ISO string) and windows any `DurationLike` (ms, ISO 8601 durations such as `"PT2H"` or
 * `"P1M"`, `Temporal.Duration`). Composes with the combinators of `@xtandard/lib/policy`.
 *
 * Import from `@xtandard/lib/policy/temporal` (peer: `@js-temporal/polyfill`).
 *
 * @example
 * ```ts
 * import { and, fieldEquals } from "@xtandard/lib/policy";
 * import { within } from "@xtandard/lib/policy/temporal";
 *
 * const canEditComment = (user: User) =>
 *   and<Comment>(fieldEquals(user.id, { field: "authorId" }), within("PT15M"));
 * ```
 *
 * @module policy/temporal
 */
export { within } from "./policy/temporal.ts";
export type { WithinOptions } from "./policy/within.ts";
