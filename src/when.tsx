import * as React from "react";
import { Children, Suspense, isValidElement, type ReactNode } from "react";

/** `T` without `null`, `undefined` and `false`: what {@link When} hands to its children. `0` and `""` stay. */
export type Present<T> = Exclude<T, null | undefined | false>;

/** The value a render function receives: the resolved value, without `null`, `undefined` and `false`. */
export type Resolved<T> = Present<Awaited<T>>;

/** A slot: a node, or a function that renders from the value. */
export type Slot<V> = ReactNode | ((value: V) => ReactNode);

interface WhenBase<T> {
  /**
   * The value to check. Rendered when it is not `null`, `undefined` or `false` (and passes `is`).
   * A Promise (any thenable) makes the component async: it suspends until the promise settles
   * (React 19). The promise must be stable across renders (from a loader, a query, `cache()` or
   * `useMemo`), not created during render.
   */
  value: T;
  /** Shown while a Promise `value` is pending. Wraps the component in its own `<Suspense>`; without it the nearest boundary shows. */
  pending?: ReactNode;
  /**
   * Rendered when a Promise `value` rejects, with the rejection reason. Only the promise's own
   * rejection lands here; errors thrown while rendering still reach your error boundary. Without
   * `catch`, the rejection reaches the error boundary too.
   */
  catch?: Slot<unknown>;
}

/** {@link When} props with a type-guard `is`: `children` receives the narrowed type. */
export interface WhenGuardProps<T, U extends Resolved<T>> extends WhenBase<T> {
  /** Extra condition on the present value. A type guard narrows what `children` receives. */
  is: (value: Resolved<T>) => value is U;
  children?: Slot<U>;
  /** Rendered when the condition fails, with the (resolved) value. */
  fallback?: Slot<Awaited<T>>;
}

/** {@link When} props: `children` renders when `value` is present (and passes `is`). */
export interface WhenProps<T> extends WhenBase<T> {
  /** Extra condition on the present value. */
  is?: (value: Resolved<T>) => boolean;
  children?: Slot<Resolved<T>>;
  /** Rendered when the condition fails, with the (resolved) value. */
  fallback?: Slot<Awaited<T>>;
}

/**
 * {@link Unless} props: the mirror of {@link When}. `children` renders when `value` is missing or
 * fails `is`, and receives the (resolved) value as it is; `fallback` renders when the condition
 * holds and receives the present value.
 */
export interface UnlessProps<T> extends WhenBase<T> {
  is?: (value: Resolved<T>) => boolean;
  children?: Slot<Awaited<T>>;
  fallback?: Slot<Resolved<T>>;
}

/** {@link Unless} props with a type-guard `is`: `fallback` receives the narrowed type. */
export interface UnlessGuardProps<T, U extends Resolved<T>> extends WhenBase<T> {
  is: (value: Resolved<T>) => value is U;
  children?: Slot<Awaited<T>>;
  fallback?: Slot<U>;
}

/** {@link Match} props with a type-guard `is`. */
export interface MatchGuardProps<T, U extends Resolved<T>> {
  value: T;
  is: (value: Resolved<T>) => value is U;
  children?: Slot<U>;
}

/** {@link Match} props: one branch of a {@link Switch}. */
export interface MatchProps<T> {
  /** The value to check, as in {@link When}; a Promise is awaited only when the `Switch` reaches this branch. */
  value: T;
  is?: (value: Resolved<T>) => boolean;
  children?: Slot<Resolved<T>>;
}

/** {@link Switch} props. */
export interface SwitchProps {
  /** `<Match>` elements; the first that matches renders. Other children are ignored. */
  children?: ReactNode;
  /** Rendered when no `<Match>` matches. */
  fallback?: ReactNode;
  /** Shown while a branch's Promise is pending (own `<Suspense>`). */
  pending?: ReactNode;
  /** Rendered when a branch's Promise rejects, with the reason. */
  catch?: Slot<unknown>;
}

type AnyProps = {
  value: unknown;
  is?: (value: unknown) => boolean;
  not?: boolean;
  children?: Slot<unknown>;
  fallback?: Slot<unknown>;
  pending?: ReactNode;
  catch?: Slot<unknown>;
};

type Settled = { ok: true; value: unknown } | { ok: false; reason: unknown };

const settled = new WeakMap<object, Settled>();
const gates = new WeakMap<object, Promise<void>>();

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value != null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined && value !== false;
}

function renderSlot(slot: Slot<unknown> | undefined, value: unknown): ReactNode {
  return typeof slot === "function" ? slot(value) : (slot ?? null);
}

/**
 * Suspend until `promise` settles, then report how. React's `use()` is given a gate promise
 * that never rejects, so a rejection is reported here (for `catch`) instead of being thrown.
 */
