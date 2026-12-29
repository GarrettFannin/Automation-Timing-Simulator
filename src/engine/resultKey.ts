import type { ProjectFile } from "../schema/project.js";

/**
 * The parts of a machine that can change simulation results, by section. Positions on the charts, column widths,
 * names shown, descriptions, notes, "does" texts and labels are left out: changing those does not make a run out
 * of date. (A renamed step or device counts: safest.)
 */
export function resultSections(project: ProjectFile): Record<string, string> {
  const drop = (o: unknown, keys: string[]): unknown => {
    if (Array.isArray(o)) return o.map((x) => drop(x, keys));
    if (!o || typeof o !== "object") return o;
    return Object.fromEntries(
      Object.entries(o as Record<string, unknown>)
        .filter(([k]) => !keys.includes(k))
        .map(([k, v]) => [k, drop(v, keys)]),
    );
  };
  const looks = ["layout", "name", "label", "description", "notes", "summary", "doc"];
  return {
    steps: JSON.stringify(drop(project.steps, looks)),
    "devices and interlocks": JSON.stringify(drop(project.blocks, looks)),
    signals: JSON.stringify(drop(project.signals, looks)),
    rules: JSON.stringify(drop(project.rules, looks)),
    subsystems: JSON.stringify(drop(project.subsystems, looks)),
    buffers: JSON.stringify(drop(project.buffers, looks)),
    "PLC timing": JSON.stringify(project.plc),
    "run settings": JSON.stringify(project.simulation),
  };
}

/** What changed since a run, in words ([] when nothing that affects results changed). */
export function resultChanges(before: Record<string, string>, now: Record<string, string>): string[] {
  return Object.keys(now).filter((k) => before[k] !== now[k]);
}
