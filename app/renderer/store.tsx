import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { ProjectFile } from "../../src/schema/project.js";
import type { BlockDefinition } from "../../src/schema/block.js";
import { definitionFor } from "../../src/validateProject.js";
import { projectToYaml } from "../../src/edit/model.js";
import type { AppEnv } from "./env.js";
import type { Clip } from "../../src/edit/clipboard.js";

export type Selection =
  | { kind: "project" }
  | { kind: "start" }
  | { kind: "step"; id: string }
  | { kind: "stepEdge"; step: string; path: (number | "n")[] | "default" }
  | { kind: "block"; id: string; interlock?: number }
  | { kind: "signal"; id: string }
  | { kind: "rule"; index: number }
  | { kind: "subsystem"; id: string }
  | { kind: "buffer"; id: string };

/**
 * Where the device diagram is looking (React Flow viewport), so a new device can be placed in the top-left corner
 * of the pane at its current zoom. live: read it now (diagram shown); last: as it was when the diagram was left.
 */
type View = { x: number; y: number; zoom: number };
export type ViewMemory = { docId: number; scope: string; live?: () => View; last?: View; byScope: Map<string, View> };
export const devicesView: ViewMemory = { docId: -1, scope: "", byScope: new Map() };
/** The same for the step chart (per subsystem). */
export const stepsView: ViewMemory = { docId: -1, scope: "", byScope: new Map() };

/** The pane's top-left corner in diagram coordinates (a small margin in), for a view of that scope; undefined if never shown. */
export function paneTopLeft(mem: ViewMemory, docId: number, scope: string): { x: number; y: number } | undefined {
  if (mem.docId !== docId) return undefined;
  const vp = (mem.scope === scope ? mem.live?.() : undefined) ?? mem.byScope.get(scope) ?? (mem.scope === scope ? mem.last : undefined);
  if (!vp) return undefined;
  const margin = 24;
  return { x: Math.round((margin - vp.x) / vp.zoom), y: Math.round((margin - vp.y) / vp.zoom) };
}

/** First free spot from a corner: steps down and right while a box is already there. */
export function freeSpot(at: { x: number; y: number }, taken: { x: number; y: number }[]) {
  let p = at;
  for (let n = 0; n < 50 && taken.some((q) => Math.abs(q.x - p.x) < 20 && Math.abs(q.y - p.y) < 20); n++) p = { x: p.x + 30, y: p.y + 30 };
  return p;
}

/** What the step chart shows: the whole machine overview, one subsystem's steps, or (no subsystems) all steps. */
export const MACHINE = "__machine";
/** Asks for the machine overview even when there are no subsystems yet (from the + Subsystem button). */
export const MACHINE_OPEN = "__machine_open";

/**
 * A new interlock being filled in, in the side panel. Not in the file until its action and its first condition
 * (a device and a state) are chosen; the device table shows it as a yellow row meanwhile. One at a time.
 */
export interface InterlockDraft {
  block: string;
  action: string;
  device: string;
  state: string;
  onBlocked: "wait" | "fault";
}

export interface Store {
  env: AppEnv;
  project: ProjectFile;
  path?: string;
  dirty: boolean;
  /** Changes each time a file is opened or a new machine started, so the diagrams re-fit. */
  docId: number;
  /** Change the project. fn gets a copy it may change in place, or it may return a new project. */
  update: (fn: (draft: ProjectFile) => ProjectFile | void) => void;
  /** Replace the whole document (open / new). */
  load: (project: ProjectFile, path: string | undefined, savedText: string | undefined) => void;
  markSaved: (path: string, text: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  selection: Selection;
  select: (s: Selection) => void;
  message?: { text: string; tone: "info" | "warn" | "error" };
  notify: (text: string, tone?: "info" | "warn" | "error") => void;
  def: (typeAtVersion: string) => BlockDefinition | undefined;
  /** Machines with subsystems: MACHINE (the overview) or the subsystem shown. "" when there are no subsystems. */
  scope: string;
  setScope: (s: string) => void;
  /** Steps or devices copied or cut (kept while the app is open). */
  clip?: Clip;
  setClip: (c: Clip | undefined) => void;
  /** Escape: nothing selected. The diagrams drop their own (multi-)selections too. */
  clearSelection: () => void;
  /**
   * Select exactly these diagram boxes (node ids: step id, "blk:Id", "sig:Name", "rule:n", "sub:Id", "buf:Id") and
   * nothing else, e.g. after placing or pasting, so a drag moves only them. primary is shown in the panel.
   */
  selectOnly: (nodeIds: string[], primary: Selection, opts?: { fit?: boolean }) => void;
  /** Changes on every clearSelection / selectOnly; the diagrams apply onlyIds. */
  only: { n: number; ids: string[]; at: number; fit?: boolean };
  ilDraft?: InterlockDraft;
  setIlDraft: (d: InterlockDraft | undefined) => void;
}

const Ctx = createContext<Store | undefined>(undefined);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("no store");
  return s;
}

