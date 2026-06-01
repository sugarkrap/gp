// Electron entry point.
//
// Goal: while building the real game we want to freely switch between
//   1. the browser   → `pnpm dev`  (Vite dev server + Express API)
//   2. the desktop app → `pnpm electron`
// …and have BOTH read game data from the SAME `assets/` folder, so there is
// never a stale, bundled copy to keep in sync.
//
// Modes:
//   • dev (default)   → attach to the running Vite dev server (HMR + /api proxy).
//   • prod/standalone → serve the built dist/ + live assets and run the bundled
//                       API in-process. Forced with ELECTRON_PROD=1 (unpackaged)
//                       and always used when packaged.

const { app, BrowserWindow } = require("electron");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");

// In dev we attach to the Vite dev server; in prod we serve the built UI.
// ELECTRON_PROD=1 forces the prod path while unpackaged so it can be tested
// without producing a real build.
const isProd = app.isPackaged || process.env["ELECTRON_PROD"] === "1";

// ── Shared asset root ───────────────────────────────────────────────────────
// Dev: the project's `assets/` folder — the same one Vite + Express use.
// Packaged: the writable copy shipped under resources/ (extraResources).
// Override either with GAME_ASSETS_DIR.
const ASSETS_DIR = process.env["GAME_ASSETS_DIR"]
  ? path.resolve(process.env["GAME_ASSETS_DIR"])
  : app.isPackaged
    ? path.join(process.resourcesPath, "assets")
    : path.join(PROJECT_ROOT, "assets");

// Built UI + bundled API live inside app.asar when packaged, under the project
// root otherwise.
const APP_ROOT = app.isPackaged ? app.getAppPath() : PROJECT_ROOT;
const DIST_DIR = path.join(APP_ROOT, "dist");
const API_BUNDLE = path.join(APP_ROOT, "build", "api.cjs");

const DEV_URL = process.env["ELECTRON_RENDERER_URL"] || "http://localhost:4200";

let mainWindow = null;
let stopServer = null;

async function resolveStartUrl() {
  if (!isProd) return DEV_URL;

  const { startStandaloneServer } = require("./server.cjs");
  const { url, stop } = await startStandaloneServer({
    assetsDir: ASSETS_DIR,
    distDir: DIST_DIR,
    apiBundle: API_BUNDLE,
  });
  stopServer = stop;
  return url;
}

function createWindow(startUrl) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(startUrl);
  if (!isProd) mainWindow.webContents.openDevTools({ mode: "detach" });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  console.log(`[electron] mode: ${isProd ? "standalone" : "dev"}`);
  console.log(`[electron] shared assets folder: ${ASSETS_DIR}`);

  const startUrl = await resolveStartUrl();
  console.log(`[electron] loading: ${startUrl}`);
  createWindow(startUrl);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(startUrl);
  });
});

app.on("window-all-closed", () => {
  if (stopServer) stopServer();
  if (process.platform !== "darwin") app.quit();
});
