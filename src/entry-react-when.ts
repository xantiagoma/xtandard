/**
 * Declarative conditional rendering for React: `When`, `Unless`, `Switch` and `Match`. Render functions receive
 * the value with `null`/`undefined`/`false` removed (or narrowed by a type guard), and a Promise value
 * suspends until it settles (sync/async-adaptive). Only peer: `react` (18 or 19; Promise values need 19).
 *
 * Import from `@xtandard/lib/react/when` (also re-exported by `@xtandard/lib/react`).
 *
 * @module react/when
 */

export { When, Unless, Switch, Match } from "./when.tsx";
export type {
  Present,
  Resolved,
  Slot,
  WhenProps,
  WhenGuardProps,
  UnlessProps,
  UnlessGuardProps,
  MatchProps,
  MatchGuardProps,
  SwitchProps,
} from "./when.tsx";
