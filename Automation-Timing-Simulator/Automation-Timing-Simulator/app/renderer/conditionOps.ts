import type { Condition } from "../../src/schema/condition.js";

/** Where a leaf sits inside a condition: indexes into all / any lists; "n" steps into a not. */
export type CondPath = (number | "n")[];

export interface LeafAt {
  leaf: Condition;
  path: CondPath;
  /** True when the leaf must simply be true (alone, or directly in the top-level all), not inside any / not. */
  direct: boolean;
}

export function leaves(c: Condition | undefined): LeafAt[] {
  const out: LeafAt[] = [];
  const walk = (x: Condition, path: CondPath, direct: boolean, top: boolean) => {
    if ("all" in x) x.all.forEach((y, i) => walk(y, [...path, i], direct && top, false));
    else if ("any" in x) x.any.forEach((y, i) => walk(y, [...path, i], false, false));
    else if ("not" in x) walk(x.not, [...path, "n"], false, false);
    else out.push({ leaf: x, path, direct });
  };
  if (c) walk(c, [], true, true);
  return out;
}

/** Replaces (or with undefined, removes) the part at path. Empty groups disappear; a group of one stays a group. */
export function setAt(c: Condition | undefined, path: CondPath, value: Condition | undefined): Condition | undefined {
  if (!c) return value;
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (head === "n" && "not" in c) {
    const inner = setAt(c.not, rest, value);
    return inner ? { not: inner } : undefined;
  }
  const list = "all" in c ? c.all : "any" in c ? c.any : undefined;
  if (!list || typeof head !== "number") return c;
  const next = [...list];
  const inner = setAt(next[head], rest, value);
  if (inner) next[head] = inner;
  else next.splice(head, 1);
  if (!next.length) return undefined;
  return "all" in c ? { all: next } : { any: next };
}

/** Adds a condition so that both must be true. */
export function andWith(c: Condition | undefined, extra: Condition): Condition {
  if (!c) return extra;
  if ("all" in c) return { all: [...c.all, extra] };
  return { all: [c, extra] };
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
