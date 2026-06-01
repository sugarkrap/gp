// Standalone server for the packaged / prod Electron app.
//
// Serves the built Angular shell (dist/) but overlays the chosen `assets/`
// folder so the desktop app and the browser see identical data, and runs the
// API IN-PROCESS by requiring the bundled `build/api.cjs` — no child process,
// no tsx, and asar-friendly (CommonJS require resolves inside app.asar).

const express = require("express");
const path = require("node:path");

async function startStandaloneServer({ assetsDir, distDir, apiBundle }) {
  // The bundled API resolves its folder from GAME_ASSETS_DIR at load time and
  // skips dev-only codegen — set both before requiring it.
  process.env["GAME_ASSETS_DIR"] = assetsDir;
  process.env["GAME_DISABLE_CODEGEN"] = "1";

  const { createApiApp } = require(apiBundle);

  const app = express();

  // /api/* — handled in-process, against the same assets folder.
  app.use(createApiApp());

  // Live assets are mounted first so they win over the copy baked into dist/.
  app.use(express.static(assetsDir));

  // Built Angular shell.
  app.use(express.static(distDir));

  // SPA fallback — registered as a plain middleware to stay Express-5 safe.
  app.use((_req, res) => res.sendFile(path.join(distDir, "index.html")));

  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        stop: () => server.close(),
      });
    });
  });
}

module.exports = { startStandaloneServer };
