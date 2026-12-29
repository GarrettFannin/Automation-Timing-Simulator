import { useEffect, useMemo, useRef, useState } from "react";
import {
  type ColKey,
  COLUMNS,
  RUN_COLUMNS,
  type Row,
  addActionTo,
  column,
  deleteRows,
  insertStep,
  parseTsv,
  pasteCells,
  removeSteps,
  setCell,
  setUnknownDevice,
  tableRows,
  toTsv,
} from "../../src/edit/stepTable.js";
import { definitionFor, validateProject } from "../../src/validateProject.js";
import { cleanId, isUntitled, placeBlock } from "../../src/edit/model.js";
import type { StepTiming } from "../../src/engine/waits.js";
import { MACHINE, useStore } from "./store.js";

/**
 * The step table: the same steps as the step chart, one row per action, typed into like a spreadsheet.
 * Arrows / Tab / Enter move, typing or F2 edits, Delete clears, Ctrl+C / Ctrl+V copy and paste cells (also from and
 * to Excel). Selecting a row selects the step everywhere (side panel, chart).
 */
/** Columns the app fills in (from the flow or the last run): their own colour. */
const CALC: ColKey[] = ["no", "start", "waited", "ran", "late"];

export interface TableTimings {
  map: Map<string, StepTiming>;
  /** the machine changed since the run */
  stale: boolean;
}

