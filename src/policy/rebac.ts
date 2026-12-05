import type { MaybePromise } from "../types.ts";

import { isPromise } from "../is-promise.ts";

// ─── Relation expressions ──────────────────────────────────────────────────────────────────────

/** Subjects stored directly on the relation: object types (`"user"`), usersets (`"group#member"`) or wildcards (`"user:*"`). */
export interface DirectRelation {
  readonly kind: "direct";
  readonly types: readonly string[];
}
/** Another relation of the same object (`viewer` includes everyone who is `editor`). */
export interface ComputedRelation {
  readonly kind: "computed";
  readonly relation: string;
}
/** A relation on related objects: for each object in `tupleset`, its `relation` (tuple-to-userset). */
export interface FromRelation {
  readonly kind: "from";
  readonly tupleset: string;
  readonly relation: string;
}
/** Passes when any child passes. */
export interface UnionRelation {
  readonly kind: "union";
  readonly children: readonly RelationExpr[];
}
/** Passes when every child passes. */
export interface IntersectionRelation {
  readonly kind: "intersection";
  readonly children: readonly RelationExpr[];
}
/** Passes when `base` passes and `subtract` doesn't. */
export interface ExclusionRelation {
  readonly kind: "exclusion";
  readonly base: RelationExpr;
  readonly subtract: RelationExpr;
}

/** How a relation is computed. Build it with {@link direct}, {@link computed}, {@link from}, {@link union}, {@link intersection} and {@link exclusion}. */
export type RelationExpr =
  | DirectRelation
  | ComputedRelation
  | FromRelation
  | UnionRelation
  | IntersectionRelation
  | ExclusionRelation;

/**
 * Subjects stored directly on the relation. Each entry names what may be stored: an object type
 * (`"user"`), a userset (`"group#member"`: every member of a group) or a type-wide wildcard
 * (`"user:*"`: every user, e.g. public documents).
 */
export const direct = (...types: string[]): DirectRelation => ({ kind: "direct", types });
/** Everyone who has `relation` on the same object (`viewer: union(direct("user"), computed("editor"))`). */
export const computed = (relation: string): ComputedRelation => ({ kind: "computed", relation });
/**
 * Everyone who has `relation` on the objects stored in this object's `tupleset` relation
 * (`viewer: from("parent", "viewer")`: viewers of the parent folder).
 */
export const from = (tupleset: string, relation: string): FromRelation => ({
  kind: "from",
  tupleset,
  relation,
});
/** Any of the children (evaluated in order, stops at the first match). */
export const union = (...children: RelationExpr[]): UnionRelation => ({ kind: "union", children });
/** All of the children (evaluated in order, stops at the first miss). */
export const intersection = (...children: RelationExpr[]): IntersectionRelation => ({
  kind: "intersection",
  children,
});
/** `base` but not `subtract` (`viewer: exclusion(computed("member"), direct("user"))` for a block list). */
export const exclusion = (base: RelationExpr, subtract: RelationExpr): ExclusionRelation => ({
  kind: "exclusion",
  base,
  subtract,
});

// ─── Schema ────────────────────────────────────────────────────────────────────────────────────

/** Object types and their relations. */
export type RelationSchema = Record<string, Record<string, RelationExpr>>;

/** An object reference: `"doc:1"`. */
export type ObjectRef<S extends RelationSchema = RelationSchema> = `${keyof S & string}:${string}`;
/** A subject: an object (`"user:ana"`), a userset (`"group:eng#member"`) or a wildcard (`"user:*"`). */
export type SubjectRef<S extends RelationSchema = RelationSchema> =
  | ObjectRef<S>
  | `${keyof S & string}:${string}#${string}`;

/** A stored relationship: `subject` has `relation` on `object`. */
export interface RelationTuple<S extends RelationSchema = RelationSchema> {
  object: ObjectRef<S>;
  relation: string;
  subject: SubjectRef<S>;
}

/** Thrown by {@link defineRelations} and checks for an invalid schema or an unknown type/relation. */
export class RelationSchemaError extends Error {
  override readonly name = "RelationSchemaError";
}

/** Thrown when a check exceeds `maxDepth` (a relation chain that is too long, or a runaway schema). */
export class RelationDepthError extends Error {
  override readonly name = "RelationDepthError";
}

