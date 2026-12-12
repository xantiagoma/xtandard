import { describe, test, expect, vi } from "vitest";
import { Component, Suspense, type ReactNode } from "react";
import { render } from "vitest-browser-react";
import { When, Unless, Switch, Match } from "../src/flow.tsx";

type User = { name: string; role: "admin" | "member" };

class Boundary extends Component<{ children?: ReactNode }, { error?: unknown }> {
  override state: { error?: unknown } = {};
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render() {
    return this.state.error === undefined ? (
      this.props.children
    ) : (
      <p>boundary: {String(this.state.error)}</p>
    );
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("When (sync)", () => {
  test("renders children for present values, including 0 and empty string", async () => {
    const screen = await render(
      <div>
        <When value={0}>{(n) => <span>zero:{n}</span>}</When>
        <When value="">{(s) => <span>empty:[{s}]</span>}</When>
        <When value={true}>
          <span>yes</span>
        </When>
      </div>,
    );
    await expect.element(screen.getByText("zero:0")).toBeInTheDocument();
    await expect.element(screen.getByText("empty:[]")).toBeInTheDocument();
    await expect.element(screen.getByText("yes")).toBeInTheDocument();
  });

  test("renders fallback for null, undefined and false, with the value", async () => {
    const screen = await render(
      <div>
        <When value={null} fallback={<span>none</span>}>
          <span>never</span>
        </When>
        <When
          value={undefined as string | undefined}
          fallback={(v) => <span>got:{String(v)}</span>}
        >
          <span>never</span>
        </When>
        <When value={false}>
          <span>never</span>
        </When>
      </div>,
    );
    await expect.element(screen.getByText("none")).toBeInTheDocument();
    await expect.element(screen.getByText("got:undefined")).toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("never");
  });

  test("is narrows with a type guard and filters with a predicate", async () => {
    const admin: User = { name: "Ana", role: "admin" };
    const member: User = { name: "Leo", role: "member" };
    const isAdmin = (u: User): u is User & { role: "admin" } => u.role === "admin";
    const screen = await render(
      <div>
        <When value={admin} is={isAdmin}>
          {(a) => <span>admin:{a.name}</span>}
        </When>
        <When value={member} is={isAdmin} fallback={(u) => <span>not admin:{u.name}</span>}>
          {(a) => <span>admin:{a.name}</span>}
        </When>
        <When value={12} is={(n) => n > 10}>
          {(n) => <span>big:{n}</span>}
        </When>
      </div>,
    );
    await expect.element(screen.getByText("admin:Ana")).toBeInTheDocument();
    await expect.element(screen.getByText("not admin:Leo")).toBeInTheDocument();
    await expect.element(screen.getByText("big:12")).toBeInTheDocument();
  });

  test("Unless renders children when the value is missing, fallback with the present value", async () => {
    const admin: User = { name: "Ana", role: "admin" };
    const member: User = { name: "Leo", role: "member" };
    const isAdmin = (u: User): u is User & { role: "admin" } => u.role === "admin";
    const screen = await render(
      <div>
        <Unless value={null}>
          <span>logged out</span>
        </Unless>
        <Unless value="ana" fallback={(name) => <span>hi {name}</span>}>
          <span>logged out 2</span>
        </Unless>
        <Unless value={member} is={isAdmin}>
          {(u) => <span>not admin:{u.name}</span>}
        </Unless>
        <Unless value={admin} is={isAdmin} fallback={(a) => <span>admin:{a.name}</span>}>
          <span>never</span>
        </Unless>
      </div>,
    );
    await expect.element(screen.getByText("logged out")).toBeInTheDocument();
    await expect.element(screen.getByText("hi ana")).toBeInTheDocument();
    await expect.element(screen.getByText("not admin:Leo")).toBeInTheDocument();
    await expect.element(screen.getByText("admin:Ana")).toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("logged out 2");
    expect(screen.container.textContent).not.toContain("never");
  });

  test("Unless with a Promise value", async () => {
    const screen = await render(
      <Unless value={Promise.resolve(null)} pending={<span>loading…</span>}>
        <span>nobody yet</span>
      </Unless>,
    );
    await expect.element(screen.getByText("nobody yet")).toBeInTheDocument();
  });

  test("a function value is passed through, not called", async () => {
    const getLabel = vi.fn(() => "label");
    const screen = await render(<When value={getLabel}>{(fn) => <span>{fn()}</span>}</When>);
    await expect.element(screen.getByText("label")).toBeInTheDocument();
    expect(getLabel).toHaveBeenCalledTimes(1);
  });

  test("is is not called for a missing value", async () => {
    const is = vi.fn(() => true);
    await render(
      <When value={null as number | null} is={is}>
        <span>x</span>
      </When>,
    );
    expect(is).not.toHaveBeenCalled();
  });
});

describe("Switch / Match (sync)", () => {
  test("renders the first matching branch", async () => {
    const screen = await render(
      <Switch fallback={<span>empty</span>}>
        <Match value={null as Error | null}>{(e) => <span>error:{e.message}</span>}</Match>
        <Match value={false}>
          <span>loading</span>
        </Match>
        <Match value={{ items: [1, 2] }} is={(d) => d.items.length > 0}>
          {(d) => <span>items:{d.items.length}</span>}
        </Match>
        <Match value={true}>
          <span>later branch</span>
        </Match>
      </Switch>,
    );
    await expect.element(screen.getByText("items:2")).toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("later branch");
  });

  test("renders fallback when nothing matches and skips conditional non-elements", async () => {
    const show = false;
    const screen = await render(
      <Switch fallback={<span>empty</span>}>
        {show && <Match value={true}>shown</Match>}
        <Match value={null}>
          <span>never</span>
        </Match>
        plain text is ignored
      </Switch>,
    );
    await expect.element(screen.getByText("empty")).toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("plain text");
  });

  test("Match on its own renders like When", async () => {
    const screen = await render(<Match value="solo">{(s) => <span>{s}</span>}</Match>);
    await expect.element(screen.getByText("solo")).toBeInTheDocument();
  });
});

describe("When (async)", () => {
  test("shows pending, then renders the resolved value", async () => {
    const d = deferred<User | null>();
    const screen = await render(
      <When value={d.promise} pending={<span>loading…</span>} fallback={<span>nobody</span>}>
        {(u) => <span>hi {u.name}</span>}
      </When>,
    );
    await expect.element(screen.getByText("loading…")).toBeInTheDocument();
    d.resolve({ name: "Ana", role: "admin" });
    await expect.element(screen.getByText("hi Ana")).toBeInTheDocument();
  });

  test("a promise resolving to null renders the fallback", async () => {
    const screen = await render(
      <When
        value={Promise.resolve(null)}
        pending={<span>loading…</span>}
        fallback={<span>nobody</span>}
      >
        <span>never</span>
      </When>,
    );
    await expect.element(screen.getByText("nobody")).toBeInTheDocument();
  });

  test("without pending it suspends to the nearest boundary", async () => {
    const d = deferred<string>();
    const screen = await render(
      <Suspense fallback={<span>outer</span>}>
        <When value={d.promise}>{(s) => <span>{s}</span>}</When>
      </Suspense>,
    );
    await expect.element(screen.getByText("outer")).toBeInTheDocument();
    d.resolve("done");
    await expect.element(screen.getByText("done")).toBeInTheDocument();
  });

  test("catch renders the rejection reason", async () => {
    const d = deferred<string>();
    const screen = await render(
      <When
        value={d.promise}
        pending={<span>loading…</span>}
        catch={(e) => <span>failed:{String(e)}</span>}
      >
        {(s) => <span>{s}</span>}
      </When>,
    );
    d.reject("boom");
    await expect.element(screen.getByText("failed:boom")).toBeInTheDocument();
  });

  test("without catch the rejection reaches the error boundary", async () => {
    const d = deferred<string>();
    const screen = await render(
      <Boundary>
        <When value={d.promise} pending={<span>loading…</span>}>
          {(s) => <span>{s}</span>}
        </When>
      </Boundary>,
    );
    d.reject("boom");
    await expect.element(screen.getByText("boundary: boom")).toBeInTheDocument();
  });

  test("catch does not swallow errors thrown by children", async () => {
    const screen = await render(
      <Boundary>
        <When
          value={Promise.resolve("ok")}
          pending={<span>loading…</span>}
          catch={<span>caught</span>}
        >
          {() => {
            throw "render bug";
          }}
        </When>
      </Boundary>,
    );
    await expect.element(screen.getByText("boundary: render bug")).toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("caught");
  });
});

describe("Switch (async)", () => {
  test("awaits branches in order and short-circuits", async () => {
    const then = vi.fn();
    // oxlint-disable-next-line unicorn/no-thenable -- a spy thenable proves the branch is never awaited
    const neverAsked = { then } as unknown as PromiseLike<string>;
    const screen = await render(
      <Switch pending={<span>loading…</span>}>
        <Match value={Promise.resolve(null)}>
          <span>first</span>
        </Match>
        <Match value={Promise.resolve({ n: 2 })}>{(v) => <span>second:{v.n}</span>}</Match>
        <Match value={neverAsked}>
          <span>third</span>
        </Match>
      </Switch>,
    );
    await expect.element(screen.getByText("second:2")).toBeInTheDocument();
    expect(then).not.toHaveBeenCalled();
  });

  test("catch on Switch renders a branch's rejection", async () => {
    const screen = await render(
      <Switch pending={<span>loading…</span>} catch={(e) => <span>switch failed:{String(e)}</span>}>
        <Match value={Promise.reject(new Error("nope"))}>
          <span>never</span>
        </Match>
      </Switch>,
    );
    await expect.element(screen.getByText("switch failed:Error: nope")).toBeInTheDocument();
  });
});
