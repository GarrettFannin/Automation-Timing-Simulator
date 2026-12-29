/**
 * Electron main process: the desktop side of the app. It owns the window, the menu, file dialogs
 * and reading / writing files. All modelling, checking and simulating happens in the window itself.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadBlockLibrary, loadDefaults } from "../src/load.js";
import type { Environment, MenuCommand, OpenedFile, TemplateEntry } from "./shared/api.js";

/** Folder holding blocks/, config/, samples/ and templates/: next to the app when installed, the repo when developing. */
const resourceRoot = app.isPackaged ? process.resourcesPath : join(__dirname, "..");
const userTemplates = () => join(app.getPath("documents"), "Automation Timing Simulator", "templates");

let win: BrowserWindow | undefined;
let dirty = false;

function readEnvironment(): Environment {
  const library = loadBlockLibrary(join(resourceRoot, "blocks"));
  const defaults = loadDefaults(join(resourceRoot, "config", "defaults.yaml"));
  const pkg = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")) as { appVersion: string };
  return {
    appVersion: pkg.appVersion,
    blocks: [...library.blocks.values()],
    config: defaults.config,
    issues: [...library.issues, ...defaults.issues],
  };
}

const filters = [{ name: "Machine (*.atsproj.yaml)", extensions: ["yaml", "yml"] }];

function send(command: MenuCommand) {
  win?.webContents.send("menu", command);
}

function buildMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "File",
      submenu: [
        { label: "New", accelerator: "CmdOrCtrl+N", click: () => send("new") },
        { label: "Open…", accelerator: "CmdOrCtrl+O", click: () => send("open") },
        { label: "Save", accelerator: "CmdOrCtrl+S", click: () => send("save") },
        { label: "Save as…", accelerator: "CmdOrCtrl+Shift+S", click: () => send("saveAs") },
        { type: "separator" },
        { label: "Open templates folder", click: () => shell.openPath(userTemplates()) },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { label: "Undo", accelerator: "CmdOrCtrl+Z", click: () => send("undo") },
        { label: "Redo", accelerator: "CmdOrCtrl+Y", click: () => send("redo") },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
      ],
    },
    { label: "Simulate", submenu: [{ label: "Run", accelerator: "F5", click: () => send("run") }] },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
      ],
    },
    {
      label: "Help",
      submenu: [
        { label: "Manual: building machines", click: () => send("manual") },
        { type: "separator" },
        { label: "About", click: () => send("about") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    title: "Automation Timing Simulator",
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(join(__dirname, "renderer", "index.html"));
  // Start-up check used by the build: ATS_SELFTEST=<file.png> opens an example, takes a picture and quits.
  const selftest = process.env.ATS_SELFTEST;
  if (selftest) {
    win.webContents.once("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 1500));
      const result = await win!.webContents.executeJavaScript(
        `(async () => { const e = await window.ats.getEnvironment(); return { version: e.appVersion, blocks: e.blocks.length, issues: e.issues.length, title: document.title }; })()`,
      );
      // the manual: built into the window, written to the temp folder when asked for
      send("manual");
      await new Promise((r) => setTimeout(r, 1000));
      const manual = join(app.getPath("temp"), `Automation-Timing-Simulator-manual-${app.getVersion()}.html`);
      const manualBytes = existsSync(manual) ? readFileSync(manual, "utf8").length : 0;
      console.log("SELFTEST", JSON.stringify({ ...result, manualBytes }));
      writeFileSync(selftest, (await win!.webContents.capturePage()).toPNG());
      dirty = false;
      app.quit();
    });
  }
  win.on("close", (e) => {
    if (!dirty || !win) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: "question",
      buttons: ["Discard changes", "Cancel"],
      defaultId: 1,
      message: "The machine has unsaved changes. Close anyway?",
    });
    if (choice === 1) e.preventDefault();
  });
}

ipcMain.handle("env", () => readEnvironment());

ipcMain.handle("openProject", async (): Promise<OpenedFile | undefined> => {
  const r = await dialog.showOpenDialog(win!, { filters, properties: ["openFile"] });
  if (r.canceled || !r.filePaths[0]) return undefined;
  return { path: r.filePaths[0], text: readFileSync(r.filePaths[0], "utf8") };
});