const walk = (expr: RelationExpr, visit: (expr: RelationExpr) => void) => {
  visit(expr);
  if (expr.kind === "union" || expr.kind === "intersection") {
    for (const child of expr.children) walk(child, visit);
  } else if (expr.kind === "exclusion") {
    walk(expr.base, visit);
    walk(expr.subtract, visit);
  }
};

/**
 * Validate and freeze a relation schema (Zanzibar / OpenFGA style). Every referenced type and
 * relation must exist; `from(tupleset, relation)` needs `tupleset` to be a direct relation of plain
 * objects and `relation` to exist on each of their types.
 *
 * @throws {RelationSchemaError} On an invalid schema.
 *
 * @example
 * ```ts
 * const schema = defineRelations({
 *   user: {},
 *   group: { member: direct("user", "group#member") },
 *   folder: {
 *     owner: direct("user"),
 *     parent: direct("folder"),
 *     viewer: union(direct("user", "group#member"), computed("owner"), from("parent", "viewer")),
 *   },
 *   doc: {
 *     parent: direct("folder"),
 *     editor: direct("user", "group#member"),
 *     viewer: union(direct("user", "user:*"), computed("editor"), from("parent", "viewer")),
 *   },
 * });
 * ```
 */
export function defineRelations<const S extends RelationSchema>(schema: S): S {
  const fail = (message: string): never => {
    throw new RelationSchemaError(`defineRelations: ${message}`);
  };
  const hasType = (type: string) => Object.hasOwn(schema, type);
  const hasRelation = (type: string, relation: string) =>
    hasType(type) && Object.hasOwn(schema[type]!, relation);

  for (const [type, relations] of Object.entries(schema)) {
    if (type.includes(":") || type.includes("#")) fail(`type "${type}" can't contain ":" or "#"`);
    for (const [relation, expr] of Object.entries(relations)) {
      const where = `${type}#${relation}`;
      if (relation.includes(":") || relation.includes("#")) {
        fail(`relation "${where}" can't contain ":" or "#"`);
      }
      walk(expr, (node) => {
        if (node.kind === "direct") {
          if (node.types.length === 0) fail(`${where}: direct() needs at least one type`);
          for (const allowed of node.types) {
            const [subjectType, rest] = allowed.split(/[#:]/, 2) as [string, string | undefined];
            if (!hasType(subjectType)) fail(`${where}: unknown type "${subjectType}"`);
            if (allowed.includes("#") && !hasRelation(subjectType, rest!)) {
              fail(`${where}: unknown relation "${allowed}"`);
            }
            if (allowed.includes(":") && rest !== "*")
              fail(`${where}: "${allowed}" must be "<type>:*"`);
          }
        } else if (node.kind === "computed") {
          if (!hasRelation(type, node.relation))
            fail(`${where}: unknown relation "${type}#${node.relation}"`);
        } else if (node.kind === "from") {
          const tupleset = relations[node.tupleset];
          if (!tupleset) fail(`${where}: unknown relation "${type}#${node.tupleset}"`);
          if (tupleset!.kind !== "direct")
            fail(`${where}: "${node.tupleset}" must be a direct relation`);
          for (const allowed of (tupleset as DirectRelation).types) {
            if (allowed.includes("#") || allowed.includes(":")) {
              fail(
                `${where}: "${type}#${node.tupleset}" may only hold plain objects to be used in from()`,
              );
            }
            if (!hasRelation(allowed, node.relation)) {
              fail(`${where}: unknown relation "${allowed}#${node.relation}"`);
            }
          }
        } else if (
          (node.kind === "union" || node.kind === "intersection") &&
          node.children.length === 0
        ) {
          fail(`${where}: ${node.kind}() needs at least one child`);
        }
      });
    }
  }
  return Object.freeze(schema);
}

/** True when `type` has `relation` in the schema (for validating untyped input). */
export const hasRelation = (schema: RelationSchema, type: string, relation: string): boolean =>
  Object.hasOwn(schema, type) && Object.hasOwn(schema[type]!, relation);

const parseObject = (ref: string): { type: string; id: string } | undefined => {
  const colon = ref.indexOf(":");
  if (colon <= 0 || colon === ref.length - 1 || ref.includes("#")) return undefined;
  return { type: ref.slice(0, colon), id: ref.slice(colon + 1) };
};

const parseSubject = (ref: string) => {
  const hash = ref.indexOf("#");
  const objectRef = hash === -1 ? ref : ref.slice(0, hash);
  const object = parseObject(objectRef);
  if (!object) return undefined;
  return { ...object, object: objectRef, relation: hash === -1 ? undefined : ref.slice(hash + 1) };
};

/**
 * True when the schema allows storing `tuple`: the object's type has the relation, and the subject
 * matches one of its `direct(...)` entries. Use it to validate writes.
 */
export const isAllowedTuple = (schema: RelationSchema, tuple: RelationTuple): boolean => {
  const object = parseObject(tuple.object);
  const subject = parseSubject(tuple.subject);
  if (!object || !subject || !hasRelation(schema, object.type, tuple.relation)) return false;
  let allowed = false;
  walk(schema[object.type]![tuple.relation]!, (node) => {
    if (node.kind !== "direct" || allowed) return;
    for (const entry of node.types) {
      if (subject.relation !== undefined) {
        if (entry === `${subject.type}#${subject.relation}`) allowed = true;
      } else if (subject.id === "*") {
        if (entry === `${subject.type}:*`) allowed = true;
      } else if (entry === subject.type) {
        allowed = true;
      }
    }
  });
  return allowed;
};

// ─── Check ─────────────────────────────────────────────────────────────────────────────────────

/** Per-check context passed to a {@link TupleReader}. */
export interface TupleReadContext {
  /** The `signal` given to `check`/`explain`, to cancel slow reads. */
  signal?: AbortSignal;
}

/**
 * Reads the subjects stored on `(object, relation)`. Sync or async; the check takes its color.
 * Within one check each `(object, relation)` is read at most once (memoized), so a reader can stay
 * a plain lookup; batch across checks in the reader itself (e.g. a DataLoader).
 */
export type TupleReader = (
  object: string,
  relation: string,
  context: TupleReadContext,
) => MaybePromise<Iterable<string>>;

/** Options of {@link createRelationChecker}. */
export interface RelationCheckerOptions<R extends TupleReader> {
  /** Reads stored subjects. A synchronous reader makes every check synchronous. */
  read: R;
  /** Maximum relation hops per check. Default 25. Exceeding it throws {@link RelationDepthError}. */
  maxDepth?: number;
}

/** A check request. */
export interface RelationQuery<S extends RelationSchema, T extends keyof S & string> {
  /** Who: `"user:ana"`, or a userset such as `"group:eng#member"`. */
  subject: SubjectRef<S>;
  /** Which relation of the object's type. */
  relation: keyof S[T] & string;
  /** On what: `"doc:1"`. */
  object: `${T}:${string}`;
}

/** How a check was decided: the chain of relations from the object to the subject. */
export interface RelationExplanation {
  allowed: boolean;
  /** When allowed, the hops, e.g. `["doc:1#viewer", "folder:7#viewer (from parent)", "group:eng#member", "user:ana"]`. */
  path: string[];
}

type Answer = false | string[];

const ANSWER_FALSE: Answer = false;

/** Run `fn` over items in order until one answers a path; sync until something is async. */
const firstPath = <T>(
  items: Iterable<T>,
  fn: (item: T) => MaybePromise<Answer>,
): MaybePromise<Answer> => {
  const iterator = items[Symbol.iterator]();
  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    const answer = fn(next.value);
    if (isPromise(answer)) {
      return (async () => {
        const first = await answer;
        if (first) return first;
        for (let rest = iterator.next(); !rest.done; rest = iterator.next()) {
          const result = await fn(rest.value);
          if (result) return result;
        }
        return ANSWER_FALSE;
      })();
    }
    if (answer) return answer;
  }
  return ANSWER_FALSE;
};

/** Like `firstPath`, but every item must answer; returns the first item's path. */
const allPaths = <T>(
  items: readonly T[],
  fn: (item: T) => MaybePromise<Answer>,
): MaybePromise<Answer> => {
  let firstAnswer: Answer = ANSWER_FALSE;
  for (let index = 0; index < items.length; index++) {
    const answer = fn(items[index]!);
    if (isPromise(answer)) {
      return (async () => {
        const resolved = await answer;
        if (!resolved) return ANSWER_FALSE;
        if (!firstAnswer) firstAnswer = resolved;
        for (let rest = index + 1; rest < items.length; rest++) {
          const result = await fn(items[rest]!);
          if (!result) return ANSWER_FALSE;
        }
        return firstAnswer;
      })();
    }
    if (!answer) return ANSWER_FALSE;
    if (!firstAnswer) firstAnswer = answer;
  }
  return firstAnswer;
};

const then = <T, R>(value: MaybePromise<T>, fn: (value: T) => MaybePromise<R>): MaybePromise<R> =>
  isPromise(value) ? value.then(fn) : fn(value);

/** A relationship checker over a schema and a tuple reader. */
export interface RelationChecker<S extends RelationSchema, Async extends boolean> {
  /** True when `subject` has `relation` on `object`, directly or through the schema's rules. */
  check: <T extends keyof S & string>(
    query: RelationQuery<S, T>,
    context?: TupleReadContext,
  ) => Async extends true ? MaybePromise<boolean> : boolean;
  /** `check` with the chain of relations that granted it. */
  explain: <T extends keyof S & string>(
    query: RelationQuery<S, T>,
    context?: TupleReadContext,
  ) => Async extends true ? MaybePromise<RelationExplanation> : RelationExplanation;
  /** The schema. */
  schema: S;
}

type IsAsyncReader<R> = R extends (...args: any[]) => infer Out
  ? Out extends Iterable<string>
    ? false
    : true
  : true;

/**
 * Build a relationship (ReBAC) checker: `check({ subject, relation, object })` walks the schema's
 * rules over the stored tuples that `read` returns. Storage is injected: pass a reader over your
 * database, `createMemoryTuples(...)` for preloaded or test data, or a store from
 * `@xtandard/permissions`.
 *
 * Sync/async-adaptive: a synchronous reader gives synchronous checks (usable inside permix rules);
 * an async reader gives `MaybePromise` results. Branches are evaluated one at a time, in order, and
 * stop at the first match. A relation chain that loops is cut (it grants nothing); one longer than
 * `maxDepth` throws {@link RelationDepthError}. An unknown type or relation throws
 * {@link RelationSchemaError}.
 *
 * @example
 * ```ts
 * const tuples = createMemoryTuples([
 *   { object: "group:eng", relation: "member", subject: "user:ana" },
 *   { object: "folder:7", relation: "viewer", subject: "group:eng#member" },
 *   { object: "doc:1", relation: "parent", subject: "folder:7" },
 * ]);
 * const rebac = createRelationChecker(schema, { read: tuples.read });
 *
 * rebac.check({ subject: "user:ana", relation: "viewer", object: "doc:1" }); // true
 * rebac.explain({ subject: "user:ana", relation: "viewer", object: "doc:1" }).path;
 * // ["doc:1#viewer", "folder:7#viewer (from doc:1#parent)", "group:eng#member", "user:ana"]
 * ```
 */
export function createRelationChecker<S extends RelationSchema, R extends TupleReader>(
  schema: S,
  options: RelationCheckerOptions<R>,
): RelationChecker<S, IsAsyncReader<R>> {
  const maxDepth = options.maxDepth ?? 25;
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new RangeError(
      `createRelationChecker: maxDepth must be a positive integer, got ${maxDepth}`,
    );
  }
  const read = options.read;

  const relationOf = (object: string, relation: string): RelationExpr => {
    const parsed = parseObject(object);
    if (!parsed) throw new RelationSchemaError(`Invalid object reference "${object}"`);
    if (!hasRelation(schema, parsed.type, relation)) {
      throw new RelationSchemaError(`Unknown relation "${parsed.type}#${relation}"`);
    }
    return schema[parsed.type]![relation]!;
  };

  const run = (
    subject: string,
    relation: string,
    object: string,
    context: TupleReadContext,
  ): MaybePromise<Answer> => {
    const target = parseSubject(subject);
    if (!target) throw new RelationSchemaError(`Invalid subject reference "${subject}"`);

    // Each (object, relation) is read once per check.
    const memo = new Map<string, MaybePromise<readonly string[]>>();
    const readOnce = (obj: string, rel: string): MaybePromise<readonly string[]> => {
      const key = `${obj}#${rel}`;
      let cached = memo.get(key);
      if (cached === undefined) {
        const result = read(obj, rel, context);
        cached = isPromise(result)
          ? Promise.resolve(result).then((items) => [...items])
          : [...result];
        memo.set(key, cached);
      }
      return cached;
    };

    // `active` holds the (object#relation) nodes on the current path: revisiting one is a cycle.
    const active = new Set<string>();

    const node = (obj: string, rel: string, depth: number, via?: string): MaybePromise<Answer> => {
      const label = `${obj}#${rel}`;
      const key = label;
      if (depth > maxDepth) {
        throw new RelationDepthError(`Relation check exceeded maxDepth ${maxDepth} at ${label}`);
      }
      // The subject itself is a userset that matches this node.
      if (target.relation !== undefined && target.object === obj && target.relation === rel) {
        return [subject];
      }
      if (active.has(key)) return ANSWER_FALSE;
      active.add(key);
      const done = (answer: Answer): Answer => {
        active.delete(key);
        return answer ? [via ? `${label} (${via})` : label, ...answer] : ANSWER_FALSE;
      };
      let result: MaybePromise<Answer>;
      try {
        result = expr(relationOf(obj, rel), obj, rel, depth);
      } catch (error) {
        active.delete(key);
        throw error;
      }
      return isPromise(result)
        ? result.then(done, (error) => {
            active.delete(key);
            throw error;
          })
        : done(result);
    };

    const expr = (
      e: RelationExpr,
      obj: string,
      rel: string,
      depth: number,
    ): MaybePromise<Answer> => {
      switch (e.kind) {
        case "direct":
          return then(readOnce(obj, rel), (subjects) =>
            firstPath(subjects, (stored) => {
              if (stored === subject) return [subject];
              const parsed = parseSubject(stored);
              if (!parsed) return ANSWER_FALSE;
              if (parsed.relation === undefined) {
                // Wildcard: "user:*" matches any user subject.
                return parsed.id === "*" &&
                  target.relation === undefined &&
                  parsed.type === target.type
                  ? [stored, subject]
                  : ANSWER_FALSE;
              }
              return node(parsed.object, parsed.relation, depth + 1);
            }),
          );
        case "computed":
          return node(obj, e.relation, depth + 1);
        case "from":
          return then(readOnce(obj, e.tupleset), (related) =>
            firstPath(related, (relatedObject) =>
              parseObject(relatedObject)
                ? node(relatedObject, e.relation, depth + 1, `from ${obj}#${e.tupleset}`)
                : ANSWER_FALSE,
            ),
          );
        case "union":
          return firstPath(e.children, (child) => expr(child, obj, rel, depth));
        case "intersection":
          return allPaths(e.children, (child) => expr(child, obj, rel, depth));
        case "exclusion":
          return then(expr(e.base, obj, rel, depth), (base) =>
            base
              ? then(expr(e.subtract, obj, rel, depth), (excluded) =>
                  excluded ? ANSWER_FALSE : base,
                )
              : ANSWER_FALSE,
          );
      }
    };

    return node(object, relation, 0);
  };

  type Query = { subject: string; relation: string; object: string };
  const explain = (query: Query, context: TupleReadContext = {}) =>
    then(run(query.subject, query.relation, query.object, context), (answer) =>
      answer ? { allowed: true, path: answer } : { allowed: false, path: [] },
    );

  return {
    schema,
    check: ((query: Query, context: TupleReadContext = {}) =>
      then(
        run(query.subject, query.relation, query.object, context),
        (answer) => answer !== false,
      )) as never,
    explain: explain as never,
  };
}

