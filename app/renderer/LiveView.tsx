import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectFile } from "../../src/schema/project.js";
import type { SimulationReport } from "../../src/engine/results.js";
import { steadyState } from "../../src/engine/results.js";
import { buildModel } from "../../src/engine/model.js";
import { simulate, type SimRun } from "../../src/engine/simulate.js";
import { buildLive, type Live, type LiveDevice } from "../../src/live/timeline.js";
import { benchBuffers, benchProject, handshakesOf, type BenchOptions, type Exit, type Supply } from "../../src/live/testbench.js";
import { useStore } from "./store.js";

const sec = (ms: number | undefined) => (ms === undefined || !Number.isFinite(ms) ? "–" : `${(ms / 1000).toFixed(2)} s`);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const CYCLE_COLORS = ["#4E79A7", "#59A14F"];
const cycleColor = (c: number | undefined) => CYCLE_COLORS[(c ?? 0) % 2]!;

/**
 * Live view: the machine replayed from the last run. With subsystems it opens on the machine (subsystem tiles,
 * buffers, a states strip); click a subsystem to see its steps and devices move, and to test it on its own.
 */
export function LiveView(props: { project: ProjectFile; report: SimulationReport; time: number; setTime: (t: number) => void }) {
  const { env } = useStore();
  const { project, report } = props;
  const machineRun = report.results.typ.run;
  const machineLive = useMemo(() => buildLive(project, env.library, machineRun), [project, env.library, machineRun]);
  const [level, setLevel] = useState<string>(project.subsystems.length ? "" : "__all");
  const [bench, setBench] = useState<{ sub: string; live: Live; summary: BenchSummary } | undefined>();
  const live = bench?.live ?? machineLive;
  const t = Math.min(props.time, live.end);

  // ---- player
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const last = useRef(0);
  const timeRef = useRef(t);
  timeRef.current = t;
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    last.current = performance.now();
    const tick = (now: number) => {
      const next = timeRef.current + (now - last.current) * speed;
      last.current = now;
      if (next >= live.end) {
        props.setTime(live.end);
        setPlaying(false);
        return;
      }
      props.setTime(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, live]);

  const steady = bench ? undefined : report.results.typ.steady;
  // the machine view draws each buffer after the subsystem that puts parts into it
  const bufferAfter = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const st of project.steps) {
      if (!st.subsystem || !st.putsInto) continue;
      const b = typeof st.putsInto === "string" ? st.putsInto : st.putsInto.buffer;
      const list = m.get(st.subsystem) ?? [];
      if (!list.includes(b)) list.push(b);
      m.set(st.subsystem, list);
    }
    return m;
  }, [project]);
  const sub = level === "__all" ? "" : level;
  const subName = (id: string) => project.subsystems.find((x) => x.id === id)?.name ?? id;

  return (
    <div className="live" data-testid="live">
      <div className="live-bar">
        <button
          onClick={() => {
            props.setTime(0);
            setPlaying(true);
          }}
          data-testid="live-play"
        >
          ▶ Play from start
        </button>
        <button onClick={() => setPlaying((p) => !p)} data-testid="live-pause">
          {playing ? "⏸ Pause" : "▶ Resume"}
        </button>
        <label>
          Speed{" "}
          <select value={speed} onChange={(e) => setSpeed(+e.target.value)}>
            {[0.1, 0.25, 1, 2, 5, 10, 20, 50].map((x) => (
              <option key={x} value={x}>
                {x}×
              </option>
            ))}
          </select>
        </label>
        <input type="range" min={0} max={live.end} step="any" value={t} onChange={(e) => props.setTime(+e.target.value)} data-testid="live-time" />
        <span className="readout" data-testid="live-readout">
          {sec(t)}
        </span>
      </div>

      {bench && (
        <div className="bench-banner">
          Showing the <b>test bench run</b> of {subName(bench.sub)}.{" "}
          <button className="link" onClick={() => setBench(undefined)} data-testid="bench-back">
            Back to the machine run
          </button>
        </div>
      )}

      {project.subsystems.length > 0 && !bench && (
        <div className="scopebar">
          <button className={level === "" ? "on" : ""} onClick={() => setLevel("")} data-testid="live-machine">
            ⊞ Machine
          </button>
          {project.subsystems.map((x) => (
            <button key={x.id} className={level === x.id ? "on" : ""} onClick={() => setLevel(x.id)} data-testid={`live-${x.id}`}>
              {x.name ?? x.id}
            </button>
          ))}
        </div>
      )}

      <div className="live-body">
        {level === "" && !bench ? (
          <MachineLevel bufferAfter={bufferAfter} live={live} t={t} steady={steady} setTime={props.setTime} open={setLevel} />
        ) : (
          <>
            {live.run.violations.some((v) => v.t <= t) && (
              <div className="live-alarm">
                Rule broken: {live.run.violations.filter((v) => v.t <= t).map((v) => `"${v.rule}" at ${sec(v.t)} (${v.detail})`).join("; ")}
              </div>
            )}
            {live.run.status !== "ok" && t >= live.end - 1e-6 && <div className="live-alarm">{live.run.message}</div>}
            <SubsystemLevel live={live} t={t} sub={bench?.sub ?? sub} />
            {(bench?.sub ?? sub) && (
              <TestBench
                key={bench?.sub ?? sub}
                project={project}
                sub={bench?.sub ?? sub}
                summary={bench?.summary}
                onRun={(o) => {
                  const b = benchProject(project, bench?.sub ?? sub, o);
                  const run = simulate(buildModel(b.project, env.library, "typ"), { forced: b.forced });
                  const st = run.status === "ok" ? steadyState(run, 1) : undefined;
                  const mine = st?.subsystems?.find((x) => x.id === (bench?.sub ?? sub));
                  setBench({
                    sub: bench?.sub ?? sub,
                    live: buildLive(b.project, env.library, run),
                    summary: {
                      status: run.status,
                      message: run.message,
                      stuck: run.stuck?.lines ?? [],
                      cycleMs: st?.cycleMs,
                      starved: mine?.starved,
                      blocked: mine?.blocked,
                      partsOut: run.partsOut.length,
                      end: run.endTime,
                    },
                  });
                  props.setTime(0);
                  setPlaying(true);
                }}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- machine level

const STATUS_TEXT = { running: "running", starved: "starved: no part", blocked: "blocked: no room", waiting: "waiting", finished: "finished its parts" } as const;

function MachineLevel(props: { bufferAfter: Map<string, string[]>; live: Live; t: number; steady: SimulationReport["results"]["typ"]["steady"]; setTime: (t: number) => void; open: (id: string) => void }) {
  const { live, t, steady } = props;
  const run = live.run;
  const bottleneck = steady?.bottleneck;
  return (
    <div className="live-machine">
      <div className="live-stats">
        <span>
          Machine cycle <b>{sec(steady?.cycleMs)}</b>
        </span>
        {bottleneck && (
          <span>
            Bottleneck <b>★ {live.subsystems.find((s) => s.id === bottleneck)?.name}</b>
          </span>
        )}
        <span>
          Parts in <b>{live.partsInAt(t)}</b> · out <b data-testid="live-parts-out">{live.partsOutAt(t)}</b>
        </span>
      </div>
      <div className="tiles">
        {live.subsystems.map((s, i) => {
          const st = live.subsystemAt(s.id, t);
          const rec = st.step ? live.lastOf(st.step, t) : undefined;
          const prog = st.status === "running" && rec?.startedAt !== undefined && rec.doneAt !== undefined ? (t - rec.startedAt) / Math.max(1, rec.doneAt - rec.startedAt) : 0;
          const bufs = run.buffers.filter((b) => props.bufferAfter.get(s.id)?.includes(b.id));
          return (
            <div key={s.id} className="tile-group">
              <div className={`tile ${st.status}`} onClick={() => props.open(s.id)} data-testid={`tile-${s.id}`} title="Open this subsystem">
                <div className="tile-head">
                  {s.id === bottleneck && <span className="star">★</span>}
                  <b>{s.name}</b>
                  {st.cycle !== undefined && <span className="cyc">C{st.cycle + 1}</span>}
                </div>
                <div className={`tile-status ${st.status}`}>{STATUS_TEXT[st.status]}{st.buffer ? ` (${run.buffers.find((b) => b.id === st.buffer)?.name ?? st.buffer})` : ""}</div>
                <div className="tile-step">{st.step ? live.stepsOf(s.id).find((x) => x.id === st.step)?.name : " "}</div>
                <div className="prog">
                  <div style={{ width: pct(Math.min(1, prog)), background: cycleColor(st.cycle) }} />
                </div>
              </div>
              {bufs.map((b) => <BufferTile key={b.id} name={b.name} capacity={b.capacity} level={live.bufferAt(b.id, t)} />)}
            </div>
          );
        })}
      </div>
      <StatesStrip live={live} t={t} setTime={props.setTime} />
      {steady?.subsystems && (
        <table className="live-table">
          <tbody>
            <tr>
              <th>Steady state</th>
              <th>Own cycle</th>
              <th>Working</th>
              <th>Starved</th>
              <th>Blocked</th>
            </tr>
            {steady.subsystems.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.id === bottleneck ? "★ " : ""}
                  {s.name}
                </td>
                <td>{sec(s.ownCycleMs)}</td>
                <td>{pct(s.working)}</td>
                <td>{pct(s.starved)}</td>
                <td>{pct(s.blocked)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function BufferTile(props: { name: string; capacity: number; level: number }) {
  const slots = Math.min(props.capacity, 10);
  return (
    <div className="buftile" data-testid={`buftile-${props.name}`}>
      <div className="small">{props.name}</div>
      <div className="slots">
        {Array.from({ length: slots }, (_, i) => (
          <span key={i} className={i < props.level ? "slot full" : "slot"} />
        ))}
      </div>
      <div className="small muted">
        {props.level} / {props.capacity}
      </div>
    </div>
  );
}

function StatesStrip(props: { live: Live; t: number; setTime: (t: number) => void }) {
  const { live, t } = props;
  const W = 900;
  const end = Math.max(live.end, 1);
  const x = (ms: number) => (ms / end) * W;
  return (
    <div className="strip">
      <div className="small muted">
        Whole run: <span className="sw running" /> running <span className="sw starved" /> starved <span className="sw blocked" /> blocked <span className="sw waiting" /> waiting. Click to jump.
      </div>
      <svg
        width="100%"
        viewBox={`-130 0 ${W + 140} ${live.subsystems.length * 22 + 6}`}
        onClick={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * (W + 140) - 130;
          if (px >= 0) props.setTime(Math.min(end, (px / W) * end));
        }}
      >
        {live.subsystems.map((s, i) => {
          const y = i * 22 + 3;
          const own = new Set(s.steps);
          const runs = live.run.steps.filter((r) => own.has(r.step) && r.startedAt !== undefined);
          const waits = live.run.subsystems.find((x) => x.id === s.id)?.waits ?? [];
          return (
            <g key={s.id}>
              <text x={-8} y={y + 13} textAnchor="end" className="strip-label">
                {s.name}
              </text>
              <rect x={0} y={y} width={W} height={16} className="sw-waiting" />
              {runs.map((r, k) => (
                <rect key={k} x={x(r.startedAt!)} y={y} width={Math.max(0.5, x((r.doneAt ?? end) - r.startedAt!))} height={16} className="sw-running" />
              ))}
              {waits.map((w, k) => (
                <rect key={`w${k}`} x={x(w.from)} y={y} width={Math.max(0.5, x((w.to ?? end) - w.from))} height={16} className={`sw-${w.kind}`} />
              ))}
            </g>
          );
        })}
        <line x1={x(t)} x2={x(t)} y1={0} y2={live.subsystems.length * 22 + 6} className="strip-cursor" />
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- subsystem level

function SubsystemLevel(props: { live: Live; t: number; sub: string }) {
  const { live, t, sub } = props;
  const steps = live.stepsOf(sub);
  const devices = live.devices.filter((d) => !sub || d.subsystem === sub || (!d.subsystem && live.subsystems.length === 0));
  const active = live.activeSteps(t);
  return (
    <div className="live-sub">
      <div className="live-steps">
        <h4>Steps</h4>
        {steps.map((s, i) => {
          const runs = active.filter((a) => a.step === s.id);
          const rec = live.lastOf(s.id, t);
          const waiting = !runs.length && rec === undefined;
          return (
            <div key={s.id} className={`lstep ${runs.length ? "on" : ""}`} data-testid={`lstep-${s.id}`}>
              <span className="badge">{live.numbers.get(s.id) ?? i + 1}</span>
              <span className="lname">{s.name}</span>
              {runs.map((r) => (
                <span key={r.part} className="cyc" style={{ background: cycleColor(r.part) }}>
                  C{r.part + 1}
                </span>
              ))}
              {runs[0] && runs[0].doneAt !== undefined && (
                <div className="prog">
                  <div style={{ width: pct(Math.min(1, (t - runs[0].startedAt!) / Math.max(1, runs[0].doneAt - runs[0].startedAt!))), background: cycleColor(runs[0].part) }} />
                </div>
              )}
              {waiting && <span className="muted small"> not started yet</span>}
            </div>
          );
        })}
      </div>
      <div className="live-devices">
        {devices.map((d) => (
          <DeviceCard key={d.id} live={live} d={d} t={t} />
        ))}
        {!devices.length && <p className="muted">No devices.</p>}
      </div>
    </div>
  );
}

function DeviceCard(props: { live: Live; d: LiveDevice; t: number }) {
  const { live, d, t } = props;
  const state = live.stateAt(d.id, t);
  const act = live.actionAt(d.id, t);
  const prog = act ? Math.min(1, (t - act.startedAt) / Math.max(1, act.doneAt - act.startedAt)) : 0;
  const held = live.run.actions.find((a) => a.block === d.id && a.heldMs > 0 && a.requestedAt <= t && t < a.startedAt);
  return (
    <div className={`dcard ${d.kind}`} data-testid={`dcard-${d.id}`}>
      <div className="dcard-head">
        <b>{d.label}</b>
        <span className={`chip st-${state}`}>{state}</span>
      </div>
      {d.kind === "axis" && <AxisTrack live={live} d={d} t={t} />}
      {d.kind === "cylinder" && (
        <div className="stroke">
          <div className="rod" style={{ width: pct(state === "extended" ? 1 : state === "retracted" ? 0 : act?.action === "extend" ? prog : act?.action === "retract" ? 1 - prog : 0.5) }} />
        </div>
      )}
      {d.kind === "timer" && <TimerBits live={live} d={d} t={t} />}
      {d.kind !== "timer" && act && (
        <div className="small">
          {act.label ?? act.action}
          {act.stopped && t >= act.doneAt - 1 ? ` (${act.stopped})` : ""}
          <div className="prog">
            <div style={{ width: pct(prog), background: cycleColor(act.part) }} />
          </div>
        </div>
      )}
      {held && <div className="held small">held by interlock: {held.heldBy}</div>}
      {d.io.length > 0 && d.kind !== "timer" && (
        <div className="bits">
          {d.io.map((p) => (
            <span key={p.id} className={`bit ${live.ioAt(`${d.id}.${p.id}`, t) ? "on" : ""}`} title={`${p.direction} ${p.description}`}>
              {p.id}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function AxisTrack(props: { live: Live; d: LiveDevice; t: number }) {
  const { live, d, t } = props;
  const [lo, hi] = d.range;
  const f = (x: number) => ((x - lo) / Math.max(1e-9, hi - lo)) * 100;
  const pos = live.positionAt(d.id, t);
  const cmd = live.commandedAt(d.id, t);
  return (
    <div className="axis">
      <div className="track">
        {Object.entries(d.positions).map(([n, x]) => (
          <span key={n} className="tick" style={{ left: `${f(x)}%` }} title={`${n}: ${x} mm`}>
            <i>{n}</i>
          </span>
        ))}
        <span className="cmd" style={{ left: `${f(cmd)}%` }} title={`commanded ${cmd} mm`} />
        <span className="car" style={{ left: `${f(pos)}%` }} />
      </div>
      <div className="small">
        {Math.round(pos)} mm{Math.abs(cmd - pos) > 0.5 ? ` → ${Math.round(cmd)} mm` : ""}
      </div>
    </div>
  );
}

function TimerBits(props: { live: Live; d: LiveDevice; t: number }) {
  const { live, d, t } = props;
  const runId = d.def?.drive?.run;
  const act = live.actionAt(d.id, t);
  const preset = d.preset ?? 0;
  const state = live.stateAt(d.id, t);
  let et = 0;
  if (act && act.action === runId) et = t - act.startedAt + (act.keptMs ?? 0);
  else if (state === "done") et = preset;
  else if (d.retentive) {
    // an RTO keeps the time of its last stop until a reset
    const mine = live.run.actions.filter((a) => a.block === d.id && a.doneAt <= t);
    const lastRun = [...mine].reverse().find((a) => a.action === runId);
    const resetAfter = lastRun && mine.some((a) => a.action === d.def?.drive?.reset && a.doneAt >= lastRun.doneAt);
    if (lastRun?.stopped === "stop" && !resetAfter) et = lastRun.doneAt - lastRun.startedAt + (lastRun.keptMs ?? 0);
  }
  const bit = (name: string, on: boolean) => <span className={`bit ${on ? "on" : ""}`}>{name}</span>;
  const tt = state === "timing";
  return (
    <div className="timer">
      <div className="bits">
        {bit("EN", tt || state === "done")}
        {bit("TT", tt)}
        {bit("DN", state === "done")}
        <span className="small muted">{d.retentive ? "RTO" : "TON"}</span>
      </div>
      <div className="prog">
        <div style={{ width: pct(preset ? Math.min(1, et / preset) : 0), background: "#4E79A7" }} />
      </div>
      <div className="small">
        ET {sec(et)} / PT {sec(preset)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- test bench

interface BenchSummary {
  status: SimRun["status"];
  message?: string;
  stuck: string[];
  cycleMs?: number;
  starved?: number;
  blocked?: number;
  partsOut: number;
  end: number;
}

function TestBench(props: { project: ProjectFile; sub: string; summary?: BenchSummary; onRun: (o: BenchOptions) => void }) {
  const { project, sub } = props;
  const { takes, puts } = useMemo(() => benchBuffers(project, sub), [project, sub]);
  const hs = useMemo(() => handshakesOf(project, sub), [project, sub]);
  const [supply, setSupply] = useState<Record<string, Supply>>({});
  const [exit, setExit] = useState<Record<string, Exit>>({});
  const [forced, setForced] = useState<Record<string, boolean>>({});
  const [cycles, setCycles] = useState(6);
  const bufName = (id: string) => project.buffers.find((b) => b.id === id)?.name ?? id;
  const s = props.summary;
  return (
    <div className="bench" data-testid="bench">
      <h4>Test bench: {project.subsystems.find((x) => x.id === sub)?.name ?? sub} on its own</h4>
      <p className="muted small">Choose how parts arrive and leave, and force each test on another subsystem on or off, then run it alone.</p>
      <div className="bench-grid">
        {takes.map((b) => {
          const v = supply[b] ?? { mode: "ready" };
          return (
            <label key={b}>
              Parts into {bufName(b)}
              <select
                data-testid={`bench-supply-${b}`}
                value={v.mode === "every" ? `every:${v.ms}` : v.mode}
                onChange={(e) => {
                  const x = e.target.value;
                  setSupply({ ...supply, [b]: x.startsWith("every:") ? { mode: "every", ms: +x.slice(6) } : ({ mode: x } as Supply) });
                }}
              >
                <option value="ready">always a part ready</option>
                {[5000, 10000, 20000, 30000].map((ms) => (
                  <option key={ms} value={`every:${ms}`}>
                    one part every {ms / 1000} s
                  </option>
                ))}
                <option value="none">no parts (starve it)</option>
              </select>
            </label>
          );
        })}
        {puts.map((b) => {
          const v = exit[b] ?? { mode: "free" };
          return (
            <label key={b}>
              Parts out of {bufName(b)}
              <select
                data-testid={`bench-exit-${b}`}
                value={v.mode === "every" ? `every:${v.ms}` : v.mode}
                onChange={(e) => {
                  const x = e.target.value;
                  setExit({ ...exit, [b]: x.startsWith("every:") ? { mode: "every", ms: +x.slice(6) } : ({ mode: x } as Exit) });
                }}
              >
                <option value="free">taken away at once</option>
                {[5000, 10000, 20000, 30000].map((ms) => (
                  <option key={ms} value={`every:${ms}`}>
                    taken every {ms / 1000} s
                  </option>
                ))}
                <option value="never">never taken (block it)</option>
              </select>
            </label>
          );
        })}
        {hs.map((h) => (
          <label key={h.key} title={`A test on ${h.owner}`}>
            {h.text} <span className="muted small">({h.owner})</span>
            <select data-testid={`bench-force-${h.text}`} value={forced[h.key] === false ? "off" : "on"} onChange={(e) => setForced({ ...forced, [h.key]: e.target.value === "on" })}>
              <option value="on">forced ON</option>
              <option value="off">forced OFF</option>
            </select>
          </label>
        ))}
        <label>
          Cycles
          <input type="number" min={2} max={100} value={cycles} onChange={(e) => setCycles(Math.max(2, Math.min(100, +e.target.value || 2)))} style={{ width: 60 }} />
        </label>
      </div>
      <button className="primary" onClick={() => props.onRun({ supply, exit, forced, cycles })} data-testid="bench-run">
        ▶ Run test
      </button>
      {s && (
        <div className={`bench-result ${s.status === "ok" ? "ok" : "bad"}`} data-testid="bench-result">
          {s.status === "ok" ? (
            <>
              <b>OK.</b> Cycle {sec(s.cycleMs)} · starved {pct(s.starved ?? 0)} · blocked {pct(s.blocked ?? 0)} · {s.partsOut} parts in {sec(s.end)}
            </>
          ) : (
            <>
              <b>{s.status.toUpperCase()}.</b> {s.message}
              <ul>
                {s.stuck.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
