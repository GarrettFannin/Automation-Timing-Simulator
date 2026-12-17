/**
 * Adds today's company default for every parameter a block is missing (e.g. a block typed in by hand).
 * Values already in the file are never changed. Preview unless --apply is given.
 *
 *   npm run fill-defaults -- machine.atsproj.yaml
 *   npm run fill-defaults -- machine.atsproj.yaml --apply
 */
import { parseArgs } from "node:util";
import { fillMissingParams, formatValue } from "../edit/paramEdits.js";
import { loadEnvironment, openProjectForEdit, saveIfNoWorse } from "./common.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { apply: { type: "boolean", default: false } },
});

const file = positionals[0];
if (!file) {
  console.log("Usage: npm run fill-defaults -- <project file> [--apply]");
  process.exit(1);
}

const env = loadEnvironment();
const { project, text } = openProjectForEdit(file, env.app);
const result = fillMissingParams(text, project, env.library, env.config, env.app);

for (const c of result.changes) console.log(`  ${c.blockId}.${c.param} = ${formatValue(c.to)}`);
for (const u of result.unfillable) console.log(`  ${u}: no company default exists; set it by hand`);

if (!result.changes.length) {
  console.log("No missing values to fill.");
} else if (!values.apply) {
  console.log(`\nPreview only: ${result.changes.length} value(s) would be added. Add --apply to save.`);
} else if (saveIfNoWorse(file, project, result.text, env)) {
  console.log(`\nSaved ${file}: ${result.changes.length} value(s) added.`);
} else {
  process.exit(1);
}
