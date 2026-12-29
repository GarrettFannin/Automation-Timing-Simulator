/**
 * Simulate a machine and write an HTML report you can open in any browser (no internet needed):
 * results, problems, timing bars, bit chart with a time cursor, what to speed up, sensitivity, spread.
 *
 *   npm run report -- tests/fixtures/tackup-swing-arms.atsproj.yaml
 *   npm run report -- machine.atsproj.yaml --out reports/machine.html --samples 500
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { formatIssues, hasErrors } from "../issues.js";
import { loadProject } from "../load.js";
import { checkLogic } from "../analysis/logic.js";
import { analyze } from "../analysis/sensitivity.js";
import { simulateAllModes } from "../engine/results.js";
import { renderHtml } from "../report/html.js";
import { validateProject } from "../validateProject.js";
import { loadEnvironment, withRunLength } from "./common.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, parts: { type: "string" }, cycles: { type: "string" }, samples: { type: "string" } },
});
const file = positionals[0];
if (!file) {
  console.log("Usage: npm run report -- <project file> [--out report.html] [--parts N | --cycles N] [--samples N]");
  process.exit(1);
}

const env = loadEnvironment();
const { project: loaded, issues } = loadProject(file);
const project = loaded && withRunLength(loaded, values);
if (!project) {
  console.log(formatIssues(issues));
  process.exit(1);
}
const problems = validateProject(project, env.library, env.config, env.app);
if (problems.length) console.log(formatIssues(problems));
if (hasErrors(problems)) {
  console.log("No report: fix the errors above first.");
  process.exit(1);
}

const samples = values.samples !== undefined ? Number(values.samples) : 200;
const findings = checkLogic(project, env.library);
const report = simulateAllModes(project, env.library);
const analysis = analyze(project, env.library, { samples });
const out = values.out ?? `${basename(file).replace(/\.atsproj\.yaml$/, "")}.report.html`;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, renderHtml(project, env.library, report, findings, analysis, env.app), "utf8");
console.log(`Report written to ${out}. Open it in a web browser.`);
