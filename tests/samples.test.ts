import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateProject } from "../src/validateProject.js";
import { simulateAllModes } from "../src/engine/results.js";
import { APP, config, library, projectFromYaml } from "./helpers.js";

const DIR = join(__dirname, "..", "samples");

describe("Examples shipped with the app (samples/)", () => {
  it("has the manual and both machines it walks through", () => {
    const html = readFileSync(join(DIR, "building-machines-manual.html"), "utf8");
    expect(html).toContain("<svg");
    for (const f of ["small-weld-fixture", "two-station-weld-cell"]) {
      expect(existsSync(join(DIR, `${f}.atsproj.yaml`))).toBe(true);
      expect(html).toContain(f);
    }
  });
  it("every example opens without errors and gives the cycle times the manual quotes", () => {
    const quoted: Record<string, number> = { "small-weld-fixture": 23.92, "two-station-weld-cell": 18.23 };
    const list = JSON.parse(readFileSync(join(DIR, "examples.json"), "utf8")) as { manual: string; machines: string[] };
    expect(existsSync(join(DIR, list.manual))).toBe(true);
    expect(list.machines.sort()).toEqual(
      readdirSync(DIR)
        .filter((x) => x.endsWith(".atsproj.yaml"))
        .sort(),
    );
    for (const f of list.machines) {
      const p = projectFromYaml(readFileSync(join(DIR, f), "utf8"));
      expect(validateProject(p, library, config, APP).filter((i) => i.severity === "error")).toEqual([]);
      const name = f.replace(".atsproj.yaml", "");
      const cycle = simulateAllModes(p, library).results.typ.steady!.cycleMs / 1000;
      expect(cycle).toBeCloseTo(quoted[name]!, 2);
    }
  });
});
