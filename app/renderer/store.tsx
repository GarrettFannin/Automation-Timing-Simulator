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

/** What the step chart shows: the whole machine overview, one subsystem's steps, or (no subsystems) all steps. */
export const MACHINE = "__machine";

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
  }, []);

  const markSaved = useCallback((p: string, text: string) => {
    setPath(p);
    setSavedText(text);
  }, []);

  const undo = useCallback(() => setHist((h) => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future] } : h)), []);
  const redo = useCallback(() => setHist((h) => (h.future.length ? { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) } : h)), []);

  const project = hist.present;
  const dirty = useMemo(() => projectToYaml(project) !== savedText, [project, savedText]);
  const def = useCallback((t: string) => definitionFor(env.library, t), [env.library]);
  // the scope always names something that exists
  const subs = project.subsystems ?? [];
  const scope = !subs.length ? "" : scopeRaw === MACHINE || subs.some((x) => x.id === scopeRaw) ? scopeRaw : MACHINE;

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
  };
  return <Ctx.Provider value={store}>{props.children}</Ctx.Provider>;
}
