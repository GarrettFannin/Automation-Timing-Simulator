import type { Finding } from "../analysis/logic.js";
import type { Analysis } from "../analysis/sensitivity.js";
import type { Mode } from "../engine/model.js";
import type { SimulationReport } from "../engine/results.js";
import type { ProjectFile } from "../schema/project.js";
import type { BlockLibrary } from "../load.js";
import { definitionFor } from "../validateProject.js";
import { cycleInfo } from "../engine/cycle.js";

/**
 * A single self-contained HTML page (no internet needed): summary, logic findings, timing bars,
 * bit chart, what to speed up, sensitivity, spread, waiting and busy share, with a time cursor.
 */

/** Cycles alternate blue and green. Orange is kept for interlock holds and red for problems, so neither is used here. */
const PART_COLORS = ["#4E79A7", "#59A14F"];
const MODES: Mode[] = ["min", "typ", "max"];
const MODE_NAME: Record<Mode, string> = { min: "Best case", typ: "Typical", max: "Worst case" };

const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const sec = (ms: number | undefined) => (ms === undefined || !Number.isFinite(ms) ? "–" : `${(ms / 1000).toFixed(2)} s`);
const dur = (ms: number) => (Math.abs(ms) < 1000 ? `${Math.round(ms * 10) / 10} ms` : sec(ms));
const partColor = (part: number) => PART_COLORS[part % PART_COLORS.length]!;