export function StepTable(props: { onImport: () => void; onExport: () => void; split?: boolean; timings?: TableTimings }) {
  const { project, update, select, selectOnly, selection, notify, scope, env } = useStore();
  const library = env.library;
  const sub = project.subsystems.length && scope !== MACHINE && scope ? scope : undefined;
  const stepIds = useMemo(() => project.steps.filter((s) => !sub || s.subsystem === sub).map((s) => s.id), [project.steps, sub]);
  const timings = props.timings;
  // sort by start time (from the last run); the list order itself does not change
  const [byTime, setByTime] = useState(() => {
    try {
      return localStorage.getItem("ats.tableByTime") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("ats.tableByTime", byTime ? "1" : "0");
    } catch {
      /* not kept */
    }
  }, [byTime]);
  const sorted = byTime && !!timings;
  const orderIds = useMemo(() => {
    if (!sorted) return stepIds;
    const t = (id: string) => timings!.map.get(id)?.startMs ?? Infinity;
    return stepIds
      .map((id, i) => ({ id, i }))
      .sort((a, b) => t(a.id) - t(b.id) || a.i - b.i)
      .map((x) => x.id);
  }, [stepIds, sorted, timings]);
  // a new action row (+ Action, or a device typed on a step with no actions): kept here until both Device and
  // Action are chosen, then added to the step; nothing is filled in for the user
  // a device name typed that is not in the machine: offer to create it (the user picks the type)
  const [creating, setCreating] = useState<{ step: string; action: number; name: string; type: string } | undefined>();
  const [pending, setPending] = useState<Map<string, { device?: string; action?: string; extra: boolean }>>(new Map());
  const rows = useMemo(() => {
    const base0 = tableRows(project, library, orderIds);
    const base: Row[] = [];
    for (let i = 0; i < base0.length; i++) {
      const r = base0[i]!;
      const pd = pending.get(r.step);
      base.push(pd && !pd.extra && r.action < 0 ? { ...r, cells: { ...r.cells, device: pd.device ?? "", action: pd.action ?? "" } } : r);
      const last = base0[i + 1]?.step !== r.step;
      if (last && pd?.extra)
        base.push({
          ...r,
          first: false,
          action: -2,
          needsTarget: false,
          timed: false,
          cells: {
            ...Object.fromEntries(Object.keys(r.cells).map((k) => [k, ""])),
            device: pd.device ?? "",
            action: pd.action ?? "",
          } as Row["cells"],
        });
    }
    if (!timings) return base;
    return base.map((r) => {
      const t = timings.map.get(r.step);
      if (!t) return r;
      // this action in the run: how long it ran, how late after its step it started (and why)
      const a = r.action >= 0 ? t.actions[r.action] : undefined;
      const ran = a?.runMs !== undefined ? (Math.round(a.runMs / 100) / 10).toFixed(1) : "";
      const late = a && a.runMs !== undefined && a.waitMs >= 50 ? (Math.round(a.waitMs / 100) / 10).toFixed(1) : "";
      const run = { ran, late, lateWhy: a?.why };
      if (!r.first) return { ...r, ...run, cells: { ...r.cells, ran, late } };
      const waited = [t.waitedFor + (t.extraMs > 0 ? ` (+${(t.extraMs / 1000).toFixed(1)} s)` : ""), ...t.then].join("; then ");
      const took = t.doneMs !== undefined ? ` · the step took ${(Math.round((t.doneMs - t.startMs) / 100) / 10).toFixed(1)} s` : "";
      return { ...r, ...run, took, cells: { ...r.cells, start: (Math.round(t.startMs / 100) / 10).toFixed(1), waited, ran, late } };
    });
  }, [project, library, orderIds, timings, pending]);
  // problems the file check finds, by cell (yellow)
  const issues = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of validateProject(project, library, env.config, env.appVersion)) {
      if (i.severity !== "error") continue;
      const w = /^steps\[\d+\] (\S+)(?: > (startWhen|completesWhen|actions\[(\d+)\](?: > (time|startWhen))?))?/.exec(i.where);
      if (!w) continue;
      const [, id, part, ai, sub2] = w;
      if (part === "startWhen") m.set(`${id}:-1:startsWhen`, i.message);
      else if (ai !== undefined) {
        const key2 =
          sub2 === "time"
            ? "time"
            : /no block named/.test(i.message)
              ? "device"
              : /has no action/.test(i.message)
                ? "action"
                : /target|position/.test(i.message)
                  ? "to"
                  : "device";
        m.set(`${id}:${ai}:${key2}`, i.message);
      }
    }
    return m;
  }, [project, library, env]);
  const cols = useMemo(
    () =>
      COLUMNS.filter(
        (c) => (c.key !== "subsystem" || (project.subsystems.length && !sub)) && (!RUN_COLUMNS.includes(c.key) || timings),
      ).map((c) => c.key),
    [project.subsystems.length, sub, !!timings],
  );

  // start on the selected step, if there is one
  const [cur, setCur] = useState(() => {
    const i = selection.kind === "step" ? rows.findIndex((x) => x.step === selection.id) : -1;
    return { r: Math.max(0, i), c: cols.indexOf("id") };
  });
  const [anchor, setAnchor] = useState<{ r: number; c: number } | undefined>();
  const [edit, setEdit] = useState<{ text: string } | undefined>();
  const grid = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  // the step the cursor was on: opening the table does not change the selection
  const lastStep = useRef<string | undefined>(rows[cur.r]?.step);
  useEffect(() => {
    grid.current?.querySelector(`[data-row="${cur.r}"]`)?.scrollIntoView({ block: "center" });
  }, []);

  // the last row is an empty one: typing or pasting there adds steps
  const r0 = Math.min(cur.r, rows.length);
  const ghost = r0 === rows.length;
  const row = rows[r0];
  const key = cols[cur.c] ?? "id";

  // keep the cursor inside the table when rows go away
  useEffect(() => {
    if (cur.r > rows.length) setCur((c) => ({ ...c, r: rows.length }));
  }, [rows.length, cur.r]);

  // the cursor's step is the selected step (side panel, chart); a step picked elsewhere moves the cursor
  // all the steps on the selected rows are selected on the chart too (only those), which zooms to them
  // Ctrl+click adds or removes single steps (picks); otherwise the rows from the anchor to the cursor
  const [picks, setPicks] = useState<string[] | null>(null);
  const pickedSteps = useMemo(() => {
    if (picks) return picks.filter((id) => rows.some((x) => x.step === id));
    const a = anchor ? Math.min(anchor.r, r0) : r0;
    const b = anchor ? Math.max(anchor.r, r0) : r0;
    return [...new Set(rows.slice(a, b + 1).map((x) => x.step))];
  }, [rows, anchor, r0, picks]);
  const pickKey = [...pickedSteps].sort().join(",");
  const many = pickedSteps.length > 1 ? new Set(pickedSteps) : undefined;
  // boxes picked on the chart (Shift / Ctrl): the same rows are picked here, without zooming the chart
  const chartPickAt = useRef(0);
  const tablePickAt = useRef(0);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ kind: string; ids: string[] }>).detail;
      if (d.kind !== "step") return;
      if (Date.now() - tablePickAt.current < 400) return; // the chart following this table, not a pick on the chart
      const key = [...d.ids].sort().join(",");
      if (key === lastPick.current) return;
      chartPickAt.current = Date.now();
      lastPick.current = key;
      setAnchor(undefined);
      setPicks(d.ids.length > 1 ? d.ids : null);
    };
    window.addEventListener("ats:chart-picks", on);
    return () => window.removeEventListener("ats:chart-picks", on);
  }, []);
  const lastPick = useRef(pickKey);
  // a click on a row picks it again (selects it alone on the chart, zooms to it) even if the cursor was there
  const [clickN, setClickN] = useState(0);
  const lastClick = useRef(0);
  useEffect(() => {
    const clicked = clickN !== lastClick.current;
    lastClick.current = clickN;
    if (!row || (!clicked && row.step === lastStep.current && pickKey === lastPick.current)) return;
    lastStep.current = row.step;
    lastPick.current = pickKey;
    if (!clicked && Date.now() - chartPickAt.current < 500) return; // the chart already shows it
    tablePickAt.current = Date.now();
    selectOnly(pickedSteps, { kind: "step", id: row.step }, { fit: true });
  }, [row?.step, pickKey, clickN]);
  useEffect(() => {
    if (selection.kind !== "step" || selection.id === row?.step) return;
    const i = rows.findIndex((x) => x.step === selection.id);
    if (i >= 0) {
      lastStep.current = selection.id;
      if (Date.now() - chartPickAt.current > 500) lastPick.current = selection.id; // picked on the chart: no zoom
      // on the step's own cell (Step column), whatever column the cursor was in
      const ci = Math.max(0, cols.indexOf("id"));
      setCur({ r: i, c: ci });
      setTimeout(() => grid.current?.querySelector(`[data-cell="${i}:${ci}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }), 0);
      setAnchor(undefined);
      grid.current?.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }, [selection]);

  useEffect(() => {
    if (edit) inputRef.current?.focus();
  }, [!!edit]);

  const editable = (r: Row | undefined, k: ColKey) => {
    if (!r) return false;
    const c = column(k);
    if (c.readOnly) return false;
    if (c.step && !r.first) return false;
    if (k === "action" && r.action < 0) return !!r.cells.device && project.blocks.some((b) => b.id === r.cells.device);
    if (["to", "time", "min", "max", "does"].includes(k) && r.action < 0) return false;
    if (k === "to" && !r.needsTarget) return false;
    if (["time", "min", "max"].includes(k) && !r.timed) return false;
    return true;
  };

  const apply = (r: Row, k: ColKey, text: string): boolean => {
    if (r.action < 0 && (k === "device" || k === "action")) return applyPending(r, k, text);
    if (k === "device" && text.trim() && !project.blocks.some((b) => b.id.toLowerCase() === text.trim().toLowerCase())) {
      const res2 = setUnknownDevice(project, r.step, r.action, text.trim());
      if (res2.error) {
        notify(res2.error, "error");
        return false;
      }
      update(() => res2.project);
      setCreating({ step: r.step, action: r.action, name: cleanId(text.trim(), "block"), type: "" });
      return true;
    }
    const res = setCell(project, library, r.step, k === "device" && r.action < 0 ? -1 : r.action, k, text);
    if (res.error) {
      notify(res.error, "error");
      return false;
    }
    if (res.project !== project) update(() => res.project);
    if (res.renamedTo) {
      lastStep.current = res.renamedTo;
      select({ kind: "step", id: res.renamedTo });
    }
    return true;
  };

  /** Device or Action on a new action row: the action is added once both are chosen. */
  const applyPending = (r: Row, k: "device" | "action", text: string): boolean => {
    const was = pending.get(r.step) ?? { extra: r.action === -2 };
    const next = { ...was };
    const t = text.trim();
    if (k === "device") {
      if (!t) delete next.device;
      else {
        const b = project.blocks.find((x) => x.id.toLowerCase() === t.toLowerCase());
        next.device = b ? b.id : cleanId(t, "block");
        if (!b) setCreating({ step: r.step, action: r.action, name: next.device, type: "" });
      }
      if (next.action && !(next.device && actionsOf(next.device).includes(next.action))) delete next.action;
    } else {
      if (!next.device || !project.blocks.some((b) => b.id === next.device)) return false;
      if (!t) delete next.action;
      else {
        const a = actionsOf(next.device).find((x) => x.toLowerCase() === t.toLowerCase());
        if (!a) {
          notify(`${next.device} has no action "${t}" (${actionsOf(next.device).join(", ")}).`, "error");
          return false;
        }
        next.action = a;
      }
    }
    const m = new Map(pending);
    if (next.device && next.action) {
      const res = addActionTo(project, library, r.step, next.device, next.action);
      if (res.error) {
        notify(res.error, "error");
        return false;
      }
      m.delete(r.step);
      setPending(m);
      update(() => res.project);
      return true;
    }
    m.set(r.step, next);
    setPending(m);
    return true;
  };

  const move = (dr: number, dc: number, extend = false) => {
    setPicks(null);
    if (extend && !anchor) setAnchor({ r: cur.r, c: cur.c });
    if (!extend) setAnchor(undefined);
    setCur((c) => {
      const r = Math.max(0, Math.min(rows.length, c.r + dr));
      const cc = Math.max(0, Math.min(cols.length - 1, c.c + dc));
      setTimeout(() => grid.current?.querySelector(`[data-cell="${r}:${cc}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }), 0);
      return { r, c: cc };
    });
  };

  const startEdit = (initial?: string) => {
    if (ghost) {
      if (column(key).readOnly || !["id", "description", "device", "startsWhen", "notes", "subsystem"].includes(key)) {
        if (initial !== undefined) notify("Start a new step with its Step, Description, Device or Starts when.");
        return;
      }
      setEdit({ text: initial ?? "" });
      return;
    }
    if (!row) return;
    if (key === "startsWhen" && row.complexStart && initial === undefined) {
      select({ kind: "step", id: row.step });
      notify(
        `The start condition of ${row.step} uses NOT, positions or mixed and / or: edit it in the side panel, or type simple text here to replace it.`,
      );
      return;
    }
    if (!editable(row, key)) {
      if (key === "action" && row.action < 0) notify("Choose the device first, then its action.");
      else if (column(key).step && !row.first) notify("Step columns are on the step's first row.");
      else if (["time", "min", "max"].includes(key) && row.action >= 0 && !row.timed)
        notify(`${row.cells.device}.${row.cells.action} takes the device's own time (set it on the device).`);
      return;
    }
    setEdit({ text: initial ?? (key === "id" && isUntitled(row.step) ? "" : row.cells[key]) });
  };

  /** A new step from what was typed in the empty last row. */
  const addFromGhost = (k: ColKey, text: string): boolean => {
    if (!text.trim()) return true;
    const after = stepIds[stepIds.length - 1];
    const ins = insertStep(project, after, k === "id" ? text : undefined, sub ?? project.subsystems[0]?.id);
    let p = ins.project;
    if (k === "device") {
      const b = p.blocks.find((x) => x.id.toLowerCase() === text.trim().toLowerCase());
      const dev = b ? b.id : cleanId(text.trim(), "block");
      setPending(new Map(pending).set(ins.id, { device: dev, extra: false }));
      if (!b) setCreating({ step: ins.id, action: -1, name: dev, type: "" });
    } else if (k !== "id") {
      const res = setCell(p, library, ins.id, -1, k, text);
      if (res.error) {
        notify(res.error, "error");
        return false;
      }
      p = res.project;
    }
    update(() => p);
    lastStep.current = ins.id;
    select({ kind: "step", id: ins.id });
    return true;
  };

  const commit = (dr: number, dc: number) => {
    if (edit && ghost) {
      if (!addFromGhost(key, edit.text)) return;
      setEdit(undefined);
      grid.current?.focus();
      move(dr > 0 ? 0 : dr, dc);
      return;
    }
    if (!edit || !row) return;
    const shown = key === "id" && isUntitled(row.step) ? "" : row.cells[key];
    const ok = edit.text === shown || apply(row, key, edit.text);
    if (!ok) return;
    setEdit(undefined);
    grid.current?.focus();
    move(dr, dc);
  };

  const range = () => {
    const a = anchor ?? cur;
    return { r1: Math.min(a.r, cur.r), r2: Math.max(a.r, cur.r), c1: Math.min(a.c, cur.c), c2: Math.max(a.c, cur.c) };
  };
  const inRange = (r: number, c: number) => {
    const g = range();
    return r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2;
  };
  const rangeText = () => {
    const g = range();
    return toTsv(rows.slice(g.r1, Math.min(g.r2, rows.length - 1) + 1).map((r) => cols.slice(g.c1, g.c2 + 1).map((k) => r.cells[k])));
  };
  const clearRange = () => {
    const g = range();
    let p = project;
    const problems: string[] = [];
    // bottom up, right to left: clearing a device removes its row
    for (let r = g.r2; r >= g.r1; r--)
      for (let c = g.c2; c >= g.c1; c--) {
        const rw = rows[r];
        const k = cols[c]!;
        if (!rw) continue;
        if (!editable(rw, k) || k === "id" || !rw.cells[k]) continue;
        const res = setCell(p, library, rw.step, rw.action, k, "");
        if (res.error) problems.push(res.error);
        else p = res.project;
      }
    if (p !== project) update(() => p);
    if (problems.length) notify(problems[0]!, "warn");
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (edit) return;
    const k = e.key;
    if (k === "ArrowDown") move(1, 0, e.shiftKey);
    else if (k === "ArrowUp") move(-1, 0, e.shiftKey);
    else if (k === "ArrowRight") move(0, 1, e.shiftKey);
    else if (k === "ArrowLeft") move(0, -1, e.shiftKey);
    else if (k === "Tab") move(0, e.shiftKey ? -1 : 1);
    else if (k === "Enter" || k === "F2") startEdit();
    else if ((k === "-" && (e.ctrlKey || e.metaKey)) || (k === "Delete" && e.shiftKey)) deleteRow();
    else if (k === "Delete" || k === "Backspace") clearRange();
    else if (k === "Escape") {
      setAnchor(undefined);
      return;
    } else if (k === "Home") setCur((c) => ({ ...c, c: 0 }));
    else if (k === "End") setCur((c) => ({ ...c, c: cols.length - 1 }));
    else if (k === "F3") jumpMatch(e.shiftKey ? -1 : 1);
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      startEdit(k);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onCopy = (e: React.ClipboardEvent) => {
    if (edit) return;
    e.clipboardData.setData("text/plain", rangeText());
    e.preventDefault();
  };
  const onCut = (e: React.ClipboardEvent) => {
    if (edit) return;
    e.clipboardData.setData("text/plain", rangeText());
    e.preventDefault();
    clearRange();
  };
  const onPaste = (e: React.ClipboardEvent) => {
    if (edit) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    let cells = parseTsv(text);
    while (cells.length && cells[cells.length - 1]!.every((x) => !x.trim())) cells.pop();
    if (!cells.length) return;
    // one value pasted over a selected block: fill the block
    const g = range();
    if (cells.length === 1 && cells[0]!.length === 1 && (g.r2 > g.r1 || g.c2 > g.c1))
      cells = Array.from({ length: g.r2 - g.r1 + 1 }, () => Array(g.c2 - g.c1 + 1).fill(cells[0]![0]));
    const res = pasteCells(project, library, rows, g.r1, cols[g.c1]!, cols, cells, sub);
    update(() => res.project);
    const msg = [
      res.created.length ? `Added ${res.created.length} step${res.created.length === 1 ? "" : "s"}: ${res.created.join(", ")}.` : "",
      res.problems.length
        ? `${res.problems.length} cell${res.problems.length === 1 ? "" : "s"} not pasted: ${res.problems.slice(0, 3).join(" · ")}${res.problems.length > 3 ? " …" : ""}`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (msg) notify(msg, res.problems.length ? "warn" : "info");
  };

  // ---- toolbar actions
  const addStep = () => {
    // nothing is filled in: the new step's Step, Device and Action are yellow until typed
    const after = row?.step ?? stepIds[stepIds.length - 1];
    const r = insertStep(project, after, undefined, sub ?? (project.subsystems.length ? project.subsystems[0]!.id : undefined));
    update(() => r.project);
    lastStep.current = r.id;
    select({ kind: "step", id: r.id });
    setTimeout(() => setCur((c) => ({ ...c, c: cols.indexOf("id") })), 0);
    notify("New step: fill in the yellow cells (Step, then Device and Action; no device makes it a gate).");
  };
  const addAction = () => {
    if (!row) return;
    const step = project.steps.find((s) => s.id === row.step)!;
    setPending(new Map(pending).set(row.step, { extra: step.actions.length > 0 }));
    const at = rows.findIndex((x) => x.step === row.step) + Math.max(0, step.actions.length);
    setTimeout(() => setCur({ r: at, c: cols.indexOf("device") }), 0);
    notify("New action row: choose its Device and Action (yellow).");
  };
  // the first three columns stay in place when the table scrolls left and right
  const FROZEN = 3;
  const frozenStyle = (ci: number): React.CSSProperties | undefined => {
    if (ci >= FROZEN) {
      // scrolled into view to the right of the frozen columns, not under them
      let frozen = 0;
      for (let i = 0; i < FROZEN && i < cols.length; i++) frozen += widthOf(cols[i]!);
      return { scrollMarginLeft: frozen + 4 };
    }
    let left = 0;
    for (let i = 0; i < ci; i++) left += widthOf(cols[i]!);
    return { position: "sticky", left };
  };
  const frozenClass = (ci: number) => (ci < FROZEN ? `frozen${ci === FROZEN - 1 ? " frozen-last" : ""}` : "");

  /** Creates the typed device, of the type the user picked, and puts it on the row. */
  const createDevice = () => {
    if (!creating) return;
    const def = [...library.blocks.values()].find((d) => `${d.type}@${d.version}` === creating.type);
    if (!def) return notify("Choose the device type first.", "warn");
    const p = structuredClone(project);
    const b = placeBlock(
      def,
      env.config,
      p.blocks.map((x) => x.id),
    );
    b.id = creating.name;
    const st = p.steps.find((x) => x.id === creating.step);
    if (st?.subsystem && p.subsystems.length) b.subsystem = st.subsystem;
    const last = p.blocks[p.blocks.length - 1]?.layout;
    b.layout = { x: (last?.x ?? -300) + 300, y: last?.y ?? 0 };
    p.blocks.push(b);
    update(() => p);
    notify(`Added ${def.name} "${b.id}" with the company defaults. Now choose its action (yellow).`);
    setCreating(undefined);
  };
  const typeChoices = useMemo(() => {
    const latest = new Map<string, { key: string; name: string; v: number }>();
    for (const d of library.blocks.values()) {
      const cur = latest.get(d.type);
      if (!cur || cur.v < d.version) latest.set(d.type, { key: `${d.type}@${d.version}`, name: d.name, v: d.version });
    }
    return [...latest.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [library]);

  // ---- column widths: dragged on the header's right edge, saved with the file (view.stepTable.widths)
  const saved = project.view?.stepTable?.widths;
  const [drag, setDrag] = useState<{ key: ColKey; x: number; from: number; w: number } | undefined>();
  const widthOf = (k: ColKey) => (drag?.key === k ? drag.w : (saved?.[k] ?? column(k).px));
  const dragRef = useRef(drag);
  dragRef.current = drag;
  useEffect(() => {
    if (!drag) return;
    const moveW = (e: MouseEvent) =>
      setDrag((d) => (d ? { ...d, w: Math.max(30, Math.min(1200, Math.round(d.from + e.clientX - d.x))) } : d));
    const up = () => {
      const d = dragRef.current;
      setDrag(undefined);
      if (!d || d.w === d.from) return;
      update((p) => {
        p.view ??= {};
        p.view.stepTable ??= { widths: {} };
        if (d.w === column(d.key).px) delete p.view.stepTable.widths[d.key];
        else p.view.stepTable.widths[d.key] = d.w;
        if (!Object.keys(p.view.stepTable.widths).length) delete p.view.stepTable;
        if (!Object.keys(p.view).length) delete p.view;
      });
    };
    window.addEventListener("mousemove", moveW);
    window.addEventListener("mouseup", up, { once: true });
    return () => {
      window.removeEventListener("mousemove", moveW);
      window.removeEventListener("mouseup", up);
    };
  }, [!!drag]);
  const resetWidth = (k: ColKey) => {
    if (saved?.[k] === undefined) return;
    update((p) => {
      delete p.view!.stepTable!.widths[k];
      if (!Object.keys(p.view!.stepTable!.widths).length) delete p.view!.stepTable;
      if (!Object.keys(p.view!).length) delete p.view;
    });
  };

  // delete the selected rows: their actions; a step whose rows all go (or a gate) is deleted
  const deleteRow = () => {
    const a = anchor ? Math.min(anchor.r, r0) : r0;
    const b = anchor ? Math.max(anchor.r, r0) : r0;
    // Ctrl-picked steps: the whole steps
    const picked0 = many && picks ? rows.filter((x) => x.first && many.has(x.step)) : rows.slice(a, b + 1);
    if (!picked0.length) return;
    setPicks(null);
    // a new action row not yet added: just dropped
    const dropped = picked0.filter((x) => x.action === -2 || (x.action === -1 && pending.has(x.step) && !isUntitled(x.step)));
    if (dropped.length) {
      const m = new Map(pending);
      for (const x of dropped) m.delete(x.step);
      setPending(m);
    }
    const picked = picked0.filter((x) => !dropped.includes(x));
    if (!picked.length) return;
    // a step's first row is the step: deleting it deletes the step with all its actions; other rows are one action
    const whole = new Set(picked.filter((x) => x.first).map((x) => x.step));
    const targets = [
      ...[...whole].flatMap((id) => {
        const n = project.steps.find((x) => x.id === id)?.actions.length ?? 0;
        return n ? Array.from({ length: n }, (_, i) => ({ step: id, action: i })) : [{ step: id, action: -1 }];
      }),
      ...picked.filter((x) => !whole.has(x.step)).map((x) => ({ step: x.step, action: x.action })),
    ];
    const r = deleteRows(project, targets);
    if (r.project === project) return;
    update(() => r.project);
    setAnchor(undefined);
    setCur((c) => ({ ...c, r: Math.max(0, a) }));
    const what = [
      r.actions ? `${r.actions} action${r.actions === 1 ? "" : "s"}` : "",
      r.steps.length ? `step${r.steps.length === 1 ? "" : "s"} ${r.steps.join(", ")}` : "",
    ].filter(Boolean);
    notify(`Deleted ${what.join(" and ")}. Undo with Ctrl+Z.`);
  };

  // ---- cell editors
  const devices = project.blocks.filter((b) => !sub || !b.subsystem || b.subsystem === sub).map((b) => b.id);
  const allDevices = [...devices, ...project.blocks.map((b) => b.id).filter((d) => !devices.includes(d))];
  const actionsOf = (dev: string) => {
    const b = project.blocks.find((x) => x.id === dev);
    return (b && definitionFor(library, b.type)?.actions.map((a) => a.id)) ?? [];
  };
  const editor = () => {
    if (!edit || (!row && !ghost)) return null;
    const common = {
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter") commit(1, 0);
        else if (e.key === "Tab") commit(0, e.shiftKey ? -1 : 1);
        else if (e.key === "Escape") {
          setEdit(undefined);
          grid.current?.focus();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      },
      onBlur: () => {
        if (edit && ghost) addFromGhost(key, edit.text);
        else if (edit && row && edit.text !== row.cells[key]) apply(row, key, edit.text);
        setEdit(undefined);
      },
      "data-testid": "cell-editor",
    };
    const options =
      key === "device"
        ? ["", ...allDevices]
        : key === "action" && row
          ? actionsOf(row.cells.device)
          : key === "subsystem"
            ? project.subsystems.map((s) => s.id)
            : undefined;
    if (row && options && (edit.text === "" || options.includes(edit.text)) && edit.text === row.cells[key]) {
      return (
        <select
          ref={(el) => void (inputRef.current = el)}
          value={edit.text}
          {...common}
          onChange={(e) => {
            const v = e.target.value;
            setEdit(undefined);
            if (v !== row.cells[key]) apply(row, key, v);
            grid.current?.focus();
          }}
        >
          {options.map((o) => (
            <option key={o} value={o}>
              {o || "(no action)"}
            </option>
          ))}
        </select>
      );
    }
    return (
      <input
        ref={(el) => void (inputRef.current = el)}
        value={edit.text}
        list={key === "startsWhen" ? "steptable-steps" : key === "device" ? "steptable-devices" : undefined}
        onChange={(e) => setEdit({ text: e.target.value })}
        {...common}
      />
    );
  };

  // steps alternate between two shades; cells that cannot be filled are grey and blank
  const stepParity = useMemo(() => {
    const m = new Map<string, boolean>();
    let n = 0;
    for (const r of rows) if (r.first) m.set(r.step, n++ % 2 === 1);
    return m;
  }, [rows]);
  /** What is wrong with a cell, if anything (yellow): missing on a new line, or a problem the file check found. */
  const bad = (r: Row, k: ColKey): string | undefined => {
    if (k === "id" && r.first && isUntitled(r.step)) return "A new step: type its title";
    const isNew = r.action === -2 || (r.action === -1 && (pending.has(r.step) || isUntitled(r.step)));
    if (isNew && k === "device" && !r.cells.device)
      return "Choose the device for this action (leave the step without one to make it a gate)";
    if (r.action < 0 && k === "device" && r.cells.device && !project.blocks.some((b) => b.id === r.cells.device))
      return `No device "${r.cells.device}": create it (Devices & interlocks), or pick one from the list`;
    if (isNew && k === "action" && !r.cells.action)
      return r.cells.device ? `Choose ${r.cells.device}'s action` : "Choose the device first, then the action";
    if (k === "startsWhen" && r.first) return issues.get(`${r.step}:-1:startsWhen`);
    if (r.action >= 0) return issues.get(`${r.step}:${r.action}:${k}`);
    return undefined;
  };
  const notApplicable = (r: Row, k: ColKey): boolean => {
    // a new action row's Action is to be filled in (once the device is chosen)
    if (k === "action" && r.action < 0 && (r.action === -2 || pending.has(r.step) || isUntitled(r.step))) return false;
    if (k === "no" || k === "start" || k === "waited") return !r.first;
    if (k === "ran" || k === "late") return r.action < 0;
    return !editable(r, k);
  };

  // ---- matches: the step or device under the cursor, marked where else it appears (dashed outline, underline)
  const [showMatches, setShowMatches] = useState(() => {
    try {
      return localStorage.getItem("ats.matches") !== "0";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("ats.matches", showMatches ? "1" : "0");
    } catch {
      /* not kept */
    }
  }, [showMatches]);
  const stepSet = useMemo(() => new Set(project.steps.map((x) => x.id)), [project.steps]);
  const blockSet = useMemo(() => new Set(project.blocks.map((x) => x.id)), [project.blocks]);
  const wordsIn = (text: string) => text.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];
  const match = useMemo((): { kind: "step" | "device"; ids: string[] } | undefined => {
    if (!showMatches || edit || !row) return undefined;
    const v = row.cells[key];
    if (key === "device" && v && blockSet.has(v)) return { kind: "device", ids: [v] };
    if (key === "id" && row.first && !isUntitled(row.step)) return { kind: "step", ids: [row.step] };
    if ((key === "startsWhen" || key === "waited") && row.first && v) {
      const steps = [...new Set(wordsIn(v).filter((w) => stepSet.has(w) && w !== row.step))];
      if (steps.length) return { kind: "step", ids: steps };
      const devs = [...new Set(wordsIn(v).filter((w) => blockSet.has(w)))];
      if (devs.length) return { kind: "device", ids: devs };
    }
    return undefined;
  }, [showMatches, edit, row, key, stepSet, blockSet]);
  /** Whether a cell shows the matched step or device (not counting the cursor's own cell). */
  const isMatch = (r: Row, k: ColKey): boolean => {
    if (!match) return false;
    const v = r.cells[k];
    if (!v) return false;
    if (match.kind === "device" && k === "device") return match.ids.includes(v);
    if (match.kind === "step" && k === "id") return r.first && match.ids.includes(r.step);
    if ((k === "startsWhen" || k === "waited") && r.first) return wordsIn(v).some((w) => match.ids.includes(w));
    return false;
  };
  const matchCells = useMemo(() => {
    const out: { r: number; c: number }[] = [];
    if (!match) return out;
    rows.forEach((r, ri) => cols.forEach((k, ci) => isMatch(r, k) && !(ri === r0 && ci === cur.c) && out.push({ r: ri, c: ci })));
    return out;
  }, [match, rows, cols, r0, cur.c]);
  // tell the charts too (they mark the same step or device)
  useEffect(() => {
    // while the table is open it decides what is matched ("none": nothing); closed: the charts go by the selection
    window.dispatchEvent(new CustomEvent("ats:match", { detail: match ?? { kind: "none", ids: [] } }));
  }, [match?.kind, match?.ids.join(",")]);
  useEffect(() => () => void window.dispatchEvent(new CustomEvent("ats:match", { detail: null })), []);
  const jumpMatch = (dir: 1 | -1) => {
    if (!matchCells.length) return;
    const pos = (x: { r: number; c: number }) => x.r * 1000 + x.c;
    const here = r0 * 1000 + cur.c;
    const next =
      dir > 0
        ? (matchCells.find((x) => pos(x) > here) ?? matchCells[0]!)
        : ([...matchCells].reverse().find((x) => pos(x) < here) ?? matchCells[matchCells.length - 1]!);
    setAnchor(undefined);
    setCur(next);
    setTimeout(
      () => grid.current?.querySelector(`[data-cell="${next.r}:${next.c}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }),
      0,
    );
  };
  /** Underlines the matched names inside a text. */
  const underline = (text: string) => {
    if (!match) return text;
    const parts = text.split(/([A-Za-z][A-Za-z0-9_]*)/);
    return parts.map((p, i) =>
      match.ids.includes(p) ? (
        <u key={i} className="match-word">
          {p}
        </u>
      ) : (
        p
      ),
    );
  };

  const display = (r: Row, k: ColKey) => {
    const v = r.cells[k];
    if (k === "id" && isUntitled(r.step)) return null;
    if (k === "start" && v) {
      const took = (r as Row & { took?: string }).took ?? "";
      return (
        <span className={timings?.stale ? "stale" : ""} title={`Started ${v} s into the cycle${took}`}>
          {v}
        </span>
      );
    }
    if ((k === "waited" || k === "ran") && v)
      return (
        <span className={timings?.stale ? "stale" : ""} title={v}>
          {k === "waited" ? underline(v) : v}
        </span>
      );
    if (k === "late" && v) {
      const why = (r as Row & { lateWhy?: string }).lateWhy;
      return (
        <span className={timings?.stale ? "stale" : "late"} title={`Started ${v} s after its step${why ? `: ${why}` : ""}`}>
          +{v}
        </span>
      );
    }
    if (k === "device" && r.action >= 0)
      return (
        <span className="dev-cell">
          <span className={`act-stripe c-${r.cat ?? "Other"}`} />
          {v}
        </span>
      );
    if (k === "time" && !v && r.timed && r.defaultTime) return <span className="dflt">{r.defaultTime}</span>;
    if (["time", "min", "max"].includes(k) && r.action >= 0 && !r.timed) return <span className="na">—</span>;
    if (k === "startsWhen" && r.first && !v) {
      const i = project.steps.findIndex((s) => s.id === r.step);
      const above = project.steps
        .slice(0, i)
        .reverse()
        .find((s) => s.subsystem === project.steps[i]!.subsystem);
      return <span className="dflt">{above ? `after ${above.id} (step above)` : "at the start"}</span>;
    }
    if (k === "startsWhen" && r.complexStart && r.first) return <span className="complex">{underline(v)}</span>;
    if (k === "startsWhen" && match) return underline(v);
    return v;
  };

  if (!rows.length)
    return (
      <div className="steptable empty">
        <div className="st-bar">
          <button onClick={addStep}>+ Step</button>
          <span className="grow" />
          <button onClick={props.onImport} data-testid="import-excel">
            ⇪ Import from Excel…
          </button>
        </div>
        <div className="banner">No steps here yet. Press + Step, paste rows from Excel, or import an Excel sheet.</div>
      </div>
    );

  return (
    <div className={`steptable${props.split ? " split" : ""}`} data-testid="steptable">
      <div className="st-bar">
        <button
          onClick={addStep}
          title="New step under this one, starting when it is done (Enter in the last row also works)"
          data-testid="st-add-step"
        >
          + Step
        </button>
        <button onClick={addAction} title="Another action in this step (a row under it)" data-testid="st-add-action">
          + Action
        </button>
        <button
          onClick={deleteRow}
          className="danger"
          title="Delete what is on the selected rows (Ctrl+- or Shift+Delete). A step's first row is the step: it goes with all its actions. Any other row is one action. Ctrl+Z undoes"
          data-testid="st-delete-row"
        >
          Delete
        </button>
        <label
          className={`st-toggle${timings ? "" : " disabled"}`}
          title={
            timings
              ? "Show the steps in the order they start in a steady cycle of the last run (the list order itself does not change)"
              : "Run the machine first (F5): the order comes from the run"
          }
        >
          <input
            type="checkbox"
            checked={sorted}
            disabled={!timings}
            onChange={(e) => setByTime(e.target.checked)}
            data-testid="st-sort-time"
          />{" "}
          Sort by start time
        </label>
        <label
          className="st-toggle"
          title="Mark where else the step or device under the cursor appears (dashed outline; F3 / Shift+F3 jump to them)"
        >
          <input type="checkbox" checked={showMatches} onChange={(e) => setShowMatches(e.target.checked)} data-testid="st-matches" /> Show
          matches
        </label>
        {match && (
          <span className="small st-match-note" data-testid="st-match-note">
            {match.ids.join(", ")}:{" "}
            {matchCells.length ? `${matchCells.length} more place${matchCells.length === 1 ? "" : "s"} · F3 next` : "nowhere else"}
          </span>
        )}
        {timings?.stale && (
          <span className="warn small">Start / Waited for are from the last run: the machine has changed since. Run again (F5).</span>
        )}
        <span className="grow" />
        <button
          onClick={props.onImport}
          data-testid="import-excel"
          title="Bring in steps from an Excel sheet: matched by Step, new ones added"
        >
          ⇪ Import from Excel…
        </button>
        <button onClick={props.onExport} data-testid="export-excel" title="Save every step as an Excel workbook (one row per action)">
          ⇩ Export to Excel…
        </button>
      </div>
      {creating && (
        <div className="banner warn st-create-bar" data-testid="st-create">
          <b>"{creating.name}" is not a device yet.</b> Create it as{" "}
          <select value={creating.type} onChange={(e) => setCreating({ ...creating, type: e.target.value })} data-testid="st-create-type">
            <option value="">(choose the type)</option>
            {typeChoices.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name}
              </option>
            ))}
          </select>{" "}
          <button onClick={createDevice} data-testid="st-create-go">
            Create
          </button>{" "}
          <button onClick={() => setCreating(undefined)}>Leave it yellow</button>
        </div>
      )}
      <div
        style={{ scrollPaddingLeft: cols.slice(0, FROZEN).reduce((t, k) => t + widthOf(k), 0) }}
        className="st-scroll"
        ref={grid}
        tabIndex={0}
        onKeyDown={onKey}
        onCopy={onCopy}
        onCut={onCut}
        onPaste={onPaste}
        data-testid="steptable-grid"
      >
        <table>
          <thead>
            <tr>
              {cols.map((k) => {
                const c = column(k);
                const w = widthOf(k);
                return (
                  <th
                    key={k}
                    style={{ width: w, minWidth: w, maxWidth: w, ...frozenStyle(cols.indexOf(k)) }}
                    className={frozenClass(cols.indexOf(k))}
                    title={c.hint}
                  >
                    {c.title}
                    <span
                      className={`col-resize${drag?.key === k ? " on" : ""}`}
                      title="Drag to change the width (saved with the file). Double-click: back to the standard width"
                      data-testid={`col-resize-${k}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDrag({ key: k, x: e.clientX, from: w, w });
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        resetWidth(k);
                      }}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr
                key={`${r.step}:${r.action}`}
                data-row={ri}
                className={`${r.first ? "first" : "more"}${stepParity.get(r.step) ? " alt" : ""}${row?.step === r.step ? " cur-step" : ""}${many?.has(r.step) ? " picked" : ""}`}
              >
                {cols.map((k, ci) => {
                  const isCur = ri === r0 && ci === cur.c;
                  const na = notApplicable(r, k);
                  const badText = na ? undefined : bad(r, k);
                  const calc = !na && CALC.includes(k);
                  const cls = [
                    isCur ? "cur" : "",
                    inRange(ri, ci) && anchor ? "sel" : "",
                    editable(r, k) ? "" : "ro",
                    na ? "na" : "",
                    calc ? "calc" : "",
                    badText ? "bad" : "",
                    !isCur && isMatch(r, k) ? "match" : "",
                    k,
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <td
                      key={k}
                      className={`${cls} ${frozenClass(ci)}`}
                      style={frozenStyle(ci)}
                      data-cell={`${ri}:${ci}`}
                      {...(badText ? { title: badText } : {})}
                      onMouseDown={(e) => {
                        if (edit && isCur) return;
                        if (edit) commit(0, 0);
                        if (e.ctrlKey || e.metaKey) {
                          // Ctrl+click: add this step to the picked ones, or take it out
                          const base = pickedSteps;
                          setAnchor(undefined);
                          if (base.includes(r.step) && base.length > 1) {
                            setPicks(base.filter((x) => x !== r.step));
                            grid.current?.focus();
                            e.preventDefault();
                            return;
                          }
                          setPicks(base.includes(r.step) ? base : [...base, r.step]);
                          setCur({ r: ri, c: ci });
                          grid.current?.focus();
                          e.preventDefault();
                          return;
                        }
                        setPicks(null);
                        if (e.shiftKey) {
                          if (!anchor) setAnchor({ r: cur.r, c: cur.c });
                        } else setAnchor(undefined);
                        setCur({ r: ri, c: ci });
                        setClickN((n) => n + 1);
                        grid.current?.focus();
                        e.preventDefault();
                      }}
                      onDoubleClick={() => startEdit()}
                    >
                      {isCur && edit ? editor() : na ? null : display(r, k)}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr className="ghost" data-row={rows.length}>
              {cols.map((k, ci) => {
                const isCur = ghost && ci === cur.c;
                return (
                  <td
                    key={k}
                    className={[isCur ? "cur" : "", k, frozenClass(ci)].filter(Boolean).join(" ")}
                    style={frozenStyle(ci)}
                    data-cell={`${rows.length}:${ci}`}
                    onMouseDown={(e) => {
                      if (edit && isCur) return;
                      if (edit) commit(0, 0);
                      setAnchor(undefined);
                      setCur({ r: rows.length, c: ci });
                      grid.current?.focus();
                      e.preventDefault();
                    }}
                    onDoubleClick={() => startEdit()}
                  >
                    {isCur && edit ? editor() : k === "id" ? <span className="dflt">＋ new step: type or paste here</span> : ""}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
        <datalist id="steptable-steps">
          {project.steps.map((s) => (
            <option key={s.id} value={`${s.id} done`} />
          ))}
          <option value="previous cycle complete" />
        </datalist>
        <datalist id="steptable-devices">
          {allDevices.map((d) => (
            <option key={d} value={d} />
          ))}
        </datalist>
      </div>
    </div>
  );
}
