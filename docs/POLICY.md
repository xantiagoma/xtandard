# Policy: authorization rules

Authorization rules as small, composable predicates, and a typed role/permission layer on top of
[permix](https://permix.letstri.dev), and a relationship (ReBAC) checker. Four subpaths:

- **`@xtandard/lib/policy`**: the combinators (`and`, `or`, `not`, `none`, `atLeast`, `atMost`,
  `exactly`, `xor`, `when`, `unless`) and attribute helpers (`fieldEquals`, `within`, `hasRole`).
  Zero dependencies; safe for the frontend.
- **`@xtandard/lib/policy/temporal`**: `within` for Temporal values and ISO durations (peer
  `@js-temporal/polyfill`).
- **`@xtandard/lib/policy/permix`**: `defineAuthorization`, which turns roles, assignable
  permissions and per-role permix rules into a typed `Ability` per user (peer `permix`).
- **`@xtandard/lib/policy/rebac`**: a Zanzibar/OpenFGA-style relation schema and a checker that
  walks stored relationships, with the storage injected. Zero dependencies.

```bash
npm install @xtandard/lib
# + permix for /policy/permix, @js-temporal/polyfill for /policy/temporal
```

The recommended shape is **load first, then decide**: fetch what a decision needs (the user, their
assigned permissions, the resource), then evaluate pure, synchronous rules. Pure rules run in a
render, can be sent to the client (`permix.dehydrate`), and never hide a query per check.

```mermaid
flowchart LR
  REQ["request"] --> LOAD["load: user, grants, resource, ctx"]
  LOAD --> ABILITY["createAbility(user, { permissions, ctx })"]
  RULES["defineAuthorization:<br/>roles → permix rules<br/>(built from /policy combinators)"] --> ABILITY
  ABILITY --> CAN["can(path, data) → boolean"]
  ABILITY --> UNKNOWN["checkUnknown / explain<br/>(untyped HTTP input)"]
```

## Quick start

```ts
import { and, or, fieldEquals, hasRole, within } from "@xtandard/lib/policy";

type Post = { authorId: string; createdAt: Date };

const canEditPost = (user: { id: string; role: string }) =>
  or<Post>(
    hasRole(user, "admin"),
    and(fieldEquals(user.id, { field: "authorId" }), within(2 * 60 * 60 * 1000)),
  );

canEditPost(user)(post); // boolean: admins always, authors for two hours
```

With roles, assignable permissions and permix:

```ts
import { defineAuthorization } from "@xtandard/lib/policy/permix";

type Definition = {
  post: ["create", { name: "edit"; type: Post; required: true }];
  report: ["export"];
};

export const authorization = defineAuthorization<Definition, User>()({
  roles: ["guest", "member", "admin"],
  guestRole: "guest",
  defaultRole: "member",
  assignable: ["post:moderate", "report:export"],
  rules: {
    guest: () => ({ post: { create: false, edit: () => false }, report: { export: false } }),
    member: ({ user, permissions }, { or, fieldEquals, hasPermission }) => ({
      post: {
        create: true,
        edit: or(fieldEquals(user!.id, { field: "authorId" }), () =>
          hasPermission(permissions, "post:moderate"),
        ),
      },
      report: { export: hasPermission(permissions, "report:export") },
    }),
    admin: () => ({ post: { create: true, edit: () => true }, report: { export: true } }),
  },
});

const ability = authorization.createAbility(user, { permissions: await loadGrants(user.id) });
ability.can("post.edit", post); // typed path and data
```

## Access-control models: RBAC, ABAC, PBAC and ReBAC

The four common models are not competing choices; real apps mix them, and the pieces here compose:

| Model                          | The question it answers                                                         | Here                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **RBAC** (role-based)          | "What may an _editor_ do?"                                                      | `defineAuthorization`'s per-role rules, `hasRole`, and per-user grants (`assignable` + `permissions`) for exceptions                                  |
| **ABAC** (attribute-based)     | "May this user act on a resource _with these attributes_?"                      | predicates over the resource, the user and the context: `fieldEquals`, `within`, any `(post) => …`, app context in `ctx`                              |
| **PBAC** (policy-based)        | "Does the request satisfy _this policy_?"                                       | policies written as code and composed with `and`/`or`/`not`/`when`/`unless`/`atLeast`/…                                                               |
| **ReBAC** (relationship-based) | "Is Ana an editor of this doc, directly or through a group or a parent folder?" | `@xtandard/lib/policy/rebac`: a relation schema + `check` over stored relationships; or, for shallow cases, load the relationship and pass it as data |

**RBAC.** Each role gets its rules; a user's role picks them. Per-user grants cover the exceptions
without inventing a role per person:

```ts
rules: {
  viewer: () => ({ report: { view: true, export: false } }),
  analyst: ({ permissions }, { hasPermission }) => ({
    report: { view: true, export: hasPermission(permissions, "report:export") }, // granted per user
  }),
}
```

**ABAC.** Rules read attributes of the resource (`post.authorId`, `post.status`), of the user
(`user.department`) and of the environment (`ctx.now`, `ctx.region`, a feature flag):

```ts
edit: and(
  fieldEquals(user!.id, { field: "authorId" }),
  (post) => post.status !== "archived",
  () => ctx.region === "eu",
),
```

**PBAC.** A policy is a named, composed rule you can test on its own and reuse across roles and
resources:

```ts
const authorWithinTwoHours = (user: User) =>
  and<Post>(fieldEquals(user.id, { field: "authorId" }), within(2 * 3_600_000));
const notLocked = not<Post>((post) => post.locked);

const canEditPost = (user: User) =>
  or<Post>(hasRole(user, "admin"), and(authorWithinTwoHours(user), notLocked));
```

**ReBAC.** Access follows relationships: memberships, sharing, ownership, parent folders. With the
pieces above, **load the relationships a decision needs and pass them as data or `ctx`**; that is
enough when hierarchies are shallow (a workspace and its resources):

```ts
const memberships = await db.workspaceRoles(user.id); // Map<workspaceId, "owner" | "member">
const ability = authorization.createAbility(user, { ctx: { memberships } });

// in the rules:
edit: (doc) => ctx.memberships.get(doc.workspaceId) === "owner",
```

For relationship _inheritance_ (viewer of a folder → viewer of every doc in it, member of a group
that a doc was shared with), use the relation schema and checker of
[`@xtandard/lib/policy/rebac`](#relationships-rebac). "Which docs can Ana see?" needs the stored
relationships indexed both ways, which
[`@xtandard/permissions`](https://github.com/xantiagoma/xtandard-permissions) provides.

## Combinators

A **rule** is a `boolean`, or a predicate `(data) => boolean`. Combinators take rules and return a
predicate, so they nest:

| Combinator                | True when                             | Stops at                                 |
| ------------------------- | ------------------------------------- | ---------------------------------------- |
| `and(...rules)`           | every rule passes (no rules → `true`) | the first `false`                        |
| `or(...rules)`            | some rule passes (no rules → `false`) | the first `true`                         |
| `not(rule)`               | the rule fails                        | —                                        |
| `none(...rules)`          | no rule passes                        | the first `true`                         |
| `atLeast(n, ...rules)`    | at least `n` rules pass               | `n` passed, or `n` out of reach          |
| `atMost(n, ...rules)`     | at most `n` rules pass                | `n + 1` passed, or the answer is certain |
| `exactly(n, ...rules)`    | exactly `n` rules pass                | as soon as the answer is certain         |
| `xor(...rules)`           | exactly one rule passes               | the second passing rule                  |
| `when(condition, rule)`   | `condition` passes and so does `rule` | `rule` isn't run when `condition` fails  |
| `unless(condition, rule)` | `condition` fails and `rule` passes   | `rule` isn't run when `condition` passes |

**When to write `<T>`.** Inside a permix rules tree you don't: the definition already says the
action receives a `Post`, so `edit: or(fieldEquals(user.id, { field: "authorId" }), …)` infers
`Post` from where it's used. Outside one, nothing tells TypeScript what the data is, so either name
it once on the outer combinator (`or<Post>(…)`) or annotate a predicate's parameter
(`(post: Post) => …`); otherwise the data is `unknown` and `fieldEquals` can't check the field
name.

`and` and `or` also take one iterable or iterator of rules, sync or async (`and(rules)`), which is
handy for rules built at runtime. An `Iterable` (an array, a `Set`, an object with
`[Symbol.iterator]`) is re-iterated on every check; a bare iterator (a generator object) is consumed
by the first check.

Attribute helpers:

- **`fieldEquals(expected, { field })`**: `data[field] === expected`. `null`/`undefined` fields
  never match, so `fieldEquals(user?.id, …)` can't match a missing owner.
- **`within(windowMs, { field = "createdAt", now })`**: `0 <= now - data[field] <= windowMs`. Values
  are `Date`s, epoch ms or strings `Date.parse` accepts; a missing or unparseable value denies.
  Pass `now` (a value or a function) to make it testable.
- **`hasRole(user, role | roles)`**: `user.role` is the role or one of the roles; no user → `false`.

Counts (`atLeast`/`atMost`/`exactly`) must be non-negative integers; anything else throws a
`RangeError` when the combinator is built.

## Sync and async

Every combinator follows the library's [sync/async-adaptive pattern](./sync-async-adaptive.md):

- **All rules synchronous → a synchronous predicate.** No Promise, no microtask; the types say
  `RulePredicateSync<T>` (`(data: T) => boolean`).
- **A rule that answers with a Promise → the predicate returns a Promise from that point.** The
  types say `RulePredicateMaybeAsync<T>`; `await` always works.
- **Rules run one at a time, in order, in both colors.** Short-circuiting is the same: after a
  Promise, the remaining rules still run one by one and stop as soon as the answer is known. Nothing
  runs in parallel behind your back, so an expensive or side-effecting rule never runs when an
  earlier one already decided.

```ts
const check = and<Post>(isSignedIn, async (post) => await db.isEditor(user.id, post.id));
await check(post); // Promise<boolean>
```

A rule that throws (or rejects) makes the whole check throw (or reject). Configuration errors
(an invalid count, window or `now`) throw as soon as they're detected.

## Time windows

`within` comes in two flavours with the same name and options:

|        | `@xtandard/lib/policy`                 | `@xtandard/lib/policy/temporal`                                                        |
| ------ | -------------------------------------- | -------------------------------------------------------------------------------------- |
| Values | `Date`, epoch ms, `Date.parse` strings | any `DateLike`: also `Temporal.Instant`, `ZonedDateTime`, `PlainDateTime`, `PlainDate` |
| Window | milliseconds                           | any `DurationLike`: ms, `"PT2H"`, `"P1M"`, `Temporal.Duration`                         |
| Peer   | none                                   | `@js-temporal/polyfill`                                                                |

```ts
import { within } from "@xtandard/lib/policy/temporal";

within<Comment>("PT15M"); // created in the last 15 minutes
within<Invoice>("P1M", { field: "issuedAt" }); // calendar units resolved relative to now
within<Post>("PT1H", { now: () => clock.now() }); // async `now` → async predicate
```

A missing or unparseable value denies. An invalid window or `now` is a configuration error and
throws (or rejects, when it is async).

## Roles and permissions with permix

`defineAuthorization` describes an app's authorization once:

- **`roles`**, **`guestRole`** (no user) and **`defaultRole`** (a signed-in user whose role is
  missing or unknown: pick the least privileged signed-in role). Roles are looked up as own
  properties, so a stored role such as `"constructor"` can't reach `Object.prototype`.
- **`assignable`**: the permissions an admin can grant to a user. The `TPermission` type comes from
  this list, so `hasPermission(permissions, "typo")` is a type error. Permissions loaded from storage
  that aren't in the list are ignored.
- **`getRole(user)`**: reads the role (default `user.role`).
- **`rules`**: one function per role, returning that role's permix rules. It receives
  `{ user, role, permissions, ctx }` and the helpers (the combinators above, `hasPermission`,
  `hasAssignedPermission`, `hasRole`, `within`, `assertNotNull`, `asyncRule`).

It is curried: the first call takes the explicit types (`defineAuthorization<Definition, User,
Ctx>()`), and the second infers roles and permissions from the config. When `Ctx` is given,
`createAbility` requires `ctx`: app context the rules read synchronously (rows you loaded, a feature
state, a clock).

```ts
const ability = authorization.createAbility(user, { permissions: grants, ctx: { lockedPosts } });

ability.can("post.edit", post); // boolean
ability.cannot("report.export");
ability.role; // "member"
ability.permissions; // ReadonlySet<"post:moderate" | "report:export">
ability.rules; // the permix rules tree, e.g. for permix.dehydrate on the server
```

Other helpers: `toPermissionSet(rows)` (always a `Set`; an `AsyncIterable` gives a Promise),
`hasPermission(set, p)`, `hasAssignedPermission(setOrArray, p)`, and on the returned object
`isRole`, `parseRole`, `isAssignable`, `roleOf(user)` and `createRules(user, facts)`.

**Rules are synchronous.** permix evaluates a rule as `Boolean(rule(data))`, and a Promise is
truthy: an async rule would read as "allowed". So the helpers passed to rules only have the
synchronous overloads, a plain async function in the rules tree is a type error, and at runtime a
rule that returns a Promise **denies and throws `AsyncRuleError`**. Load what rules need first and
pass it in `ctx` or as the checked data.

Data-carrying actions: declare them with `required: true` (`{ name: "edit"; type: Post; required:
true }`) to get `(post: Post) => boolean` rules; permix then wants a function for that action, so
deny with `() => false`.

## Untyped input (HTTP)

A path that arrives from a request isn't a typed `RulesPaths`. `checkUnknown` validates it against
the rules tree at runtime and never throws on bad input:

```ts
ability.checkUnknown({ path: body.path, data: body.data });
// { type: "allowed" } | { type: "denied" } | { type: "unknown_path" }
```

- An unknown path, including inherited keys like `__proto__`, is `unknown_path`.
- A rule that throws on malformed data is `denied`.
- Only `true` allows.

`explain` returns the same outcome with the reasons, for admin "check" playgrounds and audit logs:

```ts
ability.explain({ path: "post.edit", data: post });
// { type: "denied", path: "post.edit", role: "member", permissions: [], decidedBy: "predicate" }
```

`decidedBy` is `"constant"` (the rule is `true`/`false`), `"predicate"`, `"threw"` (with `error`)
or `"missing"`. Without an ability, `checkRulesAtPath({ rules, path, data })` does the same walk
over any rules tree.

## Async rules (escape hatch)

Sometimes a rule really needs I/O at check time. Mark it with `asyncRule` and check that path with
`canAsync`:

```ts
member: (({ user }, { asyncRule }) => ({
  post: {
    create: true,
    edit: asyncRule(
      async (post: Post) => post.authorId === user!.id || (await db.isEditor(user!.id, post.id)),
    ),
  },
}),
  ability.can("post.edit", post)); // throws AsyncRuleError (the rule is not called: no query runs)
await ability.canAsync("post.edit", post); // true / false
```

- `canAsync(path, ...data)` walks the rules like `checkUnknown` and awaits the rule: an unknown path
  or a rule that throws/rejects → `false`. Special paths (`~any`, `~all`) aren't supported there.
- `checkUnknownAsync` and `explainAsync` are the untyped variants.
- `can()` on an `asyncRule` never allows: it throws `AsyncRuleError` without calling the rule.

Prefer loading first. An async rule can't run in a render or in `dehydrate`, and it hides a query
per check (a list of 50 posts means 50 lookups).

## Relationships (ReBAC)

`@xtandard/lib/policy/rebac` answers "does this subject have this relation on this object?" by
walking stored relationships, the model of Google Zanzibar, OpenFGA and SpiceDB, as a library:
no server, and the storage is yours.

**1. Describe the relations once.** Each object type lists its relations and how each is computed:

```ts
import {
  defineRelations,
  direct,
  computed,
  from,
  union,
  exclusion,
} from "@xtandard/lib/policy/rebac";

export const schema = defineRelations({
  user: {},
  group: { member: direct("user", "group#member") }, // users, or members of other groups
  folder: {
    owner: direct("user"),
    parent: direct("folder"),
    viewer: union(direct("user", "group#member"), computed("owner"), from("parent", "viewer")),
  },
  doc: {
    parent: direct("folder"),
    owner: direct("user"),
    editor: union(direct("user", "group#member"), computed("owner")),
    blocked: direct("user"),
    viewer: union(direct("user", "user:*"), computed("editor"), from("parent", "viewer")),
    reader: exclusion(computed("viewer"), computed("blocked")),
  },
});
```

| Builder                                                          | Meaning                                                                                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `direct("user", "group#member", "user:*")`                       | stored tuples: a user, every member of a group (a _userset_), or every user (a wildcard, e.g. public docs) |
| `computed("editor")`                                             | everyone with another relation on the same object                                                          |
| `from("parent", "viewer")`                                       | everyone who is `viewer` of the objects stored in this object's `parent`                                   |
| `union(...)` / `intersection(...)` / `exclusion(base, subtract)` | any / all / base but not subtract                                                                          |

`defineRelations` validates every reference and throws `RelationSchemaError` on a typo.

**2. Store relationships as tuples:** `{ object: "doc:1", relation: "parent", subject: "folder:7" }`,
`{ object: "folder:7", relation: "viewer", subject: "group:eng#member" }`,
`{ object: "group:eng", relation: "member", subject: "user:ana" }`. Validate writes with
`isAllowedTuple(schema, tuple)`.

**3. Check.** The checker reads tuples through a function you give it:

```ts
import { createRelationChecker, createMemoryTuples } from "@xtandard/lib/policy/rebac";

const tuples = createMemoryTuples(loadedTuples); // or read from your database:
const rebac = createRelationChecker(schema, { read: tuples.read });
// createRelationChecker(schema, { read: (object, relation) => db.subjectsOf(object, relation) })

rebac.check({ subject: "user:ana", relation: "viewer", object: "doc:1" }); // true
rebac.explain({ subject: "user:ana", relation: "viewer", object: "doc:1" }).path;
// ["doc:1#viewer", "folder:7#viewer (from doc:1#parent)", "group:eng#member", "user:ana"]
```

- **Sync/async-adaptive.** A synchronous reader (such as `createMemoryTuples`) makes every check
  synchronous; an async reader (a database) makes them `MaybePromise`. Within one check each
  `(object, relation)` is read once; pass `{ signal }` as the second argument to cancel reads.
- **Ordered and short-circuiting.** Branches run one at a time and stop at the first match, so a
  wildcard or a direct grant never triggers the expensive group/folder walk.
- **Cycles and depth.** A relation chain that loops grants nothing; one longer than `maxDepth`
  (default 25) throws `RelationDepthError`. Unknown types or relations throw `RelationSchemaError`
  (the query is typed, so TypeScript catches most of them).

**With permix rules.** Rules are synchronous, so load the tuples a request needs into
`createMemoryTuples` and check inside the rules, or mark the rule `asyncRule` and use `canAsync`:

```ts
const rebac = createRelationChecker(schema, { read: createMemoryTuples(await loadTuples(user)).read });
const ability = authorization.createAbility(user, { ctx: { rebac } });

// in the rules:
edit: (doc) => ctx.rebac.check({ subject: `user:${user!.id}`, relation: "editor", object: `doc:${doc.id}` }),
```

**Listing ("which docs can Ana see?").** That needs the tuples indexed by subject as well as by
object, so it belongs to the storage. `relationEdges(schema)` / `incomingEdges(schema, type,
relation)` describe the schema backwards (which relations grant which, through `direct`,
`computed` and `from`), so a store can walk from the subject's tuples up to the wanted relation.
Edges under an intersection or exclusion are `exact: false`: confirm those candidates with
`check`. [`@xtandard/permissions`](https://github.com/xantiagoma/xtandard-permissions) implements
the store, listing, HTTP API and admin UI on top of this.

## How it fits with other xtandard packages

- **[`@xtandard/permissions`](https://github.com/xantiagoma/xtandard-permissions)** stores the
  per-user grants and the ReBAC relationships (every database the xtandard products support),
  serves grant/revoke/check and relationship listing over HTTP with an admin panel, and integrates
  with auth libraries such as better-auth. It evaluates checks with `/policy/permix` and
  `/policy/rebac`.
- **[`@xtandard/entitlements`](https://me.xantiagoma.com/xtandard-entitlements/)** answers what the
  customer's **plan** allows (features, limits, usage). Permissions answer what **this user** may do
  **to this resource**. Combine them in a rule by loading the entitlement first:
  `and(isOwner, () => entitlement.allowed)`.
- **`@xtandard/lib/filters` + `/filters/memory`** evaluate declarative, serializable conditions
  (`(row) => boolean` from a filter model). Use them when the condition is data (stored per tenant,
  sent from a UI); use `/policy` when it is code.

## API reference

**`@xtandard/lib/policy`**

| Export                         | Signature                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `and`, `or`                    | `(...rules) => predicate`, `(rules: Iterable \| Iterator \| AsyncIterable \| AsyncIterator) => predicate`                                                                 |
| `not`                          | `(rule) => predicate`                                                                                                                                                     |
| `none`, `xor`                  | `(...rules) => predicate`                                                                                                                                                 |
| `atLeast`, `atMost`, `exactly` | `(count, ...rules) => predicate`                                                                                                                                          |
| `when`, `unless`               | `(condition, rule) => predicate`                                                                                                                                          |
| `fieldEquals`                  | `(expected, { field }) => predicate`                                                                                                                                      |
| `within`                       | `(windowMs, { field?, now? }) => predicate`                                                                                                                               |
| `hasRole`                      | `(user, role \| roles) => boolean` (`Promise<boolean>` for an `AsyncIterable`)                                                                                            |
| Types                          | `RuleSync`, `RulePredicateSync`, `RuleMaybeAsync`, `RulePredicateMaybeAsync`, `RuleSourceSync`, `RuleSourceMaybeAsync`, `HasRoleSubject`, `InstantInput`, `WithinOptions` |

**`@xtandard/lib/policy/temporal`**: `within(window: DurationLike, { field?, now?: DateLike })`.

**`@xtandard/lib/policy/permix`**

| Export                                      | Signature                                                                                                                                                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineAuthorization`                       | `<Definition, User?, Ctx?>() => (config) => Authorization`                                                                                                                                                                 |
| `Authorization`                             | `{ config, createRules, createAbility, isRole, parseRole, isAssignable, roleOf }`                                                                                                                                          |
| `Ability`                                   | `{ can, cannot, canAsync, checkUnknown, checkUnknownAsync, explain, explainAsync, user, role, permissions, rules }`                                                                                                        |
| `asyncRule`, `isAsyncRule`                  | mark / detect a rule only `canAsync` evaluates                                                                                                                                                                             |
| `checkRulesAtPath`, `checkRulesAtPathAsync` | `({ rules, path, data? }) => UnknownCheckResult`                                                                                                                                                                           |
| `toPermissionSet`                           | `(Iterable \| null) => ReadonlySet`, `(AsyncIterable) => Promise<ReadonlySet>`                                                                                                                                             |
| `hasPermission`, `hasAssignedPermission`    | `(permissions, permission) => boolean`                                                                                                                                                                                     |
| `AsyncRuleError`                            | thrown when a synchronous check reaches a rule that returns a Promise                                                                                                                                                      |
| Types                                       | `AuthorizationConfig`, `RuleContext`, `RuleHelpers`, `AbilityFacts`, `DefaultUser`, `AsyncRule`, `UnknownCheckResult`, `CheckExplanation`, `PermissionPath`, and permix's `Definition`, `Rules`, `RulesPaths`, `CheckerFn` |

**`@xtandard/lib/policy/rebac`**

| Export                                                             | Signature                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineRelations`                                                  | `(schema) => schema` (validated, frozen; throws `RelationSchemaError`)                                                                                                                                                                                  |
| `direct`, `computed`, `from`, `union`, `intersection`, `exclusion` | relation builders                                                                                                                                                                                                                                       |
| `createRelationChecker`                                            | `(schema, { read, maxDepth? }) => { check, explain, schema }`                                                                                                                                                                                           |
| `check` / `explain`                                                | `({ subject, relation, object }, { signal }?) => boolean \| RelationExplanation` (`MaybePromise` with an async reader)                                                                                                                                  |
| `createMemoryTuples`                                               | `(tuples?) => { read, add, delete, tuples }`                                                                                                                                                                                                            |
| `isAllowedTuple`, `hasRelation`                                    | validate a tuple / a `type#relation` against the schema                                                                                                                                                                                                 |
| `relationEdges`, `incomingEdges`                                   | the schema's edges, for walking it backwards                                                                                                                                                                                                            |
| `RelationSchemaError`, `RelationDepthError`                        | errors                                                                                                                                                                                                                                                  |
| Types                                                              | `RelationSchema`, `RelationExpr` (+ each node type), `RelationTuple`, `ObjectRef`, `SubjectRef`, `RelationQuery`, `RelationExplanation`, `TupleReader`, `TupleReadContext`, `RelationEdge`, `MemoryTuples`, `RelationChecker`, `RelationCheckerOptions` |

## Gotchas & FAQ

- **Why not let `can()` be async when a rule is?** It would change color per path at runtime (a
  [Zalgo](./sync-async-adaptive.md) API), and permix's own checks, React integration and `dehydrate`
  are synchronous. `canAsync` is the explicit async door.
- **A rule needs the database.** Load it before `createAbility` and pass it in `ctx` (or as the
  checked data). Reach for `asyncRule` + `canAsync` only when you can't.
- **`xor` with three rules** is "exactly one", not the parity of the answers. Use `exactly(n, …)`
  for other counts.
- **Where do grants live?** Not in the library: `createAbility` takes them as data. Store them
  yourself, or use `@xtandard/permissions`.
- **Migrating a hand-written combinator set**: the names match the common DSL (`and`, `or`, `not`,
  `none`, `atLeast`, `xor`, `when`, `unless`, `fieldEquals`, `within`, `hasRole`). Differences: `xor`
  is exactly-one, async continuations are sequential, `within` takes ms here and Temporal values
  from `/policy/temporal`, and `toPermissionSet` returns an empty `Set` instead of `undefined`.