function niceStep(span: number, target = 10) {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

/**
 * A time chart over the whole run. The row labels sit in their own fixed column; the plot scrolls left / right.
 * x(t) is measured from the plot's left edge.
 */
interface Chart {
  from: number;
  to: number;
  labelW: number;
  plotW: number;
  x: (t: number) => number;
  /** Shaded span (the steady-state cycles) to help find your way along the run. */
  steady?: { from: number; to: number };
  /** Row labels, collected while drawing. */
  lab: string[];
}

/** Left margin inside the scrolling plot, so the first time label is not cut off. */
const PAD = 14;

/** Labels column + scrolling plot, sharing rows. */
function scrolling(c: Chart, plot: string, height: number): string {
  const s = c.steady;
  // the steady-state span is marked under the time axis, without shading the chart
  const shade = s
    ? `<path d="M${c.x(s.from)},${height + 18} v4 H${c.x(s.to)} v-4" class="steadymark"/><text x="${(c.x(s.from) + c.x(s.to)) / 2}" y="${height + 32}" class="tick">steady state (2 cycles)</text>`
    : "";
  const labels = c.lab.join("\n");
  c.lab = [];
  return `<div class="chartwrap"><svg class="labels" width="${c.labelW}" height="${height + 38}">${labels}</svg>
<div class="scroller"><svg class="chart" width="${c.plotW + 40}" height="${height + 38}" data-from="${c.from}" data-to="${c.to}" data-left="${PAD}" data-width="${c.plotW}">
${shade}${axis(c, 0, height)}${plot}
<line class="cursor" x1="${PAD}" x2="${PAD}" y1="0" y2="${height}"/></svg></div></div>`;
}

function axis(c: Chart, y: number, height: number): string {
  const step = niceStep(c.to - c.from, Math.max(10, c.plotW / 110));
  const out: string[] = [];
  for (let t = Math.ceil(c.from / step) * step; t <= c.to + 1e-9; t += step) {
    const x = c.x(t);
    out.push(`<line x1="${x}" x2="${x}" y1="${y}" y2="${y + height}" class="grid"/>`);
    out.push(`<text x="${x}" y="${y + height + 14}" class="tick">${(t / 1000).toFixed(step < 1000 ? 1 : 0)} s</text>`);
  }
  return out.join("");
}

/** A row of markers where parts came out, each with the running total. */
function partsRow(run: SimulationReport["results"]["typ"]["run"], c: Chart, y: number, label: string): string {
  c.lab.push(`<text x="${c.labelW - 8}" y="${y + 15}" class="label partlabel" text-anchor="end">${esc(label)}</text>`);
  const out: string[] = [];
  let lastLabelX = -Infinity;
  for (const p of run.partsIn) {
    if (p.t < c.from || p.t > c.to) continue;
    const x = c.x(p.t);
    out.push(
      `<path d="M${x - 4},${y + 21} L${x + 4},${y + 21} L${x},${y + 14} Z" class="loadmark"><title>Part${p.count > 1 ? "s" : ""} loaded at ${sec(p.t)}: ${p.count > 1 ? `${p.count} parts, ` : ""}${p.total} so far (cycle ${p.cycle + 1}, step "${esc(stepName(run, p.step))}")</title></path>`,
    );
  }
  for (const p of run.partsOut) {
    if (p.t < c.from || p.t > c.to) continue;
    const x = c.x(p.t);
    out.push(
      `<path d="M${x - 5},${y + 4} L${x + 5},${y + 4} L${x},${y + 13} Z" class="partmark"><title>Part${p.count > 1 ? "s" : ""} complete at ${sec(p.t)}: ${p.count > 1 ? `${p.count} parts, ` : ""}${p.total} so far (cycle ${p.cycle + 1}, step "${esc(stepName(run, p.step))}")</title></path>`,
    );
    if (x - lastLabelX > 22) {
      out.push(`<text x="${x}" y="${y + 23}" class="partcount" text-anchor="middle">${p.total}</text>`);
      lastLabelX = x;
    }
  }
  return out.join("");
}

const stepName = (run: SimulationReport["results"]["typ"]["run"], id: string) => id;

function timingChart(report: SimulationReport, project: ProjectFile, c: Chart): string {
  const run = report.results.typ.run;
  // rows are titled by the step's id, as on the step chart
  const stepNames = [...new Map(run.steps.map((s) => [s.step, s.step])).entries()];
  const partSteps = new Set(cycleInfo(project).partSteps.map((p) => p.id));
  const blocks = [...new Set(run.actions.map((a) => a.block))];
  const rowH = 22;
  const out: string[] = [];
  let y = 0;
  out.push(partsRow(run, c, y, "✔ Parts complete"));
  y += rowH + 6;
  const visible = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && b >= c.from && a <= c.to;
  const clip = (t: number) => Math.min(Math.max(t, c.from), c.to);
  // with subsystems, steps are grouped under their subsystem, in the subsystem order
  const subOf = new Map(project.steps.map((st) => [st.id, st.subsystem ?? ""]));
  const groups = run.subsystems.length ? run.subsystems.map((sub) => ({ title: `Steps · ${sub.name}`, ids: stepNames.filter(([id]) => subOf.get(id) === sub.id) })) : [{ title: "Steps", ids: stepNames }];
  const waitsOf = new Map<string, SimulationReport["results"]["typ"]["run"]["subsystems"][number]["waits"]>();
  const bufName = (id: string) => run.buffers.find((x) => x.id === id)?.name ?? id;
  for (const sub of run.subsystems) for (const w of sub.waits) waitsOf.set(w.step, [...(waitsOf.get(w.step) ?? []), w]);
  for (const group of groups) {
  c.lab.push(`<text x="4" y="${y + 15}" class="section">${esc(group.title)}</text>`);
  y += rowH;
  for (const [id, name] of group.ids) {
    const isPart = partSteps.has(id);
    c.lab.push(`<text x="${c.labelW - 8}" y="${y + 15}" class="label${isPart ? " partlabel" : ""}" text-anchor="end">${isPart ? "✔ " : ""}${esc(name)}</text>`);
    for (const s of run.steps.filter((x) => x.step === id)) {
      if (s.readyAt !== undefined && s.startedAt === undefined && s.readyAt <= c.to) {
        const x1 = c.x(clip(s.readyAt));
        out.push(`<rect x="${x1}" y="${y + 6}" width="${Math.max(c.x(c.to) - x1, 2)}" height="10" class="wait stuck"><title>${esc(name)}, cycle ${s.part + 1}: never started, waiting for ${esc(s.waitedFor.join("; "))}</title></rect>`);
        out.push(`<text x="${x1 - 6}" y="${y + 15}" class="label stucktext" text-anchor="end">Cycle ${s.part + 1} never starts</text>`);
      }
      if (s.waitMs > 0 && s.readyAt !== undefined && visible(s.readyAt, s.startedAt)) {
        const x1 = c.x(clip(s.readyAt));
        const x2 = c.x(clip(s.startedAt!));
        out.push(`<rect x="${x1}" y="${y + 6}" width="${Math.max(x2 - x1, 0)}" height="10" class="wait"><title>${esc(name)}, cycle ${s.part + 1}: waiting ${dur(s.waitMs)} for ${esc(s.waitedFor.join("; "))}</title></rect>`);
      }
      if (!visible(s.startedAt, s.doneAt)) continue;
      const x1 = c.x(clip(s.startedAt!));
      const x2 = c.x(clip(s.doneAt!));
      out.push(
        `<rect x="${x1}" y="${y + 3}" width="${Math.max(x2 - x1, 1.5)}" height="16" rx="2" fill="${partColor(s.part)}"${isPart ? ' class="partbar"' : ""}><title>${esc(name)}, cycle ${s.part + 1}: ${sec(s.startedAt)} to ${sec(s.doneAt)} (${dur(s.doneAt! - s.startedAt!)})${isPart ? ", finishes a part" : ""}</title></rect>`,
      );
      if (isPart && s.doneAt! <= c.to) out.push(`<path d="M${x2 - 5},${y} L${x2 + 5},${y} L${x2},${y + 8} Z" class="partmark"/>`);
      // "Cycle 12" needs about 56 px; shorter bars show the cycle in their tooltip only
      if (x2 - x1 > 60) out.push(`<text x="${x1 + 4}" y="${y + 15}" class="bar">Cycle ${s.part + 1}</text>`);
    }
    // waiting at a buffer: starved (no part) or blocked (no room)
    for (const w of waitsOf.get(id) ?? []) {
      const end = w.to ?? c.to;
      if (!visible(w.from, end)) continue;
      const x1 = c.x(clip(w.from));
      const x2 = c.x(clip(end));
      out.push(
        `<rect x="${x1}" y="${y + 6}" width="${Math.max(x2 - x1, 0)}" height="10" class="${w.kind}"><title>${esc(name)}, cycle ${w.cycle + 1}: ${w.kind === "starved" ? `starved, no part in ${esc(bufName(w.buffer))}` : `blocked, ${esc(bufName(w.buffer))} full`} for ${dur(end - w.from)}</title></rect>`,
      );
    }
    y += rowH;
  }
  }
  // buffer levels
  if (run.buffers.length) {
    c.lab.push(`<text x="4" y="${y + 15}" class="section">Buffers</text>`);
    y += rowH;
    for (const bf of run.buffers) {
      const h = 18;
      c.lab.push(`<text x="${c.labelW - 8}" y="${y + 15}" class="label" text-anchor="end">${esc(bf.name)} (${bf.capacity})</text>`);
      const yOf = (n: number) => y + 2 + h - (n / bf.capacity) * h;
      let d = "";
      bf.levels.forEach(([t, n], i) => {
        const tEnd = bf.levels[i + 1]?.[0] ?? c.to;
        if (tEnd < c.from || t > c.to) return;
        const x1 = c.x(clip(t));
        const x2 = c.x(clip(tEnd));
        d += `${d ? "L" : "M"}${x1},${yOf(n)} L${x2},${yOf(n)} `;
        if (x2 - x1 > 22 && n > 0) out.push(`<text x="${x1 + 3}" y="${yOf(n) - 1}" class="small">${n}</text>`);
      });
      out.push(`<line x1="${c.x(c.from)}" y1="${yOf(bf.capacity)}" x2="${c.x(c.to)}" y2="${yOf(bf.capacity)}" class="base"/><path d="${d}" class="level"/>`);
      y += rowH + 4;
    }
  }
  c.lab.push(`<text x="4" y="${y + 15}" class="section">Devices</text>`);
  y += 0;
  for (const b of blocks) {
    y += rowH;
    c.lab.push(`<text x="${c.labelW - 8}" y="${y + 15}" class="label" text-anchor="end">${esc(b)}</text>`);
    for (const a of run.actions.filter((x) => x.block === b)) {
      if (a.heldMs > 0 && visible(a.requestedAt, a.startedAt)) {
        const x1 = c.x(clip(a.requestedAt));
        const x2 = c.x(clip(a.startedAt));
        out.push(`<rect x="${x1}" y="${y + 6}" width="${Math.max(x2 - x1, 0)}" height="10" class="held"><title>${esc(b)}.${esc(a.action)}, cycle ${a.part + 1}: held ${dur(a.heldMs)} by ${esc(a.heldBy ?? "")}</title></rect>`);
      }
      if (!visible(a.startedAt, a.doneAt)) continue;
      const x1 = c.x(clip(a.startedAt));
      const x2 = c.x(clip(a.doneAt));
      const by = a.byRung ? "IN when" : `step "${esc(stepName(run, a.step))}"`;
      const stoppedText = a.stopped ? ` (${a.stopped === "stop" ? "stopped" : "reset"} part-way)` : "";
      out.push(
        `<rect x="${x1}" y="${y + 3}" width="${Math.max(x2 - x1, 1.5)}" height="16" rx="2" fill="${partColor(a.part)}" opacity="0.85"><title>${esc(b)}.${esc(a.action)}${a.label ? ` (${esc(a.label)})` : ""}, cycle ${a.part + 1}, ${by}: ${dur(a.doneAt - a.startedAt)}${stoppedText}</title></rect>`,
      );
      // a stopped action ends with a dark bar and a cross
      if (a.stopped) out.push(`<rect x="${x2 - 3}" y="${y + 1}" width="3" height="20" class="stopmark"><title>${esc(b)}.${esc(a.action)}${stoppedText}</title></rect><text x="${x2 + 3}" y="${y + 15}" class="stoptext">${a.stopped === "stop" ? "stop" : "reset"}</text>`);
      if (x2 - x1 > 50) out.push(`<text x="${x1 + 4}" y="${y + 15}" class="bar">${esc(a.label ?? a.action)}</text>`);
    }
  }
  y += rowH;
  return scrolling(c, out.join("\n"), y);
}

function bitChart(report: SimulationReport, project: ProjectFile, library: BlockLibrary, c: Chart): string {
  const run = report.results.typ.run;
  const signals: string[] = [];
  for (const b of project.blocks) {
    const def = definitionFor(library, b.type);
    for (const io of def?.io ?? []) signals.push(`${b.id}.${io.id}`);
  }
  const used = new Set(run.trace.filter((e) => e.kind === "io").map((e) => e.ref));
  const rows = signals.filter((s) => used.has(s));
  const rowH = 20;
  const top = 30;
  const out: string[] = [partsRow(run, c, 0, "✔ Parts complete")];
  rows.forEach((sig, i) => {
    const y = top + i * rowH;
    const hi = y + 4;
    const lo = y + 16;
    let value = false;
    const changes: [number, boolean][] = [];
    for (const e of run.trace) {
      if (e.kind !== "io" || e.ref !== sig) continue;
      if (e.t <= c.from) value = e.value === true;
      else if (e.t <= c.to) changes.push([e.t, e.value === true]);
    }
    let x = c.x(c.from);
    const pts = [`${x},${value ? hi : lo}`];
    for (const [t, v] of changes) {
      const xt = c.x(t);
      pts.push(`${xt},${value ? hi : lo}`, `${xt},${v ? hi : lo}`);
      value = v;
      x = xt;
    }
    pts.push(`${c.x(c.to)},${value ? hi : lo}`);
    c.lab.push(`<text x="${c.labelW - 8}" y="${y + 14}" class="label small" text-anchor="end">${esc(sig)}</text>`);
    out.push(`<polygon points="${c.x(c.from)},${lo} ${pts.join(" ")} ${c.x(c.to)},${lo}" class="high"/>`);
    out.push(`<polyline points="${pts.join(" ")}" class="wave"/>`);
  });
  const h = top + rows.length * rowH;
  return scrolling(c, out.join("\n"), h);
}

function barChart(items: { label: string; value: number; note: string }[], color: string): string {
  if (!items.length) return "<p class='muted'>Nothing to show.</p>";
  const labelW = 300;
  const plotW = 420;
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1e-9);
  const rows = items.map((it, k) => {
    const y = k * 24;
    const w = (Math.abs(it.value) / max) * plotW;
    return `<text x="${labelW - 8}" y="${y + 15}" class="label" text-anchor="end">${esc(it.label)}</text>
<rect x="${labelW}" y="${y + 4}" width="${Math.max(w, 1)}" height="14" rx="2" fill="${color}"/>
<text x="${labelW + w + 6}" y="${y + 15}" class="label">${esc(it.note)}</text>`;
  });
  return `<svg width="${labelW + plotW + 160}" height="${items.length * 24 + 6}">${rows.join("")}</svg>`;
}

