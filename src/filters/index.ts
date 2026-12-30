// Core filter surface — frontend-safe AND validation-library-free: the model is
// plain TS types (`./types`), the portable compiler lowers a request to a
// driver-agnostic AST (`./compile`), plus operators, sort helpers, describe, and
// resource metadata. Validate with whatever you use; ready-made valibot schemas
// are the optional `@xtandard/lib/filters/valibot` subpath. Driver WHERE builders
// are the `@xtandard/lib/filters/{drizzle,kysely,knex,mongo,prisma}` subpaths.
export * from "./types.ts";
export * from "./operators.ts";
export {
  compileFilterNode,
  compileFilters,
  escapeLike,
  sqlTextOp,
  type DateFilterResolver,
  type DatePeriodResolver,
  type DateResolveOptions,
  type FilterClock,
  type SqlDialect,
} from "./compile.ts";
export { FilterLimitError, isWithinFilterDepth, MAX_FILTER_DEPTH } from "./strict.ts";
export * from "./url.ts";
export * from "./describe.ts";
export * from "./pagination.ts";
export { parseSortParam, serializeSort, type SortParamInput } from "./sort.ts";
export * from "./resource-metadata.ts";
export * from "./resource-options.ts";
export { conditionCall, isConditionField } from "./condition.ts";
