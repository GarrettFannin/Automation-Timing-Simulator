/**
 * Find a parameter across a project's blocks and, if asked, change it.
 * Nothing is written unless --apply is given; without it you get a preview.
 *
 *   npm run find-replace -- machine.atsproj.yaml --param sensor_debounce
 *   npm run find-replace -- machine.atsproj.yaml --param sensor_debounce --type pneumatic_cylinder --value 10 --set 15
 *   npm run find-replace -- machine.atsproj.yaml --param sensor_debounce --set 15 --apply
 *   npm run find-replace -- machine.atsproj.yaml --param extend_time --blocks Clamp,Slide --set 350/450/600 --apply
 *   npm run find-replace -- machine.atsproj.yaml --param valve_response --differs            (list values that differ from today's default)
 *   npm run find-replace -- machine.atsproj.yaml --param valve_response --set default --apply (bring them to today's default)
 */
import { parseArgs } from "node:util";
import { applyParamChanges, findParams, formatValue, parseValue } from "../edit/paramEdits.js";
import { loadEnvironment, openProjectForEdit, saveIfNoWorse } from "./common.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    param: { type: "string" },
    type: { type: "string" },
    blocks: { type: "string" },
    value: { type: "string" },
    differs: { type: "boolean", default: false },
    set: { type: "string" },
    apply: { type: "boolean", default: false },
  },
});

const file = positionals[0];
if (!file || !values.param) {
  console.log("Usage: npm run find-replace -- <project file> --param <name> [--type t] [--blocks A,B] [--value v] [--differs] [--set v|default] [--apply]");
  process.exit(1);
}

try {
  const env = loadEnvironment();
  const { project, text } = openProjectForEdit(file, env.app);
  const matches = findParams(project, env.library, env.config, {
    param: values.param,
    type: values.type,
    blocks: values.blocks?.split(",").map((s) => s.trim()),
    value: values.value !== undefined ? parseValue(values.value) : undefined,
    differsFromDefault: values.differs,
  });

  if (!matches.length) {
    console.log(`No blocks found with parameter "${values.param}" matching those filters.`);
    process.exit(0);
  }

  const target = values.set === undefined ? undefined : values.set === "default" ? "default" : parseValue(values.set);
  console.log(`Found ${matches.length}:`);
  for (const m of matches) {
    const to = target === "default" ? m.currentDefault : target;
    const change = to === undefined ? "" : `  ->  ${formatValue(to)}`;
    console.log(`  ${m.blockId.padEnd(16)} ${m.blockType.padEnd(22)} ${formatValue(m.value).padEnd(14)}${change}   (today's default ${formatValue(m.currentDefault)})`);
  }

  if (target === undefined) process.exit(0);
  const result = applyParamChanges(text, matches, target, env.app);
  if (!result.changes.length) {
    console.log("Nothing to change: all already have that value.");
    process.exit(0);
  }
  if (!values.apply) {
    console.log(`\nPreview only: ${result.changes.length} value(s) would change. Add --apply to save.`);
    process.exit(0);
  }
  if (saveIfNoWorse(file, project, result.text, env)) {
    console.log(`\nSaved ${file}: ${result.changes.length} value(s) changed.`);
  } else {
    process.exit(1);
  }
} catch (e) {
  console.log((e as Error).message);
  process.exit(1);
}
