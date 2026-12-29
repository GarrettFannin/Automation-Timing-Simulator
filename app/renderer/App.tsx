import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import manualHtml from "../../samples/building-machines-manual.html?raw";
import { ReactFlowProvider } from "@xyflow/react";
import { parse } from "yaml";
import { ProjectFile } from "../../src/schema/project.js";
import { validateProject } from "../../src/validateProject.js";
import { checkLogic, type Finding } from "../../src/analysis/logic.js";
import { analyzeAsync } from "../../src/analysis/sensitivity.js";
import { simulateAllModes, steadyState, type SimulationReport } from "../../src/engine/results.js";
import { renumberSteps } from "../../src/edit/renumber.js";
import { arrangeSteps, type Sizes } from "../../src/edit/arrange.js";
import { buildModel } from "../../src/engine/model.js";
import { simulate } from "../../src/engine/simulate.js";
import { cycleInfo } from "../../src/engine/cycle.js";
import { renderHtml } from "../../src/report/html.js";
import { canOpenFile } from "../../src/version.js";
import { zodIssues, type Issue } from "../../src/issues.js";
import { newProject, newStep, placeBlock, projectToYaml, uniqueId } from "../../src/edit/model.js";
import { extractTemplate, insertTemplate, TemplateFile } from "../../src/edit/templates.js";
import type { BlockDefinition } from "../../src/schema/block.js";
import type { MenuCommand } from "../shared/api.js";
import { StepChart, stepPos } from "./StepChart.js";
import { DeviceDiagram, blockPos } from "./DeviceDiagram.js";
import { Inspector } from "./Inspector.js";
import { MACHINE, MACHINE_OPEN, devicesView, freeSpot, paneTopLeft, stepsView, useStore } from "./store.js";
import { MachineChart, bufPos, subPos } from "./MachineChart.js";
import { LiveView } from "./LiveView.js";
import { DeviceTable } from "./DeviceTable.js";
import { StepTable, type TableTimings } from "./StepTable.js";
import { stepTimings } from "../../src/engine/waits.js";
import { resultChanges, resultSections } from "../../src/engine/resultKey.js";
import { exportWorkbook, importWorkbook, removeSteps } from "../../src/edit/stepTable.js";
import { readXlsx } from "../../src/io/xlsx.js";
import { useClipOps } from "./clipOps.js";

type Tab = "steps" | "table" | "devices" | "results" | "live";

interface ModalSpec {
  title: string;
  body?: React.ReactNode;
  input?: string;
  choices?: { label: string; value: string }[];
  buttons: { label: string; value: string; primary?: boolean }[];
  resolve: (r: { button: string; input?: string }) => void;
}

interface RunResult {
  /** counts up with each run */
  id: number;
  html: string;
  forProject: ProjectFile;
  /** the parts of the machine that affect results, when it ran (to tell if the run is out of date) */
  sections: Record<string, string>;
  report: SimulationReport;
  findings: Finding[];
}

const fileStem = (name: string) =>
  name
    .replace(/[^A-Za-z0-9 _.-]/g, "")
    .trim()
    .replace(/\s+/g, "-") || "machine";

