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

const PART_COLORS = ["#4E79A7", "#F28E2B", "#59A14F", "#E15759", "#76B7B2", "#B07AA1"];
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

interface Chart {
  from: number;
  to: number;
  labelW: number;
  plotW: number;
  x: (t: number) => number;
}

function axis(c: Chart, y: number, height: number): string {
  const step = niceStep(c.to - c.from);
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
  const out: string[] = [`<text x="${c.labelW - 8}" y="${y + 15}" class="label partlabel" text-anchor="end">${esc(label)}</text>`];
  let lastLabelX = -Infinity;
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

const stepName = (run: SimulationReport["results"]["typ"]["run"], id: string) => run.steps.find((s) => s.step === id)?.name ?? id;

function timingChart(report: SimulationReport, project: ProjectFile, c: Chart): string {
  const run = report.results.typ.run;
  const stepNames = [...new Map(run.steps.map((s) => [s.step, s.name])).entries()];
  const partSteps = new Set(cycleInfo(project).partSteps.map((p) => p.id));
  const blocks = [...new Set(run.actions.map((a) => a.block))];
  const rowH = 22;
  const out: string[] = [];
  let y = 0;
  out.push(partsRow(run, c, y, "✔ Parts complete"));
  y += rowH + 6;
  out.push(`<text x="4" y="${y + 15}" class="section">Steps</text>`);
  y += rowH;
  const visible = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && b >= c.from && a <= c.to;
  const clip = (t: number) => Math.min(Math.max(t, c.from), c.to);
  for (const [id, name] of stepNames) {
    const isPart = partSteps.has(id);
    out.push(`<text x="${c.labelW - 8}" y="${y + 15}" class="label${isPart ? " partlabel" : ""}" text-anchor="end">${isPart ? "✔ " : ""}${esc(name)}</text>`);
    for (const s of run.steps.filter((x) => x.step === id)) {
      if (s.readyAt !== undefined && s.startedAt === undefined && s.readyAt <= c.to) {
        const x1 = c.x(clip(s.readyAt));
        out.push(`<rect x="${x1}" y="${y + 6}" width="${Math.max(c.x(c.to) - x1, 2)}" height="10" class="wait stuck"><title>${esc(name)}, cycle ${s.part + 1}: never started, waiting for ${esc(s.waitedFor.join("; "))}</title></rect>`);
        out.push(`<text x="${x1 - 6}" y="${y + 15}" class="label stucktext" text-anchor="end">C${s.part + 1} never starts</text>`);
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
      if (x2 - x1 > 34) out.push(`<text x="${x1 + 4}" y="${y + 15}" class="bar">C${s.part + 1}</text>`);
    }
    y += rowH;
  }
  out.push(`<text x="4" y="${y + 15}" class="section">Devices</text>`);
  y += 0;
  for (const b of blocks) {
    y += rowH;
    out.push(`<text x="${c.labelW - 8}" y="${y + 15}" class="label" text-anchor="end">${esc(b)}</text>`);
    for (const a of run.actions.filter((x) => x.block === b)) {
      if (a.heldMs > 0 && visible(a.requestedAt, a.startedAt)) {
        const x1 = c.x(clip(a.requestedAt));
        const x2 = c.x(clip(a.startedAt));
        out.push(`<rect x="${x1}" y="${y + 6}" width="${Math.max(x2 - x1, 0)}" height="10" class="held"><title>${esc(b)}.${esc(a.action)}, cycle ${a.part + 1}: held ${dur(a.heldMs)} by ${esc(a.heldBy ?? "")}</title></rect>`);
      }
      if (!visible(a.startedAt, a.doneAt)) continue;
      const x1 = c.x(clip(a.startedAt));
      const x2 = c.x(clip(a.doneAt));
      out.push(
        `<rect x="${x1}" y="${y + 3}" width="${Math.max(x2 - x1, 1.5)}" height="16" rx="2" fill="${partColor(a.part)}" opacity="0.85"><title>${esc(b)}.${esc(a.action)}, cycle ${a.part + 1}, step "${esc(stepName(run, a.step))}": ${dur(a.doneAt - a.startedAt)}</title></rect>`,
      );
      if (x2 - x1 > 50) out.push(`<text x="${x1 + 4}" y="${y + 15}" class="bar">${esc(a.action)}</text>`);
    }
  }
  y += rowH;
  return `<svg class="chart" width="${c.labelW + c.plotW + 20}" height="${y + 30}" data-from="${c.from}" data-to="${c.to}" data-left="${c.labelW}" data-width="${c.plotW}">
${axis(c, 0, y)}${out.join("\n")}
<line class="cursor" x1="${c.labelW}" x2="${c.labelW}" y1="0" y2="${y}"/></svg>`;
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
    out.push(`<text x="${c.labelW - 8}" y="${y + 14}" class="label small" text-anchor="end">${esc(sig)}</text>`);
    out.push(`<polygon points="${c.x(c.from)},${lo} ${pts.join(" ")} ${c.x(c.to)},${lo}" class="high"/>`);
    out.push(`<polyline points="${pts.join(" ")}" class="wave"/>`);
  });
  const h = top + rows.length * rowH;
  return `<svg class="chart" width="${c.labelW + c.plotW + 20}" height="${h + 30}" data-from="${c.from}" data-to="${c.to}" data-left="${c.labelW}" data-width="${c.plotW}">
${axis(c, 0, h)}${out.join("\n")}
<line class="cursor" x1="${c.labelW}" x2="${c.labelW}" y1="0" y2="${h}"/></svg>`;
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

/** Vertical bars: when each part came out (typical), with best / worst case as whiskers. */
function allPartsChart(report: SimulationReport): string {
  const r = report.results;
  const n = report.parts;
  const at = (m: Mode, k: number) => r[m].run.partsOut.find((p) => p.total >= k)?.t;
  const typ = Array.from({ length: n }, (_, k) => at("typ", k + 1));
  const made = typ.filter((t) => t !== undefined).length;
  if (!made) return "<p class='muted'>No part came out in the typical case.</p>";
  const max = Math.max(...MODES.flatMap((m) => Array.from({ length: n }, (_, k) => at(m, k + 1) ?? 0)), 1);
  const yStep = niceStep(max, 5);
  const top = Math.ceil(max / yStep) * yStep;
  const left = 56;
  const H = 220;
  const W = Math.min(900, Math.max(240, n * 28));
  const slot = W / n;
  const bw = Math.max(2, Math.min(22, slot * 0.7));
  const y = (t: number) => 10 + H - (t / top) * H;
  const out: string[] = [];
  for (let t = 0; t <= top + 1e-9; t += yStep) {
    out.push(`<line x1="${left}" x2="${left + W}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${left - 6}" y="${y(t) + 4}" class="tick" text-anchor="end">${(t / 1000).toFixed(yStep < 1000 ? 1 : 0)} s</text>`);
  }
  const labelEvery = Math.ceil(n / Math.max(1, Math.floor(W / 28)));
  for (let k = 0; k < n; k++) {
    const cx = left + slot * (k + 0.5);
    const t = typ[k];
    const lo = at("min", k + 1);
    const hi = at("max", k + 1);
    if (t !== undefined) {
      out.push(`<rect x="${cx - bw / 2}" y="${y(t)}" width="${bw}" height="${10 + H - y(t)}" class="pbar"><title>Part ${k + 1}: ${sec(t)} typical${lo !== undefined ? `, ${sec(lo)} best` : ""}${hi !== undefined ? `, ${sec(hi)} worst` : ""}</title></rect>`);
    } else {
      out.push(`<text x="${cx}" y="${10 + H - 4}" class="tick bad" text-anchor="middle">✕</text>`);
    }
    if (lo !== undefined && hi !== undefined) {
      out.push(`<line x1="${cx}" x2="${cx}" y1="${y(hi)}" y2="${y(lo)}" class="whisker"/><line x1="${cx - 3}" x2="${cx + 3}" y1="${y(hi)}" y2="${y(hi)}" class="whisker"/><line x1="${cx - 3}" x2="${cx + 3}" y1="${y(lo)}" y2="${y(lo)}" class="whisker"/>`);
    }
    if ((k + 1) % labelEvery === 0 || k === 0) out.push(`<text x="${cx}" y="${10 + H + 14}" class="tick">${k + 1}</text>`);
  }
  out.push(`<text x="${left + W / 2}" y="${10 + H + 30}" class="tick">part number</text>`);
  const total = r.typ.allPartsMs;
  const caption =
    total !== undefined
      ? `Typical: <b>${sec(total)}</b> to make ${n} parts (best ${sec(r.min.allPartsMs)}, worst ${sec(r.max.allPartsMs)}), from a standing start.`
      : `<span class="bad">The typical case made ${made} of ${n} parts before it stopped.</span>`;
  return `<p class="muted">${caption} Each bar is when that part came out (typical); the line on it runs from best to worst case.</p>
<svg width="${left + W + 20}" height="${H + 50}">${out.join("")}</svg>`;
}

export function renderHtml(
  project: ProjectFile,
  library: BlockLibrary,
  report: SimulationReport,
  findings: Finding[],
  analysis: Analysis | undefined,
  appVersion: string,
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
    const to = st ? st.window.to : Math.max(r.typ.run.endTime, 1);
    const from = st ? Math.max(0, to - 2 * st.cycleMs) : 0;
    const labelW = 200;
    const plotW = 900;
    const chart: Chart = { from, to, labelW, plotW, x: (t) => labelW + ((t - from) / (to - from)) * plotW };
    const what = st
      ? `Typical case, two steady-state cycles (${sec(from)} to ${sec(to)}).`
      : `<span class="bad">Typical case from the start until it stopped (${r.typ.run.status}) at ${sec(to)}.</span>`;
    charts = `<p class="muted">${what} Each colour is one cycle (C10 = cycle 10). <span class="partkey">▼ ✔</span> a part complete, with the running count.
<span class="swatch wait"></span>step waiting for its condition <span class="swatch held"></span>action held by an interlock. Hover a bar for details.</p>
<div class="player"><button id="play">Play</button>
<label>Speed <select id="speed"><option value="0.1">0.1×</option><option value="0.25">0.25×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="5">5×</option><option value="10">10×</option></select></label>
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

  let analysisHtml = "<p class='muted'>Not available: the typical case did not reach steady state.</p>";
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
body{font-family:Segoe UI,system-ui,sans-serif;margin:24px;color:#222;max-width:1200px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px;border-bottom:1px solid #ddd;padding-bottom:4px}h3{font-size:15px;margin:18px 0 6px}
.muted{color:#666;font-size:13px}.ok{color:#2e7d32;font-weight:600}.bad{color:#c62828;font-weight:600}
table{border-collapse:collapse;font-size:14px}td,th{border:1px solid #ddd;padding:4px 10px;text-align:left}table.summary td{text-align:right;min-width:90px}
.finding{border-left:4px solid #f9a825;background:#fffde7;padding:6px 10px;margin:6px 0;font-size:14px}.finding.error{border-color:#c62828;background:#ffebee}.finding ul{margin:4px 0 0 18px;padding:0}
svg text{font-size:12px;fill:#333}.label{font-size:12px}.small{font-size:11px}.tick{font-size:10px;fill:#777;text-anchor:middle}.section{font-weight:600;font-size:12px}.bar{fill:#fff;font-size:11px}
.grid{stroke:#eee}.wave{fill:none;stroke:#1565c0;stroke-width:1.5}.high{fill:#1565c0;fill-opacity:0.15;stroke:none}.base{stroke:#333;stroke-dasharray:3 3}.cursor{stroke:#c62828;stroke-width:1.5}
.partmark{fill:#2e7d32}.partcount{font-size:10px;fill:#2e7d32;font-weight:600}.partlabel{fill:#2e7d32;font-weight:600}.partbar{stroke:#2e7d32;stroke-width:2}.partkey{color:#2e7d32;font-weight:600}
.pbar{fill:#4E79A7}.whisker{stroke:#333;stroke-width:1}.wait{fill:#bbb}.wait.stuck{fill:#ef9a9a}.stucktext{fill:#c62828;font-size:11px}.held{fill:#ef6c00}.swatch{display:inline-block;width:12px;height:12px;border-radius:2px;margin:0 4px 0 10px;vertical-align:middle}.swatch.wait{background:#bbb}.swatch.held{background:#ef6c00}
.player{display:flex;gap:12px;align-items:center;margin:8px 0;font-size:14px}.player input[type=range]{width:600px}#readout{font-variant-numeric:tabular-nums;min-width:70px}
</style></head><body>
<h1>${esc(project.name)}</h1>
<p class="muted">Simulation report, app v${esc(appVersion)}, ${report.cycles} cycles simulated, ${report.partsPerCycle} part${report.partsPerCycle === 1 ? "" : "s"} per cycle. ${esc(project.description ?? "")}</p>
<h2>Results</h2>${summary}
<p class="muted">Cycle time = time between cycles once running steadily. Time in machine = one cycle, from its first step to its last part out.</p>
<h3>Time to make all parts</h3>${allPartsChart(report)}
<h2>Problems</h2>${problems.length ? problems.join("\n") : "<p class='ok'>No logic problems, rule breaks or warnings.</p>"}
<h2>Timing</h2>${charts}
<h2>Waiting and interlock holds (steady state)</h2><h3>Steps that waited</h3>${waits}<h3>Actions held by interlocks</h3>${holds}
<h3>Busy share of the cycle</h3>${busy}
<h2>Bottleneck and uncertainty</h2>${analysisHtml}
<script>
(function(){
  var slider=document.getElementById('time'); if(!slider) return;
  var readout=document.getElementById('readout'), play=document.getElementById('play'), speed=document.getElementById('speed');
  var from=+slider.min, to=+slider.max, timer=null, last=0;
  function show(t){
    document.querySelectorAll('svg.chart').forEach(function(svg){
      var x=+svg.dataset.left+(t-from)/(to-from)*(+svg.dataset.width);
      var c=svg.querySelector('.cursor'); c.setAttribute('x1',x); c.setAttribute('x2',x);
    });
    readout.textContent=(t/1000).toFixed(2)+' s';
  }
  slider.addEventListener('input',function(){show(+slider.value);});
  function tick(now){
    if(!timer) return;
    var t=+slider.value+(now-last)*(+speed.value); last=now;
    if(t>=to){t=to;stop();}
    slider.value=t; show(t);
    if(timer) timer=requestAnimationFrame(tick);
  }
  function stop(){ if(timer) cancelAnimationFrame(timer); timer=null; play.textContent='Play'; }
  play.addEventListener('click',function(){
    if(timer){stop();return;}
    if(+slider.value>=to) slider.value=from;
    play.textContent='Pause'; last=performance.now(); timer=requestAnimationFrame(tick);
  });
  show(from);
})();
</script>
</body></html>
`;
}
