// Preload bridge (stub).
//
// Kept intentionally tiny: it only lets the renderer detect that it is running
// inside Electron. Add IPC-backed APIs here as the game needs native features
// (file dialogs, window controls, etc.) — never enable nodeIntegration instead.

const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("electronGame", {
  isElectron: true,
});
