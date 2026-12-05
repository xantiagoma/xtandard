/**
 * Compile-time assertions for `@xtandard/lib/policy/rebac`. Checked by `tsc --noEmit`.
 */
import type { Equal, Expect } from "type-testing";

import type { MaybePromise } from "../src/types.ts";
import {
  createMemoryTuples,
  createRelationChecker,
  defineRelations,
  direct,
  from,
  union,
  type RelationExplanation,
} from "../src/entry-policy-rebac.ts";

const schema = defineRelations({
  user: {},
  folder: { viewer: direct("user") },
  doc: { parent: direct("folder"), viewer: union(direct("user"), from("parent", "viewer")) },
});

const sync = createRelationChecker(schema, { read: createMemoryTuples().read });
const syncResult = sync.check({ subject: "user:a", relation: "viewer", object: "doc:1" });
export type _SyncCheck = Expect<Equal<typeof syncResult, boolean>>;
const syncExplain = sync.explain({ subject: "user:a", relation: "viewer", object: "doc:1" });
export type _SyncExplain = Expect<Equal<typeof syncExplain, RelationExplanation>>;

const asyncChecker = createRelationChecker(schema, { read: async () => [] as string[] });
const asyncResult = asyncChecker.check({ subject: "user:a", relation: "viewer", object: "doc:1" });
export type _AsyncCheck = Expect<Equal<typeof asyncResult, MaybePromise<boolean>>>;

// @ts-expect-error "parent" exists on doc but "owner" doesn't
sync.check({ subject: "user:a", relation: "owner", object: "doc:1" });
// @ts-expect-error unknown object type
sync.check({ subject: "user:a", relation: "viewer", object: "page:1" });
// @ts-expect-error folder has no "parent" relation
sync.check({ subject: "user:a", relation: "parent", object: "folder:1" });
