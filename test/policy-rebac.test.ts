import { describe, expect, test } from "vitest";

import {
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
  type RelationTuple,
} from "../src/entry-policy-rebac.ts";

const schema = defineRelations({
  user: {},
  group: { member: direct("user", "group#member") },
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
    commenter: intersection(computed("viewer"), direct("user")),
    reader: exclusion(computed("viewer"), computed("blocked")),
  },
});

const tuples: RelationTuple[] = [
  { object: "group:eng", relation: "member", subject: "user:ana" },
  { object: "group:all", relation: "member", subject: "group:eng#member" },
  { object: "folder:root", relation: "viewer", subject: "group:all#member" },
  { object: "folder:7", relation: "parent", subject: "folder:root" },
  { object: "folder:7", relation: "owner", subject: "user:olga" },
  { object: "doc:1", relation: "parent", subject: "folder:7" },
  { object: "doc:2", relation: "editor", subject: "user:bob" },
  { object: "doc:2", relation: "commenter", subject: "user:bob" },
  { object: "doc:2", relation: "commenter", subject: "user:zed" },
  { object: "doc:pub", relation: "viewer", subject: "user:*" },
  { object: "doc:1", relation: "blocked", subject: "user:ana" },
];

const memory = () => createMemoryTuples(tuples);

