import { describe, expect, it } from "vitest";
import { resolveParams } from "../src/params.js";
import { validateProject } from "../src/validateProject.js";
import { config, library, sampleProject } from "./helpers.js";

const APP = "00.01.00";
const messages = (p = sampleProject(), app = APP) => validateProject(p, library, config, app).map((i) => i.message);

describe("sample project", () => {
  it("is valid", () => {
    expect(validateProject(sampleProject(), library, config, APP)).toEqual([]);
  });
});

describe("project checks", () => {
  it("refuses a file saved by a newer minor version", () => {
    const p = sampleProject();
    p.savedWith = "00.02.00";
    expect(messages(p)[0]).toContain("Install v00.02.00 or later");
  });

  it("opens a file from a newer revision with a warning", () => {
    const p = sampleProject();
    p.savedWith = "00.01.05";
    const issues = validateProject(p, library, config, APP);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe("warning");
  });

  it("keeps but reports a block type that is not installed", () => {
    const p = sampleProject();
    p.blocks[1]!.type = "servo_axis@3";
    expect(messages(p)).toContain(
      "block type servo_axis@3 is not installed; it is kept in the file but cannot be simulated",
    );
  });

  it("does not allow a momentary event into a status input", () => {
    const p = sampleProject();
    p.blocks[3]!.connect.a = "Clamp.extended";
    expect(messages(p)).toContain('"a" reads a status bit, but Clamp.extended is a momentary event');
  });

  it("catches links to blocks or outputs that do not exist", () => {
    const p = sampleProject();
    p.blocks[1]!.connect.extend = "TwoHand.go";
    p.blocks[2]!.connect.extend = "Nobody.done";
    const m = messages(p);
    expect(m).toContain('"TwoHand" (two_hand_start) has no output "go"');
    expect(m).toContain('no block named "Nobody"');
  });

  it("catches a required input left unconnected", () => {
    const p = sampleProject();
    delete p.blocks[4]!.connect.in;
    expect(messages(p)).toContain('required input "in" is not connected');
  });

  it("catches a time range out of order and an unknown parameter", () => {
    const p = sampleProject();
    p.blocks[1]!.params.extend_time = { min: 500, typ: 400, max: 600 };
    p.blocks[1]!.params.stroke_length = 100;
    const m = messages(p);
    expect(m).toContain("min (500) <= typ (400) <= max (600) must hold");
    expect(m).toContain('pneumatic_cylinder has no parameter "stroke_length"');
  });

  it("reports a parameter with no value anywhere", () => {
    const p = sampleProject();
    const noDefaults = { ...config, blocks: {} };
    p.defaults = {};
    const m = validateProject(p, library, noDefaults, APP).map((i) => i.message);
    expect(m.some((x) => x.startsWith("no value"))).toBe(true);
  });
});

describe("parameter lookup order", () => {
  it("uses instance, then project defaults, then company config", () => {
    const p = sampleProject();
    const clamp = p.blocks[1]!;
    const def = library.blocks.get("pneumatic_cylinder@1")!;
    const byId = Object.fromEntries(resolveParams(def, clamp, p, config).map((r) => [r.id, r]));
    expect(byId.extend_time).toMatchObject({ source: "instance", value: { min: 350, typ: 450, max: 600 } });
    expect(byId.sensor_debounce).toMatchObject({ source: "project", value: { min: 15, typ: 15, max: 15 } });
    expect(byId.valve_response).toMatchObject({ source: "company", value: { min: 10, typ: 15, max: 25 } });
  });
});
