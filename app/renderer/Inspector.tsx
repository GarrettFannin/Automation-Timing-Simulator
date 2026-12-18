import type { Condition } from "../../src/schema/condition.js";
import type { ActionCall, ProjectFile } from "../../src/schema/project.js";
import type { RangeInput } from "../../src/schema/time.js";
import { PARAM_UNITS } from "../../src/schema/block.js";
import { resolveParams } from "../../src/params.js";
import { callTarget } from "../../src/validateProject.js";
import { renameEverywhere, uniqueId } from "../../src/edit/model.js";
import { cycleInfo } from "../../src/engine/cycle.js";
import { ConditionEditor } from "./ConditionEditor.js";
import { interlockSentence } from "./interlockText.js";
import { NumberField, RangeField, Select, TextField, rangeText } from "./fields.js";
import { leaves, setAt } from "./conditionOps.js";
import { useStore } from "./store.js";

const BLOCK_ID = /^[A-Za-z][A-Za-z0-9_]*$/;
const STEP_ID = /^[a-z][a-z0-9_]*$/;

export function Inspector() {
  const { selection, project } = useStore();
  // what was selected may be gone (deleted, or undone): show the machine instead
  const exists =
    selection.kind === "step" ? project.steps.some((s) => s.id === selection.id)
    : selection.kind === "stepEdge" ? project.steps.some((s) => s.id === selection.step)
    : selection.kind === "block" ? project.blocks.some((b) => b.id === selection.id)
    : selection.kind === "signal" ? selection.id in project.signals
    : selection.kind === "rule" ? !!project.rules[selection.index]
    : true;
  if (!exists) return <ProjectPanel />;
  switch (selection.kind) {
    case "project":
      return <ProjectPanel />;
    case "start":
      return <StartPanel />;
    case "step":
      return <StepPanel id={selection.id} />;
    case "stepEdge":
      return <StepEdgePanel step={selection.step} path={selection.path} />;
    case "block":
      return <BlockPanel id={selection.id} focusInterlock={selection.interlock} />;
    case "signal":
      return <SignalPanel name={selection.id} />;
    case "rule":
      return <RulePanel index={selection.index} />;
  }
}

function Row(props: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="row">
      <span className="row-label" title={props.hint}>
        {props.label}
      </span>
      <span className="row-value">{props.children}</span>
    </label>
  );
}

// ---------------------------------------------------------------- project

function ProjectPanel() {
  const { project, update } = useStore();
  const plc = (k: "scanTime" | "inputDelay" | "outputDelay", label: string) => (
    <Row label={label}>
      <RangeField value={project.plc[k]} unit="ms" onCommit={(v) => update((p) => void (p.plc[k] = v))} />
    </Row>
  );
  return (
    <div className="panel" data-testid="panel-project">
      <h3>Machine</h3>
      <Row label="Name">
        <TextField value={project.name} onCommit={(v) => update((p) => void (p.name = v))} testId="project-name" />
      </Row>
      <Row label="Description">
        <TextField multiline value={project.description ?? ""} onCommit={(v) => update((p) => void (v ? (p.description = v) : delete p.description))} />
      </Row>
      <RunLength />
      <h4>PLC timing (min / typ / max)</h4>
      {plc("scanTime", "Scan time")}
      {plc("inputDelay", "Input delay")}
      {plc("outputDelay", "Output delay")}
      <p className="muted small">Click a step, device, signal, rule or line to edit it. Draw a line from one box's bottom or right dot to another box to add a dependency.</p>
    </div>
  );
}

