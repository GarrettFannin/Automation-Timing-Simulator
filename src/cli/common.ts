import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { ROOT, appVersion } from "../appInfo.js";
import { formatIssues, hasErrors } from "../issues.js";
import { loadBlockLibrary, loadDefaults, loadProject } from "../load.js";
import { ProjectFile } from "../schema/project.js";
import { validateProject } from "../validateProject.js";
import { canOpenFile } from "../version.js";

export function loadEnvironment() {
  const library = loadBlockLibrary(join(ROOT, "blocks"));
  const defaults = loadDefaults(join(ROOT, "config", "defaults.yaml"));
  const problems = [...library.issues, ...defaults.issues];
  if (hasErrors(problems)) {
    console.log(formatIssues(problems));
    console.log("FAILED: fix the block library / config/defaults.yaml first (npm run validate)");
    process.exit(1);
  }
  return { library, config: defaults.config, app: appVersion() };
}

/** Loads a project for editing. Exits if it cannot be read or was saved by a newer minor/major version. */
export function openProjectForEdit(file: string, app: string) {
  const { project, issues } = loadProject(file);
  if (!project) {
    console.log(formatIssues(issues));
    process.exit(1);
  }
  const open = canOpenFile(app, project.savedWith);
  if (!open.canOpen) {
    console.log(open.message);
    process.exit(1);
  }
  return { project, text: readFileSync(file, "utf8") };
}

/**
 * Writes new project text only if it is still a valid file and has no more errors than before.
 * Returns false (and writes nothing) otherwise.
 */
export function saveIfNoWorse(
  file: string,
  before: ProjectFile,
  newText: string,
  env: ReturnType<typeof loadEnvironment>,
): boolean {
  const errorsBefore = validateProject(before, env.library, env.config, env.app).filter((i) => i.severity === "error");
  const parsed = ProjectFile.safeParse(parse(newText));
  if (!parsed.success) {
    console.log("Not saved: the edited file would not be valid. This is a bug; please report it.");
    return false;
  }
  const errorsAfter = validateProject(parsed.data, env.library, env.config, env.app).filter((i) => i.severity === "error");
  if (errorsAfter.length > errorsBefore.length) {
    console.log(formatIssues(errorsAfter));
    console.log("Not saved: the change would add errors.");
    return false;
  }
  writeFileSync(file, newText, "utf8");
  return true;
}

/**
 * Applies --parts N or --cycles N from the command line to a copy of the project (one replaces the other,
 * as in the app). Returns undefined and prints why if the value is not usable.
 */
export function withRunLength<T extends { simulation: { parts?: number; cycles?: number } }>(
  project: T,
  values: { parts?: string; cycles?: string },
): T | undefined {
  if (values.parts !== undefined && values.cycles !== undefined) {
    console.log("Give --parts or --cycles, not both.");
    return undefined;
  }
  const check = (text: string, flag: string, max: number) => {
    const n = Number(text);
    if (!(Number.isInteger(n) && n >= 1 && n <= max)) {
      console.log(`${flag} must be a whole number from 1 to ${max}`);
      return undefined;
    }
    return n;
  };
  if (values.parts !== undefined) {
    const n = check(values.parts, "--parts", 5000);
    if (n === undefined) return undefined;
    const { cycles: _c, ...rest } = project.simulation;
    return { ...project, simulation: { ...rest, parts: n } };
  }
  if (values.cycles !== undefined) {
    const n = check(values.cycles, "--cycles", 500);
    if (n === undefined) return undefined;
    const { parts: _p, ...rest } = project.simulation;
    return { ...project, simulation: { ...rest, cycles: n } };
  }
  return project;
}
