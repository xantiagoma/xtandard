/**
 * Relationship-based access control (ReBAC), Zanzibar / OpenFGA style: a typed relation schema
 * (`direct`, `computed`, `from`, `union`, `intersection`, `exclusion`) and a checker that walks
 * stored relationships: "is Ana a viewer of doc:1, directly, through a group, or through the parent
 * folder?". Zero dependencies; storage is injected as a tuple reader.
 *
 * Sync/async-adaptive: a synchronous reader (e.g. `createMemoryTuples` over preloaded tuples)
 * gives synchronous checks that work inside permix rules; an async reader (a database) gives
 * `MaybePromise` results. `explain` returns the chain of relations that granted access, and
 * `relationEdges` / `incomingEdges` describe the schema backwards for "list objects" queries.
 *
 * Import from `@xtandard/lib/policy/rebac`.
 *
 * @example
 * ```ts
 * import { defineRelations, direct, computed, from, union, createRelationChecker, createMemoryTuples } from "@xtandard/lib/policy/rebac";
 *
 * const schema = defineRelations({
 *   user: {},
 *   group: { member: direct("user", "group#member") },
 *   folder: { parent: direct("folder"), viewer: union(direct("user", "group#member"), from("parent", "viewer")) },
 *   doc: { parent: direct("folder"), editor: direct("user"), viewer: union(direct("user"), computed("editor"), from("parent", "viewer")) },
 * });
 *
 * const tuples = createMemoryTuples([
 *   { object: "group:eng", relation: "member", subject: "user:ana" },
 *   { object: "folder:7", relation: "viewer", subject: "group:eng#member" },
 *   { object: "doc:1", relation: "parent", subject: "folder:7" },
 * ]);
 * const rebac = createRelationChecker(schema, { read: tuples.read });
 * rebac.check({ subject: "user:ana", relation: "viewer", object: "doc:1" }); // true
 * ```
 *
 * @module policy/rebac
 */
export {
  computed,
  createMemoryTuples,
  createRelationChecker,
  defineRelations,
  direct,
  exclusion,
  from,
  hasRelation,
  incomingEdges,
  intersection,
  isAllowedTuple,
  RelationDepthError,
  relationEdges,
  RelationSchemaError,
  union,
} from "./policy/rebac.ts";
export type {
  ComputedRelation,
  DirectRelation,
  ExclusionRelation,
  FromRelation,
  IntersectionRelation,
  MemoryTuples,
  ObjectRef,
  RelationChecker,
  RelationCheckerOptions,
  RelationEdge,
  RelationExplanation,
  RelationExpr,
  RelationQuery,
  RelationSchema,
  RelationTuple,
  SubjectRef,
  TupleReadContext,
  TupleReader,
  UnionRelation,
} from "./policy/rebac.ts";