// ─── Introspection (reverse edges) ────────────────────────────────────────────────────────────

/**
 * One way a relation can be reached, seen from the relation that grants it. Read as: "having
 * `source` grants `target`".
 *
 * - `direct`: a tuple `target.type:X#target.relation @ subject` where the subject is a
 *   `source.type` object (`source.relation` undefined), a `source.type:*` wildcard, or a
 *   `source.type#source.relation` userset.
 * - `computed`: `source.relation` on the same object grants `target.relation`.
 * - `from`: `source.relation` on an object stored in `target.type:X#tupleset` grants
 *   `target.relation` on X.
 */
export interface RelationEdge {
  kind: "direct" | "computed" | "from";
  target: { type: string; relation: string };
  source: { type: string; relation?: string; wildcard?: boolean };
  /** For `from` edges: the relation on the target object that holds the related objects. */
  tupleset?: string;
  /**
   * `false` when the edge sits under an intersection or an exclusion: reaching `source` is
   * necessary-ish but not sufficient, so a candidate found by walking edges backwards must be
   * confirmed with `check`.
   */
  exact: boolean;
}

/**
 * Every edge of the schema, for walking it backwards (e.g. `listObjects`: start from the tuples
 * that name the subject, then follow `incoming` edges up to the wanted relation). Edges under an
 * intersection or exclusion are marked `exact: false`.
 *
 * @example
 * ```ts
 * const edges = relationEdges(schema);
 * edges.filter((edge) => edge.source.type === "folder" && edge.source.relation === "viewer");
 * // [{ kind: "from", target: { type: "doc", relation: "viewer" }, tupleset: "parent", ... }, ...]
 * ```
 */
