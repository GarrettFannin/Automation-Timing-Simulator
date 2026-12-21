import { describe, expect, it } from "vitest";
import { arrangeSteps, LANE } from "../src/edit/arrange.js";
import { APP, CYL, projectFromYaml } from "./helpers.js";

describe("Arrange step chart", () => {
  it("one column per device in device-list order, rows follow the flow, nothing else changes", () => {
    const p = projectFromYaml(`
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: arrange
blocks:
  - { id: B, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - { id: s1, actions: [A.extend] }
  - { id: s2, startWhen: { step: s1, is: done }, actions: [B.extend] }
  - { id: s3, startWhen: { step: s1, is: done }, actions: [A.retract] }
  - { id: gate, startWhen: { step: s2, is: done }, actions: [] }
`);
    const r = arrangeSteps(p);
    const at = (id: string) => r.project.steps.find((s) => s.id === id)!.layout!;
    expect(r.lanes).toEqual(["(no device)", "B", "A"]);
    expect(at("gate").x).toBeLessThan(at("s2").x);
    expect(at("s2").x).toBe(at("gate").x + LANE);
    expect(at("s1").x).toBe(at("s3").x);
    expect(at("s2").y).toBe(at("s3").y);
    expect(at("s2").y).toBeGreaterThan(at("s1").y);
    expect(at("gate").y).toBeGreaterThan(at("s2").y);
    expect(r.project.steps.map((s) => s.id)).toEqual(p.steps.map((s) => s.id));
    expect(r.project.steps.map(({ layout, ...s }) => s)).toEqual(p.steps.map(({ layout, ...s }) => s));
  });
});
