import type { At, BlockDefinition, ParamKind } from "./schema/block.js";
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
  dupes("states", def.states);
  dupes("params", def.params.map((p) => p.id));
  dupes("io", def.io.map((p) => p.id));
  dupes("actions", def.actions.map((a) => a.id));

  const states = new Set(def.states);
  const params = new Map(def.params.map((p) => [p.id, p]));
  const io = new Set(def.io.map((p) => p.id));

  if (!states.has(def.initialState)) err("initialState", `"${def.initialState}" is not one of states`);

  const checkParam = (w: string, id: string, kind: ParamKind) => {
    const p = params.get(id);
    if (!p) err(w, `param "${id}" is not declared in params`);
    else if (p.kind !== kind) err(w, `param "${id}" must be kind "${kind}" (it is "${p.kind}")`);
  };
  const checkState = (w: string, id: string | undefined) => {
    if (id !== undefined && !states.has(id)) err(w, `"${id}" is not one of states`);
  };

  def.actions.forEach((action, ai) => {
    const aw = `actions[${ai}] ${action.id}`;
    dupes(`${aw} > phases`, action.phases.map((p) => p.id));
    dupes(`${aw} > events`, action.events.map((e) => e.id));
    for (const e of action.events) {
      if (e.id === "started" || e.id === "done") err(`${aw} > events`, `"${e.id}" is added automatically; pick another name`);
    }
    checkState(`${aw} > during`, action.during);
    checkState(`${aw} > endState`, action.endState);
    action.from?.forEach((s, i) => checkState(`${aw} > from[${i}]`, s));

    const phases = new Set(action.phases.map((p) => p.id));
    let moves = 0;
    action.phases.forEach((phase, pi) => {
      const pw = `${aw} > phases[${pi}] ${phase.id}`;
      if ("duration" in phase) {
        if (typeof phase.duration === "string") checkParam(pw, phase.duration, "time");
      } else {
        moves++;
        checkParam(pw, phase.move.speed, "speed");
        if (phase.move.accel) checkParam(pw, phase.move.accel, "accel");
      }
    });
    if (action.skipWhen === "inEndState" && !action.endState) err(`${aw} > skipWhen`, "inEndState needs an endState");
    if (action.skipWhen === "atTarget" && !action.needsTarget) err(`${aw} > skipWhen`, "atTarget is only for actions with a target");
    if (moves > 0 && !def.axis) err(aw, "a move phase needs the block to have an axis");
    if (moves > 1) err(aw, "only one move phase per action");
    if (moves > 0 && !action.needsTarget) err(aw, "an action with a move phase must set needsTarget: true");
    if (moves === 0 && action.needsTarget) err(aw, "needsTarget is only for actions with a move phase");
    const immediate = action.stops ?? action.resets;
    if (action.stops && action.resets) err(aw, "an action either stops or resets another action, not both");
    if (!immediate && action.phases.length === 0) err(`${aw} > phases`, "needs at least one phase (only a stop or reset action has none)");
    if (immediate) {
      if (action.phases.length) err(`${aw} > phases`, "a stop or reset action acts at once and has no phases");
      const target = def.actions.find((x) => x.id === immediate);
      if (!target) err(aw, `"${immediate}" is not an action of this block`);
      else if (target.phases.some((ph) => "move" in ph)) err(aw, `"${immediate}" moves an axis; stopping or resetting a move is not supported`);
      else if (target.stops || target.resets) err(aw, `"${immediate}" is itself a stop or reset action`);
    }
    if (action.retainWhen) {
      checkParam(`${aw} > retainWhen`, action.retainWhen, "bool");
      if (action.phases.some((ph) => "move" in ph)) err(`${aw} > retainWhen`, "a move cannot keep its elapsed time");
    }

    const checkAt = (w: string, at: At) => {
      if (typeof at === "string") {
        if (at === "start" || at === "end") return;
        const phaseId = at.split(".")[0]!;
        if (!phases.has(phaseId)) err(w, `phase "${phaseId}" is not a phase of action "${action.id}"`);
      } else if ("phase" in at) {
        if (!phases.has(at.phase)) err(w, `phase "${at.phase}" is not a phase of action "${action.id}"`);
        if (typeof at.fraction === "string") checkParam(w, at.fraction, "fraction");
      } else if (typeof at.after === "string") {
        checkParam(w, at.after, "time");
      }
    };
    action.events.forEach((e, i) => checkAt(`${aw} > events[${i}]`, e.at));
    action.io.forEach((s, i) => {
      if (!io.has(s.io)) err(`${aw} > io[${i}]`, `"${s.io}" is not declared in io`);
      checkAt(`${aw} > io[${i}]`, s.at);
    });
  });

  if (def.drive) {
    const has = (id: string | undefined, what: string, check: (x: (typeof def.actions)[number]) => boolean) => {
      if (id === undefined) return;
      const x = def.actions.find((y) => y.id === id);
      if (!x) err(`drive > ${what}`, `"${id}" is not an action of this block`);
      else if (!check(x)) err(`drive > ${what}`, `"${id}" is not a ${what} action for drive.run`);
    };
    has(def.drive.run, "run", (x) => !x.stops && !x.resets && !x.needsTarget);
    has(def.drive.stop, "stop", (x) => x.stops === def.drive!.run);
    has(def.drive.reset, "reset", (x) => x.resets === def.drive!.run);
  }

  if (def.migrateFrom && def.migrateFrom.version >= def.version) {
    err("migrateFrom.version", `must be lower than this block's version (${def.version})`);
  }
  return issues;
}