export function App() {
  const store = useStore();
  const { env, project, update, select, notify, load, markSaved, path, dirty, scope, setScope } = store;
  const [tab, setTab] = useState<Tab>("steps");
  /** step table under the step chart (remembered between sessions) */
  // step boxes collapsed to their header (big charts)
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("ats.collapsed") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("ats.collapsed", collapsed ? "1" : "0");
    } catch {
      /* not kept */
    }
  }, [collapsed]);
  // the device table under the device diagram
  const [devTableBelow, setDevTableBelow] = useState(() => {
    try {
      return localStorage.getItem("ats.devTableBelow") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("ats.devTableBelow", devTableBelow ? "1" : "0");
    } catch {
      /* not kept */
    }
  }, [devTableBelow]);
  const [tableBelow, setTableBelow] = useState(() => {
    try {
      return localStorage.getItem("ats.tableBelow") === "1";
    } catch {
      return false;
    }
  });
  const [tableHeight, setTableHeight] = useState(() => {
    try {
      return Number(localStorage.getItem("ats.tableHeight")) || 280;
    } catch {
      return 280;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("ats.tableBelow", tableBelow ? "1" : "0");
      localStorage.setItem("ats.tableHeight", String(Math.round(tableHeight)));
    } catch {
      /* not kept */
    }
  }, [tableBelow, tableHeight]);
  const [modal, setModal] = useState<ModalSpec | undefined>();
  const [selectedSteps, setSelectedSteps] = useState<string[]>([]);
  const [selectedBlocks, setSelectedBlocks] = useState<string[]>([]);
  const clipOps = useClipOps();
  const [run, setRun] = useState<RunResult | undefined>();
  const [running, setRunning] = useState(false);
  /** speed-up / spread analysis still working: percent done */
  const [analysing, setAnalysing] = useState<number | undefined>();
  const runCount = useRef(0);
  const [problemsOpen, setProblemsOpen] = useState(true);
  // one time cursor for the Live view and the report's timing charts
  const [liveTime, setLiveTime] = useState(0);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data && typeof e.data.atsTime === "number") setLiveTime(e.data.atsTime);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  const ask = useCallback(
    (spec: Omit<ModalSpec, "resolve">) =>
      new Promise<{ button: string; input?: string }>((resolve) =>
        setModal({
          ...spec,
          resolve: (r) => {
            setModal(undefined);
            resolve(r);
          },
        }),
      ),
    [],
  );

  // ------------------------------------------------------------ problems (live)
  const deferred = project; // validation and logic checks take well under 1 ms
  const problems = useMemo(() => {
    const issues: Issue[] = validateProject(deferred, env.library, env.config, env.appVersion);
    let findings: Finding[] = [];
    if (!issues.some((i) => i.severity === "error")) {
      try {
        findings = checkLogic(deferred, env.library);
      } catch (e) {
        issues.push({ severity: "error", where: "logic check", message: (e as Error).message });
      }
    }
    return { issues, findings };
  }, [deferred, env]);
  const errorCount =
    problems.issues.filter((i) => i.severity === "error").length + problems.findings.filter((f) => f.severity === "error").length;
  const warnCount = problems.issues.length + problems.findings.length - errorCount;

  // ------------------------------------------------------------ files
  const confirmDiscard = async () => {
    if (!dirty) return true;
    const r = await ask({
      title: "Unsaved changes",
      body: "The machine has changes that are not saved.",
      buttons: [
        { label: "Save first", value: "save", primary: true },
        { label: "Discard changes", value: "discard" },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (r.button === "save") return !!(await save(false));
    return r.button === "discard";
  };

  const openText = async (filePath: string, text: string) => {
    let data: unknown;
    try {
      data = parse(text);
    } catch (e) {
      await ask({ title: "Cannot read file", body: (e as Error).message, buttons: [{ label: "OK", value: "ok", primary: true }] });
      return;
    }
    const savedWith = (data as { savedWith?: unknown })?.savedWith;
    if (typeof savedWith === "string") {
      let decision: ReturnType<typeof canOpenFile>;
      try {
        decision = canOpenFile(env.appVersion, savedWith);
      } catch {
        decision = {
          canOpen: false,
          message: `The file says it was saved with "${savedWith}", which is not a version this app understands.`,
        };
      }
      if (!decision.canOpen) {
        await ask({ title: "Newer file", body: decision.message, buttons: [{ label: "OK", value: "ok", primary: true }] });
        return;
      }
      if (decision.fileIsNewerRevision)
        notify(`This file was saved with v${savedWith}, a newer revision of this app. It opens normally.`, "warn");
    }
    const parsed = ProjectFile.safeParse(data);
    if (!parsed.success) {
      const issues = zodIssues(parsed.error, filePath.split(/[\\/]/).pop() ?? filePath);
      await ask({
        title: "This file has problems",
        body: (
          <ul className="issues">
            {issues.slice(0, 20).map((i, k) => (
              <li key={k}>
                <b>{i.where}</b>: {i.message}
              </li>
            ))}
          </ul>
        ),
        buttons: [{ label: "OK", value: "ok", primary: true }],
      });
      return;
    }
    load(parsed.data, filePath, projectToYaml(parsed.data));
    runCount.current++;
    setRun(undefined);
    setAnalysing(undefined);
    setTab("steps");
  };

  const open = async () => {
    if (!(await confirmDiscard())) return;
    const f = await env.api.openProject();
    if (f) await openText(f.path, f.text);
  };

  const openSample = async () => {
    const samples = await env.api.listSamples();
    const MANUAL = "__manual";
    // the manual first (it walks through both example machines), then the machines, by their names
    const nameOf = (s: { path: string; text: string }) =>
      /^name:\s*(.+)$/m
        .exec(s.text)?.[1]
        ?.replace(/^["']|["']$/g, "")
        .trim() ?? s.path.split(/[\\/]/).pop()!.replace(".atsproj.yaml", "");
    const r = await ask({
      title: "Examples",
      body: "The manual opens in your web browser. It builds the two example machines step by step.",
      choices: [
        { label: "📘 Manual: building machines (small machine, subsystems, buffers and permissions)", value: MANUAL },
        ...samples.map((s) => ({ label: nameOf(s), value: s.path })),
      ],
      buttons: [{ label: "Cancel", value: "cancel" }],
    });
    if (r.button === MANUAL) {
      await env.api.openManual(manualHtml);
      return;
    }
    const s = samples.find((x) => x.path === r.button);
    if (s && (await confirmDiscard())) await openText(s.path, s.text);
  };

  const newMachine = async () => {
    if (!(await confirmDiscard())) return;
    load(newProject("New machine", env.config, env.appVersion), undefined, undefined);
    runCount.current++;
    setRun(undefined);
    setAnalysing(undefined);
  };

  async function save(saveAs: boolean): Promise<string | undefined> {
    const text = projectToYaml({ ...project, savedWith: env.appVersion });
    const target = await env.api.saveProject(saveAs ? undefined : path, text, fileStem(project.name));
    if (target) {
      markSaved(target, projectToYaml(project));
      notify(`Saved ${target.split(/[\\/]/).pop()}`);
    }
    return target;
  }

  // ------------------------------------------------------------ adding things
  const addBlock = (d: BlockDefinition) => {
    // the top-left corner of the device pane as it is (or was) zoomed; before it was ever shown, below the others
    const corner = paneTopLeft(devicesView, store.docId, scope);
    let at: { x: number; y: number };
    if (corner) {
      // a box already there: step down and right until the spot is free
      at = freeSpot(
        corner,
        project.blocks.map((b, i) => blockPos(b, i)),
      );
    } else {
      const bottom = project.blocks.reduce((m, b, i) => Math.max(m, blockPos(b, i).y + 230), 40);
      at = { x: 40, y: project.blocks.length ? bottom : 40 };
    }
    const b = placeBlock(
      d,
      env.config,
      project.blocks.map((x) => x.id),
      at,
    );
    update((p) => void p.blocks.push(b));
    setTab("devices");
    store.selectOnly([`blk:${b.id}`], { kind: "block", id: b.id });
    notify(`Placed ${b.id} with today's company default values written in full.`);
  };

  const addStep = () => {
    // with subsystems, the step goes into the subsystem shown (or selected, or the first)
    const target = !project.subsystems.length
      ? undefined
      : scope && scope !== MACHINE
        ? scope
        : store.selection.kind === "subsystem"
          ? store.selection.id
          : project.subsystems[0]!.id;
    const peers = target ? project.steps.filter((x) => x.subsystem === target) : project.steps;
    // the top-left corner of that step chart as it is (or was) panned and zoomed; never shown yet: below the others
    const corner = paneTopLeft(stepsView, store.docId, target ?? "");
    const at = corner
      ? freeSpot(
          corner,
          peers.map((x, i) => stepPos(x, i)),
        )
      : { x: 40, y: peers.reduce((m, x, i) => Math.max(m, stepPos(x, i).y + 130), 30) };
    const s = { ...newStep(project, at), ...(target ? { subsystem: target } : {}) };
    update((p) => void p.steps.push(s));
    setScope(target ?? "");
    if (tab !== "table") setTab("steps");
    store.selectOnly([s.id], { kind: "step", id: s.id });
  };

  // ------------------------------------------------------------ subsystems and buffers
  // ------------------------------------------------------------ arrange step boxes in device lanes
  const arrange = async () => {
    const only = project.subsystems.length && scope !== MACHINE ? [scope] : undefined;
    const choice = await ask({
      title: "Arrange the step chart",
      body: "Move the step boxes into columns by device, in rows that follow the starts-when flow. Devices whose steps are in different rows share a column, and columns are packed close, as long as that keeps lines out of boxes. Boxes never overlap or touch. Only the box positions change (Undo puts them back).",
      buttons: [
        { label: "Arrange", value: "ok", primary: true },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (choice.button !== "ok") return;
    // the real size of each box on the chart (they differ with the actions and texts in them)
    const sizes: Sizes = new Map();
    document.querySelectorAll<HTMLElement>(".react-flow__node[data-id]").forEach((el) => {
      if (el.offsetWidth && el.offsetHeight) sizes.set(el.dataset.id!, { w: el.offsetWidth, h: el.offsetHeight });
    });
    const r = arrangeSteps(project, only, sizes);
    update(() => r.project);
    setTimeout(() => window.dispatchEvent(new Event("ats:chart-top")), 50);
    notify(
      `Steps arranged in ${r.lanes.length} column${r.lanes.length === 1 ? "" : "s"}: ${r.lanes.join(", ")}.` +
        (r.linesThroughBoxes
          ? ` ${r.linesThroughBoxes} line${r.linesThroughBoxes === 1 ? " still runs" : "s still run"} behind a box; drag a box to clear ${r.linesThroughBoxes === 1 ? "it" : "them"}.`
          : " No line runs behind a box."),
    );
  };
  const arrangeDevices = async () => {
    const choice = await ask({
      title: "Arrange the devices",
      body: "Put the devices joined by interlocks, signals and rules in columns, left to right (a box to the right of what it reads), ordered to keep lines short and out of other boxes; devices with no lines go in a grid under them. Boxes do not overlap. Only positions change (Undo puts them back).",
      buttons: [
        { label: "Arrange", value: "ok", primary: true },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (choice.button === "ok") window.dispatchEvent(new Event("ats:arrange-devices"));
  };

  // ------------------------------------------------------------ renumber steps
  /** Puts the steps shown (one subsystem, or all) in chart order: top to bottom, then left to right. */
  const renumber = async () => {
    const only = project.subsystems.length && scope !== MACHINE ? [scope] : undefined;
    const choice = await ask({
      title: "Renumber steps",
      body: "Put the steps in this order in the list. Names and ids stay as they are. (The numbers on the boxes always follow the starts-when flow.)",
      buttons: [
        { label: "Follow the starts-when flow", value: "flow", primary: true },
        { label: "Down each column, then the next column right", value: "columns" },
        { label: "Across each row, then the next row down", value: "rows" },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (choice.button === "cancel") return;
    const r = renumberSteps(project, only, choice.button as "flow" | "rows" | "columns");
    if (!r.changed) {
      return notify(
        r.heldBack.length
          ? `The order stays: ${r.heldBack.join("; ")}. A step cannot come before a step it waits for.`
          : "The steps are already numbered top to bottom, left to right.",
      );
    }
    // check that the machine still runs the same (typical case)
    const cycle = (p: ProjectFile) => {
      try {
        if (validateProject(p, env.library, env.config, env.appVersion).some((i) => i.severity === "error")) return undefined;
        const run = simulate(buildModel(p, env.library, "typ"), { trace: false });
        return run.status === "ok" ? steadyState(run, cycleInfo(p).partsPerCycle)?.cycleMs : undefined;
      } catch {
        return undefined;
      }
    };
    const before = cycle(project);
    const after = cycle(r.project);
    const same = before === undefined || (after !== undefined && Math.abs(after - before) < 0.01);
    update(() => r.project);
    const lines = [
      ...(r.kept.length ? ["So the machine runs as before:", ...r.kept.map((k) => `• ${k}`)] : []),
      ...(r.heldBack.length ? ["Kept in place:", ...r.heldBack.map((k) => `• ${k}`)] : []),
    ];
    await ask({
      title: "Steps renumbered",
      body: (
        <div>
          <p>
            Steps are now listed{" "}
            {choice.button === "rows"
              ? "across each row, then down"
              : choice.button === "flow"
                ? "in the starts-when flow"
                : "down each column, then to the right"}
            {only ? " in this subsystem" : ""}. Names and ids are unchanged.
          </p>
          {lines.map((l, i) => (
            <p key={i} className="small" style={{ margin: "2px 0" }}>
              {l}
            </p>
          ))}
          {!same && (
            <p className="warn">
              The typical cycle time changed from {((before ?? 0) / 1000).toFixed(2)} s to{" "}
              {after === undefined ? "not finishing" : `${(after / 1000).toFixed(2)} s`}. Undo (Ctrl+Z) to go back.
            </p>
          )}
        </div>
      ),
      buttons: [{ label: "OK", value: "ok", primary: true }],
    });
  };

  /** + Subsystem: the first click opens the machine overview; clicked there, it adds a subsystem. */
  const subsystemButton = () => {
    if (tab !== "steps" || scope !== MACHINE) {
      setTab("steps");
      setScope(MACHINE_OPEN);
      select({ kind: "project" });
      return;
    }
    addSubsystem();
  };

  const addSubsystem = () => {
    const taken = project.subsystems.map((x) => x.id);
    const id = uniqueId("Station", taken.length ? taken : ["Station"]);
    const n = project.subsystems.length + (project.subsystems.length ? 1 : 2);
    const step = { ...newStep(project, { x: 40, y: 30 }), subsystem: id, partLoaded: undefined };
    update((p) => {
      if (!p.subsystems.length) {
        // the steps so far become the first subsystem
        p.subsystems.push({ id: "Main", name: "Main", layout: subPos(0) });
        for (const st of p.steps) st.subsystem = "Main";
        if (p.simulation.cycleCompleteStep) {
          p.subsystems[0]!.cycleCompleteStep = p.simulation.cycleCompleteStep;
          delete p.simulation.cycleCompleteStep;
        }
      }
      p.subsystems.push({ id, name: `Station ${n}`, layout: subPos(p.subsystems.length) });
      p.steps.push({ id: step.id, actions: [], layout: step.layout, subsystem: id });
    });
    setTab("steps");
    setScope(MACHINE);
    store.selectOnly([`sub:${id}`], { kind: "subsystem", id });
    notify(
      project.subsystems.length
        ? `Added subsystem "Station ${n}" with one step. Double-click it to open its steps.`
        : `The steps so far are now subsystem "Main". Added "Station ${n}", which runs at the same time. Hand parts over with a buffer.`,
    );
  };

  const addBuffer = () => {
    const id = uniqueId(
      "Buffer",
      project.buffers.map((b) => b.id),
    );
    update((p) => void p.buffers.push({ id, name: id.replace("_", " "), capacity: 2, initial: 0, layout: bufPos(p.buffers.length) }));
    setTab("steps");
    setScope(MACHINE);
    store.selectOnly([`buf:${id}`], { kind: "buffer", id });
    notify(`Added ${id}. In a step, set "Puts part into" on the subsystem before it and "Takes part from" on the one after.`);
  };

  const addSignal = () => {
    const b = project.blocks[0];
    if (!b) return notify("Place a device first: a signal is built from device states.", "warn");
    const name = uniqueId("Signal", Object.keys(project.signals));
    update((p) => void (p.signals[name] = { block: b.id, is: store.def(b.type)?.initialState ?? "state" }));
    setTab("devices");
    store.selectOnly([`sig:${name}`], { kind: "signal", id: name });
  };

  const addRule = () => {
    const b = project.blocks[0];
    if (!b) return notify("Place a device first: a rule is built from device states and positions.", "warn");
    const name = uniqueId(
      "Rule",
      project.rules.map((r) => r.name),
    );
    update((p) => void p.rules.push({ name, never: { block: b.id, is: store.def(b.type)?.initialState ?? "state" } }));
    setTab("devices");
    store.selectOnly([`rule:${project.rules.length}`], { kind: "rule", index: project.rules.length });
  };

  // ------------------------------------------------------------ templates
  const saveTemplate = async () => {
    const ids = selectedSteps.length ? selectedSteps : store.selection.kind === "step" ? [store.selection.id] : [];
    if (!ids.length) return notify("Select one or more steps first (Shift+click or drag a box around them).", "warn");
    const r = await ask({
      title: "Save station template",
      body: `Saves steps ${ids.join(", ")} with the devices and signals they use, for reuse in other machines.`,
      input: "",
      buttons: [
        { label: "Save", value: "save", primary: true },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (r.button !== "save" || !r.input?.trim()) return;
    const tpl = extractTemplate(project, ids, r.input.trim(), env.appVersion);
    const where = await env.api.saveTemplate(r.input.trim(), projectToYaml(tpl as unknown as ProjectFile));
    notify(`Template saved: ${where}`);
  };

  const insertTemplateUi = async () => {
    const list = await env.api.listTemplates();
    if (!list.length) return notify("No templates yet. Select steps and use Save as template.", "warn");
    const r = await ask({
      title: "Insert station template",
      choices: list.map((t) => ({ label: t.name, value: t.path })),
      buttons: [{ label: "Cancel", value: "cancel" }],
    });
    const t = list.find((x) => x.path === r.button);
    if (!t) return;
    let tpl: TemplateFile;
    try {
      const data = parse(t.text);
      const decision = canOpenFile(env.appVersion, String((data as { savedWith?: unknown }).savedWith ?? "00.00.00"));
      if (!decision.canOpen) return notify(decision.message, "error");
      tpl = TemplateFile.parse(data);
    } catch (e) {
      return notify(`Cannot read template ${t.name}: ${(e as Error).message}`, "error");
    }
    const bottom = project.steps.reduce((m, s, i) => Math.max(m, stepPos(s, i).y + 130), 0);
    const top = Math.min(...tpl.steps.map((s, i) => stepPos(s, i).y));
    const result = insertTemplate(project, tpl, { x: 0, y: bottom - top });
    // with subsystems, the new steps go into the subsystem shown (or the first)
    const target = project.subsystems.length ? (scope && scope !== MACHINE ? scope : project.subsystems[0]!.id) : undefined;
    if (target) {
      const before = new Set(project.steps.map((x) => x.id));
      for (const st of result.project.steps) if (!before.has(st.id)) st.subsystem = target;
      setScope(target);
    }
    update(() => result.project);
    // only the inserted steps are selected, so they can be dragged together
    const before = new Set(project.steps.map((x) => x.id));
    const added = result.project.steps.filter((x) => !before.has(x.id)).map((x) => x.id);
    store.selectOnly(added, added.length === 1 ? { kind: "step", id: added[0]! } : { kind: "project" });
    notify(
      result.renamed.length ? `Inserted ${tpl.name}. Renamed to avoid clashes: ${result.renamed.join(", ")}` : `Inserted ${tpl.name}.`,
    );
  };

  // ------------------------------------------------------------ Excel import / export of the steps
  const exportExcel = async () => {
    try {
      // Start (s) from the last run, if it is still for this machine
      const starts = timingMap && !stale ? new Map([...timingMap].map(([id, t]) => [id, t.startMs])) : undefined;
      const data = exportWorkbook(project, env.library, env.appVersion, starts);
      const path = await env.api.saveSpreadsheet(data, fileStem(project.name));
      if (path)
        notify(
          `Saved ${project.steps.length} steps to ${path}.` +
            (starts
              ? ""
              : timingMap
                ? " Start (s) left out: the machine changed since the last run (F5 runs it again)."
                : " Run (F5) first to include Start (s)."),
          starts || !timingMap ? "info" : "warn",
        );
    } catch (e) {
      notify((e as Error).message, "error");
    }
  };
  const importExcel = async () => {
    let opened: { path: string; data: Uint8Array } | undefined;
    try {
      opened = await env.api.openSpreadsheet();
    } catch (e) {
      return notify(`Could not open the file: ${(e as Error).message}`, "error");
    }
    if (!opened) return;
    let sheets: ReturnType<typeof readXlsx>;
    try {
      sheets = readXlsx(opened.data);
    } catch (e) {
      return notify((e as Error).message, "error");
    }
    // the Devices sheet first (renames, settings, new devices), then the Steps sheet
    const r = importWorkbook(project, env.library, env.config, sheets);
    const d = r.devices;
    const devChanges = (d?.updated.length ?? 0) + (d?.created.length ?? 0) + (d?.renames.size ?? 0);
    if (r.problems.length && !r.created.length && !r.updated.length && !r.renamed.length && !devChanges && r.project === project) {
      return void ask({
        title: "Nothing imported",
        body: <ProblemList items={r.problems} />,
        buttons: [{ label: "OK", value: "ok", primary: true }],
      });
    }
    let result = r.project;
    let deleted: string[] = [];
    if (r.missing.length) {
      const choice = await ask({
        title: "Steps not in the sheet",
        body: (
          <div>
            <p>
              {r.missing.length} step{r.missing.length === 1 ? " is" : "s are"} in the machine but not in the sheet:
            </p>
            <p className="small">
              {r.missing.slice(0, 40).join(", ")}
              {r.missing.length > 40 ? " …" : ""}
            </p>
          </div>
        ),
        buttons: [
          { label: "Keep them", value: "keep", primary: true },
          { label: "Delete them", value: "delete" },
          { label: "Cancel the import", value: "cancel" },
        ],
      });
      if (choice.button === "cancel") return;
      if (choice.button === "delete") {
        deleted = r.missing;
        result = removeSteps(result, r.missing);
      }
    }
    update(() => result);
    await ask({
      title: "Imported from Excel",
      body: (
        <div>
          <p className="small">{opened.path}</p>
          <p>
            {r.updated.length} step{r.updated.length === 1 ? "" : "s"} changed, {r.created.length} added
            {deleted.length ? `, ${deleted.length} deleted` : ""}
            {r.newDevices.length
              ? `, ${r.newDevices.length} new device${r.newDevices.length === 1 ? "" : "s"} (Robot / task resource): ${r.newDevices.join(", ")}`
              : ""}
            .{r.created.length ? " New steps are placed under the step they follow; ▦ Arrange tidies the chart." : ""} Undo with Ctrl+Z.
          </p>
          {r.renamed.length > 0 && <p className="small">Steps renamed (everywhere): {r.renamed.join(", ")}</p>}
          {d && devChanges > 0 && (
            <p className="small">
              Devices: {d.updated.length} changed, {d.created.length} added{d.created.length ? ` (${d.created.join(", ")})` : ""}
              {d.renames.size ? `, renamed: ${[...d.renames].map(([a, b]) => `${a} -> ${b}`).join(", ")}` : ""}.
            </p>
          )}
          {d && d.missing.length > 0 && <p className="small">Devices not on the Devices sheet (kept): {d.missing.join(", ")}</p>}
          {r.problems.length > 0 && (
            <>
              <p>Not imported:</p>
              <ProblemList items={r.problems} />
            </>
          )}
        </div>
      ),
      buttons: [{ label: "OK", value: "ok", primary: true }],
    });
  };

  // ------------------------------------------------------------ simulate
  const simulateNow = () => {
    if (errorCount && problems.issues.some((i) => i.severity === "error")) {
      setProblemsOpen(true);
      return notify("Fix the errors listed under Problems before running.", "error");
    }
    // stay on the tab you are on: the step boxes, the table and Results all update when the run is done
    setRunning(true);
    const snapshot = project;
    const id = ++runCount.current;
    window.setTimeout(async () => {
      // 1. the runs and the checks: shown at once
      let first: RunResult;
      try {
        const report = simulateAllModes(snapshot, env.library);
        const findings = checkLogic(snapshot, env.library);
        const html = renderHtml(
          snapshot,
          env.library,
          report,
          findings,
          undefined,
          env.appVersion,
          "Working out what to speed up and the spread… (the rest of the report is ready)",
        );
        first = { id, html, forProject: snapshot, sections: resultSections(snapshot), report, findings };
        setRun(first);
        setLiveTime(0);
        const typ = report.results.typ;
        notify(
          typ.steady
            ? `Run done: ${(typ.steady.cycleMs / 1000).toFixed(1)} s per cycle (typical). Details on the Results tab.`
            : `Run done${typ.run.status === "ok" ? "" : `, with problems (${typ.run.status})`}: see the Results tab.`,
          typ.steady ? "info" : "warn",
        );
      } catch (e) {
        notify(`Simulation failed: ${(e as Error).message}`, "error");
        return;
      } finally {
        setRunning(false);
      }
      // 2. the speed-up and spread analysis: many runs, done in the background so the app stays usable
      setAnalysing(0);
      try {
        const analysis = await analyzeAsync(
          snapshot,
          env.library,
          { samples: 200 },
          (done, total) => runCount.current === id && setAnalysing(Math.round((done / total) * 100)),
          () => runCount.current !== id,
        );
        if (runCount.current !== id) return;
        const html = renderHtml(snapshot, env.library, first.report, first.findings, analysis, env.appVersion);
        setRun({ ...first, html });
      } catch (e) {
        notify(`Analysis failed: ${(e as Error).message}`, "error");
      } finally {
        if (runCount.current === id) setAnalysing(undefined);
      }
    }, 30);
  };

  // ------------------------------------------------------------ menu and keys
  const handlers = useRef<Record<MenuCommand, () => void>>({} as never);
  handlers.current = {
    new: newMachine,
    open,
    save: () => void save(false),
    saveAs: () => void save(true),
    undo: () => (isTyping() ? document.execCommand("undo") : store.undo()),
    redo: () => (isTyping() ? document.execCommand("redo") : store.redo()),
    run: simulateNow,
    manual: () => void env.api.openManual(manualHtml),
    about: () =>
      void ask({
        title: "Automation Timing Simulator",
        body: (
          <div>
            <p>Version {env.appVersion}</p>
            <p>{env.library.blocks.size} block types loaded.</p>
            {env.loadIssues.length > 0 && <p className="warn">{env.loadIssues.length} problem(s) loading blocks or company defaults.</p>}
          </div>
        ),
        buttons: [{ label: "OK", value: "ok", primary: true }],
      }),
  };
  useEffect(() => {
    env.api.onMenu((c) => handlers.current[c]?.());
    if (!env.browser) return;
    // in a plain browser there is no app menu, so handle the shortcuts here
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (e.key === "F5") handlers.current.run();
      else if (!e.ctrlKey && !e.metaKey) return;
      else if (k === "s") handlers.current[e.shiftKey ? "saveAs" : "save"]();
      else if (k === "z" && !isTyping()) handlers.current.undo();
      else if (k === "y" && !isTyping()) handlers.current.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [env]);
  // ---- copy, cut and paste of steps and devices (Edit menu and Ctrl+C / X / V, when not typing in a box)
  const picked = (): { kind: "steps" | "blocks"; ids: string[] } | undefined => {
    const sel = store.selection;
    if (tab === "devices") {
      const ids = selectedBlocks.length ? selectedBlocks : sel.kind === "block" ? [sel.id] : [];
      return ids.length ? { kind: "blocks", ids } : undefined;
    }
    if (tab === "steps") {
      const ids = selectedSteps.filter((id) => project.steps.some((x) => x.id === id));
      const list = ids.length ? ids : sel.kind === "step" ? [sel.id] : [];
      if (list.length) return { kind: "steps", ids: list };
    }
    if (sel.kind === "block") return { kind: "blocks", ids: [sel.id] };
    if (sel.kind === "step") return { kind: "steps", ids: [sel.id] };
    return undefined;
  };
  const clipRef = useRef({ picked, clipOps, setTab });
  clipRef.current = { picked, clipOps, setTab };
  useEffect(() => {
    const onClip = (verb: "copy" | "cut" | "paste") => (e: ClipboardEvent) => {
      if (isTyping() || document.querySelector(".modal")) return;
      // the step table copies and pastes cells itself
      if ((e.target as Element | null)?.closest?.(".steptable")) return;
      // text selected on the page (a problem message, the report...): copy that text as usual
      if (verb !== "paste" && (window.getSelection()?.toString() ?? "").trim()) return;
      const { picked: pk, clipOps: ops, setTab: st } = clipRef.current;
      if (verb === "paste") {
        const kind = ops.paste();
        if (!kind) return;
        st(kind === "steps" ? "steps" : "devices");
      } else {
        const what = pk();
        if (!what) return;
        if (verb === "copy") ops.copy(what.kind, what.ids);
        else ops.cut(what.kind, what.ids);
      }
      e.preventDefault();
    };
    const c = onClip("copy");
    const x = onClip("cut");
    const v = onClip("paste");
    document.addEventListener("copy", c);
    document.addEventListener("cut", x);
    document.addEventListener("paste", v);
    return () => {
      document.removeEventListener("copy", c);
      document.removeEventListener("cut", x);
      document.removeEventListener("paste", v);
    };
  }, []);
  // Escape: deselect everything (not while typing in a box or with a dialog open)
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isTyping() || document.querySelector(".modal")) return;
      store.clearSelection();
      setSelectedSteps([]);
      setSelectedBlocks([]);
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [store.clearSelection]);
  // Delete: delete the selected steps or devices (step chart, device diagram); Undo puts them back
  const deleteRef = useRef<() => void>(() => {});
  deleteRef.current = () => {
    if (tab !== "steps" && tab !== "devices") return;
    const what = picked();
    if (!what) return;
    if (what.kind === "steps") {
      if (what.ids.length >= project.steps.length) return notify("A machine needs at least one step: delete fewer steps.", "warn");
      update((p) => ({ ...p, steps: p.steps.filter((x) => !what.ids.includes(x.id)) }));
    } else update((p) => ({ ...p, blocks: p.blocks.filter((x) => !what.ids.includes(x.id)) }));
    store.clearSelection();
    setSelectedSteps([]);
    setSelectedBlocks([]);
    const n = what.ids.length;
    const noun = what.kind === "steps" ? `step${n > 1 ? "s" : ""}` : `device${n > 1 ? "s" : ""}`;
    notify(
      `Deleted ${n > 3 ? `${n} ${noun}` : `${noun} ${what.ids.join(", ")}`}. Anything that used ${n > 1 ? "them" : "it"} is listed under Problems. Undo with Ctrl+Z.`,
    );
  };
  useEffect(() => {
    const onDel = (e: KeyboardEvent) => {
      if (e.key !== "Delete" || e.ctrlKey || e.altKey || e.metaKey || isTyping() || document.querySelector(".modal")) return;
      // the step table clears cells with Delete
      if ((e.target as Element | null)?.closest?.(".steptable")) return;
      e.preventDefault();
      deleteRef.current();
    };
    window.addEventListener("keydown", onDel);
    return () => window.removeEventListener("keydown", onDel);
  }, []);
  useEffect(() => env.api.setDirty(dirty), [dirty, env]);
  useEffect(() => {
    document.title = `${dirty ? "● " : ""}${project.name} – Automation Timing Simulator ${env.appVersion}`;
  }, [dirty, project.name, env.appVersion]);

  // out of date: something that can change the results changed since the run (moving boxes, widths, texts do not)
  const sectionsNow = useMemo(() => resultSections(project), [project]);
  const changedSinceRun = useMemo(() => (run ? resultChanges(run.sections, sectionsNow) : []), [run, sectionsNow]);
  const stale = !!run && changedSinceRun.length > 0;
  // Start / Waited for in the step table: one steady cycle of the last typical run
  const timingMap = useMemo(() => {
    if (!run) return undefined;
    try {
      return stepTimings(run.forProject, run.report.results.typ.run);
    } catch {
      return undefined;
    }
  }, [run?.id]);
  const timings: TableTimings | undefined = useMemo(() => (timingMap ? { map: timingMap, stale: !!stale } : undefined), [timingMap, stale]);
  const categories = useMemo(() => {
    const m = new Map<string, BlockDefinition[]>();
    // only the newest version of each block is offered; machines keep the version they were built with
    const newest = new Map<string, BlockDefinition>();
    for (const d of env.library.blocks.values()) if ((newest.get(d.type)?.version ?? 0) < d.version) newest.set(d.type, d);
    for (const d of newest.values()) m.set(d.category, [...(m.get(d.category) ?? []), d]);
    return [...m.entries()];
  }, [env.library]);

  return (
    <div className="app">
      <header className="toolbar">
        <button onClick={newMachine}>New</button>
        <button onClick={open} data-testid="open">
          Open…
        </button>
        <button onClick={openSample} data-testid="open-sample">
          Examples…
        </button>
        <button onClick={() => save(false)} data-testid="save">
          Save
        </button>
        <span className="sep" />
        <button onClick={store.undo} disabled={!store.canUndo} title="Ctrl+Z">
          ↶ Undo
        </button>
        <button onClick={store.redo} disabled={!store.canRedo} title="Ctrl+Y">
          ↷ Redo
        </button>
        <span className="sep" />
        <button
          className={`primary${stale && !running ? " run-stale" : ""}`}
          onClick={simulateNow}
          disabled={running}
          data-testid="run"
          title={
            stale
              ? `The results are out of date: ${changedSinceRun.join(", ")} changed since the last run. Run again (F5).`
              : "Run the simulation (F5)"
          }
        >
          {running ? "Running…" : stale ? "▶ Run ● out of date" : "▶ Run (F5)"}
        </button>
        <span className="grow" />
        <span className="title" data-testid="title">
          {project.name}
          {dirty ? " ●" : ""}
        </span>
      </header>

      <aside className="palette">
        <h4>Add</h4>
        <button onClick={addStep} data-testid="add-step">
          + Step
        </button>
        <button onClick={addSignal}>+ Signal (AND/OR)</button>
        <button onClick={addRule}>+ Rule (never)</button>
        {categories.map(([cat, defs]) => (
          <div key={cat}>
            <h4>{cat}</h4>
            {defs.map((d) => (
              <button
                key={`${d.type}@${d.version}`}
                className={`pal cat-${cat}`}
                title={d.description}
                onClick={() => addBlock(d)}
                data-testid={`palette-${d.type}`}
              >
                {d.name}
              </button>
            ))}
          </div>
        ))}
        <h4>Templates</h4>
        <button onClick={saveTemplate} data-testid="save-template">
          Save steps as template
        </button>
        <button onClick={insertTemplateUi} data-testid="insert-template">
          Insert template…
        </button>
      </aside>

      <main className="center">
        <nav className="tabs">
          {(["steps", "table", "devices", "results", "live"] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)} data-testid={`tab-${t}`}>
              {t === "steps"
                ? "Step chart"
                : t === "table"
                  ? "Step table"
                  : t === "devices"
                    ? "Devices & interlocks"
                    : t === "live"
                      ? "▶ Live"
                      : `Results${stale ? " (out of date)" : ""}`}
            </button>
          ))}
        </nav>
        <div className="canvas">
          {(tab === "steps" || tab === "table" || tab === "devices") && (
            <div className="scopebar" data-testid="scopebar">
              {project.subsystems.length ? (
                <>
                  <button className={scope === MACHINE ? "on" : ""} onClick={() => setScope(MACHINE)} data-testid="scope-machine">
                    ⊞ Machine
                  </button>
                  {project.subsystems.map((x) => (
                    <button key={x.id} className={scope === x.id ? "on" : ""} onClick={() => setScope(x.id)} data-testid={`scope-${x.id}`}>
                      {x.name ?? x.id}
                    </button>
                  ))}
                  <span className="grow" />
                  {tab === "devices" && (
                    <button
                      className={devTableBelow ? "on" : ""}
                      onClick={() => setDevTableBelow((v) => !v)}
                      data-testid="dev-table-below"
                      title="Show the device table under the diagram (settings in the side panel)"
                    >
                      ▤ Table
                    </button>
                  )}
                  {tab === "devices" && (
                    <button
                      onClick={arrangeDevices}
                      data-testid="arrange-devices"
                      title="Lay out the device diagram: no overlaps, lines kept out of boxes"
                    >
                      ▦ Arrange
                    </button>
                  )}
                  {tab === "steps" && scope !== MACHINE && (
                    <button
                      className={collapsed ? "on" : ""}
                      onClick={() => setCollapsed((v) => !v)}
                      data-testid="collapse-all"
                      title={
                        collapsed
                          ? "Show each step's actions again"
                          : "Show each step as its header only, with a one-line summary (big charts)"
                      }
                    >
                      {collapsed ? "⊞ Expand all" : "⊟ Collapse all"}
                    </button>
                  )}
                  {tab === "steps" && scope !== MACHINE && (
                    <button
                      className={tableBelow ? "on" : ""}
                      onClick={() => setTableBelow((v) => !v)}
                      data-testid="table-below"
                      title="Show the step table under the chart"
                    >
                      ▤ Table
                    </button>
                  )}
                  {tab === "steps" && scope !== MACHINE && (
                    <button
                      onClick={arrange}
                      data-testid="arrange"
                      title="Put the step boxes in one column per device, rows following the flow"
                    >
                      ▦ Arrange
                    </button>
                  )}
                  {tab === "steps" && (
                    <button
                      onClick={renumber}
                      data-testid="renumber"
                      title={
                        scope === MACHINE
                          ? "Renumber the steps of every subsystem in chart order"
                          : "Renumber this subsystem's steps in chart order"
                      }
                    >
                      ⇅ Renumber steps
                    </button>
                  )}
                  <PasteButton onPasted={(k) => setTab(k === "steps" ? "steps" : "devices")} />
                  <button
                    onClick={subsystemButton}
                    data-testid="add-subsystem"
                    title={
                      tab === "steps" && scope === MACHINE
                        ? "Add a subsystem"
                        : "Open the machine overview (click again there to add a subsystem)"
                    }
                  >
                    + Subsystem
                  </button>
                  <button onClick={addBuffer} data-testid="add-buffer">
                    + Buffer
                  </button>
                </>
              ) : (
                <>
                  <button className={scope === MACHINE ? "on" : ""} onClick={() => setScope(MACHINE_OPEN)} data-testid="scope-machine">
                    ⊞ Machine
                  </button>
                  <button className={scope !== MACHINE ? "on" : ""} onClick={() => setScope("")} data-testid="scope-steps">
                    Steps
                  </button>
                  <span className="grow" />
                  {tab === "devices" && (
                    <button
                      className={devTableBelow ? "on" : ""}
                      onClick={() => setDevTableBelow((v) => !v)}
                      data-testid="dev-table-below"
                      title="Show the device table under the diagram (settings in the side panel)"
                    >
                      ▤ Table
                    </button>
                  )}
                  {tab === "devices" && (
                    <button
                      onClick={arrangeDevices}
                      data-testid="arrange-devices"
                      title="Lay out the device diagram: no overlaps, lines kept out of boxes"
                    >
                      ▦ Arrange
                    </button>
                  )}
                  {tab === "steps" && scope !== MACHINE && (
                    <button
                      className={collapsed ? "on" : ""}
                      onClick={() => setCollapsed((v) => !v)}
                      data-testid="collapse-all"
                      title={
                        collapsed
                          ? "Show each step's actions again"
                          : "Show each step as its header only, with a one-line summary (big charts)"
                      }
                    >
                      {collapsed ? "⊞ Expand all" : "⊟ Collapse all"}
                    </button>
                  )}
                  {tab === "steps" && scope !== MACHINE && (
                    <button
                      className={tableBelow ? "on" : ""}
                      onClick={() => setTableBelow((v) => !v)}
                      data-testid="table-below"
                      title="Show the step table under the chart"
                    >
                      ▤ Table
                    </button>
                  )}
                  {tab === "steps" && scope !== MACHINE && (
                    <button
                      onClick={arrange}
                      data-testid="arrange"
                      title="Put the step boxes in one column per device, rows following the flow"
                    >
                      ▦ Arrange
                    </button>
                  )}
                  {tab === "steps" && scope !== MACHINE && (
                    <button onClick={renumber} data-testid="renumber" title="Renumber the steps in chart order">
                      ⇅ Renumber steps
                    </button>
                  )}
                  <PasteButton onPasted={(k) => setTab(k === "steps" ? "steps" : "devices")} />
                  <button
                    onClick={subsystemButton}
                    data-testid="add-subsystem"
                    title={
                      tab === "steps" && scope === MACHINE
                        ? "Split the machine into subsystems that run at the same time (stations, cells), handing parts over through buffers"
                        : "Open the machine overview (click again there to add a subsystem)"
                    }
                  >
                    + Subsystem
                  </button>
                </>
              )}
            </div>
          )}
          {tab === "steps" && scope === MACHINE && project.subsystems.length > 0 && (
            <ReactFlowProvider key={`m${store.docId}`}>
              <MachineChart />
            </ReactFlowProvider>
          )}
          {tab === "steps" && scope === MACHINE && !project.subsystems.length && (
            <div className="banner" data-testid="machine-empty">
              <p>
                <b>Machine overview.</b> This machine is one sequence of {project.steps.length} step{project.steps.length === 1 ? "" : "s"},
                with no subsystems.
              </p>
              <p className="small">
                Press <b>+ Subsystem</b> again to split it: the steps so far become subsystem "Main", and a new subsystem is added that runs
                at the same time. Parts move between subsystems through buffers. Or go back to the{" "}
                <button className="link" onClick={() => setScope("")}>
                  steps
                </button>
                .
              </p>
            </div>
          )}
          {tab === "steps" && scope !== MACHINE && (
            <div className="chart-split">
              <div className="chart-part">
                {project.steps.some((x) => !scope || x.subsystem === scope) ? (
                  <ReactFlowProvider key={`s${store.docId}:${scope}`}>
                    <StepChart onSelectionIds={setSelectedSteps} timings={timings} collapsed={collapsed} />
                  </ReactFlowProvider>
                ) : (
                  <div className="banner">This subsystem has no steps yet. Press + Step.</div>
                )}
              </div>
              {tableBelow && (
                <>
                  <div
                    className="divider"
                    title="Drag to resize"
                    onMouseDown={(e) => {
                      const y0 = e.clientY;
                      const h0 = tableHeight;
                      const onMove = (m: MouseEvent) =>
                        setTableHeight(Math.max(120, Math.min(window.innerHeight - 260, h0 - (m.clientY - y0))));
                      const onUp = () => {
                        window.removeEventListener("mousemove", onMove);
                        window.removeEventListener("mouseup", onUp);
                      };
                      window.addEventListener("mousemove", onMove);
                      window.addEventListener("mouseup", onUp);
                      e.preventDefault();
                    }}
                  />
                  <div className="table-part" style={{ height: tableHeight }}>
                    <StepTable split onImport={importExcel} onExport={exportExcel} timings={timings} />
                  </div>
                </>
              )}
            </div>
          )}
          {tab === "table" && <StepTable onImport={importExcel} onExport={exportExcel} timings={timings} />}
          {tab === "devices" && (
            <div className="chart-split">
              <div className="chart-part">
                <ReactFlowProvider key={`d${store.docId}:${scope}`}>
                  <DeviceDiagram onSelectionIds={setSelectedBlocks} />
                </ReactFlowProvider>
              </div>
              {devTableBelow && (
                <>
                  <div
                    className="divider"
                    title="Drag to resize"
                    onMouseDown={(e) => {
                      const y0 = e.clientY;
                      const h0 = tableHeight;
                      const onMove = (m: MouseEvent) =>
                        setTableHeight(Math.max(120, Math.min(window.innerHeight - 260, h0 - (m.clientY - y0))));
                      const onUp = () => {
                        window.removeEventListener("mousemove", onMove);
                        window.removeEventListener("mouseup", onUp);
                      };
                      window.addEventListener("mousemove", onMove);
                      window.addEventListener("mouseup", onUp);
                      e.preventDefault();
                    }}
                  />
                  <div className="table-part" style={{ height: tableHeight }}>
                    <DeviceTable />
                  </div>
                </>
              )}
            </div>
          )}
          {tab === "live" &&
            (run && !running ? (
              <>
                {stale && <div className="banner warn">The machine has changed since this run. Press Run again to see it live.</div>}
                <LiveView key={run.id} project={run.forProject} report={run.report} time={liveTime} setTime={setLiveTime} />
              </>
            ) : (
              <div className="banner">
                {running ? "Simulating…" : "Press Run (F5), then watch the machine here: active steps, devices moving, buffers filling."}
              </div>
            ))}
          {tab === "results" && (
            <div className="results">
              {running && <div className="banner">Simulating min, typical and max…</div>}
              {!running && !run && <div className="banner">Press Run (F5) to simulate this machine.</div>}
              {run && (
                <>
                  <div className="results-bar">
                    {stale && <span className="warn">The machine has changed since this run. Press Run again.</span>}
                    {analysing !== undefined && (
                      <span className="muted" data-testid="analysing">
                        Working out what to speed up… {analysing}%
                      </span>
                    )}
                    <span className="grow" />
                    <button onClick={() => env.api.saveReport(run.html, fileStem(run.forProject.name))}>Save report as web page…</button>
                  </div>
                  <iframe
                    title="report"
                    srcDoc={run.html}
                    sandbox="allow-scripts"
                    data-testid="report"
                    onLoad={(e) => liveTime > 0 && e.currentTarget.contentWindow?.postMessage({ atsSetTime: liveTime }, "*")}
                  />
                </>
              )}
            </div>
          )}
        </div>
        <section className={`problems ${problemsOpen ? "open" : ""}`} data-testid="problems">
          <div className="problems-head" onClick={() => setProblemsOpen(!problemsOpen)}>
            Problems: <span className={errorCount ? "bad" : "ok"}>{errorCount} error(s)</span>, {warnCount} warning(s){" "}
            {problemsOpen ? "▾" : "▸"}
            {(problems.issues.length > 0 || problems.findings.length > 0) && (
              <button
                className="copybtn"
                title="Copy every problem as text"
                data-testid="copy-problems"
                onClick={(e) => {
                  e.stopPropagation();
                  const text = [
                    ...problems.issues.map((i) => `${i.severity.toUpperCase()}: ${i.where}: ${i.message}`),
                    ...problems.findings.map((f) =>
                      [`${f.severity.toUpperCase()}: ${f.title}`, ...f.lines.map((l) => `    ${l}`)].join("\n"),
                    ),
                  ].join("\n");
                  void copyText(text).then((ok) =>
                    notify(ok ? "Copied all problems to the clipboard." : "Could not copy to the clipboard.", ok ? "info" : "warn"),
                  );
                }}
              >
                📋 Copy all
              </button>
            )}
          </div>
          {problemsOpen && (
            <div className="problems-list">
              {problems.issues.map((i, k) => (
                <div key={`i${k}`} className={`prob ${i.severity}`} onClick={() => goTo(i.where)}>
                  <b>{i.where}</b>: {i.message}
                  <CopyButton text={`${i.severity.toUpperCase()}: ${i.where}: ${i.message}`} />
                </div>
              ))}
              {problems.findings.map((f, k) => (
                <details key={`f${k}`} className={`prob ${f.severity}`}>
                  <summary>
                    {f.title}
                    <CopyButton text={[`${f.severity.toUpperCase()}: ${f.title}`, ...f.lines.map((l) => `    ${l}`)].join("\n")} />
                  </summary>
                  {f.lines.map((l, j) => (
                    <div key={j} className="small">
                      {l}
                    </div>
                  ))}
                </details>
              ))}
              {!problems.issues.length && !problems.findings.length && <div className="muted">No problems found.</div>}
            </div>
          )}
        </section>
      </main>

      <aside className="inspector">
        <Inspector />
      </aside>

      <footer className="status">
        <span>{path ?? "not saved yet"}</span>
        <span className="grow" />
        {store.message && (
          <span className={`msg ${store.message.tone}`} data-testid="message">
            {store.message.text}
          </span>
        )}
        <span className="grow" />
        <span>v{env.appVersion}</span>
      </footer>

      {modal && <Modal spec={modal} />}
    </div>
  );

  function goTo(where: string) {
    const step = /steps\[\d+\]\s+([A-Za-z][A-Za-z0-9_]*)/.exec(where);
    const block = /blocks\[\d+\]\s+([A-Za-z][A-Za-z0-9_]*)/.exec(where);
    const sig = /signals\.([A-Za-z][A-Za-z0-9_]*)/.exec(where);
    if (step && project.steps.some((s) => s.id === step[1])) {
      setTab("steps");
      select({ kind: "step", id: step[1]! });
    } else if (block && project.blocks.some((b) => b.id === block[1])) {
      setTab("devices");
      select({ kind: "block", id: block[1]! });
    } else if (sig && project.signals[sig[1]!]) {
      setTab("devices");
      select({ kind: "signal", id: sig[1]! });
    }
  }
}

/** Puts text on the clipboard (with a fallback for when the clipboard API is not allowed). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

/** A small copy button for one problem: copies its whole text, with the explanation lines. */
function CopyButton(props: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="copybtn"
      title="Copy this problem as text"
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        void copyText(props.text).then((ok) => {
          setDone(ok);
          window.setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? "✓ copied" : "📋"}
    </button>
  );
}

/** Shown while something is on the clipboard: pastes into the subsystem shown (or selected). */
function PasteButton(props: { onPasted: (kind: "steps" | "blocks") => void }) {
  const ops = useClipOps();
  const { project } = useStore();
  if (!ops.clip) return null;
  const n = ops.clip.items.length;
  const what = ops.clip.kind === "steps" ? `step${n > 1 ? "s" : ""}` : `device${n > 1 ? "s" : ""}`;
  const to = ops.target();
  const where = project.subsystems.length
    ? to
      ? ` into ${project.subsystems.find((x) => x.id === to)?.name ?? to}`
      : " (open or select a subsystem to choose where)"
    : "";
  return (
    <button
      onClick={() => {
        const k = ops.paste();
        if (k) props.onPasted(k);
      }}
      data-testid="paste"
      title={`${ops.clip.cut ? "Move" : "Paste a copy of"} the ${what}${where} (Ctrl+V)`}
    >
      📋 Paste {n} {what}
      {ops.clip.cut ? " (cut)" : ""}
      {to ? ` → ${project.subsystems.find((x) => x.id === to)?.name ?? to}` : ""}
    </button>
  );
}

function isTyping() {
  const el = document.activeElement;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");
}

function Modal({ spec }: { spec: ModalSpec }) {
  const [input, setInput] = useState(spec.input ?? "");
  const done = (button: string) => spec.resolve({ button, ...(spec.input !== undefined ? { input } : {}) });
  return (
    <div className="modal-back">
      <div className="modal" role="dialog" data-testid="modal">
        <h3>{spec.title}</h3>
        {spec.body && <div className="modal-body">{spec.body}</div>}
        {spec.input !== undefined && (
          <input
            autoFocus
            value={input}
            data-testid="modal-input"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && done(spec.buttons.find((b) => b.primary)?.value ?? "ok")}
          />
        )}
        {spec.choices && (
          <div className="choices">
            {spec.choices.map((c) => (
              <button key={c.value} onClick={() => done(c.value)} data-testid={`choice-${c.label}`}>
                {c.label}
              </button>
            ))}
          </div>
        )}
        <div className="btnrow right">
          {spec.buttons.map((b) => (
            <button key={b.value} className={b.primary ? "primary" : ""} onClick={() => done(b.value)}>
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ProblemList({ items }: { items: string[] }) {
  return (
    <ul className="problem-list small">
      {items.slice(0, 30).map((t, i) => (
        <li key={i}>{t}</li>
      ))}
      {items.length > 30 && <li>… and {items.length - 30} more</li>}
    </ul>
  );
}
