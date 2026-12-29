/**
 * Check a machine's logic without simulating: deadlock loops, steps that can never start,
 * interlocks that hold forever, rules no interlock protects, wrong-state commands, unused blocks.
 *
 *   npm run logic -- tests/fixtures/tackup-deadlock.atsproj.yaml
 */
import { formatIssues, hasErrors } from "../issues.js";
import { loadProject } from "../load.js";
import { checkLogic, formatFindings } from "../analysis/logic.js";
import { validateProject } from "../validateProject.js";
import { loadEnvironment } from "./common.js";

const files = process.argv.slice(2);
if (!files.length) {
  console.log("Usage: npm run logic -- <project file> [more files]");
  process.exit(1);
}

const env = loadEnvironment();
let failed = false;
for (const file of files) {
  console.log(`== ${file}`);
  const { project, issues } = loadProject(file);
  if (!project) {
    console.log(formatIssues(issues));
    failed = true;
    continue;
  }
  const problems = validateProject(project, env.library, env.config, env.app);
  if (problems.length) console.log(formatIssues(problems));
  if (hasErrors(problems)) {
    console.log("Not checked: fix the errors above first.");
    failed = true;
    continue;
  }
  const findings = checkLogic(project, env.library);
  console.log(formatFindings(findings));
  if (findings.some((f) => f.severity === "error")) failed = true;
}
process.exit(failed ? 1 : 0);
