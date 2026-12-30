/**
 * Compile-time assertions: the return type of every strict-capable call follows its
 * `unknown` / `limits` options. Checked by `tsc --noEmit`; not run by the test runner.
 */
import type { Equal, Expect } from "type-testing";
import type { SQL } from "drizzle-orm";
import { pgTable, text } from "drizzle-orm/pg-core";

import {
  compileFilterNode,
  compileFilters,
  expandFilterNode,
  parseSortParam,
  type ColumnFilter,
  type CompiledWhere,
  type FilterIssue,
  type FilterNode,
  type FilterProblem,
  type FiltersRequest,
  type Result,
  type Sort,
  type UnknownMode,
} from "../src/filters/index.ts";
import { buildFilterNode, buildWhere, textField } from "../src/filters/drizzle/index.ts";
import { buildWhereSql, textField as knexText, type Fragment } from "../src/filters/knex.ts";
import { buildFilter, textField as mongoText, type MongoFilter } from "../src/filters/mongo.ts";
import { createTableBridge, textColumn } from "../src/filters/tanstack-table.ts";

declare const filters: ColumnFilter[];
declare const node: FilterNode;
declare const mode: UnknownMode;
const spec = { state: "text" } as const;

type Where = { where: CompiledWhere | null };
type Dropped = { dropped: FilterProblem[] };

// ── the portable core ──

const plain = compileFilters({ spec, filters });
export type _Plain = Expect<Equal<typeof plain, Where>>;

const drop = compileFilters({ spec, filters, unknown: "drop" });
export type _Drop = Expect<Equal<typeof drop, Where>>;

const report = compileFilters({ spec, filters, unknown: "report" });
export type _Report = Expect<Equal<typeof report, Where & Dropped>>;

const refuse = compileFilters({ spec, filters, unknown: "refuse" });
export type _Refuse = Expect<Equal<typeof refuse, Result<Where, FilterIssue[]>>>;

const limited = compileFilterNode({ spec, node, limits: { depth: 3 } });
export type _Limited = Expect<Equal<typeof limited, Result<Where, FilterIssue[]>>>;

const reportLimited = compileFilterNode({ spec, node, unknown: "report", limits: { depth: 3 } });
export type _ReportLimited = Expect<
  Equal<typeof reportLimited, Result<Where & Dropped, FilterIssue[]>>
>;

// a mode only known at run time gives the union of every shape
const dynamic = compileFilters({ spec, filters, unknown: mode });
export type _Dynamic = Expect<
  Equal<typeof dynamic, Where | (Where & Dropped) | Result<Where, FilterIssue[]>>
>;

// a Result destructures to a narrowed pair
const [ok, issues] = refuse;
export type _Ok = Expect<Equal<typeof ok, Where | null>>;
export type _Issues = Expect<Equal<typeof issues, FilterIssue[] | null>>;

// the 0.10 signature is the last overload: `ReturnType` is unchanged
export type _ReturnType = Expect<Equal<ReturnType<typeof compileFilters>, Where>>;

// ── an adapter (each one is typed the same way) ──

const t = pgTable("t", { state: text("state") });
const dspec = { state: textField({ column: t.state }) };
type DWhere = { where: SQL | undefined };

const dPlain = buildWhere({ spec: dspec, filters });
export type _DPlain = Expect<Equal<typeof dPlain, DWhere>>;
const dRefuse = buildWhere({ spec: dspec, filters, unknown: "refuse" });
export type _DRefuse = Expect<Equal<typeof dRefuse, Result<DWhere, FilterIssue[]>>>;
const dReport = buildFilterNode({ spec: dspec, node, unknown: "report" });
export type _DReport = Expect<Equal<typeof dReport, DWhere & Dropped>>;
export type _DReturnType = Expect<Equal<ReturnType<typeof buildWhere>, DWhere>>;

const mRefuse = buildFilter({ spec: { s: mongoText({ path: "s" }) }, filters, unknown: "refuse" });
export type _MRefuse = Expect<
  Equal<typeof mRefuse, Result<{ filter: MongoFilter | undefined }, FilterIssue[]>>
>;

// knex keeps its bare fragment in the plain call; strict calls wrap it as `{ fragment }`
const kSpec = { s: knexText({ column: "s" }) };
const kPlain = buildWhereSql({ spec: kSpec, filters });
export type _KPlain = Expect<Equal<typeof kPlain, Fragment | null>>;
const kReport = buildWhereSql({ spec: kSpec, filters, unknown: "report" });
export type _KReport = Expect<Equal<typeof kReport, { fragment: Fragment | null } & Dropped>>;

// ── codec, sort, bridge ──

const expanded = expandFilterNode({ compact: {}, kinds: spec, unknown: "refuse" });
export type _Expanded = Expect<
  Equal<typeof expanded, Result<{ node: FilterNode | null }, FilterIssue[]>>
>;

export type _SortPlain = Expect<Equal<ReturnType<typeof parseSortParam>, { sort: Sort }>>;
const sortReport = parseSortParam({ value: "a", fields: ["a"], unknown: "report" });
export type _SortReport = Expect<Equal<typeof sortReport, { sort: Sort } & Dropped>>;

const bridge = createTableBridge({ columns: { name: textColumn() } });
const bPlain = bridge.toFilters([]);
export type _BPlain = Expect<Equal<typeof bPlain, FiltersRequest>>;
const bRefuse = bridge.toFilters([], { unknown: "refuse" });
export type _BRefuse = Expect<
  Equal<typeof bRefuse, Result<{ filters: FiltersRequest }, FilterIssue[]>>
>;