describe("defineRelations", () => {
  test("rejects unknown types and relations", () => {
    expect(() => defineRelations({ doc: { viewer: direct("user") } })).toThrow(RelationSchemaError);
    expect(() => defineRelations({ user: {}, doc: { viewer: computed("editor") } })).toThrow(
      /unknown relation "doc#editor"/,
    );
    expect(() =>
      defineRelations({
        user: {},
        doc: { parent: direct("user"), viewer: from("parent", "viewer") },
      }),
    ).toThrow(/user#viewer/);
    expect(() => defineRelations({ user: {}, doc: { viewer: direct("user:ana") } })).toThrow(
      /<type>:\*/,
    );
    expect(() => defineRelations({ "a:b": {} })).toThrow(RelationSchemaError);
  });

  test("hasRelation and isAllowedTuple", () => {
    expect(hasRelation(schema, "doc", "viewer")).toBe(true);
    expect(hasRelation(schema, "doc", "__proto__")).toBe(false);
    expect(isAllowedTuple(schema, { object: "doc:1", relation: "viewer", subject: "user:a" })).toBe(
      true,
    );
    expect(isAllowedTuple(schema, { object: "doc:1", relation: "viewer", subject: "user:*" })).toBe(
      true,
    );
    expect(
      isAllowedTuple(schema, { object: "folder:1", relation: "viewer", subject: "user:*" }),
    ).toBe(false);
    expect(
      isAllowedTuple(schema, { object: "doc:1", relation: "editor", subject: "group:eng#member" }),
    ).toBe(true);
    expect(
      isAllowedTuple(schema, { object: "doc:1", relation: "viewer", subject: "group:eng" }),
    ).toBe(false);
  });
});

describe("check (sync reader)", () => {
  const rebac = createRelationChecker(schema, { read: memory().read });

  test("through nested groups and parent folders", () => {
    expect(rebac.check({ subject: "user:ana", relation: "viewer", object: "doc:1" })).toBe(true);
    expect(rebac.check({ subject: "user:bob", relation: "viewer", object: "doc:1" })).toBe(false);
  });

  test("computed relations", () => {
    expect(rebac.check({ subject: "user:olga", relation: "viewer", object: "folder:7" })).toBe(
      true,
    );
    expect(rebac.check({ subject: "user:bob", relation: "viewer", object: "doc:2" })).toBe(true);
  });

  test("wildcards match any subject of the type", () => {
    expect(rebac.check({ subject: "user:anyone", relation: "viewer", object: "doc:pub" })).toBe(
      true,
    );
  });

  test("userset subjects", () => {
    expect(
      rebac.check({ subject: "group:eng#member", relation: "member", object: "group:all" }),
    ).toBe(true);
  });

  test("intersection and exclusion", () => {
    expect(rebac.check({ subject: "user:bob", relation: "commenter", object: "doc:2" })).toBe(true);
    // zed is stored as commenter but isn't a viewer.
    expect(rebac.check({ subject: "user:zed", relation: "commenter", object: "doc:2" })).toBe(
      false,
    );
    // ana views doc:1 but is blocked.
    expect(rebac.check({ subject: "user:ana", relation: "reader", object: "doc:1" })).toBe(false);
    expect(rebac.check({ subject: "user:olga", relation: "reader", object: "doc:1" })).toBe(true);
  });

  test("explain returns the chain", () => {
    expect(rebac.explain({ subject: "user:ana", relation: "viewer", object: "doc:1" })).toEqual({
      allowed: true,
      path: [
        "doc:1#viewer",
        "folder:7#viewer (from doc:1#parent)",
        "folder:root#viewer (from folder:7#parent)",
        "group:all#member",
        "group:eng#member",
        "user:ana",
      ],
    });
    expect(rebac.explain({ subject: "user:bob", relation: "viewer", object: "doc:1" })).toEqual({
      allowed: false,
      path: [],
    });
  });

  test("unknown relations and bad refs throw", () => {
    expect(() =>
      rebac.check({ subject: "user:ana", relation: "nope" as "viewer", object: "doc:1" }),
    ).toThrow(RelationSchemaError);
    expect(() =>
      rebac.check({ subject: "ana" as "user:ana", relation: "viewer", object: "doc:1" }),
    ).toThrow(RelationSchemaError);
  });
});

describe("cycles and depth", () => {
  const cyclic = defineRelations({
    user: {},
    group: { member: direct("user", "group#member") },
  });

  test("a cycle grants nothing and terminates", () => {
    const store = createMemoryTuples([
      { object: "group:a", relation: "member", subject: "group:b#member" },
      { object: "group:b", relation: "member", subject: "group:a#member" },
      { object: "group:b", relation: "member", subject: "user:ana" },
    ]);
    const rebac = createRelationChecker(cyclic, { read: store.read });
    expect(rebac.check({ subject: "user:ana", relation: "member", object: "group:a" })).toBe(true);
    expect(rebac.check({ subject: "user:bob", relation: "member", object: "group:a" })).toBe(false);
  });

  test("a chain longer than maxDepth throws", () => {
    const chain = createMemoryTuples(
      Array.from({ length: 10 }, (_, i) => ({
        object: `group:g${i}` as const,
        relation: "member",
        subject: `group:g${i + 1}#member` as const,
      })),
    );
    const rebac = createRelationChecker(cyclic, { read: chain.read, maxDepth: 5 });
    expect(() =>
      rebac.check({ subject: "user:ana", relation: "member", object: "group:g0" }),
    ).toThrow(RelationDepthError);
  });
});

describe("async reader", () => {
  test("same answers, reads memoized per check, signal passed through", async () => {
    const store = memory();
    const reads: string[] = [];
    const controller = new AbortController();
    let sawSignal = false;
    const rebac = createRelationChecker(schema, {
      read: async (object, relation, context) => {
        reads.push(`${object}#${relation}`);
        sawSignal ||= context.signal === controller.signal;
        return store.read(object, relation);
      },
    });
    const result = rebac.check(
      { subject: "user:ana", relation: "viewer", object: "doc:1" },
      { signal: controller.signal },
    );
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toBe(true);
    expect(sawSignal).toBe(true);
    expect(new Set(reads).size).toBe(reads.length);
    expect(await rebac.check({ subject: "user:zed", relation: "commenter", object: "doc:2" })).toBe(
      false,
    );
  });

  test("short-circuits: stops reading once granted", async () => {
    const store = memory();
    const reads: string[] = [];
    const rebac = createRelationChecker(schema, {
      read: async (object, relation) => {
        reads.push(`${object}#${relation}`);
        return store.read(object, relation);
      },
    });
    expect(
      await rebac.check({ subject: "user:anyone", relation: "viewer", object: "doc:pub" }),
    ).toBe(true);
    expect(reads).toEqual(["doc:pub#viewer"]);
  });

  test("a failing read rejects", async () => {
    const rebac = createRelationChecker(schema, {
      read: async () => Promise.reject(new Error("db down")),
    });
    await expect(
      rebac.check({ subject: "user:a", relation: "viewer", object: "doc:1" }),
    ).rejects.toThrow("db down");
  });
});

describe("memory tuples", () => {
  test("idempotent add/delete", () => {
    const store = createMemoryTuples();
    const tuple: RelationTuple = { object: "doc:1", relation: "viewer", subject: "user:a" };
    expect(store.add(tuple)).toBe(true);
    expect(store.add(tuple)).toBe(false);
    expect(store.tuples()).toEqual([tuple]);
    expect(store.delete(tuple)).toBe(true);
    expect(store.delete(tuple)).toBe(false);
  });
});

describe("introspection", () => {
  test("relationEdges and incomingEdges", () => {
    const edges = relationEdges(schema);
    expect(edges).toContainEqual({
      kind: "from",
      target: { type: "doc", relation: "viewer" },
      source: { type: "folder", relation: "viewer" },
      tupleset: "parent",
      exact: true,
    });
    expect(incomingEdges(schema, "doc", "viewer")).toContainEqual({
      kind: "direct",
      target: { type: "doc", relation: "viewer" },
      source: { type: "user", wildcard: true },
      exact: true,
    });
    expect(incomingEdges(schema, "doc", "reader").every((edge) => !edge.exact)).toBe(true);
    expect(incomingEdges(schema, "group", "member")).toContainEqual({
      kind: "direct",
      target: { type: "group", relation: "member" },
      source: { type: "group", relation: "member" },
      exact: true,
    });
  });
});
