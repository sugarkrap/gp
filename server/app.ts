import express from "express";
import cors from "cors";
import { mapsRouter } from "./routes/maps.route.js";
import { objectsRouter } from "./routes/objects.route.js";
import { texturesRouter } from "./routes/textures.route.js";
import { decalsRouter } from "./routes/decals.route.js";
import { toolsRouter } from "./routes/tools.route.js";
import { animationsRouter } from "./routes/animations.route.js";
import { propAnimationsRouter } from "./routes/prop-animations.route.js";
import { thumbnailsRouter } from "./routes/thumbnails.route.js";
import { prefabsRouter } from "./routes/prefabs.route.js";
import { addDevClient } from "./dev-broadcast.js";

/**
 * Builds the API app (routes + body parsers + dev SSE) without binding a port.
 *
 * Used by two callers, both reading the SAME `assets/` folder (see
 * [assets-dir.ts]):
 *   - server/index.ts → `pnpm dev` / `pnpm server`, listens on its own port.
 *   - electron/server.cjs → mounted in-process inside the packaged desktop app.
 */
export function createApiApp(): express.Express {
  const app = express();

  // Allow the Vite dev server to call the API cross-origin during development.
  // (No-op for the same-origin requests the Electron app makes.)
  app.use(
    cors({ origin: `http://localhost:${process.env["VITE_PORT"] ?? 4200}` }),
  );

  // JSON body parser for tool routes.
  app.use("/api/tools", express.json());

  // Raw binary body parser for zip uploads — must come before route handlers.
  app.use("/api/maps", express.raw({ type: "application/zip", limit: "100mb" }));

  // SSE endpoint — game tabs subscribe here to get reload signals from the editor.
  app.get("/api/dev/events", (_req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    addDevClient(res);
  });

  app.use("/api/maps", mapsRouter);
  app.use("/api/objects", objectsRouter);
  app.use("/api/textures", texturesRouter);
  app.use("/api/decals", decalsRouter);
  app.use("/api/tools", toolsRouter);
  app.use("/api/animations", animationsRouter);
  app.use("/api/prop-animations", propAnimationsRouter);
  app.use("/api/thumbnails", thumbnailsRouter);
  app.use("/api/prefabs", prefabsRouter);

  return app;
}
