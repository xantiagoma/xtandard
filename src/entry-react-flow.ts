/**
 * Declarative conditional rendering for React: `When`, `Unless`, `Switch` and `Match`. Render functions receive
 * the value with `null`/`undefined`/`false` removed (or narrowed by a type guard), and a Promise value
 * suspends until it settles (sync/async-adaptive). Only peer: `react` (18 or 19; Promise values need 19).
 *
 * Import from `@xtandard/lib/react/flow` (also re-exported by `@xtandard/lib/react`).
 *
 * @module react/flow
 */

export { When, Unless, Switch, Match } from "./flow.tsx";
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
} from "./flow.tsx";