function tornado(a: Analysis): string {
  const items = a.sensitivity.filter((s) => !s.failed && Math.abs(s.swingMs) > 0.5).slice(0, 12);
  if (!items.length) return "<p class='muted'>None of the ranges change the cycle time.</p>";
  const labelW = 300;
  const plotW = 420;
  const lo = Math.min(...items.map((i) => Math.min(i.cycleAtBestMs!, i.cycleAtWorstMs!)), a.baseCycleMs);
  const hi = Math.max(...items.map((i) => Math.max(i.cycleAtBestMs!, i.cycleAtWorstMs!)), a.baseCycleMs);
  const x = (t: number) => labelW + ((t - lo) / Math.max(hi - lo, 1e-9)) * plotW;
  const rows = items.map((it, k) => {
    const y = k * 24;
    const x1 = x(Math.min(it.cycleAtBestMs!, it.cycleAtWorstMs!));
    const x2 = x(Math.max(it.cycleAtBestMs!, it.cycleAtWorstMs!));
    const r = it.range;
    return `<text x="${labelW - 8}" y="${y + 15}" class="label" text-anchor="end">${esc(it.label)} (${r.min}/${r.typ}/${r.max}${it.unit ? " " + esc(it.unit) : ""})</text>
<rect x="${x1}" y="${y + 4}" width="${Math.max(x2 - x1, 1)}" height="14" rx="2" fill="#B07AA1"><title>${sec(it.cycleAtBestMs)} to ${sec(it.cycleAtWorstMs)}</title></rect>
<text x="${x2 + 6}" y="${y + 15}" class="label">${sec(it.cycleAtBestMs)} – ${sec(it.cycleAtWorstMs)}</text>`;
  });
  const bx = x(a.baseCycleMs);
  const h = items.length * 24;
  return `<svg width="${labelW + plotW + 170}" height="${h + 24}">${rows.join("")}
<line x1="${bx}" x2="${bx}" y1="0" y2="${h}" class="base"/><text x="${bx}" y="${h + 16}" class="tick">typical ${sec(a.baseCycleMs)}</text></svg>`;
}

