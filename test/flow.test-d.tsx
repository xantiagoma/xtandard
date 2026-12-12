/**
 * Compile-time inference assertions for `When` / `Switch` / `Match` (`@xtandard/lib/react/flow`).
 * Statically type-checked by `tsc --noEmit`, not run.
 */
import type { Equal, Expect } from "type-testing";

import {
  When,
  Unless,
  Switch,
  Match,
  type Present,
  type Resolved,
} from "../src/entry-react-flow.ts";

type User = { name: string; role: "admin" | "member" };
type Admin = User & { role: "admin" };

/** `exact<E>()(v)` compiles only when `v`'s type is exactly `E`. */
const exact =
  <E,>() =>
  <V,>(_value: V, ..._mismatch: Equal<V, E> extends true ? [] : [expected: E, got: V]) =>
    null;

declare const maybeUser: User | null | undefined;
declare const flag: boolean;
declare const count: number;
declare const userPromise: Promise<User | null>;

export type PresentDropsNullish = Expect<Equal<Present<User | null | undefined | false>, User>>;
export type PresentKeepsZero = Expect<Equal<Present<0 | "" | null>, 0 | "">>;
export type ResolvedAwaits = Expect<Equal<Resolved<Promise<User | null>>, User>>;

export const cases = (
  <>
    {/* present value: null/undefined removed */}
    <When value={maybeUser}>{(u) => exact<User>()(u)}</When>
    {/* boolean: false removed, so the child sees `true` */}
    <When value={flag}>{(v) => exact<true>()(v)}</When>
    {/* number stays number (0 is present) */}
    <When value={count}>{(n) => exact<number>()(n)}</When>
    {/* fallback receives the unnarrowed value */}
    <When value={maybeUser} fallback={(v) => exact<User | null | undefined>()(v)}>
      x
    </When>
    {/* type guard narrows */}
    <When value={maybeUser} is={(u): u is Admin => u.role === "admin"}>
      {(a) => exact<Admin>()(a)}
    </When>
    {/* plain predicate does not narrow; its parameter is already present */}
    <When value={maybeUser} is={(u) => exact<User>()(u) === null}>
      {(u) => exact<User>()(u)}
    </When>
    {/* Unless: children get the raw value, fallback the present one */}
    <Unless value={maybeUser} fallback={(u) => exact<User>()(u)}>
      {(v) => exact<User | null | undefined>()(v)}
    </Unless>
    {/* Unless with a guard: fallback gets the narrowed type */}
    <Unless
      value={maybeUser}
      is={(u): u is Admin => u.role === "admin"}
      fallback={(a) => exact<Admin>()(a)}
    >
      {(v) => exact<User | null | undefined>()(v)}
    </Unless>
    <Unless value={userPromise} pending="…" fallback={(u) => exact<User>()(u)}>
      {(v) => exact<User | null>()(v)}
    </Unless>
    {/* Promise value: the child gets the resolved, present value */}
    <When value={userPromise} pending="…" catch={(e) => exact<unknown>()(e)}>
      {(u) => exact<User>()(u)}
    </When>
    <When value={userPromise} fallback={(v) => exact<User | null>()(v)}>
      x
    </When>
    <Switch fallback="none" pending="…" catch={(e) => exact<unknown>()(e)}>
      <Match value={maybeUser}>{(u) => exact<User>()(u)}</Match>
      <Match value={userPromise} is={(u): u is Admin => u.role === "admin"}>
        {(a) => exact<Admin>()(a)}
      </Match>
    </Switch>
    <When value={maybeUser} is={(u): u is Admin => u.role === "admin"}>
      {/* @ts-expect-error the child of a guarded When is Admin, not a string */}
      {(a) => exact<string>()(a)}
    </When>
    {/* a function value is passed through as is */}
    <When value={(() => 1) as () => number}>{(fn) => exact<() => number>()(fn)}</When>
    {/* @ts-expect-error `not` was replaced by <Unless> */}
    <When value={maybeUser} not>
      x
    </When>
  </>
);
