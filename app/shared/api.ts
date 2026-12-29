import type { BlockDefinition } from "../../src/schema/block.js";
import type { DefaultsFile } from "../../src/schema/config.js";
import type { Issue } from "../../src/issues.js";

/** What the app window gets from the desktop side (Electron main process) through the preload bridge. */

export interface Environment {
  appVersion: string;
  blocks: BlockDefinition[];
  config?: DefaultsFile;
  /** Problems found loading the block library or company defaults. */
  issues: Issue[];
}

export interface OpenedFile {
  path: string;
  text: string;
}

export interface TemplateEntry {
  name: string;
  path: string;
  text: string;
}

export type MenuCommand = "new" | "open" | "save" | "saveAs" | "undo" | "redo" | "run" | "about";

export interface AtsApi {
  getEnvironment(): Promise<Environment>;
  /** Shows an open dialog. undefined if cancelled. */
  openProject(): Promise<OpenedFile | undefined>;
  /** Saves to path, or shows a save dialog when path is undefined. Returns the saved path, or undefined if cancelled. */
  saveProject(path: string | undefined, text: string, suggestedName: string): Promise<string | undefined>;
  listSamples(): Promise<OpenedFile[]>;
  /** Opens the manual (samples/building-machines-manual.html) in the user's web browser. */
  openManual(): Promise<void>;
  listTemplates(): Promise<TemplateEntry[]>;
  saveTemplate(name: string, text: string): Promise<string>;
  saveReport(html: string, suggestedName: string): Promise<string | undefined>;
  /** Save dialog for an Excel workbook (.xlsx). Returns the saved path, or undefined if cancelled. */
  saveSpreadsheet(data: Uint8Array, suggestedName: string): Promise<string | undefined>;
  /** Open dialog for an Excel workbook (.xlsx). undefined if cancelled. */
  openSpreadsheet(): Promise<{ path: string; data: Uint8Array } | undefined>;
  onMenu(handler: (command: MenuCommand) => void): void;
  setDirty(dirty: boolean): void;
}

declare global {
  interface Window {
    ats?: AtsApi;
  }
}
