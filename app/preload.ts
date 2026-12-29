/** The bridge between the app window and the desktop side. Only these functions are exposed. */
import { contextBridge, ipcRenderer } from "electron";
import type { AtsApi, MenuCommand } from "./shared/api.js";

const api: AtsApi = {
  getEnvironment: () => ipcRenderer.invoke("env"),
  openProject: () => ipcRenderer.invoke("openProject"),
  saveProject: (path, text, suggestedName) => ipcRenderer.invoke("saveProject", path, text, suggestedName),
  listSamples: () => ipcRenderer.invoke("listSamples"),
  openManual: (html) => ipcRenderer.invoke("openManual", html),
  listTemplates: () => ipcRenderer.invoke("listTemplates"),
  saveTemplate: (name, text) => ipcRenderer.invoke("saveTemplate", name, text),
  saveReport: (html, suggestedName) => ipcRenderer.invoke("saveReport", html, suggestedName),
  saveSpreadsheet: (data, suggestedName) => ipcRenderer.invoke("saveSpreadsheet", data, suggestedName),
  openSpreadsheet: () => ipcRenderer.invoke("openSpreadsheet"),
  onMenu: (handler) => {
    ipcRenderer.on("menu", (_e, command: MenuCommand) => handler(command));
  },
  setDirty: (dirty) => ipcRenderer.send("dirty", dirty),
};

contextBridge.exposeInMainWorld("ats", api);
