import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import { integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { fakeSqlTag, PGLITE_TIMEOUT, startPglite } from "./sql-tag-helpers.ts";

import {
  compactFilterNode,
  compileFilterNode,
  compileFilters,
  DATE_OPERATORS,
  describeColumnFilter,
  describeFieldFilter,
  describePeriod,
  expandFilterNode,
  expandFilters,
  type ColumnFilter,
  type DatePeriodResolver,
  type DatePreset,
  type DateUnit,
  type DateWithin,
  type FilterNode,
} from "../src/filters/index.ts";
import * as drizzle from "../src/filters/drizzle/index.ts";
import * as drizzleRqb from "../src/filters/drizzle-rqb.ts";
import * as elasticsearch from "../src/filters/elasticsearch.ts";
import * as knex from "../src/filters/knex.ts";
import * as kysely from "../src/filters/kysely.ts";
import * as memory from "../src/filters/memory.ts";
import * as mongo from "../src/filters/mongo.ts";
import * as postgrest from "../src/filters/postgrest.ts";
import * as prisma from "../src/filters/prisma.ts";
import * as sqlTag from "../src/filters/sql-tag.ts";
import { createTableBridge, dateColumn } from "../src/filters/tanstack-table.ts";

const lastWeek: DateWithin = {
  kind: "date",
  operator: "within",
  last: 7,
  unit: "day",
  timeZone: "America/Bogota",
};
const thisMonth: DateWithin = {
  kind: "date",
  operator: "within",
  this: "month",
  timeZone: "America/Bogota",
};
const now = new Date("2026-12-29T15:00:00Z"); // 10:00 in Bogotá (UTC-5)

/** The docs' Temporal recipe (docs/FILTERS.md, "Periods that move: `within`"), verbatim. */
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

const created = (filter: unknown): ColumnFilter => ({ field: "created", filter }) as ColumnFilter;

describe("compile: `within` is resolved against the caller's clock", () => {
  test("the period reaches resolvePeriod as it is, with now; it lowers to gte / lt", () => {
    const calls: unknown[] = [];
    const { where } = compileFilters({
      spec: { created: "date" },
      filters: [created(lastWeek)],
      now,
      resolvePeriod: (input) => {
        calls.push(input);
        return resolvePeriod(input);
      },
    });
    expect(calls).toEqual([{ value: lastWeek, now }]);
    expect(where).toEqual({
      type: "and",
      nodes: [
        {
          type: "cond",
          cond: { field: "created", op: "gte", value: new Date("2026-12-22T15:00:00Z") },
        },
        { type: "cond", cond: { field: "created", op: "lt", value: now } },
      ],
    });
  });

  test("`this` month in Bogotá", () => {
    const { where } = compileFilters({
      spec: { created: "date" },
      filters: [created(thisMonth)],
      now,
      resolvePeriod,
    });
    expect(where).toEqual({
      type: "and",
      nodes: [
        {
          type: "cond",
          cond: { field: "created", op: "gte", value: new Date("2026-12-01T05:00:00Z") },
        },
        {
          type: "cond",
          cond: { field: "created", op: "lt", value: new Date("2027-01-01T05:00:00Z") },
        },
      ],
    });
  });

  test("a clock function is read once per compile; every period gets the same now", () => {
    let reads = 0;
    const seen: Date[] = [];
    compileFilterNode({
      spec: { created: "date", updated: "date" },
      node: {
        type: "or",
        nodes: [
          { type: "column", field: "created", filter: lastWeek },
          { type: "not", node: { type: "column", field: "updated", filter: thisMonth } },
        ],
      },
      now: () => {
        reads += 1;
        return now;
      },
      resolvePeriod: (input) => {
        seen.push(input.now);
        return resolvePeriod(input);
      },
    });
    expect(reads).toBe(1);
    expect(seen).toEqual([now, now]);
  });

  test("no clock read when nothing needs it; the default clock is the current time", () => {
    let reads = 0;
    compileFilters({
      spec: { created: "date" },
      filters: [created({ kind: "date", operator: "isNull" })],
      now: () => {
        reads += 1;
        return now;
      },
    });
    expect(reads).toBe(0);

    let seen: Date | undefined;
    const before = Date.now();
    compileFilters({
      spec: { created: "date" },
      filters: [created(lastWeek)],
      resolvePeriod: (input) => {
        seen = input.now;
        return { start: null, end: null };
      },
    });
    expect(seen!.getTime()).toBeGreaterThanOrEqual(before);
    expect(seen!.getTime()).toBeLessThanOrEqual(Date.now());
  });

  test("presets still go to resolveDate, periods to resolvePeriod", () => {
    const preset: DatePreset = {
      kind: "date",
      operator: "is",
      unit: "day",
      timeZone: "UTC",
      anchor: "2026-01-01T00:00:00",
    };
    const got: string[] = [];
    compileFilters({
      spec: { created: "date" },
      filters: [created(preset), created(thisMonth)],
      now,
      resolveDate: () => (got.push("date"), { start: null, end: null }),
      resolvePeriod: () => (got.push("period"), { start: null, end: null }),
    });
    expect(got).toEqual(["date", "period"]);
  });

  test("a `within` without resolvePeriod throws, like a preset without resolveDate", () => {
    expect(() =>
      compileFilters({
        spec: { created: "date" },
        filters: [created(lastWeek)],
        resolveDate: () => ({ start: null, end: null }),
      }),
    ).toThrow(/requires a `resolvePeriod`/);
  });

  test("strict modes check the period's shape", () => {
    const bad = [
      { ...lastWeek, last: 0 },
      { ...lastWeek, last: 2.5 },
      { ...lastWeek, unit: "fortnight" },
      { ...lastWeek, this: "month" }, // both
      { kind: "date", operator: "within", timeZone: "UTC" }, // neither
      { kind: "date", operator: "within", this: "month" }, // no time zone
    ];
    const out = compileFilters({
      spec: { created: "date" },
      filters: bad.map(created),
      now,
      resolvePeriod,
      unknown: "report",
    });
    expect(out.where).toBeNull();
    expect(out.dropped.map((p) => p.problem)).toEqual(Array(bad.length).fill("wrong_value"));
    expect(
      compileFilters({
        spec: { created: "date" },
        filters: [created(thisMonth)],
        now,
        resolvePeriod,
        unknown: "refuse",
      })[1],
    ).toBeNull();
  });

  test("`within` is a date operator", () => {
    expect(DATE_OPERATORS).toContain("within");
  });
});

// ── every adapter: the period is resolved by the shared compiler ─────────────

const resolveCalls = (build: (o: object) => unknown) => {
  const seen: unknown[] = [];
  const out = build({
    filters: [created(lastWeek)],
    now,
    resolvePeriod: (input: Parameters<DatePeriodResolver>[0]) => {
      seen.push(input);
      return resolvePeriod(input);
    },
  });

  return { out, seen };
};
const { sql: fakeSql } = fakeSqlTag();
const tsCol = pgTable("t", { created: timestamp("created") });
const adapters: [string, (o: object) => unknown][] = [
  [
    "drizzle",
    (o) =>
      drizzle.buildWhere({
        spec: { created: drizzle.dateField({ column: tsCol.created }) },
        ...o,
      } as never),
  ],
  [
    "drizzle-rqb",
    (o) =>
      drizzleRqb.buildWhere({
        spec: { created: drizzleRqb.dateField({ column: "created" }) },
        ...o,
      } as never),
  ],
  [
    "kysely",
    (o) =>
      kysely.buildWhere({
        spec: { created: kysely.dateField({ column: "created" }) },
        ...o,
      } as never),
  ],
  [
    "knex",
    (o) =>
      knex.buildWhereSql({
        spec: { created: knex.dateField({ column: "created" }) },
        ...o,
      } as never),
  ],
  [
    "sql-tag",
    (o) =>
      sqlTag.buildWhere({
        sql: fakeSql,
        spec: { created: sqlTag.dateField({ column: "created" }) },
        ...o,
      } as never),
  ],
  [
    "mongo",
    (o) =>
      mongo.buildFilter({ spec: { created: mongo.dateField({ path: "created" }) }, ...o } as never),
  ],
  [
    "prisma",
    (o) =>
      prisma.buildWhere({
        spec: { created: prisma.dateField({ field: "created" }) },
        ...o,
      } as never),
  ],
  [
    "memory",
    (o) =>
      memory.buildFilterPredicate({
        spec: { created: memory.dateField({ path: "created" }) },
        ...o,
      } as never),
  ],
  [
    "postgrest",
    (o) =>
      postgrest.buildParams({
        spec: { created: postgrest.dateField({ column: "created" }) },
        ...o,
      } as never),
  ],
  [
    "elasticsearch",
    (o) =>
      elasticsearch.buildQuery({
        spec: { created: elasticsearch.dateField({ field: "created" }) },
        ...o,
      } as never),
  ],
];

describe.each(adapters)("%s takes resolvePeriod + now", (_name, build) => {
  test("the period and the clock reach the resolver", () => {
    const { out, seen } = resolveCalls(build);
    expect(seen).toEqual([{ value: lastWeek, now }]);
    expect(out).toBeTruthy();
  });
});

test("rendered: mongo, prisma, memory", () => {
  const start = new Date("2026-12-22T15:00:00Z");
  expect(
    resolveCalls((o) =>
      mongo.buildFilter({ spec: { created: mongo.dateField({ path: "created" }) }, ...o } as never),
    ).out,
  ).toEqual({
    filter: { $and: [{ created: { $gte: start } }, { created: { $lt: now } }] },
  });
  expect(
    resolveCalls((o) =>
      prisma.buildWhere({
        spec: { created: prisma.dateField({ field: "created" }) },
        ...o,
      } as never),
    ).out,
  ).toEqual({
    where: { AND: [{ created: { gte: start } }, { created: { lt: now } }] },
  });
  const { predicate } = resolveCalls((o) =>
    memory.buildFilterPredicate({
      spec: { created: memory.dateField({ path: "created" }) },
      ...o,
    } as never),
  ).out as { predicate: (row: { created: Date }) => boolean };
  expect(predicate({ created: new Date("2026-12-25T00:00:00Z") })).toBe(true);
  expect(predicate({ created: new Date("2026-12-20T00:00:00Z") })).toBe(false);
  expect(predicate({ created: now })).toBe(false); // half-open
});

describe("drizzle `within` on real Postgres", () => {
  const events = pgTable("events", {
    id: integer("id"),
    at: timestamp("at", { withTimezone: true }),
  });
  let pg: Awaited<ReturnType<typeof startPglite>>;

  beforeAll(async () => {
    pg = await startPglite();
    await pg.sql.unsafe(`
      create table events (id integer, at timestamptz);
      insert into events values
        (1, '2026-11-30T23:00:00-05:00'), -- November in Bogotá (December in UTC)
        (2, '2026-12-01T00:00:00-05:00'),
        (3, '2026-12-23T09:00:00-05:00'),
        (4, '2026-12-29T09:59:00-05:00'),
        (5, '2026-12-29T10:00:00-05:00'); -- now: excluded (half-open)
    `);
  }, PGLITE_TIMEOUT);
  afterAll(async () => pg?.stop());

  const ids = async (filter: DateWithin) => {
    const { where } = drizzle.buildWhere({
      spec: { at: drizzle.dateField({ column: events.at }) },
      filters: [{ field: "at", filter }],
      now,
      resolvePeriod,
    });
    const rows = await drizzlePg(pg.sql)
      .select({ id: events.id })
      .from(events)
      .where(where)
      .orderBy(events.id);

    return rows.map((r) => r.id);
  };

  test("the last 7 days and this month, in Bogotá", async () => {
    expect(await ids(lastWeek)).toEqual([3, 4]);
    expect(await ids(thisMonth)).toEqual([2, 3, 4, 5]);
  });
});

// ── describe, URL codec, TanStack bridge, condition fields ───────────────────

describe("describe", () => {
  test("built-in English labels", () => {
    expect(describePeriod(lastWeek)).toBe("in the last 7 days");
    expect(describePeriod({ ...lastWeek, last: 1 })).toBe("in the last day");
    expect(describePeriod({ ...lastWeek, last: 2, unit: "halfYear" })).toBe(
      "in the last 2 half-years",
    );
    expect(describePeriod(thisMonth)).toBe("this month");
    expect(describeColumnFilter({ columnFilter: created(lastWeek), label: "Created" })).toBe(
      "Created in the last 7 days",
    );
  });

  test("describePeriod overrides (translation)", () => {
    expect(
      describeFieldFilter({
        filter: thisMonth,
        locale: "es",
        describePeriod: (f, locale) => `${locale}: este ${"this" in f ? f.this : ""}`,
      }),
    ).toBe("es: este month");
  });
});

describe("URL codec", () => {
  const node: FilterNode = {
    type: "and",
    nodes: [
      { type: "column", field: "created", filter: lastWeek },
      { type: "column", field: "updated", filter: { ...thisMonth, weekStartsOn: 1 } },
    ],
  };
  const kinds = { created: "date", updated: "date" } as const;

  test("round-trips, compactly", () => {
    const { compact } = compactFilterNode({ node });
    expect(compact).toEqual({
      and: [
        { f: "created", o: "wi", l: 7, u: "d", tz: "America/Bogota" },
        { f: "updated", o: "wi", th: "mo", tz: "America/Bogota", ws: 1 },
      ],
    });
    expect(expandFilterNode({ compact, kinds }).node).toEqual(node);
  });

  test("a malformed period is dropped (or reported)", () => {
    const compact = [
      { f: "created", o: "wi", l: 0, u: "d", tz: "UTC" },
      { f: "created", o: "wi", l: 3, th: "mo", tz: "UTC" },
      { f: "created", o: "wi", th: "zz", tz: "UTC" },
      { f: "created", o: "wi", th: "mo" },
    ];
    expect(expandFilters({ compact, kinds }).filters).toEqual([]);
    expect(
      expandFilters({ compact, kinds, unknown: "report" }).dropped.map((p) => p.problem),
    ).toEqual(Array(4).fill("wrong_value"));
  });
});

describe("TanStack bridge", () => {
  test("dateColumn({ within: true }) takes periods; plain dateColumn refuses them, as in 0.10", () => {
    const periods = dateColumn({ timeZone: "America/Bogota", within: true });
    expect(periods.toFilter({ operator: "within", last: 7, unit: "day" })).toEqual(lastWeek);
    expect(periods.toFilter({ operator: "within", this: "month" })).toEqual(thisMonth);
    expect(periods.toFilter({ operator: "within", last: 0, unit: "day" })).toBeNull();
    expect(periods.fromFilter(lastWeek)).toEqual({ operator: "within", last: 7, unit: "day" });
    expect(periods.fromFilter({ ...thisMonth, timeZone: "UTC" })).toEqual({
      operator: "within",
      this: "month",
      timeZone: "UTC",
    });

    const presets = dateColumn({ timeZone: "America/Bogota" });
    expect(presets.toFilter({ operator: "within", last: 7, unit: "day" } as never)).toBeNull();
    expect(presets.fromFilter(lastWeek)).toBeUndefined();
  });

  test("through the bridge into a build", () => {
    const bridge = createTableBridge({
      columns: { created: dateColumn({ within: true, timeZone: "UTC" }) },
    });
    const filters = bridge.toFilters([
      { id: "created", value: { operator: "within", this: "week" } },
    ]);
    expect(filters).toEqual([
      {
        field: "created",
        filter: { kind: "date", operator: "within", this: "week", timeZone: "UTC" },
      },
    ]);
  });
});

test("a condition field gets a period resolved (gte / lt with Dates)", () => {
  const calls: unknown[] = [];
  const spec = {
    active: mongo.conditionField({
      kind: "date",
      operators: ["within"],
      where: (call) => (calls.push(call), {}),
    }),
  };
  mongo.buildFilter({ spec, filters: [{ field: "active", filter: lastWeek }], now, resolvePeriod });
  expect(calls).toEqual([
    { operator: "gte", value: new Date("2026-12-22T15:00:00Z") },
    { operator: "lt", value: now },
  ]);
});

test("the docs recipe: every unit's current period, and weeks starting on Sunday or Monday", () => {
  const window = (this_: DateUnit, weekStartsOn?: number) => {
    const { start, end } = resolvePeriod({
      value: { kind: "date", operator: "within", this: this_, timeZone: "UTC", weekStartsOn },
      now: new Date("2026-08-19T13:45:30.250Z"), // a Wednesday
    });

    return [start!.toISOString(), end!.toISOString()];
  };
  expect(window("year")).toEqual(["2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]);
  expect(window("halfYear")).toEqual(["2026-07-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]);
  expect(window("quarter")).toEqual(["2026-07-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"]);
  expect(window("month")).toEqual(["2026-08-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z"]);
  expect(window("week")).toEqual(["2026-08-17T00:00:00.000Z", "2026-08-24T00:00:00.000Z"]); // Monday
  expect(window("week", 0)).toEqual(["2026-08-16T00:00:00.000Z", "2026-08-23T00:00:00.000Z"]); // Sunday
  expect(window("day")).toEqual(["2026-08-19T00:00:00.000Z", "2026-08-20T00:00:00.000Z"]);
  expect(window("hour")).toEqual(["2026-08-19T13:00:00.000Z", "2026-08-19T14:00:00.000Z"]);
  expect(
    resolvePeriod({
      value: { kind: "date", operator: "within", last: 2, unit: "quarter", timeZone: "UTC" },
      now: new Date("2026-08-19T00:00:00Z"),
    }).start!.toISOString(),
  ).toBe("2026-02-19T00:00:00.000Z");
});
