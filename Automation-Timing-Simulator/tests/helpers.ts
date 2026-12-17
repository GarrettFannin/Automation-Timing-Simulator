import { join } from "node:path";
import { parse } from "yaml";
import { readFileSync } from "node:fs";
import { ROOT } from "../src/appInfo.js";
import { loadBlockLibrary, loadDefaults } from "../src/load.js";
import { ProjectFile } from "../src/schema/project.js";

export const library = loadBlockLibrary(join(ROOT, "blocks"));
export const config = loadDefaults(join(ROOT, "config", "defaults.yaml")).config!;

/** A fresh, parsed copy of the sample project that a test can change. */
export function sampleProject(): ProjectFile {
  const raw = parse(readFileSync(join(ROOT, "samples", "two-hand-clamp.atsproj.yaml"), "utf8"));
  return ProjectFile.parse(raw);
}