function settle(promise: PromiseLike<unknown>): Settled {
  const known = settled.get(promise);
  if (known) return known;
  const use = (React as unknown as { use?: (usable: PromiseLike<unknown>) => unknown }).use;
  if (typeof use !== "function") {
    throw new Error(
      "@xtandard/lib/react: <When>, <Match> and <Switch> need React 19 (React.use) for a Promise value.",
    );
  }
  let gate = gates.get(promise);
  if (!gate) {
    gate = Promise.resolve(promise).then(
      (value) => void settled.set(promise, { ok: true, value }),
      (reason: unknown) => void settled.set(promise, { ok: false, reason }),
    );
    gates.set(promise, gate);
  }
  use(gate);
  return settled.get(promise)!;
}

function holds(props: Pick<AnyProps, "is">, value: unknown): boolean {
  return isPresent(value) && (props.is === undefined || props.is(value));
}

function decide(props: AnyProps, value: unknown): ReactNode {
  const hit = holds(props, value);
  return renderSlot((props.not ? !hit : hit) ? props.children : props.fallback, value);
}

function rejected(props: Pick<AnyProps, "catch">, reason: unknown): ReactNode {
  if (props.catch === undefined) throw reason;
  return renderSlot(props.catch, reason);
}

function WhenAsync(props: AnyProps): ReactNode {
  const result = settle(props.value as PromiseLike<unknown>);
  return result.ok ? decide(props, result.value) : rejected(props, result.reason);
}

function suspense(pending: ReactNode | undefined, node: ReactNode): ReactNode {
  return pending === undefined ? node : <Suspense fallback={pending}>{node}</Suspense>;
}

/**
 * Render `children` when `value` is present: not `null`, `undefined` or `false` (`0` and `""`
 * count as present), and passing `is` if given. A render-function child receives the value with
 * those types removed, or narrowed by a type-guard `is`.
 *
 * Sync/async-adaptive: a plain value renders synchronously (no hooks, React 18 or 19); a Promise
 * value suspends until it settles (React 19 `use`), with optional `pending` and `catch`.
 *
 * @example
 * ```tsx
 * <When value={user} fallback={<Login />}>{(u) => <p>Hi {u.name}</p>}</When>
 * <When value={user} is={(u): u is Admin => u.role === "admin"}>{(a) => a.perms}</When>
 * <When value={userPromise} pending={<Spinner />} catch={(e) => <Oops error={e} />}>{(u) => u.name}</When>
 * ```
 *
 * For the inverse ("render this when there is no user") use {@link Unless}.
 */
export function When<T, U extends Resolved<T>>(props: WhenGuardProps<T, U>): ReactNode;
export function When<T>(props: WhenProps<T>): ReactNode;
export function When(props: AnyProps): ReactNode {
  if (!isThenable(props.value)) return decide(props, props.value);
  return suspense(props.pending, <WhenAsync {...props} />);
}

/**
 * The mirror of {@link When}: render `children` when `value` is missing (`null`, `undefined` or
 * `false`) or fails `is`. `fallback` renders when the condition holds and receives the present
 * value (narrowed by a type-guard `is`). Same Promise support as `When` (`pending`, `catch`).
 *
 * @example
 * ```tsx
 * <Unless value={user}><Login /></Unless>
 * <Unless value={user} fallback={(u) => <p>Hi {u.name}</p>}><Login /></Unless>
 * ```
 */
export function Unless<T, U extends Resolved<T>>(props: UnlessGuardProps<T, U>): ReactNode;
export function Unless<T>(props: UnlessProps<T>): ReactNode;
export function Unless(props: AnyProps): ReactNode {
  return When({ ...props, not: true } as unknown as WhenProps<unknown>);
}

/**
 * One branch of a {@link Switch}. On its own it renders like {@link When} without a fallback.
 */
export function Match<T, U extends Resolved<T>>(props: MatchGuardProps<T, U>): ReactNode;
export function Match<T>(props: MatchProps<T>): ReactNode;
export function Match(props: AnyProps): ReactNode {
  return When({ value: props.value, is: props.is, children: props.children } as WhenProps<unknown>);
}

function SwitchBody(props: SwitchProps): ReactNode {
  for (const child of Children.toArray(props.children)) {
    if (!isValidElement(child) || child.type !== Match) continue;
    const branch = child.props as AnyProps;
    let value = branch.value;
    if (isThenable(value)) {
      const result = settle(value);
      if (!result.ok) return rejected(props, result.reason);
      value = result.value;
    }
    if (holds(branch, value)) return renderSlot(branch.children, value);
  }
  return props.fallback ?? null;
}

/**
 * Render the first `<Match>` child that matches, or `fallback`. Branches are checked in order
 * and a branch's Promise is awaited only when the switch reaches it (short-circuit).
 *
 * @example
 * ```tsx
 * <Switch fallback={<Empty />}>
 *   <Match value={error}>{(e) => <ErrorBox error={e} />}</Match>
 *   <Match value={isLoading}><Spinner /></Match>
 *   <Match value={data} is={(d) => d.items.length > 0}>{(d) => <List items={d.items} />}</Match>
 * </Switch>
 * ```
 */
export function Switch(props: SwitchProps): ReactNode {
  return suspense(props.pending, <SwitchBody {...props} />);
}
