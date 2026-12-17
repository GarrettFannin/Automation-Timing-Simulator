import { parse } from "yaml";
import { BlockDefinition, blockKey } from "../../src/schema/block.js";
import { DefaultsFile } from "../../src/schema/config.js";
import type { BlockLibrary } from "../../src/load.js";
import type { Issue } from "../../src/issues.js";
import type { AtsApi, Environment, OpenedFile, TemplateEntry } from "../shared/api.js";

export interface AppEnv {
  api: AtsApi;
  appVersion: string;
  library: BlockLibrary;
  config?: DefaultsFile;
  loadIssues: Issue[];
  /** True when running in a plain browser (development / tests) rather than the desktop app. */
  browser: boolean;
}

export async function loadEnv(): Promise<AppEnv> {
  const browser = !window.ats;
  const api = window.ats ?? browserApi();
  const env: Environment = await api.getEnvironment();
  return {
    api,
    appVersion: env.appVersion,
    library: { blocks: new Map(env.blocks.map((b) => [blockKey(b.type, b.version), b])), issues: env.issues },
    config: env.config,
    loadIssues: env.issues,
    browser,
  };
}

// ------------------------------------------------------------------ browser stand-in
// Lets the window run in an ordinary browser with the repo's blocks, defaults and samples,
// so it can be developed and tested without the desktop app. Files are kept in memory.

const blockFiles = import.meta.glob("../../blocks/**/*.block.yaml", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const configFiles = import.meta.glob("../../config/defaults.yaml", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const sampleFiles = import.meta.glob("../../samples/*.atsproj.yaml", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const pkgFiles = import.meta.glob("../../package.json", { import: "default", eager: true }) as Record<string, { appVersion: string }>;

declare global {
  interface Window {
    __atsSaved?: Record<string, string>;
    __atsNextOpen?: OpenedFile;
  }
}

function browserApi(): AtsApi {
  const saved: Record<string, string> = (window.__atsSaved = {});
  const templates: TemplateEntry[] = [];
  return {
    async getEnvironment() {
      const issues: Issue[] = [];
      const blocks: BlockDefinition[] = [];
      for (const [path, text] of Object.entries(blockFiles)) {
        const r = BlockDefinition.safeParse(parse(text));
        if (r.success) blocks.push(r.data);
        else issues.push({ severity: "error", where: path, message: r.error.message });
      }
      const configText = Object.values(configFiles)[0];
      const c = configText ? DefaultsFile.safeParse(parse(configText)) : undefined;
      return { appVersion: Object.values(pkgFiles)[0]?.appVersion ?? "00.00.00", blocks, config: c?.success ? c.data : undefined, issues };
    },
    async openProject() {
      const next = window.__atsNextOpen;
      window.__atsNextOpen = undefined;
      if (next) return next;
      const [path, text] = Object.entries(sampleFiles)[0] ?? [];
      return path && text ? { path, text } : undefined;
    },
    async saveProject(path, text, suggestedName) {
      const target = path ?? `browser/${suggestedName}.atsproj.yaml`;
      saved[target] = text;
      return target;
    },
    async listSamples() {
      return Object.entries(sampleFiles).map(([path, text]) => ({ path, text }));
    },
    async listTemplates() {
      return templates;
    },
    async saveTemplate(name, text) {
      const path = `browser/templates/${name}.atstemplate.yaml`;
      templates.push({ name, path, text });
      return path;
    },
    async saveReport(html, suggestedName) {
      saved[`browser/${suggestedName}.report.html`] = html;
      return `browser/${suggestedName}.report.html`;
    },
    onMenu() {},
    setDirty() {},
  };
}
