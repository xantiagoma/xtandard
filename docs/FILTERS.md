# Filters

A typed, end-to-end filtering system: one model spans **frontend ↔ API ↔ any
query builder**. Built like [`pagination`](./PAGINATION.md) — a **portable core**
lowers a request into a driver-agnostic AST, and thin **per-driver adapters**
render it (Drizzle, Kysely, Knex, Bun.sql / postgres.js, Mongo, Prisma,
PostgREST/Supabase, Elasticsearch/OpenSearch, in memory, or your own).

- The **core** (`@xtandard/lib/filters`) is **validation-library-free** and
  **driver-free**: plain TS types + `compileFilters`.
- **Validation is optional and pluggable**: ready-made schemas for **valibot,
  Zod, ArkType, Effect, and TypeBox**
  (`@xtandard/lib/filters/{valibot,zod,arktype,effect,typebox}`),
  or bring any Standard-Schema validator and target the same shape.
- The **`date` kind is injected** (no date library is bundled).

```bash
npm install @xtandard/lib
# + whichever adapter peer you use: drizzle-orm | kysely | (knex/sql-tag/mongo/prisma/postgrest/elasticsearch need no peer)
# + valibot for the optional ready-made schemas
```

How a request travels from the client to the database:

```mermaid
flowchart LR
  REQ["Untrusted JSON<br/>(body or URL)"] -->|"schema parse"| MODEL["ColumnFilter[] or FilterNode"]
  MODEL --> COMPILE["compileFilters / compileFilterNode<br/>(each adapter calls it for you)"]
  SPEC["spec: field → kind allow-list"] --> COMPILE
  RD["resolveDate (injected)"] -.-> COMPILE
  COMPILE --> AST["CompiledWhere AST"]
  AST --> DRZ["drizzle: SQL"]
  AST --> RQB["drizzle-rqb: where object"]
  AST --> KYS["kysely: RawBuilder"]
  AST --> KNX["knex: { sql, bindings }"]
  AST --> TAG["sql-tag: Bun.sql / postgres.js fragment"]
  AST --> MGO["mongo: filter object"]
  AST --> PRS["prisma: where object"]
  AST --> PGR["postgrest: query params"]
  AST --> ES["elasticsearch: Query DSL"]
```

## Quick start

```ts
import * as v from "valibot";
import { FiltersRequestSchema } from "@xtandard/lib/filters/valibot";
import { buildWhere, textField, numberField, dateField } from "@xtandard/lib/filters/drizzle";

// 1. validate the untrusted request (any validator works — here, the ready-made schema)
const filters = v.parse(FiltersRequestSchema, [
  { field: "name", filter: { kind: "text", operator: "contains", value: "ada" } },
  { field: "amount", filter: { kind: "number", operator: "between", from: 10, to: 100 } },
]);

// 2. declare a per-resource allow-list (public field → column + kind)
const spec = {
  name: textField({ column: users.name }),
  amount: numberField({ column: users.amount }),
  createdAt: dateField({ column: users.createdAt }),
};

// 3. build the WHERE and query
const { where } = buildWhere({ spec, filters, resolveDate });
const rows = await db.select().from(users).where(where);
```

To target another store, change only the adapter import (`/drizzle` →
`/kysely` `/knex` `/mongo` `/prisma`) and the column reference in the spec.

## The model

A filter request is built from `ColumnFilter`s — a public **field** name + a
**`FieldFilter`**. `FieldFilter` is a two-level discriminated union:

- **outer `kind`** — the column data kind: `text` · `number` · `enum` ·
  `boolean` · `date` · `array`.
- **inner `operator`** — the argument shape within that kind.

```ts
type ColumnFilter = { field: string; filter: FieldFilter };
type FiltersRequest = ColumnFilter[]; // flat AND list (the common case)
```

### Operators by kind

Operators are **Drizzle-aligned** and grouped by argument shape:

| Group       | Operators                                                    | Argument                                 |
| ----------- | ------------------------------------------------------------ | ---------------------------------------- |
| scalar      | `eq` `ne` `lt` `gt` `lte` `gte`                              | `value`                                  |
| text-match  | `contains` `startsWith` `endsWith` `like` `ilike` `notIlike` | `value` (string)                         |
| range       | `between` `notBetween`                                       | `from` + `to`                            |
| set         | `inArray` `notInArray`                                       | `values[]`                               |
| array (PG)  | `arrayContains` `arrayContained` `arrayOverlaps`             | `values[]`                               |
| unary       | `isNull` `isNotNull`                                         | —                                        |
| date preset | `is` `before` `after` `between`                              | `unit` + `timeZone` + `anchor` (+ `end`) |

Which operators each kind accepts:

| kind      | operators                                     |
| --------- | --------------------------------------------- |
| `text`    | scalar (`eq`/`ne`) + text-match + set + unary |
| `number`  | scalar + range + set + unary                  |
| `enum`    | `eq`/`ne` + set + unary                       |
| `boolean` | `eq`/`ne` + unary                             |
| `date`    | date preset + unary                           |
| `array`   | array (PG) + unary                            |

`OPERATORS_BY_KIND` and the `*_OPERATORS` constants (e.g. `TEXT_OPERATORS`,
`NUMBER_OPERATORS`) expose these lists for building UI operator pickers. All are
`as const` tuples exported from `@xtandard/lib/filters`:

| Constant                             | Contents                                                  |
| ------------------------------------ | --------------------------------------------------------- |
| `TEXT_SCALAR_OPERATORS`              | `eq` `ne` + text-match (single `value`)                   |
| `NUMBER_SCALAR_OPERATORS`            | `eq` `ne` `lt` `gt` `lte` `gte`                           |
| `EQUALITY_OPERATORS`                 | `eq` `ne`                                                 |
| `RANGE_OPERATORS`                    | `between` `notBetween`                                    |
| `SET_OPERATORS`                      | `inArray` `notInArray`                                    |
| `ARRAY_COL_OPERATORS`                | `arrayContains` `arrayContained` `arrayOverlaps`          |
| `UNARY_OPERATORS`                    | `isNull` `isNotNull`                                      |
| `DATE_PRESET_OPERATORS`              | `is` `before` `after` `between`                           |
| `DATE_PERIOD_OPERATORS`              | `within` (a period relative to now)                       |
| `TEXT_OPERATORS` … `ARRAY_OPERATORS` | everything one kind accepts (= `OPERATORS_BY_KIND[kind]`) |

```ts
import { OPERATORS_BY_KIND, UNARY_OPERATORS } from "@xtandard/lib/filters";

const pickerOptions = OPERATORS_BY_KIND.number.map((op) => ({ value: op, label: op }));
const needsValue = (op: string) => !(UNARY_OPERATORS as readonly string[]).includes(op);
needsValue("isNull"); // false: hide the value input
```

### Examples of each kind

```ts
// text
{ field: "name",   filter: { kind: "text",    operator: "contains",  value: "ada" } }
{ field: "name",   filter: { kind: "text",    operator: "inArray",   values: ["a", "b"] } }
{ field: "name",   filter: { kind: "text",    operator: "isNull" } }
// number
{ field: "amount", filter: { kind: "number",  operator: "gte",       value: 10 } }
{ field: "amount", filter: { kind: "number",  operator: "between",   from: 10, to: 100 } }
// enum / boolean
{ field: "status", filter: { kind: "enum",    operator: "inArray",   values: ["open", "done"] } }
{ field: "active", filter: { kind: "boolean", operator: "eq",        value: true } }
// array (Postgres array column)
{ field: "tags",   filter: { kind: "array",   operator: "arrayContains", values: ["x", "y"] } }
// date — a DST-aware period preset (resolved to a half-open instant window)
{ field: "createdAt", filter: { kind: "date", operator: "is", unit: "month",
                                timeZone: "America/Los_Angeles", anchor: "2026-02-01T00:00:00" } }
```

### Composition: `and` / `or` / `not`

The flat list ANDs its entries. For arbitrary boolean trees use `FilterNode`:

```ts
import type { FilterNode } from "@xtandard/lib/filters";

const node: FilterNode = {
  type: "and",
  nodes: [
    { type: "column", field: "status", filter: { kind: "enum", operator: "eq", value: "open" } },
    {
      type: "not",
      node: {
        type: "or",
        nodes: [
          {
            type: "column",
            field: "name",
            filter: { kind: "text", operator: "startsWith", value: "tmp" },
          },
          { type: "column", field: "amount", filter: { kind: "number", operator: "lt", value: 0 } },
        ],
      },
    },
  ],
};
// every adapter has a `buildFilterNode` (or `buildFilterNodeSql`) counterpart.
```

## Validation — ready-made schemas (or bring your own)

Any request crossing a trust boundary (an HTTP body, a URL) must be validated
before it reaches an adapter — `buildWhere` consumes already-typed objects and
never validates. The library **ships ready-made schemas for five validators** as
optional subpaths; import the one you already use:

| Validator     | Subpath                           | Peers                                 |
| ------------- | --------------------------------- | ------------------------------------- |
| valibot       | `@xtandard/lib/filters/valibot`   | `valibot` + `@js-temporal/polyfill`   |
| Zod           | `@xtandard/lib/filters/zod`       | `zod` + `@js-temporal/polyfill`       |
| ArkType       | `@xtandard/lib/filters/arktype`   | `arktype` + `@js-temporal/polyfill`   |
| Effect Schema | `@xtandard/lib/filters/effect`    | `effect` 3 + `@js-temporal/polyfill`  |
| Effect Schema | `@xtandard/lib/filters/effect/v4` | `effect` 4 + `@js-temporal/polyfill`  |
| TypeBox       | `@xtandard/lib/filters/typebox`   | `typebox` 1 + `@js-temporal/polyfill` |

Each subpath exports the **same names** — `FieldFilterSchema`,
`ColumnFilterSchema`, `FiltersRequestSchema` (the flat AND list),
`FilterNodeSchema` (the recursive and/or/not tree), `SortSchema` / `SortItemSchema`,
`DatePresetSchema`, `DateWithinSchema`, and the per-kind variant schemas (`TextFilterSchema`, …).
Every one validates `timeZone` as a real IANA id and `anchor`/`end` as
`Temporal.PlainDateTime` strings, and a `*.test-d.ts` asserts each schema's
inferred output **equals** the model type — so they can't drift. A runtime test
runs the same valid and invalid inputs through all five libraries (TypeBox both
through `Value` and through a `Compile`d validator).

Effect has two subpaths with the same exports: `@xtandard/lib/filters/effect` is
built on effect 3 and `@xtandard/lib/filters/effect/v4` on effect 4 (whose Schema
API changed shape). Import the one that matches the `effect` major you have
installed; the peer range covers both.

TypeBox schemas are plain JSON Schema values for the `typebox` 1.x package (not
the legacy `@sinclair/typebox` 0.x). Check them with `Value.Check` / `Value.Parse`
from `typebox/value`, or compile once with `Compile` from `typebox/compile`. The
`timeZone` and `anchor`/`end` checks are `Type.Refine` refinements, which only
TypeBox's own `Value` and `Compile` run: a generic JSON Schema validator (Ajv, …)
sees plain strings there. `FilterNodeSchema` is a `Type.Cyclic` wrapped in
`Type.Unsafe<FilterNode>` so its `Static` type is exactly `FilterNode`.

`anchor`/`end` are wall-clock times, read in the preset's `timeZone`, not
instants: `Z`-suffixed strings such as `"2026-02-01T00:00:00Z"` are rejected,
while a numeric offset (`+02:00`) is accepted and ignored, as
`Temporal.PlainDateTime.from` reads it. A date-only `"2026-02-01"` is a valid
`PlainDateTime` (midnight) and passes every library; valibot also normalizes it
to `"2026-02-01T00:00:00"`, while Zod, ArkType, Effect and TypeBox return it
unchanged.

