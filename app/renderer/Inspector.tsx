import type { Condition } from "../../src/schema/condition.js";
import { type ActionCall, type Handoff, type ProjectFile, handoff } from "../../src/schema/project.js";
import type { RangeInput } from "../../src/schema/time.js";
import { PARAM_UNITS } from "../../src/schema/block.js";
import { resolveParams } from "../../src/params.js";
import { compareVersions, parseVersion } from "../../src/version.js";
import { callTarget } from "../../src/validateProject.js";
import { namesToTitles, renameEverywhere, uniqueId } from "../../src/edit/model.js";
import { cycleInfo, deviceOwners, deviceUsers } from "../../src/engine/cycle.js";
import { ConditionEditor } from "./ConditionEditor.js";
import { interlockSentence } from "./interlockText.js";
import { IdField, NumberField, RangeField, Select, TextField, rangeText } from "./fields.js";
import { leaves, setAt } from "./conditionOps.js";
import { type InterlockDraft, MACHINE, useStore } from "./store.js";
import { useClipOps } from "./clipOps.js";
import { flowNumbers } from "../../src/edit/flowNumbers.js";
import { deleteSubsystem, mirrorSubsystem } from "../../src/edit/clipboard.js";
import { useEffect, useRef, useState } from "react";

const BLOCK_ID = /^[A-Za-z][A-Za-z0-9_]*$/;
const STEP_ID = /^[A-Za-z][A-Za-z0-9_]*$/;