interface History {
  past: ProjectFile[];
  present: ProjectFile;
  future: ProjectFile[];
}

export function StoreProvider(props: { env: AppEnv; initial: ProjectFile; children: React.ReactNode }) {
  const { env } = props;
  const [hist, setHist] = useState<History>({ past: [], present: props.initial, future: [] });
  const [path, setPath] = useState<string | undefined>(undefined);
  const [docId, setDocId] = useState(0);
  const [savedText, setSavedText] = useState<string>(() => projectToYaml(props.initial));
  const [selection, select] = useState<Selection>({ kind: "project" });
  const [message, setMessage] = useState<Store["message"]>();
  const [scopeRaw, setScope] = useState<string>(MACHINE);
  const [clip, setClip] = useState<Clip | undefined>();
  const [ilDraftRaw, setIlDraft] = useState<InterlockDraft | undefined>();
  const [only, setOnly] = useState<Store["only"]>({ n: 0, ids: [], at: 0 });
  const selectOnly = useCallback((ids: string[], primary: Selection, opts?: { fit?: boolean }) => {
    select(primary);
    setOnly((o) => ({ n: o.n + 1, ids, at: Date.now(), fit: opts?.fit }));
  }, []);
  const clearSelection = useCallback(() => selectOnly([], { kind: "project" }), [selectOnly]);
  const timer = useRef<number | undefined>(undefined);

  const notify = useCallback((text: string, tone: "info" | "warn" | "error" = "info") => {
    setMessage({ text, tone });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMessage(undefined), tone === "info" ? 6000 : 12000);
  }, []);

  const update = useCallback((fn: (draft: ProjectFile) => ProjectFile | void) => {
    setHist((h) => {
      const draft = structuredClone(h.present);
      const next = fn(draft) ?? draft;
      if (JSON.stringify(next) === JSON.stringify(h.present)) return h;
      return { past: [...h.past.slice(-199), h.present], present: next, future: [] };
    });
  }, []);

  const load = useCallback((project: ProjectFile, p: string | undefined, text: string | undefined) => {
    setHist({ past: [], present: project, future: [] });
    setPath(p);
    setSavedText(text ?? "");
    select({ kind: "project" });
    setScope(MACHINE);
    setDocId((n) => n + 1);
    setMessage(undefined);
    setIlDraft(undefined);
  }, []);

  const markSaved = useCallback((p: string, text: string) => {
    setPath(p);
    setSavedText(text);
  }, []);

  const undo = useCallback(
    () =>
      setHist((h) =>
        h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future] } : h,
      ),
    [],
  );
  const redo = useCallback(
    () => setHist((h) => (h.future.length ? { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) } : h)),
    [],
  );

  const project = hist.present;
  const dirty = useMemo(() => projectToYaml(project) !== savedText, [project, savedText]);
  const def = useCallback((t: string) => definitionFor(env.library, t), [env.library]);
  // the scope always names something that exists
  const subs = project.subsystems ?? [];
  const scope = !subs.length ? (scopeRaw === MACHINE_OPEN ? MACHINE : "") : subs.some((x) => x.id === scopeRaw) ? scopeRaw : MACHINE;

  // a draft for a device that is gone (deleted, renamed, undone) is dropped
  const ilDraft = ilDraftRaw && project.blocks.some((b) => b.id === ilDraftRaw.block) ? ilDraftRaw : undefined;

  const store: Store = {
    env,
    project,
    path,
    dirty,
    docId,
    update,
    load,
    markSaved,
    undo,
    redo,
    canUndo: hist.past.length > 0,
    canRedo: hist.future.length > 0,
    selection,
    select,
    message,
    notify,
    def,
    scope,
    setScope,
    clip,
    setClip,
    clearSelection,
    selectOnly,
    only,
    ilDraft,
    setIlDraft,
  };
  return <Ctx.Provider value={store}>{props.children}</Ctx.Provider>;
}
