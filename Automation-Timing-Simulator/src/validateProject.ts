import { type BlockDefinition, blockKey } from "./schema/block.js";
import type { DefaultsFile } from "./schema/config.js";
import type { Connection, ProjectFile } from "./schema/project.js";
import { timeRangeProblem, toTimeRange } from "./schema/time.js";
import type { BlockLibrary } from "./load.js";
import type { Issue } from "./issues.js";
import { resolveParams } from "./params.js";
import { canOpenFile } from "./version.js";

const sourceOf = (c: Connection) => (typeof c === "string" ? c : c.from);

/**
 * Checks a project against the installed block library and company defaults.
 * Unknown block types are reported but kept: the file is never changed by validation.
 */
export function validateProject(
  project: ProjectFile,
  library: BlockLibrary,
  config: DefaultsFile | undefined,
  appVersion: string,
): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], where: string, message: string) => issues.push({ severity, where, message });

  let open;
  try {
    open = canOpenFile(appVersion, project.savedWith);
  } catch (e) {
    add("error", "savedWith", (e as Error).message);
    return issues;
  }
  if (!open.canOpen) {
    add("error", "savedWith", open.message);
    return issues;
  }

  const defsById = new Map<string, BlockDefinition | undefined>();
  project.blocks.forEach((inst, i) => {
    const where = `blocks[${i}] ${inst.id}`;
    if (defsById.has(inst.id)) add("error", where, `block id "${inst.id}" is used twice`);
    const [type, version] = inst.type.split("@");
    const def = library.blocks.get(blockKey(type!, Number(version)));
    if (!def) add("error", where, `block type ${inst.type} is not installed; it is kept in the file but cannot be simulated`);
    defsById.set(inst.id, def);
  });

  /** Returns the output kind for a "Block.output" source, or an error message. */
  const resolveSource = (ref: string): { kind?: "event" | "status"; problem?: string } => {
    if (ref === "sim.start") return { kind: "event" };
    const [blockId, outId] = ref.split(".");
    if (!defsById.has(blockId!)) return { problem: `no block named "${blockId}"` };
    const def = defsById.get(blockId!);
    if (!def) return {}; // block type missing: already reported
    const out = def.ports.outputs.find((o) => o.id === outId);
    if (!out) return { problem: `"${blockId}" (${def.type}) has no output "${outId}"` };
    return { kind: out.kind };
  };

  project.blocks.forEach((inst, i) => {
    const where = `blocks[${i}] ${inst.id}`;
    const def = defsById.get(inst.id);
    if (!def) return;

    for (const [pid, value] of Object.entries(inst.params)) {
      const p = def.params.find((x) => x.id === pid);
      if (!p) {
        add("error", `${where} > params.${pid}`, `${def.type} has no parameter "${pid}"`);
        continue;
      }
      if (p.kind === "bool" && typeof value !== "boolean") add("error", `${where} > params.${pid}`, "must be true or false");
      if (p.kind !== "bool" && typeof value === "boolean") add("error", `${where} > params.${pid}`, "must be a number");
    }

    for (const r of resolveParams(def, inst, project, config)) {
      const w = `${where} > params.${r.id}`;
      if (r.source === "missing") {
        add("error", w, `no value: set it here, in the project defaults, or in config/defaults.yaml under ${def.type}`);
        continue;
      }
      if (typeof r.value === "object") {
        const problem = timeRangeProblem(r.value);
        if (problem) add("error", w, problem);
        if (r.kind === "fraction" && r.value.max > 1) add("error", w, "a fraction must be between 0 and 1");
      }
    }

    for (const [inputId, conn] of Object.entries(inst.connect)) {
      const w = `${where} > connect.${inputId}`;
      const port = def.ports.inputs.find((p) => p.id === inputId);
      if (!port) {
        add("error", w, `${def.type} has no input "${inputId}"`);
        continue;
      }
      const src = resolveSource(sourceOf(conn));
      if (src.problem) add("error", w, src.problem);
      if (port.kind === "status" && src.kind === "event") {
        add("error", w, `"${inputId}" reads a status bit, but ${sourceOf(conn)} is a momentary event`);
      }
      if (typeof conn !== "string" && conn.delay !== undefined) {
        const problem = timeRangeProblem(toTimeRange(conn.delay));
        if (problem) add("error", `${w} > delay`, problem);
      }
    }
    for (const port of def.ports.inputs) {
      if (port.required && !(port.id in inst.connect)) {
        add("error", `${where} > connect.${port.id}`, `required input "${port.id}" is not connected`);
      }
    }

    const actionIds = def.behavior.kind === "sequence" ? def.behavior.actions.map((a) => a.id) : [];
    inst.timedOutputs.forEach((t, ti) => {
      if (!actionIds.includes(t.action)) {
        add("error", `${where} > timedOutputs[${ti}]`, `${def.type} has no action "${t.action}"`);
      }
    });
  });

  for (const key of ["start", "end"] as const) {
    const src = resolveSource(project.cycle[key]);
    if (src.problem) add("error", `cycle.${key}`, src.problem);
  }

  if (open.fileIsNewerRevision) {
    add("warning", "savedWith", `saved with newer revision v${project.savedWith}; it opens because only the revision differs`);
  }
  return issues;
}
