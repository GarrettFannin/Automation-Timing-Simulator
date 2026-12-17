import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { parse } from "yaml";
import { ProjectFile } from "../../src/schema/project.js";
import { validateProject } from "../../src/validateProject.js";
import { checkLogic, type Finding } from "../../src/analysis/logic.js";
import { analyze } from "../../src/analysis/sensitivity.js";
import { simulateAllModes, type SimulationReport } from "../../src/engine/results.js";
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
import { useStore } from "./store.js";

type Tab = "steps" | "devices" | "results";

interface ModalSpec {
  title: string;
  body?: React.ReactNode;
  input?: string;
  choices?: { label: string; value: string }[];
  buttons: { label: string; value: string; primary?: boolean }[];
  resolve: (r: { button: string; input?: string }) => void;
}

interface RunResult {
  html: string;
  forProject: ProjectFile;
  report: SimulationReport;
  findings: Finding[];
}

const fileStem = (name: string) => name.replace(/[^A-Za-z0-9 _.-]/g, "").trim().replace(/\s+/g, "-") || "machine";

export function App() {
  const store = useStore();
  const { env, project, update, select, notify, load, markSaved, path, dirty } = store;
  const [tab, setTab] = useState<Tab>("steps");
  const [modal, setModal] = useState<ModalSpec | undefined>();
  const [selectedSteps, setSelectedSteps] = useState<string[]>([]);
  const [run, setRun] = useState<RunResult | undefined>();
  const [running, setRunning] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(true);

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
  const errorCount = problems.issues.filter((i) => i.severity === "error").length + problems.findings.filter((f) => f.severity === "error").length;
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
        decision = { canOpen: false, message: `The file says it was saved with "${savedWith}", which is not a version this app understands.` };
      }
      if (!decision.canOpen) {
        await ask({ title: "Newer file", body: decision.message, buttons: [{ label: "OK", value: "ok", primary: true }] });
        return;
      }
      if (decision.fileIsNewerRevision) notify(`This file was saved with v${savedWith}, a newer revision of this app. It opens normally.`, "warn");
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
    setRun(undefined);
    setTab("steps");
  };

  const open = async () => {
    if (!(await confirmDiscard())) return;
    const f = await env.api.openProject();
    if (f) await openText(f.path, f.text);
  };

  const openSample = async () => {
    if (!(await confirmDiscard())) return;
    const samples = await env.api.listSamples();
    const r = await ask({
      title: "Open an example machine",
      choices: samples.map((s) => ({ label: s.path.split(/[\\/]/).pop()!.replace(".atsproj.yaml", ""), value: s.path })),
      buttons: [{ label: "Cancel", value: "cancel" }],
    });
    const s = samples.find((x) => x.path === r.button);
    if (s) await openText(s.path, s.text);
  };

  const newMachine = async () => {
    if (!(await confirmDiscard())) return;
    load(newProject("New machine", env.config, env.appVersion), undefined, undefined);
    setRun(undefined);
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
    const bottom = project.blocks.reduce((m, b, i) => Math.max(m, blockPos(b, i).y + 230), 40);
    const b = placeBlock(d, env.config, project.blocks.map((x) => x.id), { x: 40, y: project.blocks.length ? bottom : 40 });
    update((p) => void p.blocks.push(b));
    setTab("devices");
    select({ kind: "block", id: b.id });
    notify(`Placed ${b.id} with today's company default values written in full.`);
  };

  const addStep = () => {
    const bottom = project.steps.reduce((m, s, i) => Math.max(m, stepPos(s, i).y + 130), 30);
    const s = newStep(project, { x: 40, y: bottom });
    update((p) => void p.steps.push(s));
    setTab("steps");
    select({ kind: "step", id: s.id });
  };

  const addSignal = () => {
    const b = project.blocks[0];
    if (!b) return notify("Place a device first: a signal is built from device states.", "warn");
    const name = uniqueId("Signal", Object.keys(project.signals));
    update((p) => void (p.signals[name] = { block: b.id, is: store.def(b.type)?.initialState ?? "state" }));
    setTab("devices");
    select({ kind: "signal", id: name });
  };

  const addRule = () => {
    const b = project.blocks[0];
    if (!b) return notify("Place a device first: a rule is built from device states and positions.", "warn");
    const name = uniqueId("Rule", project.rules.map((r) => r.name));
    update((p) => void p.rules.push({ name, never: { block: b.id, is: store.def(b.type)?.initialState ?? "state" } }));
    setTab("devices");
    select({ kind: "rule", index: project.rules.length });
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
    update(() => result.project);
    notify(result.renamed.length ? `Inserted ${tpl.name}. Renamed to avoid clashes: ${result.renamed.join(", ")}` : `Inserted ${tpl.name}.`);
  };

  // ------------------------------------------------------------ simulate
  const simulateNow = () => {
    if (errorCount && problems.issues.some((i) => i.severity === "error")) {
      setProblemsOpen(true);
      return notify("Fix the errors listed under Problems before running.", "error");
    }
    setRunning(true);
    setTab("results");
    const snapshot = project;
    window.setTimeout(() => {
      try {
        const report = simulateAllModes(snapshot, env.library);
        const findings = checkLogic(snapshot, env.library);
        const analysis = analyze(snapshot, env.library, { samples: 200 });
        const html = renderHtml(snapshot, env.library, report, findings, analysis, env.appVersion);
        setRun({ html, forProject: snapshot, report, findings });
      } catch (e) {
        notify(`Simulation failed: ${(e as Error).message}`, "error");
      } finally {
        setRunning(false);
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
  useEffect(() => env.api.setDirty(dirty), [dirty, env]);
  useEffect(() => {
    document.title = `${dirty ? "● " : ""}${project.name} – Automation Timing Simulator ${env.appVersion}`;
  }, [dirty, project.name, env.appVersion]);

  const stale = run && run.forProject !== project;
  const categories = useMemo(() => {
    const m = new Map<string, BlockDefinition[]>();
    for (const d of env.library.blocks.values()) m.set(d.category, [...(m.get(d.category) ?? []), d]);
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
        <button className="primary" onClick={simulateNow} disabled={running} data-testid="run">
          {running ? "Running…" : "▶ Run (F5)"}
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
              <button key={`${d.type}@${d.version}`} className={`pal cat-${cat}`} title={d.description} onClick={() => addBlock(d)} data-testid={`palette-${d.type}`}>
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
          {(["steps", "devices", "results"] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)} data-testid={`tab-${t}`}>
              {t === "steps" ? "Step chart" : t === "devices" ? "Devices & interlocks" : `Results${stale ? " (out of date)" : ""}`}
            </button>
          ))}
        </nav>
        <div className="canvas">
          {tab === "steps" && (
            <ReactFlowProvider key={`s${store.docId}`}>
              <StepChart onSelectionIds={setSelectedSteps} />
            </ReactFlowProvider>
          )}
          {tab === "devices" && (
            <ReactFlowProvider key={`d${store.docId}`}>
              <DeviceDiagram />
            </ReactFlowProvider>
          )}
          {tab === "results" && (
            <div className="results">
              {running && <div className="banner">Simulating min, typical and max, then the speed-up and spread analysis…</div>}
              {!running && !run && <div className="banner">Press Run (F5) to simulate this machine.</div>}
              {run && (
                <>
                  <div className="results-bar">
                    {stale && <span className="warn">The machine has changed since this run. Press Run again.</span>}
                    <span className="grow" />
                    <button onClick={() => env.api.saveReport(run.html, fileStem(run.forProject.name))}>Save report as web page…</button>
                  </div>
                  <iframe title="report" srcDoc={run.html} sandbox="allow-scripts" data-testid="report" />
                </>
              )}
            </div>
          )}
        </div>
        <section className={`problems ${problemsOpen ? "open" : ""}`} data-testid="problems">
          <div className="problems-head" onClick={() => setProblemsOpen(!problemsOpen)}>
            Problems: <span className={errorCount ? "bad" : "ok"}>{errorCount} error(s)</span>, {warnCount} warning(s) {problemsOpen ? "▾" : "▸"}
          </div>
          {problemsOpen && (
            <div className="problems-list">
              {problems.issues.map((i, k) => (
                <div key={`i${k}`} className={`prob ${i.severity}`} onClick={() => goTo(i.where)}>
                  <b>{i.where}</b>: {i.message}
                </div>
              ))}
              {problems.findings.map((f, k) => (
                <details key={`f${k}`} className={`prob ${f.severity}`}>
                  <summary>{f.title}</summary>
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
    const step = /steps\[\d+\]\s+([a-z][a-z0-9_]*)/.exec(where);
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