export function Inspector() {
  const { selection, project } = useStore();
  // what was selected may be gone (deleted, or undone): show the machine instead
  const exists =
    selection.kind === "step"
      ? project.steps.some((s) => s.id === selection.id)
      : selection.kind === "stepEdge"
        ? project.steps.some((s) => s.id === selection.step)
        : selection.kind === "block"
          ? project.blocks.some((b) => b.id === selection.id)
          : selection.kind === "signal"
            ? selection.id in project.signals
            : selection.kind === "rule"
              ? !!project.rules[selection.index]
              : selection.kind === "subsystem"
                ? project.subsystems.some((x) => x.id === selection.id)
                : selection.kind === "buffer"
                  ? project.buffers.some((x) => x.id === selection.id)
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
    case "subsystem":
      return <SubsystemPanel key={selection.id} id={selection.id} />;
    case "buffer":
      return <BufferPanel id={selection.id} />;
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
      <NamesToTitles />
      <Row label="Description">
        <TextField
          multiline
          value={project.description ?? ""}
          onCommit={(v) => update((p) => void (v ? (p.description = v) : delete p.description))}
        />
      </Row>
      {project.subsystems.length > 0 && (
        <>
          <Row label="Steps of other subsystems mean" hint="What a condition on a step of another subsystem refers to.">
            <Select
              testId="cross-subsystem"
              value={project.simulation.crossSubsystem ?? "newest"}
              options={[
                { value: "newest", label: "its newest cycle" },
                { value: "samePart", label: "the same part" },
              ]}
              onChange={(v) =>
                update((p) => void (v === "samePart" ? (p.simulation.crossSubsystem = "samePart") : delete p.simulation.crossSubsystem))
              }
            />
          </Row>
          <p className="muted small">
            {project.simulation.crossSubsystem === "samePart"
              ? 'The same part: "LH_release is done" in the rail handler means done for the kit the rail handler is working on, followed through the buffers. Subsystems may work ahead or behind each other. Use this when a machine is split into stations.'
              : "Its newest cycle: the other subsystem's most recent cycle, whatever part it is on. Fine for a supply that runs on its own."}
          </p>
        </>
      )}
      <RunLength />
      <h4>PLC timing (min / typ / max)</h4>
      {plc("scanTime", "Scan time")}
      {plc("inputDelay", "Input delay")}
      {plc("outputDelay", "Output delay")}
      <p className="muted small">
        Click a step, device, signal, rule or line to edit it. Draw a line from one box's bottom or right dot to another box to add a
        dependency.
      </p>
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
  const { project, update, scope } = useStore();
  if (scope && scope !== MACHINE) return <SubsystemPanel id={scope} />;
  const info = cycleInfo(project);
  return (
    <div className="panel" data-testid="panel-start">
      <h3>Start and Repeat</h3>
      <p className="muted small">
        Every cycle runs the step list from Start. When the cycle is complete, Repeat starts the next one. A cycle finishes the parts of
        every step marked ✔ Part complete.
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
            {
              value: "",
              label: `the last step ("${project.steps[project.steps.length - 1]!.name ?? project.steps[project.steps.length - 1]!.id}")`,
            },
            ...project.steps.map((s) => ({ value: s.id, label: s.id })),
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

/** Older machines: steps and devices whose name / label is what the person reads. One click makes it the title. */
function NamesToTitles() {
  const { project, update, notify } = useStore();
  // Only for files from before 00.18.00, when the name was the title. Newer files use it as the description.
  let older = false;
  try {
    older = compareVersions(parseVersion(project.savedWith), parseVersion("00.18.00")) < 0;
  } catch {
    older = false;
  }
  const named = older
    ? project.steps.filter((s) => s.name && s.name !== s.id).length + project.blocks.filter((b) => b.label && b.label !== b.id).length
    : 0;
  if (!named) return null;
  return (
    <div className="hintbox">
      <p className="small">
        {named} step{named === 1 ? "" : "s"} / device{named === 1 ? "" : "s"} have a name or label as well as their title (id).
      </p>
      <button
        data-testid="names-to-titles"
        onClick={() => {
          const r = namesToTitles(project);
          update(() => r.project);
          notify(
            `${r.changed.length} title${r.changed.length === 1 ? "" : "s"} now come from the names${r.kept.length ? `; kept ${r.kept.join(", ")} (the name would clash)` : ""}. Undo with Ctrl+Z.`,
          );
        }}
      >
        Use the names as titles
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- subsystems and buffers

function HandoffRow(props: {
  label: string;
  hint: string;
  value: Handoff | undefined;
  onChange: (h: Handoff | undefined) => void;
  testId: string;
}) {
  const { project } = useStore();
  const h = props.value ? handoff(props.value) : undefined;
  return (
    <Row label={props.label} hint={props.hint}>
      <Select
        testId={props.testId}
        value={h?.buffer ?? ""}
        options={[{ value: "", label: "no buffer" }, ...project.buffers.map((b) => ({ value: b.id, label: b.name ?? b.id }))]}
        onChange={(v) => props.onChange(v ? (h && h.count > 1 ? { buffer: v, count: h.count } : v) : undefined)}
      />
      {h && (
        <>
          <span className="muted small">×</span>
          <NumberField
            value={h.count}
            width={44}
            onCommit={(n) =>
              n !== undefined && n >= 1 && props.onChange(Math.round(n) === 1 ? h.buffer : { buffer: h.buffer, count: Math.round(n) })
            }
          />
        </>
      )}
    </Row>
  );
}

function SubsystemPanel({ id }: { id: string }) {
  const { project, update, select, notify, setScope, scope } = useStore();
  const [deleting, setDeleting] = useState(false);
  const [moveRaw, setMoveTo] = useState("");
  const [mirroring, setMirroring] = useState(false);
  const [mirrorFind, setMirrorFind] = useState("LH");
  const [mirrorReplace, setMirrorReplace] = useState("RH");
  const k = project.subsystems.findIndex((x) => x.id === id);
  const sub = project.subsystems[k];
  if (!sub) return <div className="panel muted">Subsystem not found.</div>;
  const steps = project.steps.filter((s) => s.subsystem === id);
  const owners = deviceOwners(project);
  const users = deviceUsers(project);
  const devices = [...owners]
    .filter(([b, o]) => o === id || (project.blocks.find((x) => x.id === b)?.shared && users.get(b)?.has(id)))
    .map(([b]) => b);
  const setSub = (fn: (x: (typeof project.subsystems)[number]) => void) => update((p) => fn(p.subsystems[k]!));
  const rename = (to: string) => {
    if (project.subsystems.some((x) => x.id === to)) return;
    update((p) => renameEverywhere(p, { subsystems: new Map([[id, to]]) }));
    select({ kind: "subsystem", id: to });
    if (scope === id) setScope(to);
  };
  const others = project.subsystems.filter((x) => x.id !== id);
  const moveTo = others.some((x) => x.id === moveRaw) ? moveRaw : (others[0]?.id ?? "");
  const remove = (how: Parameters<typeof deleteSubsystem>[2]) => {
    const r = deleteSubsystem(project, id, how);
    if ("refused" in r) return notify(r.refused, "warn");
    update(() => r.project);
    if (scope === id) setScope(MACHINE);
    select({ kind: "project" });
    setDeleting(false);
    notify(
      "oneSequence" in how
        ? "The machine is one sequence again; its steps are kept."
        : "moveTo" in how
          ? `Deleted "${sub.name ?? id}"; its steps moved to ${others.find((x) => x.id === how.moveTo)?.name ?? how.moveTo}. Undo with Ctrl+Z.`
          : `Deleted "${sub.name ?? id}"${steps.length ? ` and its ${steps.length} step(s)` : ""}. Undo with Ctrl+Z.`,
    );
  };
  const last = steps[steps.length - 1];
  return (
    <div className="panel" data-testid="panel-subsystem">
      <h3>Subsystem</h3>
      <p className="muted small">
        Runs its own steps and cycles at the same time as the other subsystems. It owns the devices its steps command; the others may only
        read them. Parts move between subsystems through buffers.
      </p>
      <Row label="Id">
        <IdField value={sub.id} kind="subsystem" taken={project.subsystems.map((x) => x.id)} onRename={rename} testId="subsystem-id" />
      </Row>
      <Row label="Name">
        <TextField
          value={sub.name ?? ""}
          onCommit={(v) => setSub((x) => void (v ? (x.name = v) : delete x.name))}
          testId="subsystem-name"
        />
      </Row>
      <Row label="Next cycle starts">
        <Select
          value={sub.nextCycleStarts ?? project.simulation.nextCycleStarts}
          options={[
            { value: "afterCycle", label: "when this cycle is complete" },
            { value: "free", label: "as soon as its first step may (overlap)" },
          ]}
          onChange={(v) => setSub((x) => void (x.nextCycleStarts = v))}
        />
      </Row>
      <Row label="Cycle complete after">
        <Select
          value={sub.cycleCompleteStep ?? ""}
          options={[
            { value: "", label: last ? `its last step ("${last.id}")` : "its last step" },
            ...steps.map((s) => ({ value: s.id, label: s.id })),
          ]}
          onChange={(v) => setSub((x) => void (v ? (x.cycleCompleteStep = v) : delete x.cycleCompleteStep))}
        />
      </Row>
      <p className="muted small">
        {steps.length} step{steps.length === 1 ? "" : "s"}. Devices: {devices.length ? devices.join(", ") : "none yet"}.
      </p>
      <div className="btnrow">
        {scope !== id && (
          <button onClick={() => setScope(id)} data-testid="subsystem-open">
            Open its steps ▸
          </button>
        )}
        <button onClick={() => setMirroring(!mirroring)} data-testid="subsystem-mirror">
          Mirror…
        </button>
        {!deleting && (
          <button
            className="danger"
            onClick={() => (steps.length || !others.length ? setDeleting(true) : remove({ deleteSteps: true }))}
            data-testid="subsystem-delete"
          >
            Delete subsystem…
          </button>
        )}
      </div>
      {mirroring && (
        <div className="confirm" data-testid="subsystem-mirror-form">
          <p className="small">
            Makes a copy of this subsystem: its steps, its own devices and the buffers it uses, with the text below replaced in every id,
            name and label. Conditions on things outside it follow the replacement when that exists (Fixture_LH becomes Fixture_RH);
            otherwise they stay. Shared devices are not copied.
          </p>
          <Row label="Replace">
            <input value={mirrorFind} onChange={(e) => setMirrorFind(e.target.value)} data-testid="mirror-find" style={{ width: 70 }} />
            <span className="muted small"> with </span>
            <input
              value={mirrorReplace}
              onChange={(e) => setMirrorReplace(e.target.value)}
              data-testid="mirror-replace"
              style={{ width: 70 }}
            />
          </Row>
          <div className="btnrow">
            <button
              data-testid="mirror-go"
              onClick={() => {
                const r = mirrorFind ? mirrorSubsystem(project, id, mirrorFind, mirrorReplace) : undefined;
                if (!r) return notify("Type the text to replace (for example LH).", "warn");
                update(() => r.project);
                setMirroring(false);
                select({ kind: "subsystem", id: r.subsystem });
                const unchanged = steps.filter((st) => !st.id.includes(mirrorFind)).length;
                notify(
                  `Made "${r.project.subsystems.find((x) => x.id === r.subsystem)?.name ?? r.subsystem}".` +
                    (unchanged ? ` ${unchanged} step id(s) did not contain "${mirrorFind}" and were numbered instead.` : "") +
                    " Check the conditions on the other subsystems' steps. Undo with Ctrl+Z.",
                );
              }}
            >
              Make the copy
            </button>
            <button onClick={() => setMirroring(false)}>Cancel</button>
          </div>
        </div>
      )}
      {deleting && (
        <div className="confirm" data-testid="subsystem-delete-confirm">
          {!others.length ? (
            <>
              <p className="small">
                This is the only subsystem. Turn the machine back into one sequence? Its {steps.length} steps are kept.
              </p>
              <button className="danger" onClick={() => remove({ oneSequence: true })} data-testid="delete-one-sequence">
                Back to one sequence
              </button>
            </>
          ) : (
            <>
              <p className="small">
                "{sub.name ?? id}" has {steps.length} step{steps.length === 1 ? "" : "s"}. What should happen to them?
              </p>
              <div className="btnrow">
                <button onClick={() => remove({ moveTo })} data-testid="delete-move">
                  Move them to
                </button>
                <Select
                  value={moveTo}
                  options={others.map((x) => ({ value: x.id, label: x.name ?? x.id }))}
                  onChange={setMoveTo}
                  testId="delete-move-to"
                />
              </div>
              <button className="danger" onClick={() => remove({ deleteSteps: true })} data-testid="delete-with-steps">
                Delete them too
              </button>
            </>
          )}
          <button onClick={() => setDeleting(false)}>Cancel</button>
        </div>
      )}
      <h4>Notes</h4>
      <TextField multiline value={sub.notes ?? ""} onCommit={(v) => setSub((x) => void (v ? (x.notes = v) : delete x.notes))} />
    </div>
  );
}

function BufferPanel({ id }: { id: string }) {
  const { project, update, select } = useStore();
  const k = project.buffers.findIndex((x) => x.id === id);
  const bf = project.buffers[k];
  if (!bf) return <div className="panel muted">Buffer not found.</div>;
  const setBuf = (fn: (x: (typeof project.buffers)[number]) => void) => update((p) => fn(p.buffers[k]!));
  const rename = (to: string) => {
    if (project.buffers.some((x) => x.id === to)) return;
    update((p) => renameEverywhere(p, { buffers: new Map([[id, to]]) }));
    select({ kind: "buffer", id: to });
  };
  const uses = (key: "takesFrom" | "putsInto") =>
    project.steps.filter((s) => s[key] && handoff(s[key]!).buffer === id).map((s) => `"${s.name ?? s.id}"`);
  const remove = () => {
    update((p) => {
      p.buffers.splice(k, 1);
      for (const s of p.steps) {
        if (s.takesFrom && handoff(s.takesFrom).buffer === id) delete s.takesFrom;
        if (s.putsInto && handoff(s.putsInto).buffer === id) delete s.putsInto;
      }
    });
    select({ kind: "project" });
  };
  return (
    <div className="panel" data-testid="panel-buffer">
      <h3>Buffer</h3>
      <p className="muted small">
        A place parts wait between subsystems: a conveyor, a nest, a turntable position. A step that puts a part in waits for room; a step
        that takes one waits for a part.
      </p>
      <Row label="Id">
        <IdField value={bf.id} kind="buffer" taken={project.buffers.map((x) => x.id)} onRename={rename} testId="buffer-id" />
      </Row>
      <Row label="Name">
        <TextField value={bf.name ?? ""} onCommit={(v) => setBuf((x) => void (v ? (x.name = v) : delete x.name))} />
      </Row>
      <Row label="Holds (parts)">
        <NumberField
          value={bf.capacity}
          testId="buffer-capacity"
          onCommit={(n) => n !== undefined && n >= 1 && setBuf((x) => void (x.capacity = Math.min(1000, Math.round(n))))}
        />
      </Row>
      <Row label="Parts at start" hint="For carriers or pallets that go round, or a buffer that starts full">
        <NumberField
          value={bf.initial}
          onCommit={(n) => n !== undefined && n >= 0 && setBuf((x) => void (x.initial = Math.min(1000, Math.round(n))))}
        />
      </Row>
      <p className="muted small">
        Put in by: {uses("putsInto").join(", ") || "no step yet"}. Taken by: {uses("takesFrom").join(", ") || "no step yet"}.
      </p>
      <div className="btnrow">
        <button className="danger" onClick={remove}>
          Delete buffer
        </button>
      </div>
      <h4>Notes</h4>
      <TextField multiline value={bf.notes ?? ""} onCommit={(v) => setBuf((x) => void (v ? (x.notes = v) : delete x.notes))} />
    </div>
  );
}

// ---------------------------------------------------------------- steps

function StepPanel({ id }: { id: string }) {
  const { project, update, select, notify, def } = useStore();
  const clipOps = useClipOps();
  const index = project.steps.findIndex((s) => s.id === id);
  const step = project.steps[index];
  if (!step) return <div className="panel muted">Step not found.</div>;
  const setStep = (fn: (s: ProjectFile["steps"][number]) => void) => update((p) => fn(p.steps[index]!));

  const rename = (to: string) => {
    if (!STEP_ID.test(to) || project.steps.some((s) => s.id === to)) return;
    update((p) => renameEverywhere(p, { steps: new Map([[id, to]]) }));
    select({ kind: "step", id: to });
  };

  // earlier / later among the steps of its own subsystem
  const peers = project.steps.flatMap((x, i) => (x.subsystem === step.subsystem ? [i] : []));
  const at = peers.indexOf(index);
  const move = (d: -1 | 1) =>
    update((p) => {
      const j = peers[at + d];
      if (j === undefined) return;
      const [s] = p.steps.splice(index, 1);
      p.steps.splice(j, 0, s!);
    });
  const prevStep = at > 0 ? project.steps[peers[at - 1]!] : undefined;
  const seq = cycleInfo(project).sequences.find((q) => q.id === (step.subsystem ?? ""));

  const remove = () => {
    if (project.steps.length === 1) return notify("A machine needs at least one step.", "warn");
    update((p) => void p.steps.splice(index, 1));
    select({ kind: "project" });
    notify(`Deleted step "${id}". Anything that waited on it is listed under Problems. Undo with Ctrl+Z.`);
  };

  const setAction = (i: number, a: ActionCall | undefined) =>
    setStep((s) => {
      if (a) s.actions[i] = a;
      else s.actions.splice(i, 1);
    });

  return (
    <div className="panel" data-testid="panel-step">
      <h3>
        Step {flowNumbers(project).get(step.id) ?? at + 1}
        {step.subsystem ? ` of ${project.subsystems.find((x) => x.id === step.subsystem)?.name ?? step.subsystem}` : ""}
      </h3>
      <Row
        label="Step"
        hint="The step's title, used everywhere (conditions, charts, the file). Letters, digits and _: what you type is cleaned up."
      >
        <IdField value={step.id} kind="step" taken={project.steps.map((s) => s.id)} onRename={rename} testId="step-id" />
      </Row>
      <Row label="Description" hint="Optional. Shown under the title.">
        <TextField value={step.name ?? ""} onCommit={(v) => setStep((s) => void (v ? (s.name = v) : delete s.name))} testId="step-name" />
      </Row>
      <div className="btnrow">
        <button onClick={() => move(-1)} disabled={at === 0}>
          ↑ Earlier in list
        </button>
        <button onClick={() => move(1)} disabled={at === peers.length - 1}>
          ↓ Later in list
        </button>
        <button className="danger" onClick={remove}>
          Delete step
        </button>
      </div>
      <div className="btnrow">
        <button onClick={() => clipOps.copy("steps", [id])} title="Ctrl+C (select several with Shift or Ctrl)" data-testid="step-copy">
          Copy
        </button>
        <button
          onClick={() => clipOps.cut("steps", [id])}
          title="Ctrl+X: cut, then paste (Ctrl+V) in another subsystem to move it there"
          data-testid="step-cut"
        >
          Cut
        </button>
        {clipOps.clip && (
          <span className="muted small">
            Clipboard: {clipOps.clip.items.length} {clipOps.clip.kind === "steps" ? "step(s)" : "device(s)"}. Ctrl+V pastes.
          </span>
        )}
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
              onCommit={(n) =>
                n !== undefined && n >= 1 && setStep((s) => void (s.partLoaded = Math.round(n) === 1 ? true : Math.min(100, Math.round(n))))
              }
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
              onCommit={(n) =>
                n !== undefined &&
                n >= 1 &&
                setStep((s) => void (s.partComplete = Math.round(n) === 1 ? true : Math.min(100, Math.round(n))))
              }
            />
          </Row>
        )}
      </div>

      {project.subsystems.length > 0 && (
        <>
          <h4>Subsystem and part handoff</h4>
          <Row label="Subsystem">
            <Select
              testId="step-subsystem"
              value={step.subsystem ?? ""}
              options={project.subsystems.map((x) => ({ value: x.id, label: x.name ?? x.id }))}
              placeholder="choose…"
              onChange={(v) => setStep((x) => void (x.subsystem = v))}
            />
          </Row>
          <HandoffRow
            label="Takes part from"
            hint="The step waits until the buffer holds the part, and takes it as the step starts"
            value={step.takesFrom}
            onChange={(h) => setStep((x) => void (h ? (x.takesFrom = h) : delete x.takesFrom))}
            testId="takes-from"
          />
          <HandoffRow
            label="Puts part into"
            hint="The step waits until the buffer has room; the part goes in when the step is done"
            value={step.putsInto}
            onChange={(h) => setStep((x) => void (h ? (x.putsInto = h) : delete x.putsInto))}
            testId="puts-into"
          />
        </>
      )}

      <h4>Starts when</h4>
      <ConditionEditor
        stepId={step.id}
        value={step.startWhen}
        onChange={(c) => setStep((s) => void (c ? (s.startWhen = c) : delete s.startWhen))}
        emptyText={
          !prevStep
            ? seq?.nextCycleStarts === "afterCycle"
              ? "Default: when the previous cycle is complete (see Start)"
              : "Default: right away, once this step is done for the previous cycle (cycles overlap, see Start)"
            : `Default: when "${prevStep.id}" is done`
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
      <ConditionEditor
        stepId={step.id}
        value={step.completesWhen}
        onChange={(c) => setStep((s) => void (c ? (s.completesWhen = c) : delete s.completesWhen))}
        emptyText="Default: when all its actions are done"
      />
      {step.completesWhen && step.actions.length > 0 && (
        <p className="muted small" data-testid="complete-hint">
          Careful: if this is already true when the step starts (for example a device that is still idle), the step ends at once without
          waiting for its actions. To wait for an action, leave this empty, or use a moment such as{" "}
          <code>{`${callTarget(step.actions[0]!).block}.${callTarget(step.actions[0]!).action}.done`}</code>.
        </p>
      )}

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
  const time = typeof props.call === "object" ? props.call.time : undefined;
  const label = typeof props.call === "object" ? props.call.label : undefined;
  // actions that take one set time can be given their own time in this step
  const timed = !!act && act.phases.filter((ph) => "duration" in ph).length === 1 && !act.phases.some((ph) => "move" in ph);
  const build = (doText: string, to: string | number | undefined, sw: Condition | undefined, tm = time, lb = label): ActionCall =>
    to === undefined && !sw && tm === undefined && !lb
      ? doText
      : {
          do: doText,
          ...(to !== undefined ? { to } : {}),
          ...(sw ? { startWhen: sw } : {}),
          ...(tm !== undefined ? { time: tm } : {}),
          ...(lb ? { label: lb } : {}),
        };
  const doText = `${t.block}.${t.action}`;
  const positions = b ? Object.keys(b.positions) : [];
  return (
    <div className="action-ed">
      <div className="action-line">
        <Select
          value={t.block}
          options={project.blocks.map((x) => x.id)}
          onChange={(v) =>
            props.onChange(
              build(`${v}.${def(project.blocks.find((x) => x.id === v)!.type)?.actions[0]?.id ?? t.action}`, undefined, startWhen),
            )
          }
        />
        <span>.</span>
        <Select
          value={t.action}
          options={d?.actions.map((a) => a.id) ?? [t.action]}
          onChange={(v) => props.onChange(build(`${t.block}.${v}`, t.to, startWhen))}
        />
        {act?.needsTarget && (
          <>
            <span className="kw">to</span>
            <Select
              value={String(t.to ?? "")}
              options={[...positions, ...(typeof t.to === "number" ? [String(t.to)] : [])]}
              onChange={(v) => props.onChange(build(doText, positions.includes(v) ? v : Number(v), startWhen))}
            />
            <NumberField
              value={typeof t.to === "number" ? t.to : undefined}
              allowEmpty
              onCommit={(n) => props.onChange(build(doText, n ?? positions[0], startWhen))}
              width={60}
            />
            <span className="unit">mm</span>
          </>
        )}
        <button className="icon" title="Remove action" onClick={() => props.onChange(undefined)}>
          ×
        </button>
      </div>
      {act?.description && <div className="muted small">{act.description}</div>}
      {timed && (
        <div className="action-line">
          <span className="kw" title="How long this action takes in this step (min / typ / max). Empty: the device's own value.">
            time
          </span>
          <RangeField value={time} onCommit={(v) => props.onChange(build(doText, t.to, startWhen, v))} unit="ms" testId="call-time" />
          {time !== undefined && (
            <button
              className="icon"
              title="Use the device's own time"
              onClick={() => props.onChange(build(doText, t.to, startWhen, undefined))}
            >
              ×
            </button>
          )}
        </div>
      )}
      <div className="action-line">
        <span className="kw" title="What the action does here, shown on the step and in the timing chart">
          does
        </span>
        <TextField
          value={label ?? ""}
          onCommit={(v) => props.onChange(build(doText, t.to, startWhen, time, v || undefined))}
          testId="call-label"
        />
      </div>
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
          <b>{step.id}</b> has no start condition of its own, so it starts when <b>{project.steps[index - 1]?.id}</b> (the step above it in
          the list) is done.
        </p>
        <p className="muted small">Draw a line into it or edit its start condition to change this.</p>
        <button onClick={() => select({ kind: "step", id: step.id })}>Edit "{step.id}"</button>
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
      <h3>Start condition of "{step.id}"</h3>
      {!found.direct && <p className="warn small">This test is inside an OR or NOT group. Edit the whole condition from the step.</p>}
      <ConditionEditor stepId={step.id} value={leaf} onChange={(c) => set(c)} />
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
        <button onClick={() => select({ kind: "step", id: step.id })}>Edit "{step.id}"</button>
      </div>
      <p className="muted small">If every line into a step is deleted, it goes back to starting when the step above it is done.</p>
    </div>
  );
}

// ---------------------------------------------------------------- blocks

/** A box that scrolls itself into view when it becomes the focus (the interlock picked in the table or the diagram). */
function ScrollIntoView(props: { on: boolean; className: string; testId?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (props.on) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [props.on]);
  return (
    <div ref={ref} className={props.className} data-testid={props.testId}>
      {props.children}
    </div>
  );
}

/**
 * A new interlock: nothing is filled in (yellow until chosen). It goes into the file once its action and a first
 * condition are chosen; then the full editor (and / or, positions, distances...) takes over.
 */
function InterlockDraftCard({ draft }: { draft: InterlockDraft }) {
  const { project, update, select, setIlDraft, def } = useStore();
  const block = project.blocks.find((b) => b.id === draft.block)!;
  const d = def(block.type);
  const others = project.blocks.filter((b) => b.id !== draft.block);
  const devDef = draft.device ? def(project.blocks.find((b) => b.id === draft.device)?.type ?? "") : undefined;
  const set = (patch: Partial<InterlockDraft>) => {
    const next = { ...draft, ...patch };
    if (patch.device !== undefined) next.state = "";
    if (next.action && next.device && next.state) {
      const k = block.interlocks.length;
      update((p) => {
        const b = p.blocks.find((x) => x.id === next.block)!;
        b.interlocks.push({ action: next.action, requires: { block: next.device, is: next.state }, onBlocked: next.onBlocked });
      });
      setIlDraft(undefined);
      select({ kind: "block", id: next.block, interlock: k });
    } else setIlDraft(next);
  };
  return (
    <ScrollIntoView on className="ilk-ed focus ilk-new" testId="interlock-new">
      <div className="sentence">
        <span className="kw-strong">New interlock</span>
        <button className="icon right" title="Cancel this new interlock" onClick={() => setIlDraft(undefined)}>
          ×
        </button>
      </div>
      <div className="sentence">
        <span className="kw-strong">Hold</span>
        <span>{block.id}</span>
        <span className={draft.action ? "" : "need"}>
          <Select
            value={draft.action || undefined}
            options={d?.actions.map((a) => a.id) ?? []}
            onChange={(v) => set({ action: v })}
            testId="ilnew-action"
          />
        </span>
      </div>
      <div className="sentence">
        <span className="kw-strong">until</span>
        <span className={draft.device ? "" : "need"}>
          <Select
            value={draft.device || undefined}
            placeholder="device…"
            options={others.map((b) => b.id)}
            onChange={(v) => set({ device: v })}
            testId="ilnew-device"
          />
        </span>
        <span>is</span>
        <span className={draft.state ? "" : "need"}>
          <Select
            value={draft.state || undefined}
            placeholder="state…"
            options={devDef?.states ?? []}
            onChange={(v) => set({ state: v })}
            testId="ilnew-state"
          />
        </span>
      </div>
      <div className="sentence">
        <span className="kw-strong">If not met:</span>
        <Select
          value={draft.onBlocked}
          options={[
            { value: "wait", label: "wait until it is" },
            { value: "fault", label: "fault (stop the machine)" },
          ]}
          onChange={(v) => set({ onBlocked: v })}
        />
      </div>
      <p className="muted small">
        Choose the action and a first condition (yellow): the interlock is then added. Add more conditions (and / or, positions, distances)
        in its box after that.
      </p>
    </ScrollIntoView>
  );
}

function BlockPanel({ id, focusInterlock }: { id: string; focusInterlock?: number }) {
  const { project, update, select, notify, def, env, ilDraft, setIlDraft } = useStore();
  const clipOps = useClipOps();
  const index = project.blocks.findIndex((b) => b.id === id);
  const block = project.blocks[index];
  if (!block) return <div className="panel muted">Device not found.</div>;
  const d = def(block.type);
  const setBlock = (fn: (b: ProjectFile["blocks"][number]) => void) => update((p) => fn(p.blocks[index]!));

  const rename = (to: string) => {
    if (!BLOCK_ID.test(to) || project.blocks.some((b) => b.id === to)) return;
    update((p) => renameEverywhere(p, { blocks: new Map([[id, to]]) }));
    select({ kind: "block", id: to });
  };

  const resolved = d ? resolveParams(d, block, env.config) : [];
  const usedIn = project.steps.filter((s) => s.actions.some((a) => callTarget(a).block === id)).map((s) => s.id);

  return (
    <div className="panel" data-testid="panel-block">
      <h3>{d?.name ?? block.type}</h3>
      {d && <p className="muted small">{d.description}</p>}
      <Row
        label="Device"
        hint="The device's title, used everywhere (conditions, charts, the file). Letters, digits and _: what you type is cleaned up."
      >
        <IdField value={block.id} kind="block" taken={project.blocks.map((b) => b.id)} onRename={rename} testId="block-id" />
      </Row>
      <Row label="Description" hint="Optional. Shown under the title.">
        <TextField value={block.label ?? ""} onCommit={(v) => setBlock((b) => void (v ? (b.label = v) : delete b.label))} />
      </Row>
      <Row label="Type">
        <span>{block.type}</span>
      </Row>
      {d && (
        <Row label="Starts in state">
          <Select
            value={block.initialState ?? d.initialState}
            options={d.states}
            onChange={(v) => setBlock((b) => void (v === d.initialState ? delete b.initialState : (b.initialState = v)))}
          />
        </Row>
      )}

      {project.subsystems.length > 0 && (
        <Row label="Subsystem" hint="The subsystem whose steps command this device. Other subsystems may only read it.">
          <Select
            testId="block-subsystem"
            value={block.subsystem ?? ""}
            options={[
              {
                value: "",
                label: (() => {
                  const o = deviceOwners({
                    ...project,
                    blocks: project.blocks.map((x) => (x.id === id ? { ...x, subsystem: undefined } : x)),
                  }).get(id);
                  return o ? `${project.subsystems.find((x) => x.id === o)?.name ?? o} (from its steps)` : "none yet";
                })(),
              },
              ...project.subsystems.map((x) => ({ value: x.id, label: x.name ?? x.id })),
            ]}
            onChange={(v) => setBlock((b) => void (v ? (b.subsystem = v) : delete b.subsystem))}
          />
        </Row>
      )}
      {project.subsystems.length > 0 && (
        <Row
          label="Shared"
          hint="Steps of several subsystems may command it (a robot serving two stations). It does one task at a time, first come first served. It is drawn in each of those subsystems."
        >
          <label>
            <input
              type="checkbox"
              data-testid="block-shared"
              checked={!!block.shared}
              onChange={(e) => setBlock((b) => void (e.target.checked ? (b.shared = true) : delete b.shared))}
            />{" "}
            Shared by several subsystems
          </label>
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
                  {p.id === "retentive" && d?.drive ? (
                    <Select
                      value={block.params[r.id] === true ? "rto" : "ton"}
                      options={[
                        { value: "ton", label: "TON: a stop clears the time" },
                        { value: "rto", label: "RTO: a stop keeps the time until a reset" },
                      ]}
                      onChange={(v) => setBlock((b) => void (b.params[r.id] = v === "rto"))}
                      testId="timer-mode"
                    />
                  ) : p.kind === "bool" ? (
                    <input
                      type="checkbox"
                      checked={block.params[r.id] === true}
                      onChange={(e) => setBlock((b) => void (b.params[r.id] = e.target.checked))}
                    />
                  ) : (
                    <RangeField
                      value={block.params[r.id] as RangeInput | undefined}
                      unit={unit}
                      onCommit={(v) => setBlock((b) => void (b.params[r.id] = v))}
                      testId={`param-${r.id}`}
                    />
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
          <button onClick={() => setBlock((b) => void (b.positions[uniqueId("position", Object.keys(b.positions))] = 0))}>
            + position
          </button>
          <Row label="Start position">
            <Select
              value={String(block.startPosition ?? "")}
              options={Object.keys(block.positions)}
              onChange={(v) => setBlock((b) => void (b.startPosition = v))}
            />
          </Row>
        </>
      )}

      {d?.drive && (
        <>
          <h4>Drive like a rung (optional)</h4>
          <p className="muted small">
            Instead of starting {block.id} from steps, let a condition drive it, like a timer on a ladder rung. While <b>IN when</b> is true
            it runs; when it turns false it stops (
            {block.params["retentive"] === true ? "RTO: keeps its time" : "TON: clears its time and done"}). <b>Reset when</b> clears it
            whenever true. Steps can still use {d.drive.stop}
            {d.drive.reset ? ` and ${d.drive.reset}` : ""} on it.
          </p>
          <div className="sentence">
            <span className="kw-strong">IN when</span>
          </div>
          <ConditionEditor
            value={block.inWhen}
            onChange={(c) => setBlock((b) => void (c ? (b.inWhen = c) : delete b.inWhen))}
            emptyText="Not driven: started by steps"
            testId="in-when"
          />
          {d.drive.reset && (
            <>
              <div className="sentence">
                <span className="kw-strong">Reset when</span>
              </div>
              <ConditionEditor
                value={block.resetWhen}
                onChange={(c) => setBlock((b) => void (c ? (b.resetWhen = c) : delete b.resetWhen))}
                emptyText="No reset condition"
                testId="reset-when"
              />
            </>
          )}
        </>
      )}

      <h4>Interlocks</h4>
      <p className="muted small">
        Device-level protection: the action is held (or faults) while the condition is false, whatever step commands it.
      </p>
      {block.interlocks.map((il, k) => {
        const action = d?.actions.find((a) => a.id === il.action);
        const scope = il.whenTarget ? (il.whenTarget.above !== undefined ? "above" : "below") : "every";
        const limit = il.whenTarget?.above ?? il.whenTarget?.below ?? 0;
        const setIl = (fn: (x: (typeof block.interlocks)[number]) => void) => setBlock((b) => fn(b.interlocks[k]!));
        return (
          <ScrollIntoView
            key={k}
            on={focusInterlock === k}
            className={`ilk-ed ${focusInterlock === k ? "focus" : ""}`}
            testId={`interlock-${k}`}
          >
            <div className="sentence">
              <span className="kw-strong">Hold</span>
              <span>{block.id}</span>
              <Select
                value={il.action}
                options={d?.actions.map((a) => a.id) ?? [il.action]}
                onChange={(v) => setIl((x) => void (x.action = v))}
              />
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
                    <NumberField
                      value={limit}
                      onCommit={(n) =>
                        n !== undefined && setIl((x) => void (x.whenTarget = scope === "above" ? { above: n } : { below: n }))
                      }
                    />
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
          </ScrollIntoView>
        );
      })}
      {ilDraft?.block === block.id && <InterlockDraftCard draft={ilDraft} />}
      {ilDraft?.block !== block.id && (
        <button
          data-testid="add-interlock"
          onClick={() => setIlDraft({ block: block.id, action: "", device: "", state: "", onBlocked: "wait" })}
        >
          + interlock
        </button>
      )}

      <h4>Notes</h4>
      <TextField multiline value={block.notes ?? ""} onCommit={(v) => setBlock((b) => void (v ? (b.notes = v) : delete b.notes))} />
      <p className="muted small">Used by steps: {usedIn.length ? usedIn.join(", ") : "none"}</p>
      <div className="btnrow">
        <button onClick={() => clipOps.copy("blocks", [id])} title="Ctrl+C" data-testid="block-copy">
          Copy
        </button>
        <button
          onClick={() => clipOps.cut("blocks", [id])}
          title="Ctrl+X: cut, then paste (Ctrl+V) in another subsystem to move it there"
          data-testid="block-cut"
        >
          Cut
        </button>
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
    </div>
  );
}

// ---------------------------------------------------------------- signals and rules

function SignalPanel({ name }: { name: string }) {
  const { project, update, select, notify } = useStore();
  const cond = project.signals[name];
  if (!cond) return <div className="panel muted">Signal not found.</div>;
  const rename = (to: string) => {
    if (!BLOCK_ID.test(to) || project.signals[to]) return;
    update((p) => renameEverywhere(p, { signals: new Map([[name, to]]) }));
    select({ kind: "signal", id: to });
  };
  return (
    <div className="panel" data-testid="panel-signal">
      <h3>Signal</h3>
      <p className="muted small">Named logic (AND / OR / NOT of device states and positions). Use it in steps, interlocks and rules.</p>
      <Row label="Name">
        <IdField value={name} kind="signal" taken={Object.keys(project.signals)} onRename={rename} testId="signal-id" />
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
      <TextField
        multiline
        value={rule.notes ?? ""}
        onCommit={(v) => update((p) => void (v ? (p.rules[index]!.notes = v) : delete p.rules[index]!.notes))}
      />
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
