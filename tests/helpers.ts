import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { ROOT } from "../src/appInfo.js";
import { loadBlockLibrary, loadDefaults } from "../src/load.js";
import { ProjectFile } from "../src/schema/project.js";

export const APP = "00.24.12";
export const library = loadBlockLibrary(join(ROOT, "blocks"));
export const config = loadDefaults(join(ROOT, "config", "defaults.yaml")).config!;

export const sampleText = (name: string) => readFileSync(join(ROOT, "tests", "fixtures", `${name}.atsproj.yaml`), "utf8");

/** A fresh, parsed copy of a sample project that a test can change. */
export function sample(name: string): ProjectFile {
  return ProjectFile.parse(parse(sampleText(name)));
}

/** Builds a small project from YAML text written in a test. */
export function projectFromYaml(text: string): ProjectFile {
  return ProjectFile.parse(parse(text));
}

/** Standard cylinder values for test projects: 10 + 100 + 5 = 115 ms per stroke. */
export const CYL = `{ valve_response: 10, extend_time: 100, retract_time: 100, sensor_debounce: 5, extend_clear_fraction: 0.5, retract_clear_fraction: 1 }`;