export const relationEdges = (schema: RelationSchema): RelationEdge[] => {
  const edges: RelationEdge[] = [];
  const visit = (
    type: string,
    relation: string,
    relations: Record<string, RelationExpr>,
    expr: RelationExpr,
    exact: boolean,
  ): void => {
    const target = { type, relation };
    switch (expr.kind) {
      case "direct":
        for (const entry of expr.types) {
          const [sourceType, rest] = entry.split(/[#:]/, 2) as [string, string | undefined];
          edges.push({
            kind: "direct",
            target,
            source: entry.includes("#")
              ? { type: sourceType, relation: rest }
              : entry.includes(":")
                ? { type: sourceType, wildcard: true }
                : { type: sourceType },
            exact,
          });
        }
        return;
      case "computed":
        edges.push({ kind: "computed", target, source: { type, relation: expr.relation }, exact });
        return;
      case "from": {
        const tupleset = relations[expr.tupleset] as DirectRelation;
        for (const relatedType of tupleset.types) {
          edges.push({
            kind: "from",
            target,
            source: { type: relatedType, relation: expr.relation },
            tupleset: expr.tupleset,
            exact,
          });
        }
        return;
      }
      case "union":
        for (const child of expr.children) visit(type, relation, relations, child, exact);
        return;
      case "intersection":
        for (const child of expr.children) visit(type, relation, relations, child, false);
        return;
      case "exclusion":
        visit(type, relation, relations, expr.base, false);
        return;
    }
  };
  for (const [type, relations] of Object.entries(schema)) {
    for (const [relation, expr] of Object.entries(relations))
      visit(type, relation, relations, expr, true);
  }
  return edges;
};

/** The edges that grant `type#relation` (see {@link relationEdges}). */
export const incomingEdges = (
  schema: RelationSchema,
  type: string,
  relation: string,
): RelationEdge[] =>
  relationEdges(schema).filter(
    (edge) => edge.target.type === type && edge.target.relation === relation,
  );

// ─── In-memory tuples ──────────────────────────────────────────────────────────────────────────

/** An in-memory tuple index: a synchronous `read` for {@link createRelationChecker}. */
export interface MemoryTuples {
  /** Subjects stored on `(object, relation)`. */
  read: (object: string, relation: string, context?: TupleReadContext) => readonly string[];
  /** Store a tuple (idempotent). Returns `false` when it already existed. */
  add: (tuple: RelationTuple) => boolean;
  /** Remove a tuple. Returns `false` when it didn't exist. */
  delete: (tuple: RelationTuple) => boolean;
  /** Every stored tuple. */
  tuples: () => RelationTuple[];
}

/**
 * An in-memory tuple index: preload the relationships a request needs (then checks are
 * synchronous, so they work inside permix rules) or use it in tests.
 */
export const createMemoryTuples = (initial: Iterable<RelationTuple> = []): MemoryTuples => {
  const index = new Map<string, Set<string>>();
  const keyOf = (object: string, relation: string) => `${object}#${relation}`;
  const add = (tuple: RelationTuple) => {
    const key = keyOf(tuple.object, tuple.relation);
    let subjects = index.get(key);
    if (!subjects) index.set(key, (subjects = new Set()));
    if (subjects.has(tuple.subject)) return false;
    subjects.add(tuple.subject);
    return true;
  };
  for (const tuple of initial) add(tuple);
  return {
    read: (object, relation) => [...(index.get(keyOf(object, relation)) ?? [])],
    add,
    delete: (tuple) => {
      const subjects = index.get(keyOf(tuple.object, tuple.relation));
      return subjects?.delete(tuple.subject) ?? false;
    },
    tuples: () =>
      [...index].flatMap(([key, subjects]) => {
        const hash = key.lastIndexOf("#");
        const object = key.slice(0, hash) as ObjectRef;
        const relation = key.slice(hash + 1);
        return [...subjects].map((subject) => ({
          object,
          relation,
          subject: subject as SubjectRef,
        }));
      }),
  };
};
