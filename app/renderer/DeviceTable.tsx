import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEV_COLUMNS,
  type DevKey,
  type DevRow,
  deleteDeviceRows,
  devColumn,
  deviceRows,
  insertDevice,
  isUntitledDevice,
  setDeviceCell,
} from "../../src/edit/deviceTable.js";
import { definitionFor, validateProject } from "../../src/validateProject.js";
import { MACHINE, useStore } from "./store.js";

/**
 * The device table (under the device diagram): one row for each device with what every device has, then a row for
 * each further interlock. The device's own settings are edited in the side panel (the table shows a summary).
 * Same keys and colours as the step table: arrows / Tab / Enter move, typing or F2 edits, Delete clears,
 * Ctrl+- or Shift+Delete deletes rows, F3 jumps to the next match.
 */
const FROZEN = 3;
const INTERLOCK_KEYS: DevKey[] = ["action", "requires", "onBlocked"];

export function DeviceTable() {
  const { project, update, select, selectOnly, selection, notify, scope, env, ilDraft, setIlDraft } = useStore();
  const library = env.library;
  const sub = project.subsystems.length && scope !== MACHINE && scope ? scope : undefined;
  const ids = useMemo(
    () => project.blocks.filter((b) => !sub || !b.subsystem || b.subsystem === sub || b.shared).map((b) => b.id),
    [project.blocks, sub],
  );
  // interlocks are entered in the side panel; a new one being filled in there shows here as a yellow row
  const rows = useMemo(() => {
    const base = deviceRows(project, library, ids);
    const out: DevRow[] = [];
    const draftText = (d: NonNullable<typeof ilDraft>) =>
      d.device ? `${d.device} is ${d.state || "…"} (new: finish in the side panel)` : "New interlock: finish in the side panel";
    base.forEach((r, i) => {
      const d = ilDraft?.block === r.block ? ilDraft : undefined;
      if (d && r.il === -1)
        out.push({ ...r, il: -2, cells: { ...r.cells, action: d.action, requires: draftText(d), onBlocked: d.onBlocked } });
      else out.push(r);
      const last = base[i + 1]?.block !== r.block;
      if (last && d && r.il >= 0) {
        const blank = Object.fromEntries(Object.keys(r.cells).map((k) => [k, ""])) as DevRow["cells"];
        out.push({
          ...r,
          first: false,
          il: -2,
          complex: false,
          whenTarget: undefined,
          cells: { ...blank, action: d.action, requires: draftText(d), onBlocked: d.onBlocked },
        });
      }
    });
    return out;
  }, [project, library, ids, ilDraft]);
  // Subsystem and Shared only matter on machines with subsystems
  const cols = useMemo(
    () => DEV_COLUMNS.filter((c) => (c.key !== "subsystem" && c.key !== "shared") || project.subsystems.length).map((c) => c.key),
    [project.subsystems.length],
  );

  const [cur, setCur] = useState(() => {
    const i = selection.kind === "block" ? rows.findIndex((x) => x.block === selection.id) : -1;
    return { r: Math.max(0, i), c: 0 };
  });
  const [anchor, setAnchor] = useState<{ r: number; c: number } | undefined>();
  const [edit, setEdit] = useState<{ text: string } | undefined>();
  const grid = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const lastBlock = useRef<string | undefined>(rows[cur.r]?.block);
  const r0 = Math.min(cur.r, Math.max(0, rows.length - 1));
  const row = rows[r0];
  const key = cols[cur.c] ?? "id";

  useEffect(() => {
    if (cur.r > rows.length - 1 && rows.length) setCur((c) => ({ ...c, r: rows.length - 1 }));
  }, [rows.length, cur.r]);
  // the cursor's device is the selected device (side panel with its settings, diagram)
  // on an interlock row, the side panel shows (scrolls to, outlines) that interlock
  const rowIl = row && row.il >= 0 && !row.first ? row.il : row?.first && row.il >= 0 && INTERLOCK_KEYS.includes(key) ? row.il : undefined;
  const lastIl = useRef<number | undefined>(undefined);
  // all the devices on the selected rows are selected on the diagram too (only those), which zooms to them
  // Ctrl+click adds or removes single devices (picks); otherwise the rows from the anchor to the cursor
  const [picks, setPicks] = useState<string[] | null>(null);
  const pickedDevices = useMemo(() => {
    if (picks) return picks.filter((id) => rows.some((x) => x.block === id));
    const a = anchor ? Math.min(anchor.r, r0) : r0;
    const b = anchor ? Math.max(anchor.r, r0) : r0;
    return [...new Set(rows.slice(a, b + 1).map((x) => x.block))];
  }, [rows, anchor, r0, picks]);
  const pickKey = [...pickedDevices].sort().join(",");
  const many = pickedDevices.length > 1 ? new Set(pickedDevices) : undefined;
  // boxes picked on the diagram (Shift / Ctrl): the same rows are picked here, without zooming the diagram
  const chartPickAt = useRef(0);
  const tablePickAt = useRef(0);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ kind: string; ids: string[] }>).detail;
      if (d.kind !== "device") return;
      if (Date.now() - tablePickAt.current < 400) return; // the diagram following this table, not a pick on the diagram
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
  // a click on a row picks it again (selects it alone on the diagram, zooms to it) even if the cursor was there
  const [clickN, setClickN] = useState(0);
  const lastClick = useRef(0);
  useEffect(() => {
    if (!row) return;
    const clicked = clickN !== lastClick.current;
    lastClick.current = clickN;
    if (!clicked && row.block === lastBlock.current && rowIl === lastIl.current && pickKey === lastPick.current) return;
    const moved = clicked || pickKey !== lastPick.current;
    lastBlock.current = row.block;
    lastIl.current = rowIl;
    lastPick.current = pickKey;
    if (!clicked && Date.now() - chartPickAt.current < 500) return; // the diagram already shows it
    const primary = { kind: "block" as const, id: row.block, ...(rowIl !== undefined ? { interlock: rowIl } : {}) };
    tablePickAt.current = Date.now();
    if (moved)
      selectOnly(
        pickedDevices.map((id) => `blk:${id}`),
        primary,
        { fit: true },
      );
    else if (!(selection.kind === "block" && selection.id === row.block && selection.interlock === rowIl)) select(primary);
  }, [row?.block, rowIl, pickKey, clickN]);
  useEffect(() => {
    if (selection.kind !== "block") return;
    if (selection.id === row?.block) {
      // an interlock picked elsewhere (diagram): put the cursor on its row
      if (selection.interlock === undefined || selection.interlock === rowIl) return;
      const j = rows.findIndex((x) => x.block === selection.id && x.il === selection.interlock);
      if (j >= 0 && j !== r0) {
        lastIl.current = selection.interlock;
        if (Date.now() - chartPickAt.current > 500) lastPick.current = selection.id;
        const cj = Math.max(0, cols.indexOf("requires"));
        setCur({ r: j, c: cj });
        grid.current?.querySelector(`[data-row="${j}"]`)?.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    const i = rows.findIndex(
      (x) => x.block === selection.id && (selection.interlock === undefined || x.il === selection.interlock || x.first),
    );
    if (i >= 0) {
      lastBlock.current = selection.id;
      if (Date.now() - chartPickAt.current > 500) lastPick.current = selection.id; // picked on the diagram: no zoom
      lastIl.current = selection.interlock;
      // on the device's own cell (Device column), or an interlock's Until cell, whatever column the cursor was in
      const ci = Math.max(0, cols.indexOf(selection.interlock !== undefined ? "requires" : "id"));
      setCur({ r: i, c: ci });
      setTimeout(() => grid.current?.querySelector(`[data-cell="${i}:${ci}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }), 0);
      setAnchor(undefined);
      grid.current?.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }, [selection]);
  useEffect(() => {
    if (edit) inputRef.current?.focus();
  }, [!!edit]);

  const actionsOf = (id: string) => {
    const b = project.blocks.find((x) => x.id === id);
    return (b && definitionFor(library, b.type)?.actions.map((a) => a.id)) ?? [];
  };
  const editable = (r: DevRow | undefined, k: DevKey) => {
    if (!r) return false;
    const c = devColumn(k);
    if (c.readOnly) return false;
    if (c.device && !r.first) return false;
    if (k === "positions" && !r.axis) return false;
    if (!c.device) return false; // interlocks: side panel
    return true;
  };
  const notApplicable = (r: DevRow, k: DevKey) => {
    if (k === "settings" || k === "type") return !r.first;
    if (INTERLOCK_KEYS.includes(k)) return r.il === -1;
    return !editable(r, k);
  };
  // problems (yellow): from the file check, by cell
  const issues = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of validateProject(project, library, env.config, env.appVersion)) {
      if (i.severity !== "error") continue;
      const w = /^blocks\[\d+\] (\S+)(?: > interlocks\[(\d+)\])?/.exec(i.where);
      if (!w) continue;
      m.set(`${w[1]}:${w[2] ?? "-1"}`, i.message);
    }
    return m;
  }, [project, library, env]);
  const bad = (r: DevRow, k: DevKey): string | undefined => {
    if (k === "id" && r.first && isUntitledDevice(r.block)) return "A new device: type its name";
    if (r.il === -2 && (k === "action" || k === "requires")) return "A new interlock: finish it in the side panel";
    if (r.il >= 0 && (k === "requires" || k === "action")) return issues.get(`${r.block}:${r.il}`);
    if (r.first && k === "id") return issues.get(`${r.block}:-1`);
    return undefined;
  };

  // ---- matches: the device under the cursor, wherever else it appears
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
  const blockSet = useMemo(() => new Set(project.blocks.map((b) => b.id)), [project.blocks]);
  const wordsIn = (t: string) => t.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];
  const match = useMemo(() => {
    if (!showMatches || edit || !row) return undefined;
    if (key === "id" && row.first && !isUntitledDevice(row.block)) return [row.block];
    if (key === "requires" && row.cells.requires) {
      const d = [...new Set(wordsIn(row.cells.requires).filter((w) => blockSet.has(w) && w !== row.block))];
      if (d.length) return d;
    }
    return undefined;
  }, [showMatches, edit, row, key, blockSet]);
  const isMatch = (r: DevRow, k: DevKey) => {
    if (!match) return false;
    if (k === "id") return r.first && match.includes(r.block);
    if (k === "requires") return wordsIn(r.cells.requires).some((w) => match.includes(w));
    return false;
  };
  const matchCells = useMemo(() => {
    const out: { r: number; c: number }[] = [];
    if (match)
      rows.forEach((r, ri) => cols.forEach((k, ci) => isMatch(r, k) && !(ri === r0 && ci === cur.c) && out.push({ r: ri, c: ci })));
    return out;
  }, [match, rows, cols, r0, cur.c]);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("ats:match", { detail: match ? { kind: "device", ids: match } : { kind: "none", ids: [] } }));
  }, [match?.join(",")]);
  useEffect(() => () => void window.dispatchEvent(new CustomEvent("ats:match", { detail: null })), []);
  const jumpMatch = (dir: 1 | -1) => {
    if (!matchCells.length) return;
    const pos = (x: { r: number; c: number }) => x.r * 1000 + x.c;
    const here = r0 * 1000 + cur.c;
    const next =
      dir > 0
        ? (matchCells.find((x) => pos(x) > here) ?? matchCells[0]!)
        : ([...matchCells].reverse().find((x) => pos(x) < here) ?? matchCells.at(-1)!);
    setAnchor(undefined);
    setCur(next);
  };
  const underline = (t: string) =>
    match
      ? t.split(/([A-Za-z][A-Za-z0-9_]*)/).map((p, i) =>
          match.includes(p) ? (
            <u key={i} className="match-word">
              {p}
            </u>
          ) : (
            p
          ),
        )
      : t;

  // ---- editing
  const apply = (r: DevRow, k: DevKey, text: string): boolean => {
    const res = setDeviceCell(project, library, r.block, r.il, k, text);
    if (res.error) {
      notify(res.error, "error");
      return false;
    }
    if (res.project !== project) update(() => res.project);
    if (res.renamedTo) {
      lastBlock.current = res.renamedTo;
      select({ kind: "block", id: res.renamedTo });
    }
    return true;
  };
  const shown = (r: DevRow, k: DevKey) => (k === "id" && isUntitledDevice(r.block) ? "" : r.cells[k]);
  const startEdit = (initial?: string) => {
    if (!row) return;
    if (!editable(row, key)) {
      if (key === "settings") notify(`${row.block}'s settings are in the side panel on the right.`);
      else if (INTERLOCK_KEYS.includes(key) && row.il === -1)
        notify(`${row.block} has no interlocks: + Interlock adds one in the side panel.`);
      else if (INTERLOCK_KEYS.includes(key))
        notify(
          row.il === -2
            ? "Finish the new interlock in the side panel on the right."
            : "Interlocks are edited in the side panel on the right (this one is outlined there).",
        );
      else if (devColumn(key).device && !row.first) notify("Device columns are on the device's first row.");
      return;
    }
    setEdit({ text: initial ?? shown(row, key) });
  };
  const move = (dr: number, dc: number, extend = false) => {
    setPicks(null);
    if (extend && !anchor) setAnchor({ r: cur.r, c: cur.c });
    if (!extend) setAnchor(undefined);
    setCur((c) => {
      const r = Math.max(0, Math.min(rows.length - 1, c.r + dr));
      const cc = Math.max(0, Math.min(cols.length - 1, c.c + dc));
      setTimeout(() => grid.current?.querySelector(`[data-cell="${r}:${cc}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }), 0);
      return { r, c: cc };
    });
  };
  const commit = (dr: number, dc: number) => {
    if (!edit || !row) return;
    const ok = edit.text === shown(row, key) || apply(row, key, edit.text);
    if (!ok) return;
    setEdit(undefined);
    grid.current?.focus();
    move(dr, dc);
  };
  const range = () => {
    const a = anchor ?? cur;
    return { r1: Math.min(a.r, cur.r), r2: Math.max(a.r, cur.r), c1: Math.min(a.c, cur.c), c2: Math.max(a.c, cur.c) };
  };
  const inRange = (ri: number, ci: number) => {
    const g = range();
    return ri >= g.r1 && ri <= g.r2 && ci >= g.c1 && ci <= g.c2;
  };
  const clearRange = () => {
    const g = range();
    let p = project;
    for (let ri = g.r1; ri <= g.r2; ri++)
      for (let ci = g.c1; ci <= g.c2; ci++) {
        const r = rows[ri];
        const k = cols[ci]!;
        if (!r || !editable(r, k) || !["description", "positions", "shared", "subsystem"].includes(k)) continue;
        const res = setDeviceCell(p, library, r.block, r.il, k, "");
        if (!res.error) p = res.project;
      }
    if (p !== project) update(() => p);
  };
  const deleteRow = () => {
    const g = range();
    // Ctrl-picked devices: the whole devices
    const picked = many && picks ? rows.filter((x) => x.first && many.has(x.block)) : rows.slice(g.r1, g.r2 + 1);
    if (!picked.length) return;
    setPicks(null);
    if (picked.some((x) => x.il === -2)) setIlDraft(undefined);
    // a new interlock on a device without any shares its first row: Delete cancels the new interlock, not the device
    const rest = picked.filter((x) => x.il !== -2);
    if (!rest.length) return;
    const r = deleteDeviceRows(project, rest);
    if (r.project === project) return;
    update(() => r.project);
    setAnchor(undefined);
    setCur((c) => ({ ...c, r: Math.max(0, g.r1 - (r.devices.length ? 1 : 0)) }));
    const what = [
      r.devices.length ? `device${r.devices.length === 1 ? "" : "s"} ${r.devices.join(", ")}` : "",
      r.interlocks ? `${r.interlocks} interlock${r.interlocks === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    notify(`Deleted ${what.join(" and ")}. Steps that used a deleted device show it as a problem. Undo with Ctrl+Z.`);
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
    else if (k === "F3") jumpMatch(e.shiftKey ? -1 : 1);
    else if (k === "Escape") setAnchor(undefined);
    else if (k === "Home") setCur((c) => ({ ...c, c: 0 }));
    else if (k === "End") setCur((c) => ({ ...c, c: cols.length - 1 }));
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) startEdit(k);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // ---- toolbar
  const typeChoices = useMemo(() => {
    const latest = new Map<string, { key: string; name: string; v: number }>();
    for (const d of library.blocks.values()) {
      const c = latest.get(d.type);
      if (!c || c.v < d.version) latest.set(d.type, { key: `${d.type}@${d.version}`, name: d.name, v: d.version });
    }
    return [...latest.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [library]);
  const [newType, setNewType] = useState("");
  const addDevice = () => {
    const def = [...library.blocks.values()].find((d) => `${d.type}@${d.version}` === newType);
    if (!def) return notify("Choose the type of the new device first (the list next to + Device).", "warn");
    const r = insertDevice(project, def, env.config, row?.block, sub);
    update(() => r.project);
    lastBlock.current = r.id;
    select({ kind: "block", id: r.id });
    notify(`New ${def.name}: type its name (yellow). Its settings are the company defaults, in the side panel.`);
    setTimeout(() => {
      const i = deviceRows(r.project, library).findIndex((x) => x.block === r.id);
      if (i >= 0) setCur({ r: i, c: 0 });
    }, 0);
  };
  const addInterlockRow = () => {
    if (!row) return;
    setIlDraft({ block: row.block, action: "", device: "", state: "", onBlocked: "wait" });
    select({ kind: "block", id: row.block });
    notify(`New interlock for ${row.block}: fill it in in the side panel (yellow).`);
  };

  // ---- column widths (saved with the file) and frozen columns
  const saved = project.view?.deviceTable?.widths;
  const [drag, setDrag] = useState<{ key: DevKey; x: number; from: number; w: number } | undefined>();
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const widthOf = (k: DevKey) => (drag?.key === k ? drag.w : (saved?.[k] ?? devColumn(k).px));
  useEffect(() => {
    if (!drag) return;
    const mv = (e: MouseEvent) => setDrag((d) => (d ? { ...d, w: Math.max(30, Math.min(1200, Math.round(d.from + e.clientX - d.x))) } : d));
    const up = () => {
      const d = dragRef.current;
      setDrag(undefined);
      if (!d || d.w === d.from) return;
      update((p) => {
        p.view ??= {};
        p.view.deviceTable ??= { widths: {} };
        if (d.w === devColumn(d.key).px) delete p.view.deviceTable.widths[d.key];
        else p.view.deviceTable.widths[d.key] = d.w;
        if (!Object.keys(p.view.deviceTable.widths).length) delete p.view.deviceTable;
        if (!Object.keys(p.view).length) delete p.view;
      });
    };
    window.addEventListener("mousemove", mv);
    window.addEventListener("mouseup", up, { once: true });
    return () => {
      window.removeEventListener("mousemove", mv);
      window.removeEventListener("mouseup", up);
    };
  }, [!!drag]);
  const resetWidth = (k: DevKey) => {
    if (saved?.[k] === undefined) return;
    update((p) => {
      delete p.view!.deviceTable!.widths[k];
      if (!Object.keys(p.view!.deviceTable!.widths).length) delete p.view!.deviceTable;
      if (!Object.keys(p.view!).length) delete p.view;
    });
  };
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

  // device rows alternate between two shades
  const parity = useMemo(() => {
    const m = new Map<string, boolean>();
    let n = 0;
    for (const r of rows) if (r.first) m.set(r.block, n++ % 2 === 1);
    return m;
  }, [rows]);

  const editor = () => {
    if (!edit || !row) return null;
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
      onBlur: () => commit(0, 0),
    };
    const list =
      key === "action"
        ? actionsOf(row.block)
        : key === "onBlocked"
          ? ["wait", "fault"]
          : key === "shared"
            ? ["", "yes"]
            : key === "subsystem"
              ? ["", ...project.subsystems.map((x) => x.id)]
              : undefined;
    if (list)
      return (
        <select
          ref={(el) => void (inputRef.current = el)}
          className="cell-input"
          value={list.includes(edit.text) ? edit.text : ""}
          onChange={(e) => setEdit({ text: e.target.value })}
          {...common}
        >
          {!list.includes(edit.text) && key === "action" && <option value="">(choose)</option>}
          {list.map((x) => (
            <option key={x} value={x}>
              {x || "—"}
            </option>
          ))}
        </select>
      );
    return (
      <input
        ref={(el) => void (inputRef.current = el)}
        className="cell-input"
        value={edit.text}
        onChange={(e) => setEdit({ text: e.target.value })}
        list={key === "requires" ? "devtable-devices" : undefined}
        {...common}
      />
    );
  };

  const display = (r: DevRow, k: DevKey) => {
    const v = r.cells[k];
    if (k === "id" && isUntitledDevice(r.block)) return null;
    if (k === "id" && r.first)
      return (
        <span className="dev-cell">
          <span className={`act-stripe c-${r.cat ?? "Other"}`} />
          {v}
        </span>
      );
    if (k === "requires" && r.il === -2) return <span className="new-il">{v}</span>;
    if (k === "requires" && v) return <span title={`${v}\n(edit in the side panel)`}>{underline(v)}</span>;
    if (k === "action" && r.whenTarget)
      return <span title="Only for moves into this range (edit in the side panel)">{`${v} (${r.whenTarget})`}</span>;
    if (k === "settings" && v) return <span title={`${v}\n(edit in the side panel)`}>{v}</span>;
    return v;
  };

  return (
    <div className="steptable split devtable" data-testid="devtable">
      <div className="st-bar">
        <select value={newType} onChange={(e) => setNewType(e.target.value)} data-testid="dt-new-type" title="The type of the new device">
          <option value="">(device type)</option>
          {typeChoices.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </select>
        <button onClick={addDevice} data-testid="dt-add-device" title="A new device of the chosen type, under the selected one">
          + Device
        </button>
        <button onClick={addInterlockRow} data-testid="dt-add-interlock" title="Another interlock on the selected device (a row under it)">
          + Interlock
        </button>
        <button
          onClick={deleteRow}
          className="danger"
          data-testid="dt-delete"
          title="Delete what is on the selected rows (Ctrl+- or Shift+Delete). A device's first row is the device: it goes with its interlocks. Any other row is one interlock. Ctrl+Z undoes"
        >
          Delete
        </button>
        <label
          className="st-toggle"
          title="Mark where else the device under the cursor appears (dashed outline; F3 / Shift+F3 jump to them)"
        >
          <input type="checkbox" checked={showMatches} onChange={(e) => setShowMatches(e.target.checked)} /> Show matches
        </label>
        {match && (
          <span className="small st-match-note">
            {match.join(", ")}:{" "}
            {matchCells.length ? `${matchCells.length} more place${matchCells.length === 1 ? "" : "s"} · F3 next` : "nowhere else here"}
          </span>
        )}
        <span className="grow" />
      </div>
      <datalist id="devtable-devices">
        {project.blocks.map((b) => (
          <option key={b.id} value={`${b.id} is `} />
        ))}
      </datalist>
      <div
        className="st-scroll"
        ref={grid}
        tabIndex={0}
        onKeyDown={onKey}
        style={{ scrollPaddingLeft: cols.slice(0, FROZEN).reduce((t, k) => t + widthOf(k), 0) }}
      >
        <table>
          <thead>
            <tr>
              {cols.map((k, ci) => {
                const c = devColumn(k);
                const w = widthOf(k);
                return (
                  <th key={k} style={{ width: w, minWidth: w, maxWidth: w, ...frozenStyle(ci) }} className={frozenClass(ci)} title={c.hint}>
                    {c.title}
                    <span
                      className={`col-resize${drag?.key === k ? " on" : ""}`}
                      title="Drag to change the width (saved with the file). Double-click: back to the standard width"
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
                key={`${r.block}:${r.il}:${ri}`}
                data-row={ri}
                className={`${r.first ? "first" : "more"}${parity.get(r.block) ? " alt" : ""}${many?.has(r.block) ? " picked" : ""}`}
              >
                {cols.map((k, ci) => {
                  const isCur = ri === r0 && ci === cur.c;
                  const na = notApplicable(r, k);
                  const badText = na ? undefined : bad(r, k);
                  const cls = [
                    isCur ? "cur" : "",
                    inRange(ri, ci) && anchor ? "sel" : "",
                    editable(r, k) ? "" : "ro",
                    na ? "na" : "",
                    !na && (k === "settings" || k === "type" || (INTERLOCK_KEYS.includes(k) && r.il >= 0)) ? "calc" : "",
                    badText ? "bad" : "",
                    !isCur && isMatch(r, k) ? "match" : "",
                    k,
                    frozenClass(ci),
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <td
                      key={k}
                      className={cls}
                      style={frozenStyle(ci)}
                      data-cell={`${ri}:${ci}`}
                      {...(badText ? { title: badText } : {})}
                      onMouseDown={(e) => {
                        if (edit && isCur) return;
                        if (edit) commit(0, 0);
                        if (e.ctrlKey || e.metaKey) {
                          // Ctrl+click: add this device to the picked ones, or take it out
                          const base = pickedDevices;
                          setAnchor(undefined);
                          if (base.includes(r.block) && base.length > 1) {
                            setPicks(base.filter((x) => x !== r.block));
                            grid.current?.focus();
                            e.preventDefault();
                            return;
                          }
                          setPicks(base.includes(r.block) ? base : [...base, r.block]);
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
          </tbody>
        </table>
        {!rows.length && <div className="banner">No devices here yet. Choose a type and press + Device.</div>}
      </div>
    </div>
  );
}
