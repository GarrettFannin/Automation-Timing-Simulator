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

const blockFiles = import.meta.glob("../../blocks/**/*.block.yaml", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;
const configFiles = import.meta.glob("../../config/defaults.yaml", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;
const sampleFiles = import.meta.glob("../../samples/*.atsproj.yaml", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;
const manualFiles = import.meta.glob("../../samples/*.html", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const exampleIndex = import.meta.glob("../../samples/examples.json", { import: "default", eager: true }) as Record<
  string,
  { machines?: string[] }
>;
const pkgFiles = import.meta.glob("../../package.json", { import: "default", eager: true }) as Record<string, { appVersion: string }>;

declare global {
  interface Window {
    __atsSaved?: Record<string, string>;
    __atsNextOpen?: OpenedFile;
    /** browser test hook: the next Import from Excel opens this */
    __atsNextSheet?: { path: string; data: Uint8Array };
    __atsSavedSheets?: Record<string, Uint8Array>;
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
      const listed = Object.values(exampleIndex)[0]?.machines;
      const all = Object.entries(sampleFiles).map(([path, text]) => ({ path, text }));
      if (!listed) return all;
      return listed.flatMap((f) => all.filter((x) => x.path.endsWith(`/${f}`)));
    },
    async openManual() {
      const html = Object.values(manualFiles)[0];
      if (!html) return;
      window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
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
    async saveSpreadsheet(data, suggestedName) {
      const sheets = (window.__atsSavedSheets ??= {});
      const path = `browser/${suggestedName}.steps.xlsx`;
      sheets[path] = data;
      // in a plain browser: download it
      try {
        const url = URL.createObjectURL(
          new Blob([data as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
        );
        const a = Object.assign(document.createElement("a"), { href: url, download: `${suggestedName}.steps.xlsx` });
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch {
        /* tests: kept in __atsSavedSheets */
      }
      return path;
    },
    async openSpreadsheet() {
      const next = window.__atsNextSheet;
      window.__atsNextSheet = undefined;
      if (next) return next;
      return new Promise((resolve) => {
        const input = Object.assign(document.createElement("input"), { type: "file", accept: ".xlsx" });
        input.onchange = async () => {
          const f = input.files?.[0];
          resolve(f ? { path: f.name, data: new Uint8Array(await f.arrayBuffer()) } : undefined);
        };
        input.click();
      });
    },
    onMenu() {},
    setDirty() {},
  };
}
