import express from "express";
import cors from "cors";
import { mapsRouter } from "./routes/maps.route.js";
import { objectsRouter } from "./routes/objects.route.js";
import { texturesRouter } from "./routes/textures.route.js";
import { toolsRouter } from "./routes/tools.route.js";
import { animationsRouter } from "./routes/animations.route.js";
import { propAnimationsRouter } from "./routes/prop-animations.route.js";
import { thumbnailsRouter } from "./routes/thumbnails.route.js";
import { addDevClient } from "./dev-broadcast.js";

const app = express();
const PORT = Number(process.env["PORT"] ?? 3001);

// Allow the Vite dev server to call the API cross-origin during development.
app.use(
  cors({ origin: `http://localhost:${process.env["VITE_PORT"] ?? 4200}` }),
);

// JSON body parser for tool routes.
app.use("/api/tools", express.json());

// Raw binary body parser for zip uploads — must come before route handlers.
app.use("/api/maps", express.raw({ type: "application/zip", limit: "100mb" }));

// SSE endpoint — game tabs subscribe here to get reload signals from the editor.
app.get("/api/dev/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  addDevClient(res);
});

app.use("/api/maps", mapsRouter);
app.use("/api/objects", objectsRouter);
app.use("/api/textures", texturesRouter);
app.use("/api/tools", toolsRouter);
app.use("/api/animations", animationsRouter);
app.use("/api/prop-animations", propAnimationsRouter);
app.use("/api/thumbnails", thumbnailsRouter);

app.listen(PORT, () => {
  console.log(`[map-server] http://localhost:${PORT}`);
  console.log(`[map-server] API: /api/maps  (list · get · save)`);
  console.log(`[map-server] API: /api/objects  (list · get · save)`);
  console.log(`[map-server] API: /api/textures  (list · get · save)`);
  console.log(
    `[map-server] API: /api/tools  (generate-collision · import-model · sync-textures)`,
  );
  console.log(`[map-server] API: /api/animations  (list)`);
});
