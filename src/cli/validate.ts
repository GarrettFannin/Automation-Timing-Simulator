/**
 * Check block definitions, the company defaults and (optionally) project files.
 *
 *   npm run validate                                  -> blocks + config only
 *   npm run validate -- tests/fixtures/two-hand-clamp.atsproj.yaml
 */
import { join } from "node:path";
import { ROOT, appVersion } from "../appInfo.js";
import { formatIssues, hasErrors, type Issue } from "../issues.js";
import { loadBlockLibrary, loadDefaults, loadProject } from "../load.js";
import { validateProject } from "../validateProject.js";

const library = loadBlockLibrary(join(ROOT, "blocks"));
const defaults = loadDefaults(join(ROOT, "config", "defaults.yaml"));
const all: Issue[] = [...library.issues, ...defaults.issues];

console.log(`App v${appVersion()}: ${library.blocks.size} block definitions loaded`);

for (const file of process.argv.slice(2)) {
  const { project, issues } = loadProject(file);
  all.push(...issues);
  if (project) {
    const found = validateProject(project, library, defaults.config, appVersion());
    all.push(...found.map((i) => ({ ...i, where: `${file} > ${i.where}` })));
    console.log(`${file}: ${project.blocks.length} blocks`);
  }
}

if (all.length) console.log(formatIssues(all));
if (hasErrors(all)) {
  console.log("FAILED");
  process.exit(1);
}
console.log("OK");
