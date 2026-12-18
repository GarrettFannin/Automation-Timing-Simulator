import type { Mode } from "./model.js";
import type { SimulationReport } from "./results.js";

const MODES: Mode[] = ["min", "typ", "max"];
const s = (ms: number | undefined) => (ms === undefined || !Number.isFinite(ms) ? "-" : `${(ms / 1000).toFixed(2)} s`);

/** Plain-text summary for the command line. */
export function formatReport(report: SimulationReport, options: { chartWidth?: number } = {}): string {
  const out: string[] = [];
  const width = options.chartWidth ?? 60;
  const r = report.results;
  out.push(`Machine: ${report.project}  (${report.cycles} cycles simulated, ${report.partsPerCycle} part${report.partsPerCycle === 1 ? "" : "s"} per cycle)`);
  out.push("");

  const col = (label: string, f: (m: Mode) => string) =>
    out.push(label.padEnd(20) + MODES.map((m) => f(m).padStart(14)).join(""));
  col("", (m) => ({ min: "Best case", typ: "Typical", max: "Worst case" })[m]);
  col("Cycle time", (m) => s(r[m].steady?.cycleMs) + (r[m].steady && !r[m].steady!.settled ? "*" : ""));
  if (report.partsPerCycle !== 1) col("Time per part", (m) => s(r[m].steady?.perPartMs));
  col("Parts per hour", (m) => (r[m].steady ? r[m].steady!.partsPerHour.toFixed(0) : "-"));
  col("Time in machine", (m) => s(r[m].steady?.partTimeMs));
  col("First part out", (m) => s(r[m].steady?.firstPartMs));
  col(`Time for ${report.parts} parts`, (m) => s(r[m].allPartsMs));
  col("Status", (m) =>
    r[m].run.status === "ok" && r[m].run.violations.length
      ? "RULE BROKEN"
      : { ok: "OK", stuck: "STUCK", fault: "FAULT", limit: "LIMIT" }[r[m].run.status],
  );
  out.push("");
  out.push("Cycle time = time between cycles once running steadily. Time in machine = a part's load to complete (average, steady state).");
  if (MODES.some((m) => r[m].steady && !r[m].steady!.settled)) {
    out.push("* did not settle into a repeating pattern; average of the last cycles shown. Try more (--cycles or --parts).");
  }
  const typ = r.typ.steady?.cycleMs;
  if (typ !== undefined && ((r.min.steady && r.min.steady.cycleMs > typ + 1e-6) || (r.max.steady && r.max.steady.cycleMs < typ - 1e-6))) {
    out.push("Note: best/worst case are not simply the fastest/slowest here: changing all times together changes the order of events.");
  }

  const broken = new Map<string, { mode: Mode; first: (typeof r)["typ"]["run"]["violations"][number]; count: number }>();
  for (const m of ["typ", "min", "max"] as const) {
    for (const v of r[m].run.violations) {
      const seen = broken.get(v.rule);
      if (!seen) broken.set(v.rule, { mode: m, first: v, count: 1 });
      else if (seen.mode === m) seen.count++;
    }
  }
  if (broken.size) {
    out.push("");
    out.push("RULES BROKEN (collisions):");
    for (const [rule, b] of broken) {
      const label = { min: "best case", typ: "typical", max: "worst case" }[b.mode];
      out.push(`  - "${rule}" broken ${b.count} time(s) in ${label}, first at ${s(b.first.t)}: ${b.first.detail}`);
    }
  }

  const warnings = new Map<string, string>();
  for (const m of MODES) for (const w of r[m].run.warnings) if (!warnings.has(w.key)) warnings.set(w.key, w.text);
  if (warnings.size) {
    out.push("");
    out.push("Warnings (it ran, but this looks like a modelling mistake):");
    for (const w of warnings.values()) out.push(`  - ${w}`);
  }

  for (const m of MODES) {
    const run = r[m].run;
    if (run.status === "ok") continue;
    out.push("");
    out.push(`${{ min: "Best case", typ: "Typical", max: "Worst case" }[m]}: ${run.status.toUpperCase()}. ${run.message ?? ""}`);
    for (const line of run.stuck?.lines ?? []) out.push(`  - ${line}`);
  }

  const mode: Mode = r.typ.steady ? "typ" : r.min.steady ? "min" : "max";
  const st = r[mode].steady;
  if (!st) return out.join("\n");
  const run = r[mode].run;
  const lastPart = st.part;
  const steps = run.steps.filter((x) => x.part === lastPart && x.startedAt !== undefined && x.doneAt !== undefined);
  const t0 = Math.min(...steps.map((x) => x.startedAt!));
  const t1 = Math.max(...steps.map((x) => x.doneAt!));
  const span = Math.max(t1 - t0, 1e-9);
  const nameWidth = Math.min(24, Math.max(...steps.map((x) => x.name.length)) + 2);

  out.push("");
  out.push(`Steps for one cycle in steady state (${mode === "typ" ? "typical" : mode}, cycle ${lastPart + 1}), 0 to ${s(span)}:`);
  for (const x of steps) {
    const a = Math.round(((x.startedAt! - t0) / span) * width);
    const b = Math.max(a + 1, Math.round(((x.doneAt! - t0) / span) * width));
    const wait = x.waitMs > 0 ? Math.max(0, a - Math.max(1, Math.round((x.waitMs / span) * width))) : a;
    const bar = " ".repeat(wait) + ".".repeat(a - wait) + "#".repeat(b - a);
    out.push(`  ${x.name.slice(0, nameWidth - 2).padEnd(nameWidth)}|${bar.padEnd(width)}| ${s(x.doneAt! - x.startedAt!)}`);
  }
  out.push(`  ${"".padEnd(nameWidth)} # running   . waiting for a condition`);

  if (st.waits.length) {
    out.push("");
    out.push("Waiting in steady state (time lost after a step's turn came):");
    for (const w of st.waits) out.push(`  ${w.name.padEnd(nameWidth)}${s(w.waitMs).padStart(9)}   waiting for: ${w.waitedFor.join("; ") || "-"}`);
  }

  if (st.holds.length) {
    out.push("");
    out.push("Held by interlocks in steady state:");
    for (const h of st.holds) {
      out.push(`  ${`${h.block}.${h.action}`.padEnd(nameWidth)}${s(h.heldMs).padStart(9)}   in step ${h.step}, held by: ${h.heldBy}`);
    }
  }

  out.push("");
  out.push("Busy share of the steady-state cycle:");
  for (const u of st.utilisation) {
    const pct = Math.round(u.busy * 100);
    out.push(`  ${u.block.padEnd(nameWidth)}${`${pct}%`.padStart(5)}  ${"█".repeat(Math.round(u.busy * 30))}`);
  }
  return out.join("\n");
}
