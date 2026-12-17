import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { applyParamChanges, fillMissingParams, findParams, parseValue } from "../src/edit/paramEdits.js";
import { ProjectFile } from "../src/schema/project.js";
import { APP, config, library, sample, sampleText } from "./helpers.js";

const NAME = "tackup-swing-arms";
const reparse = (text: string) => ProjectFile.parse(parse(text));

describe("find", () => {
  it("finds a parameter on every block that has it, with filters", () => {
    const p = sample(NAME);
    expect(findParams(p, library, config, { param: "sensor_debounce" }).map((x) => x.blockId)).toEqual(["SwingArmL", "SwingArmR"]);
    expect(findParams(p, library, config, { param: "sensor_debounce", blocks: ["SwingArmR"] })).toHaveLength(1);
    expect(findParams(p, library, config, { param: "process_time", value: parseValue("800") }).map((x) => x.blockId)).toEqual(["ArmTack"]);
    expect(findParams(p, library, config, { param: "extend_time", differsFromDefault: true })).toHaveLength(2);
  });
});

describe("replace", () => {
  it("changes only the matched values and keeps comments", () => {
    const text = sampleText(NAME);
    const matches = findParams(sample(NAME), library, config, { param: "sensor_debounce", blocks: ["SwingArmL"] });
    const result = applyParamChanges(text, matches, parseValue("20"), APP);
    const after = reparse(result.text);
    expect(after.blocks.find((b) => b.id === "SwingArmL")!.params.sensor_debounce).toBe(20);
    expect(after.blocks.find((b) => b.id === "SwingArmR")!.params.sensor_debounce).toBe(10);
    expect(result.text).toContain("# Rule from the machine description");
    const before = text.split("\n");
    const changed = result.text.split("\n").filter((line, i) => line !== before[i]);
    expect(changed).toEqual([`savedWith: "${APP}"`, "      sensor_debounce:        20"]);
  });

  it("writes ranges as { min, typ, max } and can bring values to today's default", () => {
    const p = sample(NAME);
    const r1 = applyParamChanges(sampleText(NAME), findParams(p, library, config, { param: "process_time", blocks: ["Tack"] }), parseValue("1000/1500/2000"), APP);
    expect(r1.text).toContain("process_time: { min: 1000, typ: 1500, max: 2000 }");
    const r2 = reparse(applyParamChanges(sampleText(NAME), findParams(p, library, config, { param: "extend_time" }), "default", APP).text);
    expect(r2.blocks.find((b) => b.id === "SwingArmL")!.params.extend_time).toEqual({ min: 300, typ: 400, max: 500 });
  });

  it("stamps savedWith only when something changed", () => {
    expect(applyParamChanges(sampleText(NAME), [], parseValue("1"), "00.03.05").text).toBe(sampleText(NAME));
    const matches = findParams(sample(NAME), library, config, { param: "sync_window" });
    expect(reparse(applyParamChanges(sampleText(NAME), matches, parseValue("400"), "00.03.05").text).savedWith).toBe("00.03.05");
  });
});

describe("fill missing values", () => {
  it("adds today's defaults for missing block and PLC values, never touching existing ones", () => {
    const text = sampleText(NAME)
      .replace("      settle: { min: 20, typ: 50, max: 100 }\n", "")
      .replace("  scanTime:    { min: 5, typ: 10, max: 15 }\n", "");
    const project = reparse(text);
    const result = fillMissingParams(text, project, library, config, APP);
    expect(result.changes.map((c) => `${c.blockId}.${c.param}`)).toEqual(["Carriage3.settle", "plc.scanTime"]);
    const after = reparse(result.text);
    expect(after.blocks.find((b) => b.id === "Carriage3")!.params.settle).toEqual({ min: 20, typ: 50, max: 100 });
    expect(after.plc.scanTime).toEqual({ min: 5, typ: 10, max: 15 });
    expect(after.blocks.find((b) => b.id === "Carriage3")!.params.speed).toBe(300);
  });
});

describe("editing short { } forms", () => {
  it("adds a missing value inside a one-line params: { ... }", () => {
    const text = `format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: t
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
blocks:
  - { id: P, type: timed_process@1, params: { } }
steps:
  - { id: s, actions: [P.run] }
`;
    const result = fillMissingParams(text, reparse(text), library, config, APP);
    expect(result.text).toContain("params: { process_time: 1000 }");
    const r2 = fillMissingParams(text.replace("params: { }", "params: { process_time: 5 }").replace("plc: { scanTime: 10, ", "plc: { "), reparse(text.replace("params: { }", "params: { process_time: 5 }").replace("plc: { scanTime: 10, ", "plc: { ")), library, config, APP);
    expect(r2.text).toContain("plc: { inputDelay: 0, outputDelay: 0, scanTime: { min: 5, typ: 10, max: 15 } }");
  });
});

describe("value text", () => {
  it("parses numbers, ranges and true/false, and rejects bad input", () => {
    expect(parseValue("15")).toEqual({ min: 15, typ: 15, max: 15 });
    expect(parseValue("350/450/600")).toEqual({ min: 350, typ: 450, max: 600 });
    expect(parseValue("true")).toBe(true);
    expect(() => parseValue("500/400/600")).toThrow();
    expect(() => parseValue("abc")).toThrow();
  });
});