ipcMain.handle("saveProject", async (_e, path: string | undefined, text: string, suggestedName: string) => {
  let target = path;
  if (!target) {
    const r = await dialog.showSaveDialog(win!, { filters, defaultPath: `${suggestedName}.atsproj.yaml` });
    if (r.canceled || !r.filePath) return undefined;
    target = r.filePath;
  }
  writeFileSync(target, text, "utf8");
  return target;
});

/**
 * The manual is built into the app (the renderer sends it), so it works whatever is or is not in the resources
 * folder: written to the temp folder and opened in the user's web browser.
 */
async function openManual(html: string) {
  const file = join(app.getPath("temp"), `Automation-Timing-Simulator-manual-${app.getVersion()}.html`);
  writeFileSync(file, html, "utf8");
  const err = await shell.openPath(file);
  if (err) void dialog.showMessageBox({ type: "warning", message: `Could not open the manual: ${err}`, detail: file });
}
ipcMain.handle("openManual", (_e, html: string) => openManual(html));

/** The examples to offer: those listed in samples/examples.json (others in the folder are ignored), else all. */
function exampleList(dir: string): string[] {
  try {
    const m = JSON.parse(readFileSync(join(dir, "examples.json"), "utf8")) as { machines?: string[] };
    if (Array.isArray(m.machines)) return m.machines.filter((f) => existsSync(join(dir, f)));
  } catch {
    /* no list: every machine in the folder */
  }
  return readdirSync(dir).filter((f) => f.endsWith(".atsproj.yaml"));
}
ipcMain.handle("listSamples", (): OpenedFile[] => {
  const dir = join(resourceRoot, "samples");
  if (!existsSync(dir)) return [];
  return exampleList(dir).map((f) => ({ path: join(dir, f), text: readFileSync(join(dir, f), "utf8") }));
});

ipcMain.handle("listTemplates", (): TemplateEntry[] => {
  const out: TemplateEntry[] = [];
  for (const dir of [join(resourceRoot, "templates"), userTemplates()]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".atstemplate.yaml"))) {
      out.push({ name: f.replace(/\.atstemplate\.yaml$/, ""), path: join(dir, f), text: readFileSync(join(dir, f), "utf8") });
    }
  }
  return out;
});

ipcMain.handle("saveTemplate", (_e, name: string, text: string) => {
  mkdirSync(userTemplates(), { recursive: true });
  const safe = name.replace(/[^A-Za-z0-9 _.-]/g, "").trim() || "template";
  const target = join(userTemplates(), `${safe}.atstemplate.yaml`);
  writeFileSync(target, text, "utf8");
  return target;
});

ipcMain.handle("saveReport", async (_e, html: string, suggestedName: string) => {
  const r = await dialog.showSaveDialog(win!, {
    filters: [{ name: "Web page", extensions: ["html"] }],
    defaultPath: `${suggestedName}.report.html`,
  });
  if (r.canceled || !r.filePath) return undefined;
  writeFileSync(r.filePath, html, "utf8");
  shell.openPath(r.filePath);
  return r.filePath;
});

const excel = [{ name: "Excel workbook", extensions: ["xlsx"] }];
ipcMain.handle("saveSpreadsheet", async (_e, data: Uint8Array, suggestedName: string) => {
  const r = await dialog.showSaveDialog(win!, { filters: excel, defaultPath: `${suggestedName}.steps.xlsx` });
  if (r.canceled || !r.filePath) return undefined;
  try {
    writeFileSync(r.filePath, Buffer.from(data));
  } catch (e) {
    // most often: the file is open in Excel
    throw new Error(`Could not save ${r.filePath}. If it is open in Excel, close it and try again. (${(e as Error).message})`);
  }
  return r.filePath;
});

ipcMain.handle("openSpreadsheet", async () => {
  const r = await dialog.showOpenDialog(win!, { filters: excel, properties: ["openFile"] });
  if (r.canceled || !r.filePaths[0]) return undefined;
  return { path: r.filePaths[0], data: new Uint8Array(readFileSync(r.filePaths[0])) };
});

ipcMain.on("dirty", (_e, value: boolean) => {
  dirty = value;
});

// Same id as the installer gives the Start menu and desktop shortcuts (package.json build.appId), so Windows
// treats the running window, the shortcuts and any pin as one app, and a pin keeps working after an update.
app.setAppUserModelId("com.company.automation-timing-simulator");

app.whenReady().then(() => {
  buildMenu();
  createWindow();
});
app.on("window-all-closed", () => app.quit());