```ts
// pick one — the parsed result is the same `ColumnFilter[]` either way

// valibot
import * as v from "valibot";
import { FiltersRequestSchema } from "@xtandard/lib/filters/valibot";
const filters = v.parse(FiltersRequestSchema, await req.json());

// Zod
import { FiltersRequestSchema } from "@xtandard/lib/filters/zod";
const filters = FiltersRequestSchema.parse(await req.json());

// ArkType (throws on invalid)
import { FiltersRequestSchema } from "@xtandard/lib/filters/arktype";
const filters = FiltersRequestSchema.assert(await req.json());

// Effect Schema (on effect 4: "@xtandard/lib/filters/effect/v4", same call)
import { Schema } from "effect";
import { FiltersRequestSchema } from "@xtandard/lib/filters/effect";
const filters = Schema.decodeUnknownSync(FiltersRequestSchema)(await req.json());

// TypeBox (throws on invalid; or `Compile(FiltersRequestSchema).Parse(…)` from "typebox/compile")
import { Value } from "typebox/value";
import { FiltersRequestSchema } from "@xtandard/lib/filters/typebox";
const filters = Value.Parse(FiltersRequestSchema, await req.json());
```

Then hand the result to any adapter's `buildWhere({ spec, filters, resolveDate })`.

### Bring your own validator

The core is **validation-library-free** — the model is just plain TS types, so
any Standard-Schema validator works if your stack uses something else. Write a
schema whose **output** is the `ColumnFilter[]` / `FilterNode` shape and reuse
the exported operator vocab so it can't drift from the model:
`TEXT_SCALAR_OPERATORS`, `NUMBER_SCALAR_OPERATORS`, `EQUALITY_OPERATORS`,
`RANGE_OPERATORS`, `SET_OPERATORS`, `ARRAY_COL_OPERATORS`, `UNARY_OPERATORS`,
`DATE_PRESET_OPERATORS` (all exported from `@xtandard/lib/filters`; the date
units are the `DateUnit` type). The five shipped schemas
(`src/filters/schemas*.ts`) are worked examples to copy from — each is a
two-level union (outer `kind`, inner `operator` shape). For IANA /
`Temporal.PlainDateTime` parity, `@xtandard/lib/valibot` exports `isValidTimeZone`
and the temporal-kind schemas.

## The `date` kind is injected

A `date` preset (e.g. "this month in `America/Los_Angeles`") resolves to a
half-open `[gte, lt)` **instant window**. That DST-aware resolution — and the
human chip label — are app-specific, so they are **injected** rather than
bundling a date library:

```ts
type DateFilterResolver = (input: { value: DatePreset }) => {
  start: Date | null; // inclusive lower bound (→ gte)
  end: Date | null; //   exclusive upper bound (→ lt)
};
```

Pass `resolveDate` to any adapter's `buildWhere`/`buildFilterNode` — a `date`
**preset** filter without it throws (a bare `date` `isNull`/`isNotNull` needs
nothing). For chip labels, pass `describeDate` to `describeFieldFilter`. (In
demi.casa, both come from `@demi.casa/time`: `resolveDateFilter` /
`describeDateSelectorValue`.)

> The `date` preset is the only place we use timezone-aware date math, and it is
> always rendered as **half-open `>= start AND < end`** — never SQL `BETWEEN`,
> whose inclusive upper bound double-counts the boundary
> ([PG: Don't Do This](https://wiki.postgresql.org/wiki/Don't_Do_This)).

### Periods that move: `within`

A preset is a period around a fixed `anchor`, so "the last 7 days" saved as a preset is
always the same seven days. A **`within` period** is relative to the moment the filter is
compiled, so a saved view stays current:

```ts
{ kind: "date", operator: "within", last: 7, unit: "day", timeZone: "America/Bogota" } // the last 7 days
{ kind: "date", operator: "within", this: "month", timeZone: "America/Bogota" } // this month
```

`last` is a positive integer; give `last` + `unit` or `this`, not both; `weekStartsOn` is
optional. The compiler resolves it at compile time with two more injected options. Every
adapter's `buildWhere` / `buildFilterNode` (and `compileFilters`) takes them:

- `resolvePeriod: ({ value, now }) => ({ start, end })` gets the period **as it is** and `now`.
  Its result is rendered like a preset's, as `>= start AND < end`. A `within` filter without
  it throws, like a preset without `resolveDate`.
- `now`: the clock, a `Date` or a `() => Date`. The default is the current time. It is read
  at most once per compile, so every period in one request sees the same instant. Pass it to
  make results reproducible (tests, a report "as of").

`resolveDate` keeps its 0.10 signature and still gets only presets. One function can serve
both if it accepts either input. A resolver with Temporal for every unit (the test suite
runs this exact code):

```ts
import { Temporal } from "@js-temporal/polyfill";
import type { DatePeriodResolver, DateUnit } from "@xtandard/lib/filters";

const AMOUNT = { quarter: ["months", 3], halfYear: ["months", 6] } as const;
const amount = (unit: DateUnit, n: number) =>
  unit in AMOUNT
    ? { [AMOUNT[unit as keyof typeof AMOUNT][0]]: n * AMOUNT[unit as keyof typeof AMOUNT][1] }
    : { [`${unit}s`]: n };

/** The start of the `unit` that contains `z` (weekStartsOn: 0 = Sunday … 6, default 1). */
function startOf(z: Temporal.ZonedDateTime, unit: DateUnit, weekStartsOn = 1) {
  switch (unit) {
    case "year":
      return z.with({ month: 1, day: 1 }).startOfDay();
    case "halfYear":
      return z.with({ month: z.month <= 6 ? 1 : 7, day: 1 }).startOfDay();
    case "quarter":
      return z.with({ month: Math.floor((z.month - 1) / 3) * 3 + 1, day: 1 }).startOfDay();
    case "month":
      return z.with({ day: 1 }).startOfDay();
    case "week":
      return z.subtract({ days: ((z.dayOfWeek % 7) - weekStartsOn + 7) % 7 }).startOfDay();
    default:
      return z.round({ smallestUnit: unit, roundingMode: "floor" });
  }
}

const resolvePeriod: DatePeriodResolver = ({ value, now }) => {
  const here = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(
    value.timeZone,
  );
  if ("last" in value) {
    // the last N units up to now: [now - N units, now)
    return {
      start: new Date(here.subtract(amount(value.unit, value.last)).epochMilliseconds),
      end: now,
    };
  }
  // the current unit: [start of it, start of the next)
  const start = startOf(here, value.this, value.weekStartsOn);

  return {
    start: new Date(start.epochMilliseconds),
    end: new Date(start.add(amount(value.this, 1)).epochMilliseconds),
  };
};

const { where } = buildWhere({ spec, filters, resolveDate, resolvePeriod, now: new Date() });
```

The rest of the library handles `within` like any other filter:

- **Schemas:** every schema subpath has `DateWithinSchema`, and `DateFilterSchema` accepts
  it.
- **Strictness:** under `unknown: "report" | "refuse"`, a malformed period is `wrong_value`.
- **URL codec:** operator `wi`, with `l` (last), `u` (unit) or `th` (this, a unit code). For
  example `{ f: "created", o: "wi", l: 7, u: "d", tz: "UTC" }`.
- **Describe:** `describePeriod` gives `"in the last 7 days"` and `"this month"`. Pass
  `describePeriod` to `describeFieldFilter` to translate.
- **TanStack bridge:** `dateColumn({ within: true })` takes `DatePeriodValue`s. A plain
  `dateColumn()` keeps its 0.10 type and refuses periods.
- **Condition fields:** a period arrives as `gte` / `lt` with the resolved `Date`s.

## The portable compiler

Adapters call the core compiler for you, but you can use it directly to write a
new adapter:

```ts
import { compileFilters, compileFilterNode } from "@xtandard/lib/filters";

const { where } = compileFilters({
  spec: { status: "enum", amount: "number" }, // field → kind allow-list
  filters,
  resolveDate, // required iff a `date` preset is present
});
// where: CompiledWhere | null  — an and/or/not tree of normalized leaf conditions
```

Lowering rules (uniform across every adapter):

- A field **not in `spec`**, or whose filter `kind` **mismatches** the spec, is
  **dropped** (by default; see [Strictness](#strictness-unknown-drop--report--refuse)).
- `date` preset → `gte` + `lt` (resolved `Date`s).
- `between` → `gte AND lte`; `notBetween` → `lt OR gt`. **No adapter emits SQL
  `BETWEEN`.**
- Text-match ops (`contains`/`ilike`/…) stay **semantic** in the AST so each
  adapter renders them natively (SQL `ILIKE`, Mongo `$regex`, Prisma
  `contains`-mode).

How one `ColumnFilter` is lowered:

```mermaid
flowchart TD
  CF["ColumnFilter { field, filter }"] --> ALLOW{"spec[field] === filter.kind?"}
  ALLOW -->|no| DROP["dropped"]
  ALLOW -->|yes| OP{"kind / operator"}
  OP -->|"number: between"| BTW["and( gte from, lte to )"]
  OP -->|"number: notBetween"| NBT["or( lt from, gt to )"]
  OP -->|"date preset"| DATE["resolveDate, then<br/>and( gte start, lt end )"]
  OP -->|"anything else"| LEAF["one cond leaf<br/>{ field, op, value or values }"]
```

### Strictness: `unknown: "drop" | "report" | "refuse"`

By default a condition the compiler can't use **disappears without a word**, and a filter
whose only condition disappears becomes "no filter": a typo in a field name shows **every
row**. Every compile call (`compileFilters`, `compileFilterNode`, every adapter's `build*`,
the URL codec's `expandFilterNode`/`expandFilters`, `parseSortParam` and the TanStack bridge's
`toFilters`) takes `unknown` to choose:

| `unknown`          | What happens to a condition it can't use        | Returns                                       |
| ------------------ | ----------------------------------------------- | --------------------------------------------- |
| `"drop"` (default) | left out silently: exactly the 0.10 behaviour   | the plain result (`{ where }`, `{ filter }`…) |
| `"report"`         | left out, and listed                            | the plain result + `dropped: FilterProblem[]` |
| `"refuse"`         | the whole call fails, listing **every** problem | `Result<plain, FilterIssue[]>`                |

A problem is `{ path, field, problem }`, `problem` one of `unknown_field`, `wrong_kind`,
`wrong_operator`, `wrong_value`; `path` points into the input (`["filters", 0]`,
`["node", "nodes", 1, "node"]`, `["compact", "or", 2]`, `["value", 0]`). It works inside
`not`/`and`/`or` too: under `"refuse"` a `not` around an unknown field is an error, never
"not nothing". `Result` is the core's tuple (`[value, null] | [null, error]`, the same as
`tryCatch`), so the error is destructured, not thrown:

```ts
import { buildWhere, textField } from "@xtandard/lib/filters/drizzle";

const spec = { state: textField({ column: space.state }) };
const filters = [{ field: "sate", filter: { kind: "text", operator: "eq", value: "public" } }];

buildWhere({ spec, filters }).where; // undefined: every row (0.10, still the default)

const [ok, problems] = buildWhere({ spec, filters, unknown: "refuse" });
// ok → null, problems → [{ path: ["filters", 0], field: "sate", problem: "unknown_field" }]
if (problems) return Response.json({ error: "Invalid filters", problems }, { status: 400 });
ok.where; // SQL | undefined

const { where, dropped } = buildWhere({ spec, filters, unknown: "report" });
// where → undefined, dropped → [{ path: ["filters", 0], field: "sate", problem: "unknown_field" }]
```

The return type follows the options (overloads; `FilterOutcome<T, M, L>` names it), and
`ReturnType<typeof buildWhere>` is still the 0.10 shape. Two details:

- `"drop"` checks only the field and the kind, as 0.10 did; `"report"` and `"refuse"` also
  check the **operator** (valid for the kind) and the **arguments** (`value`/`values`/`from`+`to`/
  date preset shape), so a malformed condition that 0.10 passed through to the renderer is a
  `wrong_operator` / `wrong_value` there.
- `knex`'s `buildWhereSql`/`buildFilterNodeSql` return a bare fragment in the plain call; with
  `unknown` or `limits` it is wrapped as `{ fragment }`. The convenience `apply*` helpers
  (`applyFiltersToKnex`, `applyFiltersToArray`, `applyFiltersToPostgrest`) stay plain: call the
  `build*` function when you need strictness.
- `parseSortParam` drops malformed entries (`wrong_value`); pass `fields` (the sortable names)
  to also drop unknown names (`unknown_field`) instead of leaving them for the adapter.

> **Security:** for filters a user (or a URL) can send, use `unknown: "refuse"`. A mistyped
> or forged condition then fails the request instead of silently widening it to every row.

### Limits and stack safety

`limits: { depth, conditions, values }` caps a request's size: `depth` is nesting levels (a
lone condition is 1, each `and`/`or`/`not` adds 1), `conditions` the column conditions in
total, `values` the `values: [...]` elements in total. They are measured **iteratively,
before anything recursive runs**, and passing `limits` makes the call return a `Result`:

```ts
const [ok, problems] = compileFilterNode({
  spec,
  node,
  limits: { depth: 3, conditions: 12, values: 20 },
});
// problems → [{ path: ["node", "nodes", 0, "node", "node"], problem: "too_deep", limit: 3 }]
```

`problem` is `too_deep`, `too_many_conditions` or `too_many_values`, with the `limit` that
applied. Independently of `limits`, every compiler caps the depth at **`MAX_FILTER_DEPTH`
(100)** (`limits.depth` can lower it, not raise it): 5,000 nested `not`s used to compile and
then overflow the stack while rendering (Drizzle's own SQL builder overflows near 1,000
levels). Past the cap a call with an error channel (`"refuse"` or `limits`) returns the
`too_deep` error; a plain call throws a `FilterLimitError` (its `issue` is the same object).
The renderers (`toDrizzleWhere`, `toMongoFilter`, …) throw it too for a hand-built AST deeper
than any compile produces, and the URL codec measures the compact tree before decoding it.

The ready-made valibot/zod/effect `FilterNodeSchema`s run the same iterative check before
their recursive validation, so a hostile body fails validation ("a filter nested at most 100
levels") instead of overflowing the stack; for effect the check runs on decode (not
`Schema.is`). arktype and TypeBox walk their input recursively before any check can run
(arktype clones it; TypeBox's `Value.Parse` clones it and `Value.Check` recurses), so call
`isWithinFilterDepth(input)` from `@xtandard/lib/filters` first.

`CompiledWhere` shape:

```ts
type CompiledWhere =
  | { type: "cond"; cond: CompiledCond }
  | { type: "and"; nodes: CompiledWhere[] }
  | { type: "or"; nodes: CompiledWhere[] }
  | { type: "not"; node: CompiledWhere };
```

## Adapters

Every adapter exposes typed `dateField`/`textField`/`numberField`/`enumField`/
`booleanField`/`arrayField` **spec builders** (the allow-list + column/path
mapping) and `buildWhere` / `buildFilterNode` (the in-memory adapter's are
`buildFilterPredicate` / `buildFilterNodePredicate`). They differ only in the
column reference type and the WHERE representation.

### Drizzle — `@xtandard/lib/filters/drizzle` (peer `drizzle-orm` v0.45+ **or** v1, incl. `1.0.0-beta`)

The spec builders constrain the column by its SELECT type, so a kind↔column
mismatch is a **compile error** (`dateField` needs `ColumnOf<Date>`, etc.).

```ts
import {
  buildWhere,
  buildOrderBy,
  createDrizzleKeyset,
  dateField,
  textField,
  numberField,
  enumField,
} from "@xtandard/lib/filters/drizzle";

const spec = {
  name: textField({ column: tasks.name }),
  status: enumField({ column: tasks.status }),
  amount: numberField({ column: tasks.amount }),
  createdAt: dateField({ column: tasks.createdAt }),
};

const { where } = buildWhere({ spec, filters, resolveDate });
const { orderBy } = buildOrderBy({
  sort,
  columns: { name: tasks.name, createdAt: tasks.createdAt },
});

const rows = await db
  .select()
  .from(tasks)
  .where(where)
  .orderBy(...orderBy);
```

For cursor pagination, `createDrizzleKeyset({ sort, columns })` returns
`keys()`/`orderBy()`/`where()` (rendered from the portable `@xtandard/lib/pagination`
keyset — self-contained, no separate `pagination/drizzle` import needed), and
`combineWhere(...)` ANDs the filter WHERE with the keyset seek. Use
`toDrizzleWhere({ where, columns })` to render a pre-compiled AST directly.

> **drizzle-orm v0.45 and v1 are both supported.** The peer range is
> `>=0.45.0 || >=1.0.0-0`, so this adapter works on **`1.0.0-beta`** and the
> stable v1 line too — only the core SQL expression builders (`eq`/`and`/`or`/
> `ilike`/`arrayContains`/…, `SQL`, `AnyColumn`) are used, which are unchanged
> across the v1 RQBv2 break. A consumer pinned to a single v1-beta install gets
> no second `drizzle-orm` copy.

### Drizzle RQB v2 — `@xtandard/lib/filters/drizzle-rqb` (no driver dependency)

For drizzle v1's **relational query builder** (`db.query.<table>.findMany`), the
`where` is a plain OBJECT, not a `SQL`. This adapter renders the AST to that
object so you can use the RQB (with its relation filters, nested `with`, etc.)
instead of `db.select()`. It **emits a plain object** — no `drizzle-orm` import,
no peer. Its typings need **TypeScript 5.4+** (they use `NoInfer`).

```ts
import { buildWhere, textField, numberField, dateField } from "@xtandard/lib/filters/drizzle-rqb";

// `column` is the RQBv2 schema PROPERTY key (e.g. "createdAt"), not the SQL column name.
const spec = {
  name: textField({ column: "name" }),
  amount: numberField({ column: "amount" }),
  createdAt: dateField({ column: "createdAt" }),
};

const { where } = buildWhere({ spec, filters, resolveDate });
const rows = await db.query.tasks.findMany({ where, limit: 20 });
// where → { AND: [ { name: { ilike: "%ab%" } }, { amount: { gte: 1 } }, … ] }
```

Operator map (1:1 with RQBv2): `eq`/`ne`/`gt`/`gte`/`lt`/`lte`; set →
`in`/`notIn`; text → `like`/`ilike`/`notIlike` (`contains`/`startsWith`/`endsWith`
lower to `ilike`); `isNull`/`isNotNull` → `{ isNull: true }`/`{ isNotNull: true }`;
array → `arrayContains`/`arrayContained`/`arrayOverlaps`; tree → `AND`/`OR`/`NOT`.
`between`/`notBetween` are lowered upstream to `gte`+`lte` / `lt`+`gt`.

> **The v2 object's text matches are Postgres-only.** A v2 column filter takes a
> bare pattern (there is no `ESCAPE` option), and drizzle renders the `ilike` key
> as `ilike`, which SQLite and MySQL don't have. The escaped `%`/`_`/`\` of
> `contains`/`startsWith`/`endsWith` rely on Postgres's default backslash escape.
> On SQLite/MySQL use the v1 callback below or `@xtandard/lib/filters/drizzle`,
> which render `like … escape`.

> **Why the native object beats `where: { RAW: sql }`.** Feeding a raw column
> `SQL` into the RQB breaks because the RQB aliases the root table (`invalid
reference to FROM-clause entry`). The native object references columns by their
> property key, so drizzle resolves them against the aliased table itself —
> sidestepping that footgun. For keyset/cursor pagination on the RQB, pair it
> with `@xtandard/lib/pagination/drizzle-rqb` (`toDrizzleRqbKeyset` → `where` +
> `orderBy` objects). Typing note: the emitted object is a structural
> `DrizzleRqbWhere`; if drizzle's generated per-table `where` type is stricter,
> annotate at the call site.

**Legacy RQB v1** (the older callback `where: (fields, operators) => SQL`, e.g.
`db._query` on drizzle v1 or `db.query` on 0.x) is in the **same subpath**:
`buildRqbV1Where`/`buildRqbV1FilterNode` return `{ where }` where `where` is that
callback. It builds via the **operators and fields the callback provides** (not
raw imported columns), so column refs resolve against the aliased table — same
alias-safety as the v2 object. Drizzle's v1 operators have no array helpers, so
the `array` ops are built with the `sql` tag they do carry (Postgres
`@>`/`<@`/`&&`, values bound through the column like drizzle's own
`arrayContains`). On a SQLite or MySQL column (read from the column drizzle
passes in), text matches render as `like … escape` instead of `ilike`, as in the
`drizzle` adapter.

```ts
import { buildRqbV1Where, textField } from "@xtandard/lib/filters/drizzle-rqb";

const { where } = buildRqbV1Where({ spec: { name: textField({ column: "name" }) }, filters });
const rows = await db._query.tasks.findMany({ where }); // where: (fields, ops) => SQL | undefined
```

### Kysely — `@xtandard/lib/filters/kysely` (peer `kysely`)

Columns are string references (passed to `sql.ref`) or `sql` `RawBuilder`s.
**Dialect-aware** via `dialect` (default `"postgres"`) — see
[SQL dialects](#sql-dialects-array-ops--ilike) below.

```ts
import { buildWhere, buildOrderBy, textField, dateField } from "@xtandard/lib/filters/kysely";

const spec = {
  name: textField({ column: "tasks.name" }),
  createdAt: dateField({ column: "tasks.created_at" }),
};

let q = db.selectFrom("tasks").selectAll();
const { where } = buildWhere({ spec, filters, resolveDate }); // dialect: "mysql" | "sqlite" to switch
if (where) q = q.where(where);
for (const o of buildOrderBy({ sort, columns: { name: "tasks.name" } }).orderBy) q = q.orderBy(o);
```

### Knex — `@xtandard/lib/filters/knex` (no driver dependency)

Renders raw, **parameterized** SQL (`?` bindings); column identifiers are
server-owned and validated (`col` or `table.col`, quoted per part).
**Dialect-aware** via `dialect` (default `"postgres"`).

```ts
import {
  applyFiltersToKnex,
  buildWhereSql,
  textField,
  numberField,
} from "@xtandard/lib/filters/knex";

const spec = { name: textField({ column: "name" }), amount: numberField({ column: "amount" }) };

// apply directly:
const rows = await applyFiltersToKnex(knex("tasks"), { spec, filters, resolveDate });
// or get the fragment (pass dialect for MySQL/SQLite):
const fragment = buildWhereSql({ spec, filters, resolveDate, dialect: "mysql" }); // { sql, bindings } | null
if (fragment) query.whereRaw(fragment.sql, fragment.bindings);
```

### Bun.sql / postgres.js — `@xtandard/lib/filters/sql-tag` (no driver dependency)

For **tagged-template SQL clients**: [Bun.sql](https://bun.com/docs/runtime/sql)
(`sql` / `new SQL(…)`, on Postgres, MySQL/MariaDB or SQLite) and
[postgres.js](https://github.com/porsager/postgres) (v3 and v4, including the `sql` of a
transaction or reserved connection). You pass your `sql`; the result is a **fragment of
that client** that you embed in your own query, so there's no driver import and nothing
to apply. Columns are strings (validated `col` / `table.col`, then quoted by your
client's `sql(identifier)`) or any fragment of your `sql` (e.g. `` sql`lower(name)` ``).
**Dialect-aware** via `dialect` (default `"postgres"`; `"mysql"` / `"sqlite"` for
Bun.sql's other adapters) — see [SQL dialects](#sql-dialects-array-ops--ilike) below.

```ts
import postgres from "postgres"; // or: import { sql } from "bun";
import { buildOrderBy, buildWhere, numberField, textField } from "@xtandard/lib/filters/sql-tag";

const sql = postgres(process.env.DATABASE_URL);
const spec = {
  name: textField({ column: "tasks.name" }),
  amount: numberField({ column: "tasks.amount" }),
};

const { where } = buildWhere({ sql, spec, filters, resolveDate }); // fragment | undefined
const { orderBy } = buildOrderBy({ sql, sort, columns: { name: "tasks.name" } }); // ONE fragment
const rows = await sql`
  select * from tasks
  ${where ? sql`where ${where}` : sql``}
  order by ${orderBy ?? sql`id`}
  limit ${limit}
`;
// select * from tasks where ("tasks"."name" ILIKE $1 AND "tasks"."amount" >= $2) order by …
```

Every keyword is fixed template text and every value a parameter: the adapter never
calls `sql.unsafe`, and `IN` lists bind one parameter per value (`IN ($1, $2)`). It
renders the same SQL as the Knex adapter, with the client numbering the placeholders
(`$n` on Postgres, `?` on MySQL/SQLite) and quoting identifiers (backticks on MySQL).

- The fragments are **lazy queries** (thenables): embed them; never `await` one on its
  own or return it alone from an `async` function, since that runs it as a query.
- `orderBy` is one comma-joined fragment rather than an array, because both clients
  join an array of fragments with spaces.
- A client `transform.column.to` (postgres.js `transform: postgres.camel`, Bun
  `transform: SQL.camel`) also renames the column strings you map, like every
  `sql("name")`.
- Bun.sql's **SQLite** adapter can't bind a `Date` (it throws), so `date` presets need
  Bun.sql on Postgres or MySQL (or another SQLite driver that accepts dates).

### Mongo / Mongoose — `@xtandard/lib/filters/mongo` (no driver dependency)

Returns a plain Mongo filter object. Columns are dotted paths.

```ts
import { buildFilter, textField, numberField, dateField } from "@xtandard/lib/filters/mongo";

const spec = {
  name: textField({ path: "name" }),
  amount: numberField({ path: "amount" }),
  createdAt: dateField({ path: "createdAt" }),
};
const { filter } = buildFilter({ spec, filters, resolveDate });
const docs = await collection.find(filter ?? {}).toArray();
```

Mapping: scalar → `$eq`/`$ne`/`$lt`/…; text → `$regex` (`like`/`ilike` translate
the SQL pattern to a regex); set → `$in`/`$nin`; `arrayContains` (`@>`) → `$all`,
`arrayOverlaps` (`&&`) → `$in`, `arrayContained` (`<@`) →
`{ $expr: { $setIsSubset: ["$path", values] } }`; `and`/`or`/`not` →
`$and`/`$or`/`$nor`; `isNull` → `{ $eq: null }`.

### Prisma — `@xtandard/lib/filters/prisma` (no driver dependency)

Returns a plain Prisma `where` object. Columns are field names.

```ts
import { buildWhere, textField, numberField } from "@xtandard/lib/filters/prisma";

const spec = { name: textField({ field: "name" }), amount: numberField({ field: "amount" }) };
const { where } = buildWhere({ spec, filters, resolveDate });
const rows = await prisma.task.findMany({ where });
```

Mapping: scalar → `equals`/`not`/`lt`/…; text → `contains`/`startsWith`/`endsWith`
with `mode: "insensitive"`; set → `in`/`notIn`; array → `hasEvery` (`@>`) /
`hasSome` (`&&`); `and`/`or`/`not` → `AND`/`OR`/`NOT`.

**Limitations (throw with a clear message):** Prisma's `where` has no raw LIKE,
so `like`/`ilike`/`notIlike` reduce to `contains`/`startsWith`/`endsWith` when
the pattern allows (`%x%`/`x%`/`%x`); patterns with internal `%`/`_` throw (use
`$queryRaw`). `arrayContained` has no Prisma operator and throws.

### In memory — `@xtandard/lib/filters/memory` (no dependencies)

Evaluates the AST in JavaScript: a plain `(row) => boolean` predicate, plus a sort
comparator and synchronous offset/cursor pagination over arrays. Use it for
client-side tables, tests, or an in-browser "server" that must answer exactly like
the real one. Fields read a property key, a dot path (`"address.city"`) or a getter
function.

```ts
import {
  applyFiltersToArray,
  buildComparator,
  buildFilterPredicate,
  createMemoryPaginator,
  dateField,
  numberField,
  textField,
} from "@xtandard/lib/filters/memory";

const spec = {
  name: textField({ path: "name" }),
  city: textField({ path: "address.city" }),
  total: numberField({ path: (o: Order) => o.cents / 100 }),
  createdAt: dateField({ path: "createdAt" }), // Date, ISO string, epoch ms or Temporal.Instant
};

const { predicate } = buildFilterPredicate({ spec, filters, resolveDate }); // (row) => boolean
const matching = applyFiltersToArray(orders, { spec, filters, resolveDate }); // same, as a new array

const { compare } = buildComparator({ sort, paths: { name: "name", createdAt: "createdAt" } });
const sorted = [...matching].sort(compare);

const paginator = createMemoryPaginator({
  rows: matching,
  sort: [{ key: "createdAt", order: "desc" }, { key: "id" }], // unique tiebreaker last
});
const page = paginator.paginate({ type: "cursor", limit: 20, cursor }); // sync, no await
```

`buildFilterNodePredicate` takes a `FilterNode` tree and `toFilterPredicate({ where,
paths })` renders a pre-compiled `CompiledWhere`. When no filter survives the
allow-list, the predicate matches every row.

**Same semantics as the SQL adapters** (a test runs one fixture through this
adapter and through knex, kysely and drizzle on a real SQLite, and checks they pick
the same rows):

- **NULL is SQL's three-valued logic.** A comparison with NULL (or a missing
  property) is UNKNOWN, `not` keeps it UNKNOWN, and a row matches only when the
  whole tree is TRUE. So `ne`, `notInArray` and `notIlike` never match NULL,
  `not (amount > 5)` doesn't match a NULL `amount`, and `x IN (1, NULL)` is TRUE
  for 1 but UNKNOWN for 2 (`NOT IN` a list with a NULL never matches). An empty
  `IN ()` is FALSE and `NOT IN ()` TRUE.
- **Text** uses `LIKE` patterns over characters: `%`, `_`, and `\` escapes the
  next character. `contains`/`startsWith`/`endsWith` escape the input
  (`escapeLike`), so `contains "50%"` matches a literal `50%`. A number matches by
  its text.
- **Dates:** a `Date` value compares by time with a `Date`, an ISO-8601 string,
  epoch milliseconds, or anything with a numeric `epochMilliseconds`
  (`Temporal.Instant`, `Temporal.ZonedDateTime`). An unparsable value is UNKNOWN.
- **Types aren't coerced.** `5` never equals `"5"` (a `bigint` compares with a
  number numerically); mismatched types are UNKNOWN, even under `not`.
- **Array ops** follow Postgres: `arrayContains` (`@>`), `arrayContained` (`<@`),
  `arrayOverlaps` (`&&`), with typed elements (`2` isn't `"2"`).

**`dialect`** (default `"postgres"`, like the kysely/knex option) picks the engine to
copy where Postgres and SQLite disagree:

| behaviour                | `postgres` (default)                      | `sqlite`                                                 |
| ------------------------ | ----------------------------------------- | -------------------------------------------------------- |
| `like`                   | case-sensitive                            | ignores ASCII case                                       |
| `ilike`, `contains`, …   | ignores case, Unicode (`Á` = `á`)         | ignores ASCII case only (`Á` ≠ `á`)                      |
| NULLs in a sort          | largest: last ascending, first descending | smallest: first ascending, last descending               |
| array op on a NULL array | UNKNOWN (no match, even under `not`)      | an empty list (`json_each`): `arrayContained` matches it |

There is no `mysql`: MySQL's `=` and `LIKE` follow the column collation (usually
case- and accent-insensitive), which an evaluator can't know.

**Sorting.** `buildComparator({ sort, paths, defaultSort })` is the in-memory
`buildOrderBy`: fields missing from `paths` are dropped, `defaultSort` applies when
nothing is left, keys apply in order and ties keep the input order
(`Array.prototype.sort` is stable). Strings compare by code point (SQLite's `BINARY`,
Postgres's `"C"` collation), not by locale; booleans `false` before `true`. NULLs
follow `dialect`, or pass `nulls: "first" | "last"` for `NULLS FIRST`/`NULLS LAST`.

**Pagination.** `createMemoryPaginator({ rows, sort })` is `createPaginator` from
`@xtandard/lib/pagination` with array fetchers, so every input style works and
`paginate` returns a plain value: page/offset requests slice the sorted rows and
report `totalItems`; cursor requests seek with `createMemoryKeyset` (the in-memory
`createDrizzleKeyset`: `keys()`, `compare(direction)`, `where(cursor, direction)`,
`fromItem(row)`), forward or backward. The seek uses the comparator's order, NULLs
included, so rows with a NULL sort key page correctly (SQL's `>` never matches NULL).

### PostgREST / Supabase — `@xtandard/lib/filters/postgrest` (no driver dependency)

Returns PostgREST query parameters as unencoded `[key, value]` pairs
(`PostgrestParams`). Columns are PostgREST column names, optionally with
`->`/`->>` JSON path steps (`meta->>city`); anything else throws.

```ts
import {
  applyParamsToPostgrest,
  buildOrder,
  buildParams,
  numberField,
  textField,
} from "@xtandard/lib/filters/postgrest";

const spec = { name: textField({ column: "name" }), amount: numberField({ column: "amount" }) };
const { params } = buildParams({ spec, filters, resolveDate });
// → [["name", "ilike.*ann*"], ["amount", "gte.100"]]

// plain fetch (any PostgREST server):
const qs = new URLSearchParams([...params, ["order", "created_at.desc"], ["limit", "20"]]);
const rows = await fetch(`${POSTGREST_URL}/tasks?${qs}`).then((r) => r.json());

// supabase-js / postgrest-js: the same params through the builder's public methods
const { order } = buildOrder({ sort, columns: { createdAt: "created_at" }, nulls: "last" });
let query = applyParamsToPostgrest(supabase.from("tasks").select("*"), params);
for (const t of order) query = query.order(t.column, t);
const { data } = await query.range(offset, offset + limit - 1);
```

Mapping: `eq`/`ne`/`lt`/… → `eq.`/`neq.`/`lt.`; set → `in.(…)` / `not.in.(…)`;
`isNull` → `is.null`, `isNotNull` → `not.is.null`; `contains`/`startsWith`/
`endsWith` → `ilike` with `*` wildcards (the user's `%`, `_`, `\` escaped);
`like`/`ilike`/`notIlike` pass the pattern through with `%` spelled `*`; array
ops → `cs`/`cd`/`ov` (`@>`/`<@`/`&&`) with a Postgres array literal; dates →
ISO-8601 instants. A top-level `and` becomes one param per condition (PostgREST
ANDs them), `or` → `or=(…)`, a negated group → `not.or=(…)`/`not.and=(…)`, a
negated condition → the `not.` operator prefix.

How values are spelled (checked against PostgREST's parser,
`ApiRequest/QueryParams.hs`):

- **Top-level values are raw.** In `name=eq.a,b` everything after `eq.` is the
  value, so nothing is quoted there (quotes would become part of the value).
- **Inside `or=(…)`/`and=(…)` and `in.(…)`**, a value holding a reserved
  character (`, . : * ( )`), a `"`/`\`, edge whitespace, or nothing at all is
  double-quoted, with `"` and `\` backslash-escaped: `or=(name.eq."Rent, May",…)`.
- **Array literals** always quote their string elements: `cs.{"a,b","x"}`.
- **A literal `*` in a pattern.** PostgREST turns every `*` in a `like`/`ilike`
  value into `%` and has no escape for it, so a pattern with a literal `*` is
  sent as `match`/`imatch` (POSIX regex `~`/`~*`) with an escaped, anchored
  regex instead: `contains "a*b"` → `imatch.a\*b`. Literal `%`/`_` are fine:
  they're backslash-escaped (Postgres's default `LIKE` escape).
- **Reserved column names.** A filter on a column named `order`, `limit`,
  `select`, `or`, … can't be a top-level param, so it's wrapped: `and=(order.eq.a)`.

`applyParamsToPostgrest(builder, params)` works with anything that has
`filter(column, operator, value)` and `or(filters)` (postgrest-js, supabase-js,
`@neondatabase/postgrest-js`): column params go through `.filter()`, logic
params through `.or()` (`and=(…)` as `.or("and(…)")`). `applyFiltersToPostgrest`
compiles and applies in one call. Filters on embedded resources
(`author.name=…`) are out of scope: expose the column through a view.

**Sorting** → `buildOrder({ sort, columns, defaultSort, nulls })` gives
`{ column, ascending, nullsFirst? }` terms, ready for postgrest-js's
`.order(column, { ascending, nullsFirst })`; `formatOrder(terms)` gives the raw
`order=` value (`created_at.desc.nullslast,id.asc`). **Keyset pagination** →
`createPostgrestKeyset({ sort, columns })` (`keys()`, `orderBy(direction)`,
`where(cursor, direction)` → `[["or", "(created_at.lt.…,and(created_at.eq.…,id.lt.9))"]]`).
Offset pagination is PostgREST's own `limit`/`offset` (or `.range(from, to)`).

### Elasticsearch / OpenSearch — `@xtandard/lib/filters/elasticsearch` (no client dependency)

Returns a Query DSL clause (plain objects) for `@elastic/elasticsearch`,
`@opensearch-project/opensearch` or a raw `_search` body. Fields are index
field names (dot paths allowed).

```ts
import {
  buildQuery,
  buildSort,
  dateField,
  numberField,
  textField,
} from "@xtandard/lib/filters/elasticsearch";

const spec = {
  name: textField({ field: "name.keyword" }), // keyword sub-field, see below
  amount: numberField({ field: "amount" }),
  createdAt: dateField({ field: "createdAt" }),
};
const { query } = buildQuery({ spec, filters, resolveDate });
const { sort } = buildSort({ sort: request.sort, fields: { createdAt: "createdAt" } });
const res = await client.search({
  index: "tasks",
  query: { bool: { filter: query ? [query, { term: { tenantId } }] : [{ term: { tenantId } }] } },
  sort,
  size: 20,
});
```

Mapping: `eq` → `term`; `lt`/`gt`/… → `range`; set → `terms`; `isNotNull` →
`exists`, `isNull` → `must_not: exists`; `contains`/`endsWith` → `wildcard` and
`startsWith` → `prefix`, both with `case_insensitive: true`; `like`/`ilike` →
`wildcard` (`%` → `*`, `_` → `?`; literal `*`, `?`, `\` escaped with `\`, Lucene's
wildcard escape) — `like` case-sensitive, `ilike` with `case_insensitive`;
`arrayContains` → one `term` per value in `bool.filter` (all must be present),
`arrayOverlaps` → `terms`; dates → ISO-8601 strings in `range`; `and` →
`bool.filter`, `or` → `bool.should` + `minimum_should_match: 1`. Everything is
filter context (no scoring) — put the clause in your `bool.filter` and keep
full-text `match` queries in `must`.

**NULL semantics match SQL.** `exists` is false for a missing field, `null`,
`[]`, and values dropped by `ignore_above`/`ignore_malformed` — all treated as
SQL NULL. In SQL, `amount <> 5` and `NOT (amount < 5)` are UNKNOWN (no match)
when `amount` is NULL; a naive `must_not` would match those documents. So `ne`,
`notInArray`, `notIlike` and every `not` add an `exists` guard
(`{ bool: { filter: [{ exists }], must_not: [p] } }`), and a `not` over a group
is pushed down with De Morgan, so every adapter returns the same rows. (On a
multi-valued field, `ne` means "has values, none equal".)

**Mapping assumptions:**

- `text`/`enum` fields must be **`keyword`** (or a text field's `.keyword`
  sub-field). `term`/`prefix`/`wildcard` match the indexed term, so on an
  analyzed `text` field they compare against tokens, not the original value. A
  `normalizer` on the keyword field (e.g. `lowercase`) also changes `eq`.
- `case_insensitive` needs Elasticsearch 7.10+ (any OpenSearch).
- Leading-wildcard patterns (`contains`, `endsWith`) scan the terms dictionary;
  on large indices prefer the [`wildcard` field type](https://www.elastic.co/docs/reference/elasticsearch/mapping-reference/keyword#wildcard-field-type)
  or an n-gram subfield.
- `date` fields parse the ISO strings with their `format` (the default
  `strict_date_optional_time||epoch_millis` does).

**Not expressible:** `arrayContained` (every element of the field is in the
list) has no script-free Query DSL form, so it **throws**. If you need it, use a
`terms_set` query with
`minimum_should_match_script: { source: "doc['tags'].size()" }`. An empty array
and a missing field are indistinguishable in the index, so `[]` behaves like
NULL (Postgres would treat `'{}'` as a value).

**Sorting** → `buildSort({ sort, fields, defaultSort, nulls })` gives the `sort`
array (`[{ createdAt: { order: "desc" } }]`); `nulls` sets `missing`
(Elasticsearch's default is `_last` in both directions, unlike Postgres).
**Keyset pagination** → `createElasticsearchKeyset({ sort, fields })` with
`sort(direction)` and `searchAfter(cursor)` for `search_after` — see
[docs/PAGINATION.md](./PAGINATION.md#elasticsearch--opensearch).

### Operator support matrix

| op                                      | drizzle  |  kysely  |   knex   | sql-tag  |       mongo       |        prisma        |  memory   |       postgrest       |     elasticsearch      |
| --------------------------------------- | :------: | :------: | :------: | :------: | :---------------: | :------------------: | :-------: | :-------------------: | :--------------------: |
| scalar, set, unary                      |    ✅    |    ✅    |    ✅    |    ✅    |        ✅         |          ✅          |    ✅     |          ✅           |   ✅ `exists` guard    |
| `between`/`notBetween` (→ half-open)    |    ✅    |    ✅    |    ✅    |    ✅    |        ✅         |          ✅          |    ✅     |          ✅           |           ✅           |
| `contains`/`startsWith`/`endsWith`      | ✅ ILIKE | ✅ ILIKE | ✅ ILIKE | ✅ ILIKE |     ✅ regex      |       ✅ mode        | ✅ ILIKE  |      ✅ `ilike`       | ✅ `wildcard`/`prefix` |
| `like`/`ilike`/`notIlike` (raw pattern) |    ✅    |    ✅    |    ✅    |    ✅    |     ✅ regex      | ⚠️ reduced or throws |    ✅     | ✅ (`imatch` for `*`) |     ✅ `wildcard`      |
| `arrayContains` (`@>`)                  |  ✅ PG   | ✅ multi | ✅ multi | ✅ multi |     ✅ `$all`     |    ✅ `hasEvery`     | ✅ PG/SQL |        ✅ `cs`        |       ✅ `term`s       |
| `arrayOverlaps` (`&&`)                  |  ✅ PG   | ✅ multi | ✅ multi | ✅ multi |     ✅ `$in`      |     ✅ `hasSome`     | ✅ PG/SQL |        ✅ `ov`        |       ✅ `terms`       |
| `arrayContained` (`<@`)                 |  ✅ PG   | ✅ multi | ✅ multi | ✅ multi | ✅ `$setIsSubset` |      ❌ throws       | ✅ PG/SQL |        ✅ `cd`        |       ❌ throws        |
| date preset (→ gte/lt)                  |    ✅    |    ✅    |    ✅    |    ✅    |        ✅         |          ✅          |    ✅     |          ✅           |           ✅           |

> **`drizzle-rqb`** (the RQBv2 `where` object) supports every operator above
> natively — RQBv2 has `ilike` + the array ops built in — so it matches the
> `drizzle` column on Postgres (its text matches are Postgres-only, see
> above). It's listed separately because it returns an object for `db.query`,
> not a `SQL` for `db.select()`.

> **memory** evaluates every operator with the SQL semantics of its `dialect`
> (`postgres` or `sqlite`, see above); `PG/SQL` means the array ops follow Postgres
> or SQLite's `json_each` reading of a NULL array.

> **postgrest** renders PostgREST's own operators, so it inherits Postgres
> semantics exactly. **elasticsearch** keeps SQL's NULL semantics with `exists`
> guards (see its section); `arrayContained` has no script-free equivalent.

> **drizzle** emits the PG array operators only — its array helpers are
> Postgres-specific. **kysely / knex / sql-tag** (`multi`) render the `array` ops for all
> three SQL dialects via their `dialect` option — see below. For MySQL/SQLite the
> "array" column is a **JSON column** (no native array type).

### SQL dialects (array ops + `ilike`)

The kysely, knex and sql-tag adapters take an optional `dialect: "postgres" | "mysql" |
"sqlite"` (default `"postgres"`). It changes the ops with no portable
spelling — the **array** ops and case-insensitive **`ilike`** — plus the `LIKE`
escape clause and (knex only) identifier quoting; everything else is identical
across dialects.

| op                        | `postgres`    | `mysql` (JSON column)        | `sqlite` (JSON column, JSON1)                           |
| ------------------------- | ------------- | ---------------------------- | ------------------------------------------------------- |
| `arrayContains` (A ⊇ B)   | `col @> ?`    | `JSON_CONTAINS(col, ?)`      | `NOT EXISTS (… json_each(?) … NOT IN (json_each(col)))` |
| `arrayContained` (A ⊆ B)  | `col <@ ?`    | `JSON_CONTAINS(?, col)`      | `NOT EXISTS (… json_each(col) … NOT IN (json_each(?)))` |
| `arrayOverlaps` (A ∩ B≠∅) | `col && ?`    | `JSON_OVERLAPS(col, ?)`      | `EXISTS (… json_each(col) … IN (json_each(?)))`         |
| `contains`/…/`ilike`      | `col ILIKE ?` | `col LIKE ? ESCAPE CHAR(92)` | `col LIKE ? ESCAPE '\'`                                 |

```ts
// MySQL: arrayContains on a JSON column → JSON_CONTAINS, candidate bound as JSON text
buildWhereSql({
  spec: { tags: arrayField({ column: "tags" }) },
  filters: [
    { field: "tags", filter: { kind: "array", operator: "arrayContains", values: ["a", "b"] } },
  ],
  dialect: "mysql",
});
// → { sql: "JSON_CONTAINS(`tags`, ?)", bindings: ['["a","b"]'] }
```

Notes:

- **MySQL** needs the column typed `JSON`; `JSON_OVERLAPS` requires MySQL 8.0.17+.
- **SQLite** needs the JSON1 extension (bundled by default since 3.38) and the
  list stored as a JSON array text; the `json_each(…)` subqueries handle
  duplicates correctly (set semantics).
- **`ilike`** is Postgres-only syntax — on MySQL/SQLite it folds to `LIKE`
  (case-insensitive by collation / ASCII), the closest portable spelling. `like`
  (case-sensitive intent) is unchanged everywhere.
- **`LIKE` escaping:** `contains`/`startsWith`/`endsWith` escape the user's `%`,
  `_` and `\` with a backslash (`escapeLike`), so they match literally. Backslash
  is Postgres's default `LIKE` escape; SQLite has none and MySQL loses its default
  under `NO_BACKSLASH_ESCAPES`, so those dialects add an `ESCAPE` clause (MySQL
  spells it `CHAR(92)`, which means `\` in every `sql_mode`). Your own
  `like`/`ilike`/`notIlike` patterns get the same clause, so `\` escapes a
  wildcard on all three dialects.
- **knex on MySQL** quotes identifiers with backticks (`` `tasks`.`status` ``);
  double quotes would be string literals unless `ANSI_QUOTES` is on. Kysely
  quotes through its own dialect, and sql-tag through your client's `sql(identifier)`
  (Bun.sql uses backticks on MySQL).
- **drizzle** has no `dialect` option: it reads the dialect from the spec's
  columns. On a SQLite or MySQL column, text matches render as
  `like ? escape '\'` / `like ? escape char(92)` (same reasoning as above); its
  array helpers stay Postgres-only. `drizzle-rqb`'s v1 callback does the same;
  its v2 object can't (see the RQB section).

### Condition fields (a computed condition, not a column)

A field of the spec is usually a column. `conditionField` declares one whose condition is
**computed**: `where` receives the operator and the value and answers with the adapter's own
expression. Use it for an `exists (…)` that PostgreSQL turns into a semi-join, a rule over
several columns (a `state` that is a rule), or a condition that should use its own index ("has
an open report").

```ts
import { and, eq, exists, not, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { buildWhere, conditionField, textField } from "@xtandard/lib/filters/drizzle";

const openReports = new QueryBuilder()
  .select({ one: sql`1` })
  .from(report)
  .where(and(eq(report.spaceId, space.id), eq(report.open, true)));

const spec = {
  state: textField({ column: space.state }),
  hasOpenReport: conditionField({
    kind: "boolean",
    operators: ["eq"],
    where: ({ value }) => (value ? exists(openReports) : not(exists(openReports))),
  }),
};
buildWhere({
  spec,
  filters: [{ field: "hasOpenReport", filter: { kind: "boolean", operator: "eq", value: true } }],
});
// → exists (select 1 from "report" where ("report"."space_id" = "space"."id" and "report"."open" = $1))
```

Forcing the expression into a column field (`booleanField({ column: sql`exists (…)` })`, a type
error) renders `exists (…) = $1`. PostgreSQL accepts that, but it plans it as a per-row
`SubPlan`. A bare `exists`/`not exists` is pulled up into a semi-join or anti-join. The test
suite checks both plans on real Postgres.

How it fits:

- **The AST doesn't change.** The compiler lowers a condition field's filter like a column's,
  and the renderer hands each lowered leaf to `where` instead of a column. So `between` arrives
  as two calls (`gte`, `lte`, ANDed), `notBetween` as `lt` / `gt` (ORed), a `date` preset as
  `gte` / `lt` with the resolved `Date`s, and `isNull` / `isNotNull` without a value. The
  argument is typed from `kind` and `operators` (`ConditionCall<K, O>`), e.g.
  `{ operator: "eq"; value: boolean }`. Return `undefined` to add nothing.
- **It is a field like any other.** It works inside `not`/`and`/`or` (each renderer negates it
  its own way: SQL `not (…)`, Mongo `$nor`, Prisma/RQB `NOT`, Elasticsearch `must_not`), with
  `unknown` (a wrong kind is `wrong_kind`), and with `describeColumnFilter`.
- **`operators` is an allow-list in every mode.** No column backs the field, so an operator
  outside it is `wrong_operator`, and it is dropped even under the default `"drop"`.

| Adapter             | `where` answers with                                             |
| ------------------- | ---------------------------------------------------------------- |
| `/drizzle`          | `SQL` (or `undefined`)                                           |
| `/kysely`           | an `Expression<SqlBool>` (`sql<SqlBool>`…``, `eb.exists(…)`)     |
| `/knex`             | a raw `{ sql, bindings }` fragment (`?` placeholders)            |
| `/sql-tag`          | a fragment of the `sql` tag, passed as `where`'s second argument |
| `/memory`           | a row test `(row) => boolean \| null` (`null` = UNKNOWN)         |
| `/mongo`            | a Mongo filter object (`$elemMatch`, `$expr`, …)                 |
| `/prisma`           | a Prisma `where` object (relation filters: `some`/`none`)        |
| `/drizzle-rqb` (v2) | an RQB v2 `where` object (relation filter, `RAW`)                |
| `/elasticsearch`    | a Query DSL clause (`nested`, `script`, …)                       |

Not supported: `/postgrest` has no expression to hand back (PostgREST filters are
`column=op.value` pairs; use an embedded-resource filter or a view column instead), and the
drizzle-rqb **v1** callback builders (`buildRqbV1Where`) keep column-only specs. The TanStack
bridge needs nothing: its `kinds` just name the field.

## Sorting

`Sort` is a `{ field, dir }[]`. Parse the compact query form and render it
allow-listed to columns (the SQL adapters expose `buildOrderBy`):

```ts
import { parseSortParam, serializeSort } from "@xtandard/lib/filters";

const { sort } = parseSortParam({ value: "createdAt:desc,name:asc" }); // asc/desc, any case; missing → desc; other → dropped
serializeSort({ sort }); // "createdAt:desc,name:asc"

// strict: `fields` allow-lists the names, `unknown` works as in the compilers
parseSortParam({ value: "nope:sideways,name:asc", fields: ["name"], unknown: "refuse" });
// → [null, [{ path: ["value", 0], field: "nope", problem: "unknown_field" }]]

// drizzle / kysely:
const { orderBy } = buildOrderBy({
  sort,
  columns,
  defaultSort: [{ field: "createdAt", dir: "desc" }],
});
db.select()
  .from(t)
  .orderBy(...orderBy);
```

In memory, `buildComparator` from `@xtandard/lib/filters/memory` takes the same
`sort`/`defaultSort` with `paths` and returns `{ compare }` for `Array.prototype.sort`.
PostgREST's `buildOrder` returns `order` terms and Elasticsearch's `buildSort` a
`sort` array, both with an optional `nulls: "first" | "last"`.

> Use `buildOrderBy` with `db.select(...).orderBy(...)`, **not** the RQB query —
> RQB aliases the root table and breaks column-referencing SQL.

## Compact URL encoding

The model is intentionally verbose — `{ kind, operator, value }` is great DX in
code. But in a URL it's noisy: a three-clause group can run past 300 chars. The
**compact codec** shrinks the wire form **without touching the model** — encode
right before you put it in the address bar, decode right after you read it.

It does three things: flattens the `filter` wrapper into the column node,
collapses connectives to a single key (`{ and: [...] }` / `{ or: [...] }` /
`{ not: … }`), and abbreviates keys + operators (`field`→`f`, `operator`→`o` with
short codes like `contains`→`ct`, `inArray`→`iA`). It is also **spec-aware**:
`kind` is **not stored** — it's recovered on decode from the `field → kind`
allow-list the client already has (a resource's `_metadata`). Decode is
defensive: a leaf with a field not in the allow-list, an unknown operator code,
or a wrong-typed argument (one bad element in a `values` list is enough) is
dropped whole (the same posture as the compiler), and you still
validate the reconstructed model as usual.

```mermaid
flowchart LR
  NODE["FilterNode<br/>(verbose model)"] -->|compactFilterNode| CMP["compact form<br/>(no kind, short keys)"]
  CMP -->|"rison.encode"| URL["URL param"]
  URL -->|"rison.decode"| CMP2["compact form"]
  CMP2 -->|"expandFilterNode + kinds"| NODE2["FilterNode<br/>(invalid leaves dropped)"]
  NODE2 -->|"validate, then adapter"| SRV["buildFilterNode"]
```

```ts
import { compactFilterNode, expandFilterNode } from "@xtandard/lib/filters";

const kinds = { title: "text", status: "enum", priority: "number" }; // from _metadata

// FE → URL
const { compact } = compactFilterNode({ node });
const param = rison.encode(compact); // (or:!((f:title,o:ct,v:inves),(f:status,o:iA,vs:!(todo,in_progress)),(and:!((f:priority,o:eq,v:1)))))

// URL → FE (kind restored from `kinds`)
const { node } = expandFilterNode({ compact: rison.decode(param), kinds });
```

Versus the verbose form, the example above goes from ~330 → ~120 chars. The
roughly equivalent verbose Rison was:

```
(nodes:!((field:title,filter:(kind:text,operator:contains,value:inves),type:column),(field:status,filter:(kind:enum,operator:inArray,values:!(todo,in_progress)),type:column),(nodes:!((field:priority,filter:(kind:number,operator:eq,value:1)),type:column)),type:and),type:or)
```

- **Flat lists**: `compactFilters({ filters })` / `expandFilters({ compact, kinds })`
  for the `ColumnFilter[]` (implicit-AND) case — the compact form is just an
  array of leaves.
- **Bind once**: `createFilterUrlCodec({ kinds })` returns
  `{ encodeNode, decodeNode, encodeFilters, decodeFilters }` — sugar for plugging
  into a URL-state codec (e.g. `parseAsCodec(risonCodec(...))`).
- **Strict decode**: `expandFilterNode` / `expandFilters` take `unknown` and
  `limits` like the compilers (see [Strictness](#strictness-unknown-drop--report--refuse)):
  a field not in `kinds` is `unknown_field`, an unknown or kind-invalid operator
  code `wrong_operator`, a bad argument `wrong_value`, with paths into the
  compact form (`["compact", "or", 2]`). The compact tree is measured
  iteratively first, so a 5,000-level URL is refused (or throws a
  `FilterLimitError` in the plain call) instead of overflowing the stack.
  `createFilterUrlCodec`'s bound `decodeNode`/`decodeFilters` keep the plain
  `"drop"` behaviour.

  ```ts
  expandFilterNode({
    compact: rison.decode(param),
    kinds,
    unknown: "refuse",
    limits: { depth: 4 },
  });
  // → [{ node }, null] or [null, problems]
  ```

- A `within` period is `{ o: "wi", l, u, tz }` (the last `l` units) or
  `{ o: "wi", th, tz }` (this unit). `ws` is optional in both.
- The code tables are exported (`OPERATOR_CODE` / `operatorFromCode`,
  `UNIT_CODE` / `unitFromCode`) if you need to read or extend them.
- **Interactive filter-builders**: by default `decodeNode`/`expandFilterNode`
  PRUNE an `and`/`or` group that decodes to zero children (defensive — a stale or
  hand-edited URL collapses to a valid subset). When the URL is the source of
  truth for a tree being **edited**, that drops a just-added still-empty group
  (the "Add group" → empty box pattern) on the next round-trip. Pass
  `keepEmptyGroups: true` (on `expandFilterNode` or `createFilterUrlCodec`) to
  keep empty containers — invalid LEAVES (non-allow-listed field, unknown
  operator, bad value) are still dropped in both modes; only the empty-container
  collapse changes.

  ```ts
  const codec = createFilterUrlCodec({ kinds, keepEmptyGroups: true });
  codec.decodeNode({ and: [] }); // → { type: "and", nodes: [] } (kept, not null)
  ```

> The codec is **frontend-safe and zero-dependency** (part of the core
> `@xtandard/lib/filters`). The model is unchanged — adapters, validation, and
> everything server-side still consume the verbose objects; the compact form
> exists only between `encode` and `decode`.

## Describing filters (chip labels)

`describeFieldFilter` / `describeColumnFilter` render short, human labels for
active-filter chips (frontend-safe, no drizzle). The `date` preset's label is
**injected** (`describeDate`) — without it, a preset falls back to its operator
label:

```ts
import { describeColumnFilter } from "@xtandard/lib/filters";

describeColumnFilter({
  columnFilter: {
    field: "amount",
    filter: { kind: "number", operator: "between", from: 1, to: 9 },
  },
  label: "Amount",
}); // "Amount between 1 – 9"

describeColumnFilter({
  columnFilter: { field: "createdAt", filter: datePreset },
  label: "Created",
  describeDate: (f) => formatPreset(f), // your DST-aware label
}); // "Created Feb 2026"

describeColumnFilter({
  columnFilter: {
    field: "createdAt",
    filter: { kind: "date", operator: "within", last: 7, unit: "day", timeZone: "UTC" },
  },
  label: "Created",
}); // "Created in the last 7 days" (built in; pass `describePeriod` to translate)
```

## Resource metadata (backend-driven UIs)

`ResourceMetadata` / `FieldMetadata` are a serializable contract a backend can
expose (e.g. at `…/_metadata`) so a frontend renders a filter bar with no
hand-written field defs:

```ts
import type { ResourceMetadata } from "@xtandard/lib/filters";
import { OPERATORS_BY_KIND } from "@xtandard/lib/filters";

const metadata: ResourceMetadata = {
  name: "tasks",
  fields: [
    {
      field: "name",
      label: "Name",
      kind: "text",
      filterable: true,
      sortable: true,
      operators: [...OPERATORS_BY_KIND.text],
    },
    {
      field: "status",
      label: "Status",
      kind: "enum",
      filterable: true,
      sortable: false,
      operators: [...OPERATORS_BY_KIND.enum],
      options: [{ value: "open", label: "Open" }],
    },
  ],
  defaultSort: [{ field: "createdAt", dir: "desc" }],
  pagination: { styles: ["offset", "cursor"] },
  crud: { read: true, create: true, update: true, delete: false },
};
```

## TanStack Table

`@xtandard/lib/filters/tanstack-table` connects a [TanStack Table](https://tanstack.com/table)
to this model, so the table can filter, sort and paginate **on the server**
(`manualFiltering`, `manualSorting`, `manualPagination`) with its state kept in
the URL. Its typings need **TypeScript 5.4+** (they use `NoInfer`). It converts the
table's state slices to and from the model:

| Table state     | Model                                         | Functions                                                    |
| --------------- | --------------------------------------------- | ------------------------------------------------------------ |
| `columnFilters` | `ColumnFilter[]`                              | `bridge.toFilters` / `bridge.fromFilters`                    |
| `globalFilter`  | an `or` of `text` filters (in a `FilterNode`) | `bridge.globalFilterNode` / `bridge.toFilterNode`            |
| `sorting`       | `Sort`                                        | `bridge.toSort` / `bridge.fromSort` (or `toSort`/`fromSort`) |
| `pagination`    | page/offset `PaginationInput`, or a cursor    | `toPagination` / `fromPagination`, `toCursorPagination`      |

It has **no dependencies**. The table state is typed structurally
(`TableColumnFiltersState`, `TableSortingState`, `TablePaginationState`), and
those shapes are the same in `@tanstack/table-core` **v8 and v9** (a type test
checks both), so it works with every TanStack Table adapter (React, Vue, Solid,
Svelte, Angular, Lit).

### The column spec

A table column's filter value is `unknown` to TanStack: a text input stores a
string, a range filter a `[min, max]` pair, a multi-select an array. The bridge
needs to know, per column, how that value maps to a model filter and back. You
declare it once with `createTableBridge` and a builder per filterable column:

```ts
import {
  booleanColumn,
  createTableBridge,
  multiSelectColumn,
  numberRangeColumn,
  textColumn,
} from "@xtandard/lib/filters/tanstack-table";

export const productTable = createTableBridge({
  columns: {
    name: textColumn(), // "board" → { kind: "text", operator: "contains", value: "board" }
    category: multiSelectColumn(), // ["games"] → { kind: "enum", operator: "inArray", values: ["games"] }
    price: numberRangeColumn({ field: "priceCents" }), // [1000, ] → { kind: "number", operator: "gte", … }
    inStock: booleanColumn(), // true → { kind: "boolean", operator: "eq", value: true }
  },
  globalFilter: { fields: ["name", "sku"] }, // the search box: name OR sku contains the text
});

productTable.kinds;
// → { name: "text", category: "enum", priceCents: "number", inStock: "boolean", sku: "text" }
```

| Builder             | Table value                                                                                   | Model filter                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `textColumn`        | `string`                                                                                      | `text` `contains` (or `operator`)                                            |
| `numberColumn`      | `number` (or a numeric string)                                                                | `number` `eq` (or `operator`)                                                |
| `numberRangeColumn` | `[min, max]`, either bound open                                                               | `between` / `gte` / `lte`                                                    |
| `selectColumn`      | one value                                                                                     | `eq` on `enum` (or `kind: "text"`/`"number"`)                                |
| `multiSelectColumn` | an array of values                                                                            | `inArray` (or `notInArray`) on `enum`/`text`/`number`                        |
| `booleanColumn`     | `boolean`                                                                                     | `boolean` `eq`                                                               |
| `dateColumn`        | a date preset without `kind` (`timeZone` default); with `within: true` also a `within` period | `date` preset (your `resolveDate`) or `within` period (your `resolvePeriod`) |
| `arrayColumn`       | an array of values                                                                            | `arrayOverlaps` (has any), or `arrayContains` (has all)                      |
| `filterColumn`      | the filter minus `kind`: `{ operator, value }`…                                               | any operator of `kind` (for a column with an operator picker)                |
| `customColumn`      | yours                                                                                         | your `toFilter` / `fromFilter`                                               |

- **`field`** renames: the table column `price` filters and sorts the model
  field `priceCents`. `bridge.kinds` is keyed by model field, ready for
  `compileFilters`, `createFilterUrlCodec` and the adapters' specs.
- **Values are checked, not trusted.** A value of the wrong shape, an empty
  string, `[ , ]` or `[]` means "no filter" for that column. Number builders
  accept numeric strings (what an `<input>` gives you). `filterColumn` checks its
  value the way the compact URL codec checks a leaf.
- **Unknown column ids are dropped** by `toFilters`, and `fromFilters` drops a
  filter no column can show (an unknown field, another kind, or an operator the
  column doesn't produce, e.g. `startsWith` on a `textColumn()`), keeping the
  first filter per column. `toFilters(columnFilters, { unknown: "report" | "refuse" })`
  tells you instead: an unknown column id is `unknown_field`, a value its column
  can't read is `wrong_value` (an empty value is still just "no filter").
- **Round trip.** `fromFilters(toFilters(columnFilters))` gives back the same
  state, normalized (`"10"` → `10`, swapped range bounds put in order, empty
  values removed), and `toFilters(fromFilters(filters))` gives back `filters` for
  any filter the columns produce.
- **Types are inferred** from the spec: `InferTableFilterValues<typeof bridge.columns>`
  is each column's value type (`{ price: [number | undefined, number | undefined]; … }`),
  and `bridge.kinds` has literal kinds.
- `createTableBridge` throws if two columns map to the same field, or a
  global-filter field is a column of a kind other than `text`.

### Table → URL → server → table

Keep the model in the URL, not the raw table state: column filters through the
[compact codec](#compact-url-encoding), the global filter as a plain string, the
sort as `field:dir`, and the page as a 1-based number. Then derive the table's
state from the URL on every render, and write every change back to it:

```mermaid
flowchart LR
  T["table state<br/>columnFilters, globalFilter,<br/>sorting, pagination"] -->|"toFilters, toSort"| M["model<br/>ColumnFilter[], Sort"]
  M -->|"compact codec + Rison"| U["URL<br/>?filters=…&q=…&sort=…&page=…"]
  U -->|"createLoader"| S["server: toFilterNode,<br/>then an adapter"]
  S -->|"rows + PageInfo"| T
  U -->|"fromFilters, fromSort"| T
```

The shared module, imported by the browser and the server:

```ts
// products/table.ts
import { decode, encode } from "@effective/rison";
import { createFilterUrlCodec, type FiltersRequest } from "@xtandard/lib/filters";
import {
  parseAsCodec,
  parseAsInteger,
  parseAsString,
  type ValueCodec,
} from "@xtandard/lib/tanstack/server";
import { productTable } from "./bridge"; // the createTableBridge(...) above

const urlCodec = createFilterUrlCodec({ kinds: productTable.kinds });
const filtersCodec: ValueCodec<FiltersRequest> = {
  encode: (filters) => encode(urlCodec.encodeFilters(filters)),
  decode: (token) => urlCodec.decodeFilters(decode(token)),
};

export const productSearch = {
  filters: parseAsCodec(filtersCodec).withDefault([]),
  q: parseAsString.withDefault(""),
  sort: parseAsString.withDefault(""),
  page: parseAsInteger.withDefault(1),
  pageSize: parseAsInteger.withDefault(20),
};
```

The table (React and TanStack Table v9 here; with v8, `useReactTable` takes the
same `state`, `on*Change` and `manual*` options, and any other adapter works the
same way):

```tsx
import {
  columnFilteringFeature,
  functionalUpdate,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { parseSortParam, serializeSort } from "@xtandard/lib/filters";
import {
  fromPagination,
  tablePaginationOptions,
  toPagination,
} from "@xtandard/lib/filters/tanstack-table";
import { useQueryStates } from "@xtandard/lib/tanstack";

const [search, setSearch] = useQueryStates(productSearch);

// URL → table state
const columnFilters = productTable.fromFilters(search.filters);
const sorting = productTable.fromSort(parseSortParam({ value: search.sort }).sort);
const { pagination } = fromPagination({
  pagination: { type: "page", page: search.page, pageSize: search.pageSize },
});

const { data } = useQuery({ queryKey: ["products", search], queryFn: () => fetchProducts(search) });

const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  rowPaginationFeature,
});

const table = useTable({
  features,
  columns,
  data: data?.items ?? emptyRows,
  manualFiltering: true,
  manualSorting: true,
  manualPagination: true,
  ...tablePaginationOptions({ pagination, pageInfo: data?.pageInfo }), // pageCount, rowCount
  state: { columnFilters, globalFilter: search.q, sorting, pagination },
  // table state → URL (a new filter or sort goes back to page 1)
  onColumnFiltersChange: (updater) =>
    setSearch({
      filters: productTable.toFilters(functionalUpdate(updater, columnFilters)),
      page: 1,
    }),
  onGlobalFilterChange: (q) => setSearch({ q: String(q ?? ""), page: 1 }),
  onSortingChange: (updater) =>
    setSearch({
      sort: serializeSort({ sort: productTable.toSort(functionalUpdate(updater, sorting)) }),
      page: 1,
    }),
  onPaginationChange: (updater) => {
    const next = toPagination({ pagination: functionalUpdate(updater, pagination) }).pagination;
    setSearch({ page: next.page, pageSize: next.pageSize });
  },
});
```

On the server, read the same URL, validate, and hand one `FilterNode` (column
filters AND the global search) to any adapter:

```ts
import * as v from "valibot";
import { parseSortParam } from "@xtandard/lib/filters";
import { FiltersRequestSchema } from "@xtandard/lib/filters/valibot";
import { buildFilterNode, buildOrderBy } from "@xtandard/lib/filters/drizzle";
import { toOffsetWindow } from "@xtandard/lib/pagination";
import { createLoader } from "@xtandard/lib/tanstack/server";

const loadSearch = createLoader(productSearch);

export async function listProducts(req: Request) {
  const search = loadSearch(req.url);
  const filters = v.parse(FiltersRequestSchema, search.filters);

  const node = productTable.toFilterNode({ filters, globalFilter: search.q });
  const { where } = node ? buildFilterNode({ spec, node }) : { where: undefined };
  const { orderBy } = buildOrderBy({ sort: parseSortParam({ value: search.sort }).sort, columns });
  const { limit, offset } = toOffsetWindow({
    type: "page",
    page: search.page,
    pageSize: search.pageSize,
  });
  // … select where/orderBy/limit/offset, count, and answer { items, pageInfo }
}
```

`spec` (here Drizzle's `textField`/`numberField`/…) and `columns` are the
server's allow-lists, keyed by the same model fields as `productTable.kinds`
(including the global-filter fields). Field names that aren't there are
dropped, as everywhere else.

### Cursor pagination

TanStack Table pages by index; a cursor API pages by "after this row". Keep the
cursors you have seen in component state: `cursors[i]` is the `after` cursor of
page `i + 1`. `toCursorPagination` turns the table's `pagination` into a
`CursorPagination` request, and `rememberCursor` records each response's
`endCursor`:

```ts
import { rememberCursor, toCursorPagination } from "@xtandard/lib/filters/tanstack-table";

const [cursors, setCursors] = useState<readonly string[]>([]); // reset on filter/sort/size change

const request = toCursorPagination({ pagination, cursors });
// → { pagination: { type: "cursor", limit: 20, cursor: cursors[pageIndex - 1] ?? null, direction: "forward" },
//     pageIndex }   (clamped to the furthest page the cursors reach)

// after the response:
setCursors(rememberCursor({ cursors, pageIndex: request.pageIndex, pageInfo }).cursors);
```

Without a total, `tablePaginationOptions` sets `pageCount` to "this page, plus
one while `hasNextPage`", so the table's `getCanNextPage()` follows the server.
A page index the cursors can't reach yet (a reload on page 4) is clamped, and
`request.pageIndex` tells you where you are. Store `pageIndex` in the URL only
if that's acceptable; otherwise keep cursor pagination in component state.

## End-to-end: a REST list endpoint

Validation + filters + sort + pagination, all from `@xtandard/lib`:

```ts
import * as v from "valibot";
import { FiltersRequestSchema } from "@xtandard/lib/filters/valibot";
import { parseSortParam, parsePaginationParams, toRestEnvelope } from "@xtandard/lib/filters";
import {
  buildWhere,
  buildOrderBy,
  dateField,
  textField,
  enumField,
} from "@xtandard/lib/filters/drizzle";

const spec = {
  name: textField({ column: tasks.name }),
  status: enumField({ column: tasks.status }),
  createdAt: dateField({ column: tasks.createdAt }),
};
const columns = { name: tasks.name, status: tasks.status, createdAt: tasks.createdAt };

export async function listTasks(req: Request) {
  const url = new URL(req.url);
  const filters = v.parse(
    FiltersRequestSchema,
    JSON.parse(url.searchParams.get("filters") ?? "[]"),
  );
  const { sort } = parseSortParam({ value: url.searchParams.get("sort") });
  const page = parsePaginationParams(url.searchParams);

  const { where } = buildWhere({ spec, filters, resolveDate });
  const { orderBy } = buildOrderBy({
    sort,
    columns,
    defaultSort: [{ field: "createdAt", dir: "desc" }],
  });

  const items = await db
    .select()
    .from(tasks)
    .where(where)
    .orderBy(...orderBy)
    .limit(page.pageSize ?? 20);
  return Response.json(
    toRestEnvelope({ items, pageInfo: { hasNextPage: false, hasPreviousPage: false } }),
  );
}
```

GraphQL works the same way — validate the input args, then `buildWhere` +
`fromRelayArgs`/`toRelayConnection` from `@xtandard/lib/filters` (re-exported from
`@xtandard/lib/pagination`). See [docs/PAGINATION.md](./PAGINATION.md) for the
pagination half.

## Writing your own adapter

Call `compileFilters` and walk the `CompiledWhere` AST. A minimal sketch:

```ts
import { compileFilters, type CompiledWhere } from "@xtandard/lib/filters";

function render(node: CompiledWhere): MyWhere {
  switch (node.type) {
    case "cond":
      return myLeaf(node.cond); // CompiledCond: { field, op } + value | values (none for isNull/isNotNull)
    case "and":
      return myAnd(node.nodes.map(render));
    case "or":
      return myOr(node.nodes.map(render));
    case "not":
      return myNot(render(node.node));
  }
}

export function buildWhere(input: {
  spec: Record<string, FieldKind>;
  filters: ColumnFilter[];
  resolveDate?: DateFilterResolver;
}) {
  const { where } = compileFilters(input);
  return where ? render(where) : undefined;
}
```

The AST already resolves dates, lowers `between`, and drops non-allow-listed
fields, so an adapter only maps the 19 normalized leaf ops (`CompiledOp`) + and/or/not.

## Security

- **Allow-list by spec.** Clients send public field names; only fields present
  in the spec (with a matching kind) are emitted — never a client-supplied
  column. Unknown fields are silently dropped by default: for user-facing filters
  pass `unknown: "refuse"`, so a typo or a forged field fails the request instead of
  widening it to every row (see [Strictness](#strictness-unknown-drop--report--refuse)).
- **Bound the size.** Pass `limits` (`depth`/`conditions`/`values`) for user input;
  the depth is always capped at `MAX_FILTER_DEPTH` (100), checked without recursion.
- **Server-owned identifiers.** Adapter column references (Drizzle/Kysely
  columns, Knex/sql-tag identifier strings, Mongo paths, Prisma fields,
  PostgREST columns, Elasticsearch fields) come from your code, not request
  data. Knex and sql-tag validate identifier strings and **throw** on anything
  outside `col` / `table.col`; PostgREST columns must be identifiers (optionally
  with `->`/`->>` steps).
- **Parameterized values.** Every value is bound (Drizzle/Kysely SQL params,
  Knex `?`, Bun.sql/postgres.js template parameters, Mongo/Prisma/Elasticsearch
  object values) — no string interpolation of user input. PostgREST values travel
  in the query string, quoted/escaped per its grammar so they can't change the
  filter's structure.
- **Validate the request shape** (valibot or your validator) before building.

## API reference

### `@xtandard/lib/filters` (core, zero deps)

- **Model types:** `FieldKind`, `FieldFilter`, `TextFilter`, `NumberFilter`,
  `EnumFilter`, `BooleanFilter`, `DateFilter`, `DatePreset`, `DateUnit`,
  `ArrayFilter`, `ColumnFilter`, `FiltersRequest`, `FilterNode`, `Sort`,
  `SortItem`, `SortDirection`, `FieldKindSpec`, `ScalarValue`.
- **Compiled AST:** `CompiledWhere`, `CompiledCond`, `CompiledOp`, `TextMatchOp`.
- **Compiler:** `compileFilters`, `compileFilterNode`, `DateFilterResolver`,
  `DatePeriodResolver`, `FilterClock`, `DateResolveOptions`, `SqlDialect`, `escapeLike`,
  `sqlTextOp`.
- **Periods:** `DateWithin`, `DATE_PERIOD_OPERATORS`, `describePeriod`, `DescribePeriod`.
- **Strictness & limits:** `UnknownMode`, `FilterProblem`, `FilterProblemKind`,
  `FilterLimitProblem`, `FilterIssue`, `FilterLimits`, `FilterPath`, `FilterOutcome`,
  `StrictnessOptions`, `Result`, `MAX_FILTER_DEPTH`, `FilterLimitError`,
  `isWithinFilterDepth`.
- **Condition fields:** `ConditionCall`, `AnyConditionCall`, `OperatorOf`,
  `ConditionFieldBase`, `conditionCall`, `isConditionField` (each adapter exports its own
  typed `conditionField`).
- **Compact URL codec:** `compactFilterNode`, `expandFilterNode`,
  `compactFilters`, `expandFilters`, `createFilterUrlCodec`, `OPERATOR_CODE`,
  `operatorFromCode`, `UNIT_CODE`, `unitFromCode`, `CompactNode`, `CompactLeaf`.
- **Operators:** `OPERATORS_BY_KIND` and the `*_OPERATORS` constants +
  `*Operator` types.
- **Sort:** `parseSortParam` (+ `fields`, `unknown`), `serializeSort`, `SortParamInput`.
- **Describe:** `describeFieldFilter`, `describeColumnFilter`, `DescribeDate`,
  `describePeriod`, `DescribePeriod`.
- **Resource metadata:** `ResourceMetadata`, `FieldMetadata`, `FieldOption`,
  `ResourceCrud`, `PaginationStyle`.
- **Pagination re-exports:** `parsePaginationParams`, `fromRelayArgs`,
  `toRelayConnection`, `toRestEnvelope`, `infinitePaginationOptions` (+ types).

### `@xtandard/lib/filters/{valibot,zod,arktype,effect,typebox}` (each + `@js-temporal/polyfill`)

The five ready-made schema subpaths export the **same names**: `FieldFilterSchema`,
`TextFilterSchema`, `NumberFilterSchema`, `EnumFilterSchema`, `BooleanFilterSchema`,
`DateFilterSchema`, `DatePresetSchema`, `DateWithinSchema`, `ArrayFilterSchema`, `ColumnFilterSchema`,
`FiltersRequestSchema`, `FilterNodeSchema`, `SortItemSchema`, `SortSchema`. Peer is
the matching validator (`valibot` / `zod` / `arktype` / `effect` / `typebox` 1.x). For effect 4,
`@xtandard/lib/filters/effect/v4` exports the same names (`/effect` stays on
effect 3). A `*.test-d.ts` asserts each schema's inferred output equals the model
type.

### `@xtandard/lib/filters/tanstack-table` (zero deps; TanStack Table v8 and v9)

- **Bridge:** `createTableBridge` → `TableBridge` (`kinds`, `toFilters`, `fromFilters`,
  `globalFilterNode`, `toFilterNode`, `toSort`, `fromSort`), `TableGlobalFilterOptions`.
- **Column builders:** `textColumn`, `numberColumn`, `numberRangeColumn`, `selectColumn`,
  `multiSelectColumn`, `booleanColumn`, `dateColumn`, `arrayColumn`, `filterColumn`,
  `customColumn` → `TableColumnSpec`; inference: `InferTableFilterValues`, `InferTableKinds`;
  date values `DatePresetValue`, `DatePeriodValue`.
- **Sort / pagination:** `toSort`, `fromSort`, `toPagination`, `fromPagination`,
  `tablePaginationOptions`, `toCursorPagination`, `rememberCursor`, `TableCursors`.
- **State types:** `TableColumnFiltersState`, `TableSortingState`, `TablePaginationState`.

### Adapters

| Entry            | Peer                       | Key exports                                                                                                                                                                                                                                                            |
| ---------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/drizzle`       | `drizzle-orm` (v0.45 ∪ v1) | `buildWhere`, `buildFilterNode`, `toDrizzleWhere`, `conditionField`, `buildOrderBy`, `createDrizzleKeyset`, `combineWhere`, `dateField`/…, `FieldSpec`, `FilterSpec`, `ColumnOf`                                                                                       |
| `/drizzle-rqb`   | —                          | v2 (object): `buildWhere`, `buildFilterNode`, `toDrizzleRqbWhere`, `conditionField`, `DrizzleRqbWhere`. v1 (callback): `buildRqbV1Where`, `buildRqbV1FilterNode`, `toDrizzleRqbV1Callback`, `RqbV1Operators`, `RqbV1Sql`. Shared `dateField`/…, `DrizzleRqbFilterSpec` |
| `/kysely`        | `kysely`                   | `buildWhere`, `buildFilterNode`, `buildOrderBy`, `toKyselyWhere`, `conditionField`, `dateField`/…, `KyselyFilterSpec`, `SqlDialect`                                                                                                                                    |
| `/knex`          | —                          | `buildWhereSql`, `buildFilterNodeSql`, `applyFiltersToKnex`, `toFilterWhereSql`, `conditionField`, `dateField`/…, `KnexFilterSpec`, `SqlDialect`                                                                                                                       |
| `/sql-tag`       | —                          | `buildWhere`, `buildFilterNode`, `buildOrderBy`, `toSqlTagWhere`, `conditionField`, `dateField`/…, `SqlTagFilterSpec`, `SqlTag`, `SqlTagFragment`, `SqlDialect`                                                                                                        |
| `/mongo`         | —                          | `buildFilter`, `buildFilterNode`, `toMongoFilter`, `conditionField`, `dateField`/…, `MongoFilterSpec`, `MongoFilter`                                                                                                                                                   |
| `/prisma`        | —                          | `buildWhere`, `buildFilterNode`, `toPrismaWhere`, `conditionField`, `dateField`/…, `PrismaFilterSpec`, `PrismaWhere`                                                                                                                                                   |
| `/memory`        | —                          | `buildFilterPredicate`, `buildFilterNodePredicate`, `toFilterPredicate`, `conditionField`, `applyFiltersToArray`, `buildComparator`, `createMemoryKeyset`, `createMemoryPaginator`, `dateField`/…, `MemoryFilterSpec`, `MemoryDialect`                                 |
| `/postgrest`     | —                          | `buildParams`, `buildFilterNode`, `toPostgrestParams`, `applyParamsToPostgrest`, `applyFiltersToPostgrest`, `buildOrder`, `formatOrder`, `createPostgrestKeyset`, `dateField`/…, `PostgrestFilterSpec`, `PostgrestParams`, `PostgrestOrderTerm`                        |
| `/elasticsearch` | —                          | `buildQuery`, `buildFilterNode`, `toElasticsearchQuery`, `conditionField`, `buildSort`, `createElasticsearchKeyset`, `dateField`/…, `ElasticsearchFilterSpec`, `ElasticsearchQuery`, `ElasticsearchSort`                                                               |

## Gotchas & FAQ

- **A `date` preset throws.** Pass `resolveDate` — the DST-aware date→instant
  resolution is injected (a bare `date` `isNull`/`isNotNull` needs nothing).
- **`between` isn't SQL `BETWEEN`.** It lowers to `>= AND <=` (and `notBetween`
  to `< OR >`) on purpose — semantically identical, and avoids the inclusive-
  upper-bound footgun. The model operator is unchanged.
- **Prisma `like` throws on some patterns.** Internal `%`/`_` can't be expressed
  in a Prisma `where` — reduce to `contains`/`startsWith`/`endsWith`, or use
  `$queryRaw`.
- **A filter "disappeared".** Its field isn't in the spec, or its kind doesn't
  match the spec's kind — it was dropped (by design; never trust client fields).
- **Array ops need a `dialect` outside Postgres.** On `kysely`/`knex`/`sql-tag` they
  default to PG `@>`/`<@`/`&&` (real `array` column); pass `dialect: "mysql"`
  (JSON column, `JSON_CONTAINS`/`JSON_OVERLAPS`) or `dialect: "sqlite"` (JSON1
  `json_each` subqueries) for those engines — see
  [SQL dialects](#sql-dialects-array-ops--ilike). **drizzle** is PG-only (its
  array helpers are Postgres-specific). Mongo/Prisma approximate
  (`$all`/`$setIsSubset`/`hasEvery`/…); Prisma's and Elasticsearch's
  `arrayContained` throw.
- **Elasticsearch `eq` doesn't match a text field.** Point text/enum specs at a
  `keyword` field (`name.keyword`); `term` compares the indexed term, not the
  analyzed tokens.

- **Frontend bundle stays lean.** Import only `@xtandard/lib/filters` (types +
  compile + describe, zero deps) on the client; keep the adapter import on the
  server.
