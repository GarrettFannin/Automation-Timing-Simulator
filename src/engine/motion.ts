/**
 * Point-to-point axis move with a trapezoidal speed profile:
 * accelerate at `accel`, cruise at `speed`, decelerate at `accel`.
 * accel 0 means instant acceleration (constant speed). Short moves become triangular.
 * Units: positions mm, speed mm/s, accel mm/s², times ms.
 */
export interface MoveProfile {
  from: number;
  to: number;
  /** Start time, ms. */
  t0: number;
  /** Total move time, ms. */
  durationMs: number;
  /** Internal: seconds-based profile. */
  dist: number;
  accel: number;
  peakSpeed: number;
  accelS: number;
  cruiseS: number;
}

export function planMove(from: number, to: number, speed: number, accel: number, t0 = 0): MoveProfile {
  if (!(speed > 0)) throw new Error("move speed must be above 0");
  const dist = Math.abs(to - from);
  if (dist === 0) return { from, to, t0, durationMs: 0, dist, accel, peakSpeed: speed, accelS: 0, cruiseS: 0 };
  if (!(accel > 0)) {
    const s = dist / speed;
    return { from, to, t0, durationMs: s * 1000, dist, accel: 0, peakSpeed: speed, accelS: 0, cruiseS: s };
  }
  let accelS = speed / accel;
  let peakSpeed = speed;
  let cruiseS = (dist - accel * accelS * accelS) / speed;
  if (cruiseS < 0) {
    // Triangular: never reaches full speed.
    accelS = Math.sqrt(dist / accel);
    peakSpeed = accel * accelS;
    cruiseS = 0;
  }
  return { from, to, t0, durationMs: (2 * accelS + cruiseS) * 1000, dist, accel, peakSpeed, accelS, cruiseS };
}

/** Distance travelled after s seconds. */
function travelled(p: MoveProfile, s: number): number {
  const total = 2 * p.accelS + p.cruiseS;
  if (s <= 0) return 0;
  if (s >= total) return p.dist;
  if (p.accel === 0) return p.peakSpeed * s;
  const accelDist = 0.5 * p.accel * p.accelS * p.accelS;
  if (s < p.accelS) return 0.5 * p.accel * s * s;
  if (s < p.accelS + p.cruiseS) return accelDist + p.peakSpeed * (s - p.accelS);
  const r = total - s;
  return p.dist - 0.5 * p.accel * r * r;
}

export function positionAt(p: MoveProfile, tMs: number): number {
  const d = travelled(p, (tMs - p.t0) / 1000);
  return p.from + Math.sign(p.to - p.from) * d;
}

/** Time (ms) at which the move passes position x, or undefined if it does not pass it. */
export function timeAtPosition(p: MoveProfile, x: number): number | undefined {
  const lo = Math.min(p.from, p.to);
  const hi = Math.max(p.from, p.to);
  if (!(x > lo && x < hi)) return undefined;
  const d = Math.abs(x - p.from);
  let s: number;
  if (p.accel === 0) s = d / p.peakSpeed;
  else {
    const accelDist = 0.5 * p.accel * p.accelS * p.accelS;
    const total = 2 * p.accelS + p.cruiseS;
    if (d <= accelDist) s = Math.sqrt((2 * d) / p.accel);
    else if (d <= p.dist - accelDist) s = p.accelS + (d - accelDist) / p.peakSpeed;
    else s = total - Math.sqrt((2 * (p.dist - d)) / p.accel);
  }
  return p.t0 + s * 1000;
}