function histogram(a: Analysis): string {
  const sp = a.spread;
  if (!sp || !sp.values.length) return "";
  const bins = 24;
  const lo = sp.min;
  const hi = sp.max;
  const width = Math.max(hi - lo, 1e-9);
  const counts = new Array(bins).fill(0) as number[];
  for (const v of sp.values) counts[Math.min(bins - 1, Math.floor(((v - lo) / width) * bins))]!++;
  const maxC = Math.max(...counts);
  const W = 600;
  const H = 120;
  const bw = W / bins;
  const bars = counts.map((n, i) => `<rect x="${40 + i * bw + 1}" y="${H - (n / maxC) * H}" width="${bw - 2}" height="${(n / maxC) * H}" fill="#76B7B2"/>`);
  const xp = (v: number) => 40 + ((v - lo) / width) * W;
  const marks = [
    ["5%", sp.p5],
    ["median", sp.p50],
    ["95%", sp.p95],
  ]
    .map(([l, v]) => `<line x1="${xp(v as number)}" x2="${xp(v as number)}" y1="0" y2="${H}" class="base"/><text x="${xp(v as number)}" y="${H + 14}" class="tick">${l} ${sec(v as number)}</text>`)
    .join("");
  return `<svg width="${W + 80}" height="${H + 34}">${bars.join("")}${marks}
<text x="40" y="${H + 30}" class="tick" text-anchor="start">${sec(lo)}</text><text x="${40 + W}" y="${H + 30}" class="tick" text-anchor="end">${sec(hi)}</text></svg>`;
}

/**
 * Two bar charts per part (typical case), each on its own scale so neither hides the other:
 * when each part came out (time since a standing start), and how long each part took from loading to complete.
 */
