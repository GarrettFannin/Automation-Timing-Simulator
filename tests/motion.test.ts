import { describe, expect, it } from "vitest";
import { planMove, positionAt, timeAtPosition } from "../src/engine/motion.js";

describe("axis moves", () => {
  it("constant speed when accel is 0", () => {
    const m = planMove(0, 3000, 300, 0);
    expect(m.durationMs).toBeCloseTo(10000, 9);
    expect(timeAtPosition(m, 2500)).toBeCloseTo(2500 / 300 * 1000, 9);
  });

  it("trapezoid: accelerate, cruise, decelerate", () => {
    // 300 mm/s at 1500 mm/s²: 0.2 s to full speed, 30 mm each ramp, 2940 mm cruise = 9.8 s
    const m = planMove(0, 3000, 300, 1500, 1000);
    expect(m.durationMs).toBeCloseTo(10200, 9);
    expect(positionAt(m, 1000)).toBeCloseTo(0, 9);
    expect(positionAt(m, 1200)).toBeCloseTo(30, 9);
    expect(positionAt(m, 11200)).toBeCloseTo(3000, 9);
  });

  it("moving backwards and finding when a position is passed", () => {
    const m = planMove(3000, 0, 300, 1500);
    // first 30 mm in 0.2 s, then 470 mm at 300 mm/s
    expect(timeAtPosition(m, 2500)).toBeCloseTo(200 + (470 / 300) * 1000, 9);
    expect(positionAt(m, timeAtPosition(m, 2500)!)).toBeCloseTo(2500, 6);
    expect(timeAtPosition(m, 3500)).toBeUndefined();
  });

  it("short moves become triangular (never reach full speed)", () => {
    const m = planMove(0, 20, 300, 1500);
    // d = a t² for two ramps: t = sqrt(20 / 1500) per ramp
    expect(m.durationMs).toBeCloseTo(2 * Math.sqrt(20 / 1500) * 1000, 9);
    expect(m.peakSpeed).toBeLessThan(300);
    expect(positionAt(m, m.durationMs / 2)).toBeCloseTo(10, 9);
  });
});