/** Run length: cycles or parts, one entered and the other worked out from parts per cycle. */
function RunLength() {
  const { project, update } = useStore();
  const info = cycleInfo(project);
  const ppc = Math.max(1, info.partsPerCycle);
  const byCycles = project.simulation.cycles !== undefined;
  const cycles = byCycles ? project.simulation.cycles! : Math.ceil((project.simulation.parts ?? 12) / ppc);
  const parts = byCycles ? project.simulation.cycles! * ppc : (project.simulation.parts ?? 12);
  const set = (key: "cycles" | "parts", n: number | undefined) => {
    if (n === undefined || n < 1) return;
    const v = Math.min(key === "cycles" ? 500 : 5000, Math.round(n));
    update((p) => {
      delete p.simulation.cycles;
      delete p.simulation.parts;
      p.simulation[key] = v;
    });
  };
  return (
    <>
      <h4>Run length (enter one)</h4>
      <Row label="Cycles" hint="One cycle = one pass through the steps">
        <span className={byCycles ? "entered" : "derived"}>
          <NumberField value={cycles} onCommit={(n) => set("cycles", n)} testId="run-cycles" />
        </span>
        {!byCycles && <span className="muted small">from parts</span>}
      </Row>
      <Row label="Parts">
        <span className={byCycles ? "derived" : "entered"}>
          <NumberField value={parts} onCommit={(n) => set("parts", n)} testId="run-parts" />
        </span>
        {byCycles && <span className="muted small">from cycles</span>}
      </Row>
      <p className="muted small">
        {info.partsPerCycle} part{info.partsPerCycle === 1 ? "" : "s"} per cycle, from the steps marked ✔ Part complete
        {!project.steps.some((s) => s.partComplete !== undefined) ? " (none marked: the last step counts as one)" : ""}.
        {!byCycles && parts % ppc !== 0 ? ` ${cycles} cycles make ${cycles * ppc} parts; times are measured to part ${parts}.` : ""}
      </p>
    </>
  );
}

function StartPanel() {
  const { project, update } = useStore();
  const info = cycleInfo(project);
  return (
    <div className="panel" data-testid="panel-start">
      <h3>Start and Repeat</h3>
      <p className="muted small">
        Every cycle runs the step list from Start. When the cycle is complete, Repeat starts the next one. A cycle finishes the
        parts of every step marked ✔ Part complete.
      </p>
      <Row label="Next cycle starts">
        <Select
          testId="next-cycle"
          value={project.simulation.nextCycleStarts}
          options={[
            { value: "afterCycle", label: "when this cycle is complete" },
            { value: "free", label: "as soon as step 1 may (overlap)" },
          ]}
          onChange={(v) => update((p) => void (p.simulation.nextCycleStarts = v))}
        />
      </Row>
      <Row label="Cycle complete after">
        <Select
          value={project.simulation.cycleCompleteStep ?? ""}
          options={[
            { value: "", label: `the last step ("${project.steps[project.steps.length - 1]!.name ?? project.steps[project.steps.length - 1]!.id}")` },
            ...project.steps.map((s) => ({ value: s.id, label: s.name ?? s.id })),
          ]}
          onChange={(v) => update((p) => void (v ? (p.simulation.cycleCompleteStep = v) : delete p.simulation.cycleCompleteStep))}
        />
      </Row>
      <p className="muted small">
        {info.nextCycleStarts === "afterCycle"
          ? "One cycle at a time: step 1 of the next cycle waits until the cycle-complete step is done. Pick an earlier step if the next part can be loaded while this one is still finishing."
          : "Cycles overlap: step 1 of the next cycle starts as soon as its own start condition allows. Give step 1 a condition on the previous cycle so two cycles never use the same device at once; the checks warn when they might."}
      </p>
      <RunLength />
    </div>
  );
}

// ---------------------------------------------------------------- steps

