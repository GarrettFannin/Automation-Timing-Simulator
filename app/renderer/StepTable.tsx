import { useEffect, useMemo, useRef, useState } from "react";
import {
  type ColKey,
  COLUMNS,
  RUN_COLUMNS,
  type Row,
  column,
  deleteRows,
  insertStep,
  parseTsv,
  pasteCells,
  removeSteps,
  setCell,
  tableRows,
  toTsv,
} from "../../src/edit/stepTable.js";
import { definitionFor } from "../../src/validateProject.js";
import type { StepTiming } from "../../src/engine/waits.js";
import { MACHINE, useStore } from "./store.js";

/**
 * The step table: the same steps as the step chart, one row per action, typed into like a spreadsheet.
 * Arrows / Tab / Enter move, typing or F2 edits, Delete clears, Ctrl+C / Ctrl+V copy and paste cells (also from and
 * to Excel). Selecting a row selects the step everywhere (side panel, chart).
 */
export interface TableTimings {
  map: Map<string, StepTiming>;
  /** the machine changed since the run */
  stale: boolean;
}

export function StepTable(props: { onImport: () => void; onExport: () => void; split?: boolean; timings?: TableTimings }) {
  const { project, update, select, selection, notify, scope, env } = useStore();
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
  const rows = useMemo(() => {
    const base = tableRows(project, library, orderIds);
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
  }, [project, library, orderIds, timings]);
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
  useEffect(() => {
    if (!row || row.step === lastStep.current) return;
    lastStep.current = row.step;
    if (!(selection.kind === "step" && selection.id === row.step)) select({ kind: "step", id: row.step });
    window.dispatchEvent(new CustomEvent("ats:focus-step", { detail: row.step }));
  }, [row?.step]);
  useEffect(() => {
    if (selection.kind !== "step" || selection.id === row?.step) return;
    const i = rows.findIndex((x) => x.step === selection.id);
    if (i >= 0) {
      lastStep.current = selection.id;
      setCur((c) => ({ ...c, r: i }));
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
    if (["action", "to", "time", "min", "max", "does"].includes(k) && r.action < 0) return false;
    if (k === "to" && !r.needsTarget) return false;
    if (["time", "min", "max"].includes(k) && !r.timed) return false;
    return true;
  };

  const apply = (r: Row, k: ColKey, text: string): boolean => {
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

  const move = (dr: number, dc: number, extend = false) => {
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
      if (column(key).step && !row.first) notify("Step columns are on the step's first row.");
      else if (["time", "min", "max"].includes(key) && row.action >= 0 && !row.timed)
        notify(`${row.cells.device}.${row.cells.action} takes the device's own time (set it on the device).`);
      return;
    }
    setEdit({ text: initial ?? row.cells[key] });
  };

  /** A new step from what was typed in the empty last row. */
  const addFromGhost = (k: ColKey, text: string): boolean => {
    if (!text.trim()) return true;
    const after = stepIds[stepIds.length - 1];
    const ins = insertStep(project, after, k === "id" ? text : undefined, sub ?? project.subsystems[0]?.id);
    let p = ins.project;
    if (k !== "id") {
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
    const ok = edit.text === row.cells[key] || apply(row, key, edit.text);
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
    const after = row?.step ?? stepIds[stepIds.length - 1];
    const r = insertStep(project, after, undefined, sub ?? (project.subsystems.length ? project.subsystems[0]!.id : undefined));
    if (row) {
      const p = r.project;
      const s = p.steps.find((x) => x.id === r.id)!;
      s.startWhen = { step: row.step, is: "done" };
      // same device as the step above, first action: the usual next step of a chain
      if (row.cells.device) {
        const res = setCell(p, library, r.id, -1, "device", row.cells.device);
        update(() => res.project);
      } else update(() => p);
    } else update(() => r.project);
    lastStep.current = r.id;
    select({ kind: "step", id: r.id });
    setTimeout(() => {
      setCur((c) => ({ ...c, c: cols.indexOf(row?.cells.device ? "time" : "device") }));
    }, 0);
  };
  const addAction = () => {
    if (!row) return;
    const step = project.steps.find((s) => s.id === row.step)!;
    const dev = row.cells.device || project.blocks.find((b) => !sub || b.subsystem === sub)?.id || project.blocks[0]?.id;
    if (!dev) return notify("Add a device first (Devices & interlocks).", "warn");
    const res = setCell(project, library, row.step, -1, "device", dev);
    if (res.error) return notify(res.error, "error");
    update(() => res.project);
    const at = rows.findIndex((x) => x.step === row.step) + step.actions.length;
    setTimeout(() => setCur({ r: at, c: cols.indexOf("action") }), 0);
  };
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
    const picked = rows.slice(a, b + 1);
    if (!picked.length) return;
    const r = deleteRows(
      project,
      picked.map((x) => ({ step: x.step, action: x.action })),
    );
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

  const deleteStep = () => {
    if (!row) return;
    update(() => removeSteps(project, [row.step]));
    notify(`Deleted step ${row.step}. Undo with Ctrl+Z.`);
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

  const display = (r: Row, k: ColKey) => {
    const v = r.cells[k];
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
          {v}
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
    if (k === "startsWhen" && r.complexStart && r.first) return <span className="complex">{v}</span>;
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
          title="Delete the selected rows (Ctrl+- or Shift+Delete): each row is one action; a step whose rows all go is deleted. Ctrl+Z undoes"
          data-testid="st-delete-row"
        >
          Delete row
        </button>
        <button onClick={deleteStep} className="danger" title="Delete this step (Ctrl+Z undoes)">
          Delete step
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
        {timings?.stale && (
          <span className="warn small">Start / Waited for are from the last run: the machine has changed since. Run again (F5).</span>
        )}
        <span className="muted small st-help">Type to edit · Enter / Tab to move · Ctrl+C / Ctrl+V with Excel · times in seconds</span>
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
      <div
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
                  <th key={k} style={{ width: w, minWidth: w, maxWidth: w }} title={c.hint}>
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
                className={`${r.first ? "first" : "more"}${row?.step === r.step ? " cur-step" : ""}`}
              >
                {cols.map((k, ci) => {
                  const isCur = ri === r0 && ci === cur.c;
                  const cls = [isCur ? "cur" : "", inRange(ri, ci) && anchor ? "sel" : "", editable(r, k) ? "" : "ro", k]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <td
                      key={k}
                      className={cls}
                      data-cell={`${ri}:${ci}`}
                      onMouseDown={(e) => {
                        if (edit && isCur) return;
                        if (edit) commit(0, 0);
                        if (e.shiftKey) {
                          if (!anchor) setAnchor({ r: cur.r, c: cur.c });
                        } else setAnchor(undefined);
                        setCur({ r: ri, c: ci });
                        grid.current?.focus();
                        e.preventDefault();
                      }}
                      onDoubleClick={() => startEdit()}
                    >
                      {isCur && edit ? editor() : display(r, k)}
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
                    className={[isCur ? "cur" : "", k].filter(Boolean).join(" ")}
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
