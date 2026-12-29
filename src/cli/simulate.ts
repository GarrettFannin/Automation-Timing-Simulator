/**
 * Simulate a machine and print cycle time, part time, waiting and busy share.
 *
 *   npm run simulate -- tests/fixtures/tackup-swing-arms.atsproj.yaml
 *   npm run simulate -- machine.atsproj.yaml --parts 20               (or --cycles 10)
 *   npm run simulate -- machine.atsproj.yaml --json results.json     (full results incl. trace, for charts)
 *   npm run simulate -- machine.atsproj.yaml --samples 1000          (more random runs for the spread)
 *   npm run simulate -- machine.atsproj.yaml --quick                 (skip speed-up / sensitivity / spread)
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { formatIssues, hasErrors } from "../issues.js";
import { loadProject } from "../load.js";
import { formatReport } from "../engine/report.js";
import { checkLogic, formatFindings } from "../analysis/logic.js";
import { analyze, formatAnalysis } from "../analysis/sensitivity.js";
import { simulateAllModes } from "../engine/results.js";
import { validateProject } from "../validateProject.js";
import { loadEnvironment, withRunLength } from "./common.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    parts: { type: "string" },
    cycles: { type: "string" },
    json: { type: "string" },
    samples: { type: "string" },
    quick: { type: "boolean", default: false },
  },
});

const file = positionals[0];
if (!file) {
  console.log("Usage: npm run simulate -- <project file> [--parts N | --cycles N] [--json out.json] [--samples N] [--quick]");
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
  console.log("Not simulated: fix the errors above first.");
  process.exit(1);
}


const findings = checkLogic(project, env.library);
console.log(formatFindings(findings));
console.log("");
const report = simulateAllModes(project, env.library);
console.log(formatReport(report));
const samples = values.samples !== undefined ? Number(values.samples) : 200;
const analysis = values.quick ? undefined : analyze(project, env.library, { samples });
if (!values.quick) {
  console.log("");
  console.log(formatAnalysis(analysis));
}
if (values.json) {
  writeFileSync(values.json, JSON.stringify({ logic: findings, ...report, analysis }, null, 1), "utf8");
  console.log(`\nFull results written to ${values.json}`);
}
const failed = Object.values(report.results).some((r) => r.run.status !== "ok" || r.run.violations.length > 0);
process.exit(failed ? 2 : 0);
