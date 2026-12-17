import type { At, BlockDefinition } from "./schema/block.js";
import type { Issue } from "./issues.js";

/** Checks the references inside one block definition (the schema already checked the shape). */
export function validateBlockDefinition(def: BlockDefinition, where: string): Issue[] {
  const issues: Issue[] = [];
  const err = (w: string, message: string) => issues.push({ severity: "error", where: `${where} > ${w}`, message });

  const dupes = (label: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) err(label, `"${id}" is used twice`);
      seen.add(id);
    }
  };
  dupes("ports.inputs", def.ports.inputs.map((p) => p.id));
  dupes("ports.outputs", def.ports.outputs.map((p) => p.id));
  dupes("params", def.params.map((p) => p.id));
  dupes("io", def.io.map((p) => p.id));

  const inputs = new Map(def.ports.inputs.map((p) => [p.id, p]));
  const outputs = new Map(def.ports.outputs.map((p) => [p.id, p]));
  const params = new Map(def.params.map((p) => [p.id, p]));
  const io = new Map(def.io.map((p) => [p.id, p]));

  const checkStartRef = (w: string, ref: string) => {
    const [id, edge, extra] = ref.split(".");
    const port = id ? inputs.get(id) : undefined;
    if (!port || extra !== undefined) return err(w, `"${ref}" is not an input of this block`);
    if (port.kind === "trigger" && edge !== undefined) err(w, `"${id}" is a trigger input; use "${id}" without .${edge}`);
    if (port.kind === "status" && edge !== "rise" && edge !== "fall")
      err(w, `"${id}" is a status input; use "${id}.rise" or "${id}.fall"`);
  };

  const checkParam = (w: string, id: string, kind: "time" | "fraction") => {
    const p = params.get(id);
    if (!p) err(w, `param "${id}" is not declared in params`);
    else if (p.kind !== kind) err(w, `param "${id}" must be kind "${kind}" (it is "${p.kind}")`);
  };

  if (def.behavior.kind === "sequence") {
    dupes("behavior.actions", def.behavior.actions.map((a) => a.id));
    def.behavior.abortOn.forEach((ref, i) => checkStartRef(`behavior.abortOn[${i}]`, ref));

    def.behavior.actions.forEach((action, ai) => {
      const aw = `behavior.actions[${ai}] ${action.id}`;
      checkStartRef(`${aw} > startOn`, action.startOn);
      dupes(`${aw} > steps`, action.steps.map((s) => s.id));
      const steps = new Set(action.steps.map((s) => s.id));

      action.steps.forEach((step, si) => {
        if (typeof step.duration === "string") checkParam(`${aw} > steps[${si}] ${step.id}`, step.duration, "time");
      });

      const checkAt = (w: string, at: At) => {
        if (typeof at === "string") {
          if (at === "start" || at === "end") return;
          const stepId = at.split(".")[0]!;
          if (!steps.has(stepId)) err(w, `step "${stepId}" is not a step of action "${action.id}"`);
        } else if ("step" in at) {
          if (!steps.has(at.step)) err(w, `step "${at.step}" is not a step of action "${action.id}"`);
          if (typeof at.fraction === "string") checkParam(w, at.fraction, "fraction");
        } else if (typeof at.after === "string") {
          checkParam(w, at.after, "time");
        }
      };

      action.emit.forEach((e, i) => {
        const w = `${aw} > emit[${i}]`;
        const port = outputs.get(e.output);
        if (!port) err(w, `"${e.output}" is not an output of this block`);
        else if (port.kind !== "event") err(w, `"${e.output}" is a status output; use set: instead of emit:`);
        checkAt(w, e.at);
      });
      action.set.forEach((s, i) => {
        const w = `${aw} > set[${i}]`;
        const port = outputs.get(s.output);
        if (!port) err(w, `"${s.output}" is not an output of this block`);
        else if (port.kind !== "status") err(w, `"${s.output}" is an event output; use emit: instead of set:`);
        checkAt(w, s.at);
      });
      action.io.forEach((s, i) => {
        const w = `${aw} > io[${i}]`;
        if (!io.has(s.io)) err(w, `"${s.io}" is not declared in io`);
        checkAt(w, s.at);
      });
    });
  } else {
    const statusIn = def.ports.inputs.filter((p) => p.kind === "status").length;
    const statusOut = def.ports.outputs.filter((p) => p.kind === "status").length;
    const fn = def.behavior.function;
    if (fn === "not" && (statusIn !== 1 || statusOut !== 1))
      err("behavior", "a NOT block needs exactly one status input and one status output");
    if ((fn === "and" || fn === "or") && (statusIn < 2 || statusOut !== 1))
      err("behavior", `an ${fn.toUpperCase()} block needs at least two status inputs and one status output`);
  }

  if (def.migrateFrom && def.migrateFrom.version >= def.version) {
    err("migrateFrom.version", `must be lower than this block's version (${def.version})`);
  }
  return issues;
}
