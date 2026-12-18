import { copyBlocks, copySteps, cutBlocks, cutSteps, paste } from "../../src/edit/clipboard.js";
import { MACHINE, useStore } from "./store.js";

/** Copy, cut and paste for steps and devices, used by the Edit menu / Ctrl+C, X, V and the panel buttons. */
export function useClipOps() {
  const { project, update, select, notify, scope, selection, clip, setClip, selectOnly } = useStore();
  const name = (id: string) => id;
  const list = (ids: string[], f = (x: string) => x) => (ids.length > 3 ? `${ids.length}` : ids.map((x) => `"${f(x)}"`).join(", "));

  const copy = (kind: "steps" | "blocks", ids: string[]) => {
    if (!ids.length) return false;
    setClip(kind === "steps" ? copySteps(project, ids) : copyBlocks(project, ids));
    notify(`Copied ${kind === "steps" ? `step${ids.length > 1 ? "s" : ""} ${list(ids, name)}` : `device${ids.length > 1 ? "s" : ""} ${list(ids)}`}. Paste with Ctrl+V.`);
    return true;
  };

  const cut = (kind: "steps" | "blocks", ids: string[]) => {
    if (!ids.length) return false;
    const r = kind === "steps" ? cutSteps(project, ids) : cutBlocks(project, ids);
    if (!r) {
      notify("A machine needs at least one step: cut fewer steps.", "warn");
      return true;
    }
    update(() => r.project);
    setClip({ ...r.clip, from: scope });
    select({ kind: "project" });
    notify(
      `Cut ${kind === "steps" ? `step${ids.length > 1 ? "s" : ""}` : `device${ids.length > 1 ? "s" : ""}`} ${list(ids, kind === "steps" ? name : undefined)}. ` +
        (project.subsystems.length ? "Open the subsystem to move them to and paste (Ctrl+V)." : "Paste them back with Ctrl+V.") +
        " Until then, anything that uses them is listed under Problems.",
    );
    return true;
  };

  /** The subsystem a paste goes into: the one shown, or the one selected on the machine overview. */
  const target = () =>
    !project.subsystems.length ? undefined : scope && scope !== MACHINE ? scope : selection.kind === "subsystem" ? selection.id : undefined;

  const doPaste = () => {
    if (!clip) return false;
    const to = target();
    const r = paste(project, clip, to);
    update(() => r.project);
    // a cut pastes once under its own ids; after that the clipboard holds copies
    if (clip.cut) setClip({ ...clip, cut: false });
    const what = clip.kind === "steps" ? `step${r.ids.length > 1 ? "s" : ""}` : `device${r.ids.length > 1 ? "s" : ""}`;
    const where = to ? ` into ${project.subsystems.find((x) => x.id === to)?.name ?? to}` : "";
    const extra = [
      r.renamed.length ? `New ids: ${r.renamed.join(", ")}.` : "",
      r.movedDevices.length && clip.kind === "steps" ? `${r.movedDevices.join(", ")} moved with ${r.ids.length > 1 ? "them" : "it"}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    notify(`Pasted ${r.ids.length} ${what}${where}. ${extra}`);
    // only what was pasted is selected, so a drag moves just that
    const nodeIds = clip.kind === "steps" ? r.ids : r.ids.map((id) => `blk:${id}`);
    const primary = r.ids.length === 1 ? (clip.kind === "steps" ? { kind: "step" as const, id: r.ids[0]! } : { kind: "block" as const, id: r.ids[0]! }) : { kind: "project" as const };
    selectOnly(nodeIds, primary);
    return clip.kind;
  };

  return { copy, cut, paste: doPaste, clip, target };
}
