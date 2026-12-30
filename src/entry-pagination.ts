/**
 * Cursor/offset pagination and keyset helpers (`createPaginator`, cursor codecs). Zero dependencies.
 *
 * Import from `@xtandard/lib/pagination`.
 *
 * @module pagination
 */

export { createPaginator, toOffsetWindow } from "./pagination.ts";
export type {
  CursorDirection,
  CursorPagination,
  CursorWindow,
  CreatePaginatorOptions,
  CreatePaginatorOptionsMaybeAsync,
  CreatePaginatorOptionsSync,
  OffsetPagination,
  OffsetWindow,
  Paginated,
  PageInfo,
  PagePagination,
  PaginationFetchResult,
  PaginationInput,
  Paginator,
  PaginatorCursorOptions,
  PaginatorCursorOptionsSync,
  PaginatorIteration,
  PaginatorMaybeAsync,
  PaginatorSync,
} from "./pagination.ts";
export {
  createCursorCodec,
  decodeBase64Url,
  encodeBase64Url,
  isIsoDateString,
} from "./cursor-codec.ts";
export type {
  CursorCodec,
  CursorCodecMaybeAsync,
  CursorCodecOptions,
  CursorCodecOptionsSync,
} from "./cursor-codec.ts";
export { fromRelayArgs, parsePaginationParams } from "./pagination-params.ts";
export type {
  PaginationParamsSource,
  ParsePaginationParamsOptions,
  RelayArgs,
} from "./pagination-params.ts";
export {
  infinitePaginationOptions,
  toRelayConnection,
  toRestEnvelope,
} from "./pagination-output.ts";
export type {
  InfinitePaginationOptions,
  RelayConnection,
  RestEnvelope,
} from "./pagination-output.ts";
export {
  assertKeysetRowOrder,
  assertSqlIdentifier,
  createKeysetSpec,
  generateSubArrays,
  keysetSqlExpression,
  toKeysetOrderBySql,
  toKeysetRowComparison,
  toKeysetWhereSql,
} from "./keyset.ts";
export type {
  CreateKeysetSpecOptions,
  KeysetCompare,
  KeysetCompareOp,
  KeysetCompareOptions,
  KeysetNullability,
  KeysetRowComparison,
  KeysetOrder,
  KeysetPredicate,
  KeysetSortColumn,
  KeysetSortKey,
  KeysetSqlColumns,
  KeysetSqlExpression,
  KeysetSpec,
  KeysetSqlFragment,
  KeysetWhere,
  KeysetWhereClause,
  ToKeysetRowComparisonOptions,
  ToKeysetSqlOptions,
  ToKeysetWhereSqlOptions,
} from "./keyset.ts";
