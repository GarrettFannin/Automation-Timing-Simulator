import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { parse } from "yaml";
import { BlockDefinition, blockKey } from "./schema/block.js";
import { DefaultsFile } from "./schema/config.js";
import { ProjectFile } from "./schema/project.js";
import { type Issue, zodIssues } from "./issues.js";
import { validateBlockDefinition } from "./validateBlock.js";

export interface BlockLibrary {
  /** key: "type@version" */
  blocks: Map<string, BlockDefinition>;
  issues: Issue[];
}

function readYaml(path: string): { data?: unknown; issue?: Issue } {
  try {
    return { data: parse(readFileSync(path, "utf8")) };
  } catch (e) {
    return { issue: { severity: "error", where: path, message: `cannot read YAML: ${(e as Error).message}` } };
  }
}

function findFiles(dir: string, suffix: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...findFiles(full, suffix));
    else if (name.endsWith(suffix)) out.push(full);
  }
  return out.sort();
}

/** Loads every blocks/**\/*.block.yaml file and checks each one. */
export function loadBlockLibrary(dir: string): BlockLibrary {
  const blocks = new Map<string, BlockDefinition>();
  const issues: Issue[] = [];
  for (const file of findFiles(dir, ".block.yaml")) {
    const where = relative(process.cwd(), file);
    const { data, issue } = readYaml(file);
    if (issue) {
      issues.push(issue);
      continue;
    }
    const parsed = BlockDefinition.safeParse(data);
    if (!parsed.success) {
      issues.push(...zodIssues(parsed.error, where));
      continue;
    }
    const def = parsed.data;
    const expectedName = `${def.type}.v${def.version}.block.yaml`;
    if (basename(file) !== expectedName) {
      issues.push({ severity: "error", where, message: `file name must be ${expectedName}` });
    }
    const key = blockKey(def.type, def.version);
    if (blocks.has(key)) {
      issues.push({ severity: "error", where, message: `${key} is defined twice` });
      continue;
    }
    issues.push(...validateBlockDefinition(def, where));
    blocks.set(key, def);
  }
  return { blocks, issues };
}

export function loadDefaults(path: string): { config?: DefaultsFile; issues: Issue[] } {
  const { data, issue } = readYaml(path);
  if (issue) return { issues: [issue] };
  const parsed = DefaultsFile.safeParse(data);
  return parsed.success ? { config: parsed.data, issues: [] } : { issues: zodIssues(parsed.error, path) };
}

export function loadProject(path: string): { project?: ProjectFile; issues: Issue[] } {
  const { data, issue } = readYaml(path);
  if (issue) return { issues: [issue] };
  const parsed = ProjectFile.safeParse(data);
  return parsed.success ? { project: parsed.data, issues: [] } : { issues: zodIssues(parsed.error, path) };
}
