import type { Condition } from "../../src/schema/condition.js";
import type { RangeInput } from "../../src/schema/time.js";
import { useStore } from "./store.js";
import { cycleInfo } from "../../src/engine/cycle.js";
import { NumberField, RangeField, Select } from "./fields.js";

type LeafKind = "block" | "position" | "commanded" | "distance" | "cycleDone" | "step" | "signal" | "after" | "afterStep";
type AddKind = LeafKind | "all" | "any" | "not";

const KIND_LABEL: Record<AddKind, string> = {
  block: "Device is in a state",
  position: "Axis position above / below",
  commanded: "Axis commanded position (move target)",
  distance: "Distance between two axes",
  cycleDone: "Previous cycle is complete",
  signal: "Signal is true",
  step: "Step state",
  after: "After a device moment (+ delay)",
  afterStep: "After a step starts / ends (+ delay)",
  all: "AND group (all true)",
  any: "OR group (any true)",
  not: "NOT",
};

/**
 * Edits a condition as a tree: AND / OR groups, NOT, and simple tests.
 * physicalOnly: only device states, positions and signals (for interlocks, signals and rules).
 */
export function ConditionEditor(props: {
  value: Condition | undefined;
  onChange: (c: Condition | undefined) => void;
  physicalOnly?: boolean;
  emptyText?: string;
  testId?: string;
  /** The step this condition belongs to: "previous cycle is complete" means its own subsystem's cycle. */
  stepId?: string;
}) {
  const { project, def } = useStore();
  // the cycle-complete step of the sequence this condition's step is in
  const info = cycleInfo(project);
  const si = props.stepId ? project.steps.findIndex((s) => s.id === props.stepId) : -1;
  const cycleStep = (si >= 0 ? info.sequences[info.seqOfStep[si]!]?.cycleCompleteStep : undefined) ?? info.cycleCompleteStep;
  const isCycleDone = (c: Condition) => "step" in c && c.part === "previous" && c.is === "done" && c.step === cycleStep;
  const leafKinds: LeafKind[] = props.physicalOnly ? ["block", "position", "commanded", "distance", "signal"] : ["cycleDone", "block", "position", "commanded", "distance", "signal", "step", "after", "afterStep"];
  const addKinds: AddKind[] = [...leafKinds, "all", "any", "not"];

  const firstAxis = project.blocks.find((b) => def(b.type)?.axis);
  const make = (k: AddKind): Condition => {
    const b = project.blocks[0];
    const bd = b && def(b.type);
    switch (k) {
      case "block":
        return { block: b?.id ?? "Block", is: bd?.initialState ?? "state" };
      case "position":
        return { block: firstAxis?.id ?? b?.id ?? "Axis", position: { below: 0 } };
      case "cycleDone":
        return { step: cycleStep, is: "done", part: "previous" };
      case "distance": {
        const axes = project.blocks.filter((x) => def(x.type)?.axis);
        return { block: axes[0]?.id ?? b?.id ?? "Axis", distance: { to: axes[1]?.id ?? axes[0]?.id ?? "Axis2", above: 100 } };
      }
      case "commanded":
        return { block: firstAxis?.id ?? b?.id ?? "Axis", commanded: { below: 0 } };
      case "signal":
        return { signal: Object.keys(project.signals)[0] ?? "Signal" };
      case "step":
        return { step: project.steps[0]!.id, is: "done" };
      case "after":
        return { after: `${b?.id ?? "Block"}.${bd?.actions[0]?.id ?? "action"}.done` };
      case "afterStep":
        return { afterStep: project.steps[0]!.id, event: "done" };
      case "all":
        return { all: [make("block")] };
      case "any":
        return { any: [make("block")] };
      case "not":
        return { not: make("block") };
    }
  };

  const adder = (onAdd: (c: Condition) => void, label = "+ add") => (
    <select className="adder" value="" onChange={(e) => e.target.value && onAdd(make(e.target.value as AddKind))} data-testid={props.testId ? `${props.testId}-add` : undefined}>
      <option value="">{label}</option>
      {addKinds.map((k) => (
        <option key={k} value={k}>
          {KIND_LABEL[k]}
        </option>
      ))}
    </select>
  );

  const node = (c: Condition, set: (c: Condition | undefined) => void, depth: number): React.ReactNode => {
    const remove = (
      <button className="icon" title="Remove" onClick={() => set(undefined)}>
        ×
      </button>
    );
    if ("all" in c || "any" in c) {
      const isAll = "all" in c;
      const list = isAll ? c.all : c.any;
      const setList = (next: Condition[]) => set(next.length ? (isAll ? { all: next } : { any: next }) : undefined);
      return (
        <div className={`cgroup ${isAll ? "and" : "or"}`} style={{ marginLeft: depth ? 8 : 0 }}>
          <div className="cgroup-head">
            <select value={isAll ? "all" : "any"} onChange={(e) => set(e.target.value === "all" ? { all: list } : { any: list })}>
              <option value="all">ALL of (AND)</option>
              <option value="any">ANY of (OR)</option>
            </select>
            {remove}
          </div>
          {list.map((x, i) => (
            <div key={i}>
              {node(
                x,
                (y) => {
                  const next = [...list];
                  if (y) next[i] = y;
                  else next.splice(i, 1);
                  setList(next);
                },
                depth + 1,
              )}
            </div>
          ))}
          {adder((y) => setList([...list, y]))}
        </div>
      );
    }
    if ("not" in c) {
      return (
        <div className="cgroup not" style={{ marginLeft: depth ? 8 : 0 }}>
          <div className="cgroup-head">
            <b>NOT</b>
            {remove}
          </div>
          {node(c.not, (y) => set(y ? { not: y } : undefined), depth + 1)}
        </div>
      );
    }
    return (
      <div className="cleaf">
        {leaf(c, set)}
        {remove}
      </div>
    );
  };

  const blockIds = project.blocks.map((b) => b.id);
  const stepIds = project.steps.map((s) => ({ value: s.id, label: s.name ? `${s.name} (${s.id})` : s.id }));
  const partSel = (part: "this" | "previous" | undefined, onChange: (p: "this" | "previous" | undefined) => void) => (
    <Select value={part ?? "this"} options={[{ value: "this", label: "this cycle" }, { value: "previous", label: "previous cycle" }]} onChange={(v) => onChange(v === "this" ? undefined : v)} />
  );
  const delayField = (delay: RangeInput | undefined, onChange: (d: RangeInput | undefined) => void) => (
    <span className="delay">
      + <RangeField value={delay ?? 0} onCommit={(d) => onChange(d === 0 ? undefined : d)} unit="ms" />
    </span>
  );

  const leaf = (c: Condition, set: (c: Condition) => void): React.ReactNode => {
    if ("signal" in c) {
      return (
        <>
          <span className="kw">signal</span>
          <Select value={c.signal} options={Object.keys(project.signals)} onChange={(v) => set({ signal: v })} />
          <span className="kw">is true</span>
        </>
      );
    }
    if ("block" in c && "is" in c) {
      const d = def(project.blocks.find((b) => b.id === c.block)?.type ?? "");
      return (
        <>
          <Select value={c.block} options={blockIds} onChange={(v) => set({ block: v, is: def(project.blocks.find((b) => b.id === v)?.type ?? "")?.initialState ?? c.is })} />
          <span className="kw">is</span>
          <Select value={c.is} options={d?.states ?? [c.is]} onChange={(v) => set({ block: c.block, is: v })} />
        </>
      );
    }
    if ("distance" in c) {
      const dd = c.distance;
      const axes = project.blocks.filter((b) => def(b.type)?.axis).map((b) => b.id);
      const side = dd.below !== undefined ? "within" : "apart";
      const mm = dd.below ?? dd.above ?? 0;
      const make = (p: Partial<{ block: string; to: string; side: string; mm: number; offset: number; commanded: boolean }>): Condition => {
        const sd = p.side ?? side;
        const n = p.mm ?? mm;
        const off = p.offset ?? dd.offset ?? 0;
        const cmd = p.commanded ?? dd.commanded ?? false;
        return {
          block: p.block ?? c.block,
          distance: { to: p.to ?? dd.to, ...(sd === "within" ? { below: n } : { above: n }), ...(off ? { offset: off } : {}), ...(cmd ? { commanded: true } : {}) },
        };
      };
      return (
        <span className="distance-leaf" data-testid="distance-leaf">
          <Select value={c.block} options={axes.length ? axes : blockIds} onChange={(v) => set(make({ block: v }))} />
          <Select
            value={side}
            options={[
              { value: "apart", label: "is more than" },
              { value: "within", label: "is within" },
            ]}
            onChange={(v) => set(make({ side: v }))}
          />
          <NumberField value={mm} width={60} onCommit={(n) => set(make({ mm: Math.max(0, n ?? 0) }))} />
          <span className="unit">mm {side === "within" ? "of" : "from"}</span>
          <Select value={dd.to} options={axes.length ? axes : blockIds} onChange={(v) => set(make({ to: v }))} />
          <span className="kw" title="Added to the second axis's position, for axes whose zero points differ">offset</span>
          <NumberField value={dd.offset ?? 0} width={56} onCommit={(n) => set(make({ offset: n ?? 0 }))} />
          <span className="unit">mm</span>
          <Select
            value={dd.commanded ? "commanded" : "actual"}
            options={[
              { value: "actual", label: "actual positions" },
              { value: "commanded", label: "commanded positions" },
            ]}
            onChange={(v) => set(make({ commanded: v === "commanded" }))}
          />
        </span>
      );
    }
    if ("block" in c && ("position" in c || "commanded" in c)) {
      const commanded = "commanded" in c;
      const r = "commanded" in c ? c.commanded : c.position;
      const side = r.above !== undefined ? "above" : "below";
      const mm = r.above ?? r.below ?? 0;
      const axes = project.blocks.filter((b) => def(b.type)?.axis).map((b) => b.id);
      const make = (block: string, which: string, s: string, n: number): Condition =>
        which === "commanded" ? { block, commanded: { [s]: n } } : { block, position: { [s]: n } };
      const which = commanded ? "commanded" : "position";
      return (
        <>
          <Select value={c.block} options={axes.length ? axes : blockIds} onChange={(v) => set(make(v, which, side, mm))} />
          <Select
            value={which}
            options={[
              { value: "position", label: "position" },
              { value: "commanded", label: "commanded position" },
            ]}
            onChange={(v) => set(make(c.block, v, side, mm))}
          />
          <Select value={side} options={["above", "below"]} onChange={(v) => set(make(c.block, which, v, mm))} />
          <NumberField value={mm} onCommit={(n) => set(make(c.block, which, side, n ?? 0))} />
          <span className="unit">mm</span>
        </>
      );
    }
    if (isCycleDone(c)) {
      const n = project.steps.find((s) => s.id === cycleStep);
      return (
        <span className="kw" title={`Step "${n?.name ?? cycleStep}" is done for the previous cycle (the cycle-complete step, see Start / Repeat)`} data-testid="cycle-done-leaf">
          the previous cycle is complete <span className="muted small">("{n?.name ?? cycleStep}" done)</span>
        </span>
      );
    }
    if ("step" in c) {
      return (
        <>
          <span className="kw">step</span>
          <Select value={c.step} options={stepIds} onChange={(v) => set({ ...c, step: v })} />
          <span className="kw">is</span>
          <Select value={c.is} options={["started", "running", "done", "not_started"]} onChange={(v) => set({ ...c, is: v })} />
          {partSel(c.part, (p) => set({ step: c.step, is: c.is, ...(p ? { part: p } : {}) }))}
        </>
      );
    }
    if ("afterStep" in c) {
      const base = { afterStep: c.afterStep, event: c.event, ...(c.part ? { part: c.part } : {}), ...(c.delay !== undefined ? { delay: c.delay } : {}) };
      return (
        <>
          <span className="kw">after step</span>
          <Select value={c.afterStep} options={stepIds} onChange={(v) => set({ ...base, afterStep: v })} />
          <Select value={c.event} options={["started", "done"]} onChange={(v) => set({ ...base, event: v })} />
          {partSel(c.part, (p) => {
            const { part: _drop, ...rest } = base;
            set(p ? { ...rest, part: p } : rest);
          })}
          {delayField(c.delay, (d) => {
            const { delay: _drop, ...rest } = base;
            set(d === undefined ? rest : { ...rest, delay: d });
          })}
        </>
      );
    }
    if (!("after" in c)) return null;
    // after: Block.action.moment
    const [blockId = "", actionId = "", moment = "done"] = c.after.split(".");
    const d = def(project.blocks.find((b) => b.id === blockId)?.type ?? "");
    const action = d?.actions.find((a) => a.id === actionId);
    const moments = ["started", "done", ...(action?.events.map((e) => e.id) ?? [])];
    const base = { after: c.after, ...(c.part ? { part: c.part } : {}), ...(c.delay !== undefined ? { delay: c.delay } : {}) };
    const setAfter = (b: string, a: string, m: string) => set({ ...base, after: `${b}.${a}.${m}` });
    return (
      <>
        <span className="kw">after</span>
        <Select value={blockId} options={blockIds} onChange={(v) => setAfter(v, def(project.blocks.find((b) => b.id === v)?.type ?? "")?.actions[0]?.id ?? actionId, "done")} />
        <Select value={actionId} options={d?.actions.map((a) => a.id) ?? [actionId]} onChange={(v) => setAfter(blockId, v, "done")} />
        <Select value={moment} options={moments} onChange={(v) => setAfter(blockId, actionId, v)} />
        {partSel(c.part, (p) => {
          const { part: _drop, ...rest } = base;
          set(p ? { ...rest, part: p } : rest);
        })}
        {delayField(c.delay, (dl) => {
          const { delay: _drop, ...rest } = base;
          set(dl === undefined ? rest : { ...rest, delay: dl });
        })}
      </>
    );
  };

  return (
    <div className="cond" data-testid={props.testId}>
      {props.value ? node(props.value, props.onChange, 0) : <div className="muted">{props.emptyText ?? "(none)"}</div>}
      {props.value && !("all" in props.value) && !("any" in props.value)
        ? adder((y) => props.onChange({ all: [props.value!, y] }), "+ and…")
        : !props.value && adder((y) => props.onChange(y))}
    </div>
  );
}