function StepPanel({ id }: { id: string }) {
  const { project, update, select, notify, def } = useStore();
  const index = project.steps.findIndex((s) => s.id === id);
  const step = project.steps[index];
  if (!step) return <div className="panel muted">Step not found.</div>;
  const setStep = (fn: (s: ProjectFile["steps"][number]) => void) => update((p) => fn(p.steps[index]!));

  const rename = (to: string) => {
    if (!STEP_ID.test(to)) return notify("Step ids use lower_snake_case, starting with a letter.", "warn");
    if (project.steps.some((s) => s.id === to)) return notify(`There is already a step ${to}.`, "warn");
    update((p) => renameEverywhere(p, { steps: new Map([[id, to]]) }));
    select({ kind: "step", id: to });
  };

  const move = (d: -1 | 1) =>
    update((p) => {
      const j = index + d;
      if (j < 0 || j >= p.steps.length) return;
      const [s] = p.steps.splice(index, 1);
      p.steps.splice(j, 0, s!);
    });

  const remove = () => {
    if (project.steps.length === 1) return notify("A machine needs at least one step.", "warn");
    update((p) => void p.steps.splice(index, 1));
    select({ kind: "project" });
    notify(`Deleted step "${step.name ?? id}". Anything that waited on it is listed under Problems. Undo with Ctrl+Z.`);
  };

  const setAction = (i: number, a: ActionCall | undefined) =>
    setStep((s) => {
      if (a) s.actions[i] = a;
      else s.actions.splice(i, 1);
    });

  return (
    <div className="panel" data-testid="panel-step">
      <h3>Step {index + 1}</h3>
      <Row label="Id">
        <TextField value={step.id} onCommit={rename} testId="step-id" />
      </Row>
      <Row label="Name">
        <TextField value={step.name ?? ""} onCommit={(v) => setStep((s) => void (v ? (s.name = v) : delete s.name))} testId="step-name" />
      </Row>
      <div className="btnrow">
        <button onClick={() => move(-1)} disabled={index === 0}>
          ↑ Earlier in list
        </button>
        <button onClick={() => move(1)} disabled={index === project.steps.length - 1}>
          ↓ Later in list
        </button>
        <button className="danger" onClick={remove}>
          Delete step
        </button>
      </div>

      <div className={`part-ed load ${step.partLoaded !== undefined ? "on" : ""}`}>
        <label className="check">
          <input
            type="checkbox"
            data-testid="part-loaded"
            checked={step.partLoaded !== undefined}
            onChange={(e) => setStep((s) => void (e.target.checked ? (s.partLoaded = true) : delete s.partLoaded))}
          />
          <span>
            <b>⬇ Part loaded</b>: a workpiece first enters the machine when this step starts
          </span>
        </label>
        {step.partLoaded !== undefined && (
          <Row label="Parts it loads" hint="More than 1 when several workpieces enter at once">
            <NumberField
              testId="load-count"
              value={step.partLoaded === true ? 1 : step.partLoaded}
              onCommit={(n) => n !== undefined && n >= 1 && setStep((s) => void (s.partLoaded = Math.round(n) === 1 ? true : Math.min(100, Math.round(n))))}
            />
          </Row>
        )}
      </div>
      <div className={`part-ed ${step.partComplete !== undefined ? "on" : ""}`}>
        <label className="check">
          <input
            type="checkbox"
            data-testid="part-complete"
            checked={step.partComplete !== undefined}
            onChange={(e) => setStep((s) => void (e.target.checked ? (s.partComplete = true) : delete s.partComplete))}
          />
          <span>
            <b>✔ Part complete</b>: a finished part leaves the machine when this step is done
          </span>
        </label>
        {step.partComplete !== undefined && (
          <Row label="Parts it finishes" hint="More than 1 when this step finishes several parts at once (two nests, a tray)">
            <NumberField
              testId="part-count"
              value={step.partComplete === true ? 1 : step.partComplete}
              onCommit={(n) => n !== undefined && n >= 1 && setStep((s) => void (s.partComplete = Math.round(n) === 1 ? true : Math.min(100, Math.round(n))))}
            />
          </Row>
        )}
      </div>

      <h4>Starts when</h4>
      <ConditionEditor
        value={step.startWhen}
        onChange={(c) => setStep((s) => void (c ? (s.startWhen = c) : delete s.startWhen))}
        emptyText={
          index === 0
            ? project.simulation.nextCycleStarts === "afterCycle"
              ? "Default: when the previous cycle is complete (see Start)"
              : "Default: right away, once this step is done for the previous cycle (cycles overlap, see Start)"
            : `Default: when "${project.steps[index - 1]!.name ?? project.steps[index - 1]!.id}" is done`
        }
        testId="step-start"
      />

      <h4>Actions</h4>
      {step.actions.map((a, i) => (
        <ActionEditor key={i} call={a} onChange={(x) => setAction(i, x)} />
      ))}
      <select
        className="adder"
        value=""
        data-testid="add-action"
        onChange={(e) => {
          const v = e.target.value;
          if (!v) return;
          const [blockId, actionId] = v.split(".");
          const b = project.blocks.find((x) => x.id === blockId);
          const a = b && def(b.type)?.actions.find((x) => x.id === actionId);
          setStep((s) => void s.actions.push(a?.needsTarget ? { do: v, to: Object.keys(b!.positions)[0] ?? 0 } : v));
        }}
      >
        <option value="">+ add action…</option>
        {project.blocks.map((b) => (
          <optgroup key={b.id} label={b.id}>
            {(def(b.type)?.actions ?? []).map((a) => (
              <option key={a.id} value={`${b.id}.${a.id}`}>
                {b.id}.{a.id}
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      <h4>Complete when</h4>
      <ConditionEditor value={step.completesWhen} onChange={(c) => setStep((s) => void (c ? (s.completesWhen = c) : delete s.completesWhen))} emptyText="Default: when all its actions are done" />

      <h4>Notes</h4>
      <TextField multiline value={step.notes ?? ""} onCommit={(v) => setStep((s) => void (v ? (s.notes = v) : delete s.notes))} />
    </div>
  );
}

function ActionEditor(props: { call: ActionCall; onChange: (a: ActionCall | undefined) => void }) {
  const { project, def } = useStore();
  const t = callTarget(props.call);
  const b = project.blocks.find((x) => x.id === t.block);
  const d = b && def(b.type);
  const act = d?.actions.find((a) => a.id === t.action);
  const startWhen = typeof props.call === "object" ? props.call.startWhen : undefined;
  const build = (doText: string, to: string | number | undefined, sw: Condition | undefined): ActionCall =>
    to === undefined && !sw ? doText : { do: doText, ...(to !== undefined ? { to } : {}), ...(sw ? { startWhen: sw } : {}) };
  const doText = `${t.block}.${t.action}`;
  const positions = b ? Object.keys(b.positions) : [];
  return (
    <div className="action-ed">
      <div className="action-line">
        <Select value={t.block} options={project.blocks.map((x) => x.id)} onChange={(v) => props.onChange(build(`${v}.${def(project.blocks.find((x) => x.id === v)!.type)?.actions[0]?.id ?? t.action}`, undefined, startWhen))} />
        <span>.</span>
        <Select value={t.action} options={d?.actions.map((a) => a.id) ?? [t.action]} onChange={(v) => props.onChange(build(`${t.block}.${v}`, t.to, startWhen))} />
        {act?.needsTarget && (
          <>
            <span className="kw">to</span>
            <Select
              value={String(t.to ?? "")}
              options={[...positions, ...(typeof t.to === "number" ? [String(t.to)] : [])]}
              onChange={(v) => props.onChange(build(doText, positions.includes(v) ? v : Number(v), startWhen))}
            />
            <NumberField value={typeof t.to === "number" ? t.to : undefined} allowEmpty onCommit={(n) => props.onChange(build(doText, n ?? positions[0], startWhen))} width={60} />
            <span className="unit">mm</span>
          </>
        )}
        <button className="icon" title="Remove action" onClick={() => props.onChange(undefined)}>
          ×
        </button>
      </div>
      {act?.description && <div className="muted small">{act.description}</div>}
      <details open={!!startWhen}>
        <summary className="small">Start this action only when… {startWhen ? "" : "(default: when the step starts)"}</summary>
        <ConditionEditor value={startWhen} onChange={(c) => props.onChange(build(doText, t.to, c))} emptyText="when the step starts" />
      </details>
    </div>
  );
}

function StepEdgePanel(props: { step: string; path: (number | "n")[] | "default" }) {
  const { project, update, select } = useStore();
  const index = project.steps.findIndex((s) => s.id === props.step);
  const step = project.steps[index];
  if (!step) return <div className="panel muted">Line not found.</div>;
  if (props.path === "default") {
    return (
      <div className="panel" data-testid="panel-edge">
        <h3>Next in list</h3>
        <p>
          <b>{step.name ?? step.id}</b> has no start condition of its own, so it starts when <b>{project.steps[index - 1]?.name ?? project.steps[index - 1]?.id}</b> (the step above it in the list) is done.
        </p>
        <p className="muted small">Draw a line into it or edit its start condition to change this.</p>
        <button onClick={() => select({ kind: "step", id: step.id })}>Edit "{step.name ?? step.id}"</button>
      </div>
    );
  }
  const path = props.path;
  const found = leaves(step.startWhen).find((l) => JSON.stringify(l.path) === JSON.stringify(path));
  if (!found) return <div className="panel muted">Line not found.</div>;
  const set = (c: Condition | undefined) =>
    update((p) => {
      const s = p.steps[index]!;
      const next = setAt(s.startWhen, path, c);
      if (next) s.startWhen = next;
      else delete s.startWhen;
    });
  const leaf = found.leaf;
  return (
    <div className="panel" data-testid="panel-edge">
      <h3>Start condition of "{step.name ?? step.id}"</h3>
      {!found.direct && <p className="warn small">This test is inside an OR or NOT group. Edit the whole condition from the step.</p>}
      <ConditionEditor value={leaf} onChange={(c) => set(c)} />
      <div className="btnrow">
        <button
          className="danger"
          data-testid="delete-edge"
          onClick={() => {
            set(undefined);
            select({ kind: "step", id: step.id });
          }}
        >
          Delete this line
        </button>
        <button onClick={() => select({ kind: "step", id: step.id })}>Edit "{step.name ?? step.id}"</button>
      </div>
      <p className="muted small">If every line into a step is deleted, it goes back to starting when the step above it is done.</p>
    </div>
  );
}

// ---------------------------------------------------------------- blocks

function BlockPanel({ id, focusInterlock }: { id: string; focusInterlock?: number }) {
  const { project, update, select, notify, def, env } = useStore();
  const index = project.blocks.findIndex((b) => b.id === id);
  const block = project.blocks[index];
  if (!block) return <div className="panel muted">Device not found.</div>;
  const d = def(block.type);
  const setBlock = (fn: (b: ProjectFile["blocks"][number]) => void) => update((p) => fn(p.blocks[index]!));

  const rename = (to: string) => {
    if (!BLOCK_ID.test(to)) return notify("Device ids use letters, digits and _, starting with a letter.", "warn");
    if (project.blocks.some((b) => b.id === to)) return notify(`There is already a device ${to}.`, "warn");
    update((p) => renameEverywhere(p, { blocks: new Map([[id, to]]) }));
    select({ kind: "block", id: to });
  };

  const resolved = d ? resolveParams(d, block, env.config) : [];
  const usedIn = project.steps.filter((s) => s.actions.some((a) => callTarget(a).block === id)).map((s) => s.id);

  return (
    <div className="panel" data-testid="panel-block">
      <h3>{d?.name ?? block.type}</h3>
      {d && <p className="muted small">{d.description}</p>}
      <Row label="Id">
        <TextField value={block.id} onCommit={rename} testId="block-id" />
      </Row>
      <Row label="Label">
        <TextField value={block.label ?? ""} onCommit={(v) => setBlock((b) => void (v ? (b.label = v) : delete b.label))} />
      </Row>
      <Row label="Type">
        <span>{block.type}</span>
      </Row>
      {d && (
        <Row label="Starts in state">
          <Select value={block.initialState ?? d.initialState} options={d.states} onChange={(v) => setBlock((b) => void (v === d.initialState ? delete b.initialState : (b.initialState = v)))} />
        </Row>
      )}

      <h4>Values (min / typ / max)</h4>
      <table className="params">
        <tbody>
          {resolved.map((r) => {
            const p = d!.params.find((x) => x.id === r.id)!;
            const unit = PARAM_UNITS[p.kind];
            return (
              <tr key={r.id} className={r.differsFromDefault ? "differs" : ""}>
                <td title={p.description}>{r.id}</td>
                <td>
                  {p.kind === "bool" ? (
                    <input type="checkbox" checked={block.params[r.id] === true} onChange={(e) => setBlock((b) => void (b.params[r.id] = e.target.checked))} />
                  ) : (
                    <RangeField value={block.params[r.id] as RangeInput | undefined} unit={unit} onCommit={(v) => setBlock((b) => void (b.params[r.id] = v))} testId={`param-${r.id}`} />
                  )}
                  {r.differsFromDefault && (
                    <div className="small muted">
                      today's default: {typeof r.currentDefault === "object" ? rangeText(r.currentDefault, unit) : String(r.currentDefault)}{" "}
                      <button
                        className="link"
                        onClick={() =>
                          setBlock((b) => {
                            const c = r.currentDefault!;
                            b.params[r.id] = typeof c === "boolean" ? c : c.min === c.max ? c.typ : { ...c };
                          })
                        }
                      >
                        use it
                      </button>
                    </div>
                  )}
                  {r.value === undefined && <div className="small warn">missing</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {d?.axis && (
        <>
          <h4>Named positions (mm)</h4>
          {Object.entries(block.positions).map(([name, mm]) => (
            <div key={name} className="pos-line">
              <TextField
                value={name}
                width={110}
                onCommit={(to) =>
                  to &&
                  !block.positions[to] &&
                  setBlock((b) => {
                    b.positions = Object.fromEntries(Object.entries(b.positions).map(([k, v]) => [k === name ? to : k, v]));
                    if (b.startPosition === name) b.startPosition = to;
                  })
                }
              />
              <NumberField value={mm} onCommit={(n) => n !== undefined && setBlock((b) => void (b.positions[name] = n))} />
              <button className="icon" onClick={() => setBlock((b) => void delete b.positions[name])}>
                ×
              </button>
            </div>
          ))}
          <button onClick={() => setBlock((b) => void (b.positions[uniqueId("position", Object.keys(b.positions))] = 0))}>+ position</button>
          <Row label="Start position">
            <Select value={String(block.startPosition ?? "")} options={Object.keys(block.positions)} onChange={(v) => setBlock((b) => void (b.startPosition = v))} />
          </Row>
        </>
      )}

      <h4>Interlocks</h4>
      <p className="muted small">Device-level protection: the action is held (or faults) while the condition is false, whatever step commands it.</p>
      {block.interlocks.map((il, k) => {
        const action = d?.actions.find((a) => a.id === il.action);
        const scope = il.whenTarget ? (il.whenTarget.above !== undefined ? "above" : "below") : "every";
        const limit = il.whenTarget?.above ?? il.whenTarget?.below ?? 0;
        const setIl = (fn: (x: (typeof block.interlocks)[number]) => void) => setBlock((b) => fn(b.interlocks[k]!));
        return (
          <div key={k} className={`ilk-ed ${focusInterlock === k ? "focus" : ""}`} data-testid={`interlock-${k}`}>
            <div className="sentence">
              <span className="kw-strong">Hold</span>
              <span>{block.id}</span>
              <Select value={il.action} options={d?.actions.map((a) => a.id) ?? [il.action]} onChange={(v) => setIl((x) => void (x.action = v))} />
              <button className="icon right" title="Delete interlock" onClick={() => setBlock((b) => void b.interlocks.splice(k, 1))}>
                ×
              </button>
            </div>
            {action?.needsTarget && (
              <div className="sentence" data-testid={`interlock-${k}-scope`}>
                <Select
                  value={scope}
                  options={[
                    { value: "every", label: "for every target" },
                    { value: "above", label: "when its target is above" },
                    { value: "below", label: "when its target is below" },
                  ]}
                  onChange={(v) => setIl((x) => void (v === "every" ? delete x.whenTarget : (x.whenTarget = { [v]: limit })))}
                />
                {il.whenTarget && (
                  <>
                    <NumberField value={limit} onCommit={(n) => n !== undefined && setIl((x) => void (x.whenTarget = scope === "above" ? { above: n } : { below: n }))} />
                    <span className="unit">mm</span>
                  </>
                )}
              </div>
            )}
            <div className="sentence">
              <span className="kw-strong">until</span>
            </div>
            <ConditionEditor physicalOnly value={il.requires} onChange={(c) => c && setIl((x) => void (x.requires = c))} />
            <div className="sentence">
              <span className="kw-strong">If not met:</span>
              <Select
                value={il.onBlocked}
                options={[
                  { value: "wait", label: "wait until it is" },
                  { value: "fault", label: "fault (stop the machine)" },
                ]}
                onChange={(v) => setIl((x) => void (x.onBlocked = v))}
              />
            </div>
            <p className="muted small ilk-summary">{interlockSentence(block.id, il)}</p>
            <Row label="Name">
              <TextField value={il.name ?? ""} onCommit={(v) => setIl((x) => void (v ? (x.name = v) : delete x.name))} />
            </Row>
          </div>
        );
      })}
      <button
        onClick={() =>
          setBlock(
            (b) =>
              void b.interlocks.push({
                action: d?.actions[0]?.id ?? "run",
                requires: project.blocks.find((x) => x.id !== id) ? { block: project.blocks.find((x) => x.id !== id)!.id, is: def(project.blocks.find((x) => x.id !== id)!.type)?.initialState ?? "state" } : { signal: "Signal" },
                onBlocked: "wait",
              }),
          )
        }
      >
        + interlock
      </button>

      <h4>Notes</h4>
      <TextField multiline value={block.notes ?? ""} onCommit={(v) => setBlock((b) => void (v ? (b.notes = v) : delete b.notes))} />
      <p className="muted small">Used by steps: {usedIn.length ? usedIn.join(", ") : "none"}</p>
      <button
        className="danger"
        onClick={() => {
          update((p) => void p.blocks.splice(index, 1));
          select({ kind: "project" });
          notify(`Deleted ${id}. Anything that used it is listed under Problems. Undo with Ctrl+Z.`);
        }}
      >
        Delete device
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- signals and rules

function SignalPanel({ name }: { name: string }) {
  const { project, update, select, notify } = useStore();
  const cond = project.signals[name];
  if (!cond) return <div className="panel muted">Signal not found.</div>;
  const rename = (to: string) => {
    if (!BLOCK_ID.test(to)) return notify("Signal names use letters, digits and _, starting with a letter.", "warn");
    if (project.signals[to]) return notify(`There is already a signal ${to}.`, "warn");
    update((p) => renameEverywhere(p, { signals: new Map([[name, to]]) }));
    select({ kind: "signal", id: to });
  };
  return (
    <div className="panel" data-testid="panel-signal">
      <h3>Signal</h3>
      <p className="muted small">Named logic (AND / OR / NOT of device states and positions). Use it in steps, interlocks and rules.</p>
      <Row label="Name">
        <TextField value={name} onCommit={rename} />
      </Row>
      <h4>True when</h4>
      <ConditionEditor physicalOnly value={cond} onChange={(c) => c && update((p) => void (p.signals[name] = c))} />
      <button
        className="danger"
        onClick={() => {
          update((p) => {
            delete p.signals[name];
            if (p.diagram) delete p.diagram.signals[name];
          });
          select({ kind: "project" });
        }}
      >
        Delete signal
      </button>
    </div>
  );
}

function RulePanel({ index }: { index: number }) {
  const { project, update, select } = useStore();
  const rule = project.rules[index];
  if (!rule) return <div className="panel muted">Rule not found.</div>;
  return (
    <div className="panel" data-testid="panel-rule">
      <h3>Rule: must never happen</h3>
      <p className="muted small">Checked all through the simulation; breaking it is reported as a collision.</p>
      <Row label="Name">
        <TextField
          value={rule.name}
          onCommit={(v) =>
            v &&
            update((p) => {
              const pos = p.diagram?.rules[rule.name];
              if (pos && p.diagram) {
                delete p.diagram.rules[rule.name];
                p.diagram.rules[v] = pos;
              }
              p.rules[index]!.name = v;
            })
          }
        />
      </Row>
      <h4>Never</h4>
      <ConditionEditor physicalOnly value={rule.never} onChange={(c) => c && update((p) => void (p.rules[index]!.never = c))} />
      <h4>Notes</h4>
      <TextField multiline value={rule.notes ?? ""} onCommit={(v) => update((p) => void (v ? (p.rules[index]!.notes = v) : delete p.rules[index]!.notes))} />
      <button
        className="danger"
        onClick={() => {
          update((p) => {
            p.rules.splice(index, 1);
            if (p.diagram) delete p.diagram.rules[rule.name];
          });
          select({ kind: "project" });
        }}
      >
        Delete rule
      </button>
    </div>
  );
}
