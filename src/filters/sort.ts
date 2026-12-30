import { shapeOutcome } from "./strict.ts";
import type {
  FilterOutcome,
  FilterProblem,
  FilterProblemKind,
  Sort,
  SortDirection,
  UnknownMode,
} from "./types.ts";

/**
 * Sort helpers (pure, no validation library). The `Sort` model lives in
 * `./types.ts`; the valibot schema is in `@xtandard/lib/filters/valibot`. Field
 * names are public — the per-adapter column allow-list maps them to columns, so
 * a client can never sort by a column that isn't declared sortable.
 *
 * Parse a compact `sort` query param: `"createdAt:desc,name:asc"`. Empty/absent
 * input → `[]`. The direction is `asc` or `desc` in any case (`ASC` works) and
 * defaults to `desc` when missing (`"name"` or `"name:"`). A malformed entry is
 * dropped: an unknown direction (`up`, a typo), a blank field, or extra `:`
 * parts. Unknown field names are kept here and dropped later by the adapter's
 * column allow-list, unless you pass `fields` (the sortable names): then they are
 * dropped here.
 *
 * `unknown` works as in `compileFilters`: `"report"` adds `dropped` (paths
 * `["value", i]`, the entry's index; a bad direction or a blank field is
 * `wrong_value`, a name not in `fields` `unknown_field`), `"refuse"` returns an
 * error `Result`.
 *
 * @example
 * ```ts
 * import { parseSortParam } from "@xtandard/lib/filters";
 *
 * parseSortParam({ value: "createdAt:desc,name:asc" });
 * // → { sort: [{ field: "createdAt", dir: "desc" }, { field: "name", dir: "asc" }] }
 *
 * parseSortParam({ value: "name,price:ASC,:asc,id:up" });
 * // → { sort: [{ field: "name", dir: "desc" }, { field: "price", dir: "asc" }] }
 *
 * parseSortParam({ value: null }); // → { sort: [] }
 *
 * parseSortParam({ value: "nope:sideways,name:asc", fields: ["name"], unknown: "refuse" });
 * // → [null, [{ path: ["value", 0], field: "nope", problem: "unknown_field" }]]
 * ```
 */
export function parseSortParam<M extends UnknownMode>(
  input: SortParamInput & { unknown: M },
): FilterOutcome<{ sort: Sort }, M>;
export function parseSortParam(input: SortParamInput & { unknown?: "drop" }): { sort: Sort };
export function parseSortParam(input: SortParamInput & { unknown?: UnknownMode }): unknown {
  const sort: Sort = [];
  const problems: FilterProblem[] = [];
  const allowed = input.fields ? new Set<string>(input.fields) : null;

  (input.value ? input.value.split(",") : []).forEach((part, i) => {
    const [rawField, rawDir, ...rest] = part.split(":");
    const field = rawField?.trim() ?? "";
    const dir = parseDirection(rawDir);
    const problem: FilterProblemKind | null = !field
      ? "wrong_value"
      : allowed && !allowed.has(field)
        ? "unknown_field"
        : !dir || rest.length > 0
          ? "wrong_value"
          : null;
    if (problem) {
      problems.push({ path: ["value", i], field, problem });
      return;
    }

    sort.push({ field, dir: dir! });
  });

  return shapeOutcome(input, { value: sort, problems, limit: null }, (value) => ({ sort: value }));
}

/** What {@link parseSortParam} reads. */
export type SortParamInput = {
  /** The raw query value (`"createdAt:desc,name:asc"`); empty or absent → `[]`. */
  value: string | null | undefined;
  /** The sortable field names; when given, a field not in it is dropped (`unknown_field`). */
  fields?: readonly string[];
};

/** `asc`/`desc` in any case; missing or empty → `desc`; anything else → `null`. */
function parseDirection(raw: string | undefined): SortDirection | null {
  const dir = raw?.trim().toLowerCase() ?? "";
  if (dir === "") return "desc";

  return dir === "asc" || dir === "desc" ? dir : null;
}

/**
 * Serialize the model back to the compact query form (`field:dir`, comma
 * separated) — the inverse of {@link parseSortParam}.
 *
 * @example
 * ```ts
 * import { serializeSort } from "@xtandard/lib/filters";
 *
 * serializeSort({
 *   sort: [
 *     { field: "createdAt", dir: "desc" },
 *     { field: "name", dir: "asc" },
 *   ],
 * }); // → "createdAt:desc,name:asc"
 * serializeSort({ sort: [] }); // → ""
 * ```
 */
export function serializeSort(input: { sort: Sort }): string {
  return input.sort.map((s) => `${s.field}:${s.dir}`).join(",");
}