function allPartsChart(report: SimulationReport): string {
  const r = report.results;
  const n = report.parts;
  const parts = r.typ.perPart;
  if (!parts.length) return "<p class='muted'>No part came out in the typical case.</p>";
  const total = r.typ.allPartsMs;
  const prod = parts.filter((p) => p.productionMs !== undefined).map((p) => p.productionMs!);
  const caption =
    total !== undefined
      ? `Typical: <b>${sec(total)}</b> to make ${n} parts from a standing start (best case ${sec(r.min.allPartsMs)}, worst case ${sec(r.max.allPartsMs)}).`
      : `<span class="bad">The typical case made ${parts.length} of ${n} parts before it stopped.</span>`;
  const prodText = prod.length ? ` Each part took ${sec(Math.min(...prod))} to ${sec(Math.max(...prod))} from loading to complete.` : "";
  const outChart = partBars(
    n,
    (k) => parts.find((x) => x.n === k + 1)?.outMs,
    "pbar",
    (k, v) => `Part ${k + 1} out at ${sec(v)}`,
  );
  const prodChart = prod.length
    ? partBars(
        n,
        (k) => parts.find((x) => x.n === k + 1)?.productionMs,
        "prodbar",
        (k, v) => `Part ${k + 1} took ${sec(v)} from loading to complete`,
      )
    : "";
  const noProd = !prod.length
    ? `<p class="muted small">Time from loading to complete is not shown: mark the step where a part enters with <b>Part loaded</b> (it needs to come before the part's <b>Part complete</b> step).</p>`
    : "";
  return `<p class="muted">${caption}${prodText}</p>
<div class="partcharts"><div><h4>Part out at (time since start)</h4>${outChart}</div>${prodChart ? `<div><h4>Time to produce each part (loaded to complete)</h4>${prodChart}</div>` : ""}</div>${noProd}`;
}

/** Vertical bars, one per part, on a scale of their own; ✕ where a part never came out. */
function partBars(n: number, value: (k: number) => number | undefined, cls: "pbar" | "prodbar", title: (k: number, v: number) => string): string {
  const vals = Array.from({ length: n }, (_, k) => value(k));
  const max = Math.max(...vals.map((v) => v ?? 0), 1);
  const yStep = niceStep(max, 5);
  const top = Math.ceil(max / yStep) * yStep;
  const left = 56;
  const H = 180;
  const W = Math.min(560, Math.max(220, n * 26));
  const slot = W / n;
  const bw = Math.max(1.5, Math.min(18, slot * 0.6));
  const y = (t: number) => 10 + H - (t / top) * H;
  const out: string[] = [];
  for (let t = 0; t <= top + 1e-9; t += yStep) {
    out.push(`<line x1="${left}" x2="${left + W}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${left - 6}" y="${y(t) + 4}" class="tick" text-anchor="end">${(t / 1000).toFixed(yStep < 1000 ? 1 : 0)} s</text>`);
  }
  const labelEvery = Math.ceil(n / Math.max(1, Math.floor(W / 24)));
  for (let k = 0; k < n; k++) {
    const cx = left + slot * (k + 0.5);
    const v = vals[k];
    if (v !== undefined) {
      // at least 2 px, so a part that took very little time still shows
      const h = Math.max(2, 10 + H - y(v));
      out.push(`<rect x="${cx - bw / 2}" y="${10 + H - h}" width="${bw}" height="${h}" class="${cls}"><title>${title(k, v)}</title></rect>`);
    } else out.push(`<text x="${cx}" y="${10 + H - 4}" class="tick bad" text-anchor="middle">✕</text>`);
    if ((k + 1) % labelEvery === 0 || k === 0) out.push(`<text x="${cx}" y="${10 + H + 14}" class="tick">${k + 1}</text>`);
  }
  out.push(`<text x="${left + W / 2}" y="${10 + H + 30}" class="tick">part number</text>`);
  return `<svg width="${left + W + 20}" height="${H + 50}">${out.join("")}</svg>`;
}

export function renderHtml(
  project: ProjectFile,
  library: BlockLibrary,
  report: SimulationReport,
  findings: Finding[],
  analysis: Analysis | undefined,
  appVersion: string,
  /** shown in place of the analysis while it is still being worked out */
  analysisPending?: string,
): string {
  const r = report.results;
  const status = (m: Mode) => {
    const run = r[m].run;
    if (run.status === "ok" && run.violations.length) return `<span class="bad">RULE BROKEN</span>`;
    return run.status === "ok" ? `<span class="ok">OK</span>` : `<span class="bad">${run.status.toUpperCase()}</span>`;
  };
  const row = (label: string, f: (m: Mode) => string) => `<tr><th>${label}</th>${MODES.map((m) => `<td>${f(m)}</td>`).join("")}</tr>`;
  const summary = `<table class="summary"><tr><th></th>${MODES.map((m) => `<th>${MODE_NAME[m]}</th>`).join("")}</tr>
${row("Cycle time", (m) => sec(r[m].steady?.cycleMs))}
${report.partsPerCycle !== 1 ? row(`Time per part (${report.partsPerCycle} per cycle)`, (m) => sec(r[m].steady?.perPartMs)) : ""}
${row("Parts per hour", (m) => (r[m].steady ? r[m].steady!.partsPerHour.toFixed(0) : "–"))}
${row("Time in machine", (m) => sec(r[m].steady?.partTimeMs))}
${row("First part out", (m) => sec(r[m].steady?.firstPartMs))}
${row(`Time to make ${report.parts} parts`, (m) => sec(r[m].allPartsMs))}
${row("Status", status)}</table>`;

  const subSt = r.typ.steady?.subsystems;
  const subsystemsHtml = subSt
    ? `<h2>Subsystems</h2><p class="muted">Typical case, steady state. <b>Own cycle</b>: a cycle of the subsystem without waiting at buffers, how fast it could run on its own. The longest per part is the bottleneck (★); the others wait for it.</p>
<table><tr><th>Subsystem</th><th>Own cycle</th><th>Working</th><th>Starved (no part)</th><th>Blocked (no room)</th></tr>${subSt
        .map(
          (x) =>
            `<tr><td>${x.id === r.typ.steady!.bottleneck ? "★ " : ""}${esc(x.name)}</td><td>${sec(x.ownCycleMs)}</td><td>${Math.round(x.working * 100)}%</td><td>${Math.round(x.starved * 100)}%</td><td>${Math.round(x.blocked * 100)}%</td></tr>`,
        )
        .join("")}</table>
${r.typ.steady!.buffers!.length ? `<h3>Buffers</h3><table><tr><th>Buffer</th><th>Holds</th><th>Average</th><th>Most</th></tr>${r.typ.steady!.buffers!.map((b) => `<tr><td>${esc(b.name)}</td><td>${b.capacity}</td><td>${b.averageLevel.toFixed(1)}</td><td>${b.maxLevel}</td></tr>`).join("")}</table><p class="muted">A buffer that stays full is waiting for the subsystem after it; one that stays empty is waiting for the one before.</p>` : ""}`
    : "";

  const problems: string[] = [];
  for (const f of findings) {
    problems.push(`<div class="finding ${f.severity}"><b>${f.severity === "error" ? "Error" : "Warning"}:</b> ${esc(f.title)}<ul>${f.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`);
  }
  const ruleSeen = new Set<string>();
  for (const m of ["typ", "min", "max"] as const) {
    for (const v of r[m].run.violations) {
      if (ruleSeen.has(v.rule)) continue;
      ruleSeen.add(v.rule);
      problems.push(`<div class="finding error"><b>Rule broken (${MODE_NAME[m].toLowerCase()}):</b> "${esc(v.rule)}" at ${sec(v.t)}<ul><li>${esc(v.detail)}</li></ul></div>`);
    }
    const run = r[m].run;
    if (run.status !== "ok") {
      const typLines = (r.typ.run.stuck?.lines ?? []).join("|");
      const same = m !== "typ" && r.typ.run.status === run.status && (run.stuck?.lines ?? []).join("|") === typLines;
      if (same) {
        problems.push(`<div class="finding error"><b>${MODE_NAME[m]}: ${run.status.toUpperCase()}</b> the same way as the typical case, at ${sec(run.endTime)}.</div>`);
      } else {
        problems.push(`<div class="finding error"><b>${MODE_NAME[m]}: ${run.status.toUpperCase()}.</b> ${esc(run.message ?? "")}<ul>${(run.stuck?.lines ?? []).map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`);
      }
    }
  }
  const warnSeen = new Set<string>();
  for (const m of MODES) {
    for (const w of r[m].run.warnings) {
      if (warnSeen.has(w.key)) continue;
      warnSeen.add(w.key);
      problems.push(`<div class="finding warning"><b>Warning:</b> ${esc(w.text)}</div>`);
    }
  }

  const st = r.typ.steady;
  let charts = "<p class='muted'>No timing charts: nothing ran.</p>";
  const ranAnything = r.typ.run.steps.some((s) => s.startedAt !== undefined);
  if (st || ranAnything) {
    // the whole run, scrolling; about two cycles fill the visible width
    const from = 0;
    const to = Math.max(r.typ.run.endTime, 1);
    const labelW = 200;
    const view = 880;
    const perMs = st ? view / (2 * st.cycleMs) : view / to;
    const plotW = Math.min(60_000, Math.max(view, to * perMs));
    const chart: Chart = {
      from,
      to,
      labelW,
      plotW,
      x: (t) => PAD + ((t - from) / (to - from)) * plotW,
      steady: st ? { from: Math.max(0, st.window.to - 2 * st.cycleMs), to: st.window.to } : undefined,
      lab: [],
    };
    const what = st
      ? `Typical case, the whole run (0 to ${sec(to)}). Scroll left / right; two steady-state cycles are marked under the time axis.`
      : `<span class="bad">Typical case from the start until it stopped (${r.typ.run.status}) at ${sec(to)}.</span>`;
    charts = `<p class="muted">${what} Cycles alternate blue and green; long bars say which cycle, hover a short one. <span class="partkey">▼ ✔</span> a part complete, with the running count; <span class="loadkey">▲</span> a part loaded.
<span class="swatch wait"></span>step waiting for its condition <span class="swatch held"></span>action held by an interlock${r.typ.run.subsystems.length ? ` <span class="swatch starved"></span>starved (no part in the buffer) <span class="swatch blocked"></span>blocked (buffer full)` : ""}. Hover a bar for details.</p>
<div class="player"><button id="play">▶ Play from start</button><button id="pause" disabled>⏸ Pause</button>
<label>Speed <select id="speed"><option value="0.1">0.1×</option><option value="0.25">0.25×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="5">5×</option><option value="10">10×</option><option value="20">20×</option><option value="50">50×</option></select></label>
<input id="time" type="range" min="${from}" max="${to}" step="any" value="${from}"><span id="readout">${sec(from)}</span></div>
<h3>Timing bars</h3>${timingChart(report, project, chart)}
<h3>Bit chart (I/O signals)</h3>${bitChart(report, project, library, chart)}`;
  }

  const waits = st?.waits.length
    ? `<table><tr><th>Step</th><th>Waited</th><th>For</th></tr>${st.waits.map((w) => `<tr><td>${esc(w.name)}</td><td>${dur(w.waitMs)}</td><td>${esc(w.waitedFor.join("; "))}</td></tr>`).join("")}</table>`
    : "<p class='muted'>No step waited in steady state.</p>";
  const holds = st?.holds.length
    ? `<table><tr><th>Action</th><th>Held</th><th>Step</th><th>By</th></tr>${st.holds.map((h) => `<tr><td>${esc(h.block)}.${esc(h.action)}</td><td>${dur(h.heldMs)}</td><td>${esc(h.step)}</td><td>${esc(h.heldBy)}</td></tr>`).join("")}</table>`
    : "<p class='muted'>No interlock held an action in steady state.</p>";
  const busy = st ? barChart(st.utilisation.map((u) => ({ label: u.block, value: u.busy, note: `${Math.round(u.busy * 100)}%` })), "#4E79A7") : "";

  let analysisHtml = analysisPending
    ? `<p class='muted'>${esc(analysisPending)}</p>`
    : "<p class='muted'>Not available: the typical case did not reach steady state.</p>";
  if (analysis) {
    const gains = analysis.speedups.filter((s) => s.gainMs > 0.5).slice(0, 12);
    const sp = analysis.spread;
    analysisHtml = `<h3>What to speed up</h3><p class="muted">Cycle time saved if this value is 10% faster, everything else typical. The top items are the bottleneck.</p>
${barChart(gains.map((g) => ({ label: g.label, value: g.gainMs, note: `-${dur(g.gainMs)} (${g.gainPct.toFixed(1)}%)` })), "#59A14F")}
${analysis.speedups.filter((s) => s.failed).map((s) => `<p class="bad">Making ${esc(s.label)} faster stops the machine (${esc(s.failed)}).</p>`).join("")}
<h3>Which uncertain values matter</h3><p class="muted">Cycle time with one value at its best and at its worst, everything else typical. Measure the top ones first.</p>
${tornado(analysis)}
${analysis.sensitivity.filter((s) => s.failed).map((s) => `<p class="bad">${esc(s.label)}: at one end of its range the machine does not finish (${esc(s.failed)}).</p>`).join("")}
${sp ? `<h3>Spread over ${sp.runs} random runs</h3><p class="muted">Every uncertain value drawn between its min and max, most often near typical. 90% of runs fall between ${sec(sp.p5)} and ${sec(sp.p95)}.${sp.failed ? ` <span class="bad">${sp.failed} run(s) did not finish: some combinations break the logic.</span>` : ""}</p>${histogram(analysis)}` : ""}`;
  }

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(project.name)}: simulation report</title>
<style>
body{font-family:Segoe UI,system-ui,sans-serif;margin:24px;color:#222;max-width:1150px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px;border-bottom:1px solid #ddd;padding-bottom:4px}h3{font-size:15px;margin:18px 0 6px}
.muted{color:#666;font-size:13px}.ok{color:#2e7d32;font-weight:600}.bad{color:#c62828;font-weight:600}
table{border-collapse:collapse;font-size:14px}td,th{border:1px solid #ddd;padding:4px 10px;text-align:left}table.summary td{text-align:right;min-width:90px}
.finding{border-left:4px solid #f9a825;background:#fffde7;padding:6px 10px;margin:6px 0;font-size:14px}.finding.error{border-color:#c62828;background:#ffebee}.finding ul{margin:4px 0 0 18px;padding:0}
svg text{font-size:12px;fill:#333}.label{font-size:12px}.small{font-size:11px}.tick{font-size:10px;fill:#777;text-anchor:middle}.section{font-weight:600;font-size:12px}.bar{fill:#fff;font-size:11px}
.grid{stroke:#eee}.wave{fill:none;stroke:#1565c0;stroke-width:1.5}.high{fill:#1565c0;fill-opacity:0.15;stroke:none}.base{stroke:#333;stroke-dasharray:3 3}.cursor{stroke:#c62828;stroke-width:1.5}
.partmark{fill:#2e7d32}.partcount{font-size:10px;fill:#2e7d32;font-weight:600}.partlabel{fill:#2e7d32;font-weight:600}.partbar{stroke:#2e7d32;stroke-width:2}.partkey{color:#2e7d32;font-weight:600}
.pbar{fill:#4E79A7}.prodbar{fill:#8E6BB0}.partcharts{display:flex;flex-wrap:wrap;gap:12px 32px}.partcharts h4{margin:6px 0 2px;font-size:13px}.loadmark{fill:#1565c0}.loadkey{color:#1565c0;font-weight:600}.legend{display:inline-block;width:12px;height:12px;border-radius:2px;margin:0 4px 0 12px;vertical-align:middle}
.chartwrap{display:flex;align-items:flex-start}.chartwrap svg.labels{flex:none;background:#fff}.scroller{overflow-x:auto;flex:1;min-width:0;border-left:1px solid #ddd}.steadymark{fill:none;stroke:#888;stroke-width:1}.wait{fill:#bbb}.wait.stuck{fill:#ef9a9a}.stucktext{fill:#c62828;font-size:11px}.held{fill:#ef6c00}.starved{fill:#c5b3e6}.blocked{fill:#f4a6a6}.level{fill:none;stroke:#4E79A7;stroke-width:1.5}.swatch.starved{background:#c5b3e6}.swatch.blocked{background:#f4a6a6}.stopmark{fill:#333}.stoptext{fill:#333;font-size:10px}.swatch{display:inline-block;width:12px;height:12px;border-radius:2px;margin:0 4px 0 10px;vertical-align:middle}.swatch.wait{background:#bbb}.swatch.held{background:#ef6c00}
.player{display:flex;gap:12px;align-items:center;margin:8px 0;font-size:14px}.player input[type=range]{width:600px}#readout{font-variant-numeric:tabular-nums;min-width:70px}
</style></head><body>
<h1>${esc(project.name)}</h1>
<p class="muted">Simulation report, app v${esc(appVersion)}, ${report.cycles} cycles simulated, ${report.partsPerCycle} part${report.partsPerCycle === 1 ? "" : "s"} per cycle. ${esc(project.description ?? "")}</p>
<h2>Results</h2>${summary}
${subsystemsHtml}
<p class="muted">Cycle time = time between cycles once running steadily. Time in machine = how long a part is in the machine, from its Part loaded step starting to its Part complete step finishing (average over a steady-state cycle).</p>
<h3>Time to make all parts</h3>${allPartsChart(report)}
<h2>Problems</h2>${problems.length ? problems.join("\n") : "<p class='ok'>No logic problems, rule breaks or warnings.</p>"}
<h2>Timing</h2>${charts}
<h2>Waiting and interlock holds (steady state)</h2><h3>Steps that waited</h3>${waits}<h3>Actions held by interlocks</h3>${holds}
<h3>Busy share of the cycle</h3>${busy}
<h2>Bottleneck and uncertainty</h2>${analysisHtml}
<script>
(function(){
  var slider=document.getElementById('time'); if(!slider) return;
  var readout=document.getElementById('readout'), play=document.getElementById('play'), pause=document.getElementById('pause'), speed=document.getElementById('speed');
  var from=+slider.min, to=+slider.max, timer=null, last=0;
  var scrollers=[].slice.call(document.querySelectorAll('.scroller'));
  // scrolling one chart scrolls the other
  var syncing=false;
  scrollers.forEach(function(s){ s.addEventListener('scroll',function(){
    if(syncing) return; syncing=true;
    scrollers.forEach(function(o){ if(o!==s) o.scrollLeft=s.scrollLeft; });
    syncing=false;
  }); });
  function show(t, follow){
    var x=0;
    document.querySelectorAll('svg.chart').forEach(function(svg){
      x=+svg.dataset.left+(t-from)/(to-from)*(+svg.dataset.width);
      var c=svg.querySelector('.cursor'); c.setAttribute('x1',x); c.setAttribute('x2',x);
    });
    readout.textContent=(t/1000).toFixed(2)+' s';
    if(follow && scrollers.length){
      var s=scrollers[0];
      if(x<s.scrollLeft+20 || x>s.scrollLeft+s.clientWidth-40) s.scrollLeft=Math.max(0,x-s.clientWidth*0.2);
    }
  }
  // inside the app: share the time cursor with the Live view
  function tell(t){ if(window.parent!==window) window.parent.postMessage({atsTime:t},'*'); }
  window.addEventListener('message',function(e){ if(e.data && typeof e.data.atsSetTime==='number'){ slider.value=e.data.atsSetTime; show(+slider.value,true); } });
  slider.addEventListener('input',function(){show(+slider.value,true); tell(+slider.value);});
  function tick(now){
    if(!timer) return;
    var t=+slider.value+(now-last)*(+speed.value); last=now;
    if(t>=to){t=to;stop(true);}
    slider.value=t; show(t,true);
    if(timer) timer=requestAnimationFrame(tick); else tell(t);
  }
  function stop(finished){
    if(timer) cancelAnimationFrame(timer); timer=null; tell(+slider.value);
    pause.textContent='▶ Resume'; pause.disabled=!!finished;
  }
  function run(){ last=performance.now(); timer=requestAnimationFrame(tick); pause.textContent='⏸ Pause'; pause.disabled=false; }
  play.addEventListener('click',function(){
    if(timer) cancelAnimationFrame(timer);
    slider.value=from; show(from,true); run();
  });
  pause.addEventListener('click',function(){ if(timer) stop(false); else run(); });
  show(from,false);
})();
</script>
</body></html>
`;
}
