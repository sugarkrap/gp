import express from "express";
import cors from "cors";
import { mapsRouter } from "./routes/maps.route.js";

const app = express();
const PORT = Number(process.env["PORT"] ?? 3001);

// Allow the Vite dev server to call the API cross-origin during development.
app.use(cors({ origin: `http://localhost:${process.env["VITE_PORT"] ?? 4200}` }));

// Raw binary body parser for zip uploads — must come before route handlers.
app.use(
  "/api/maps",
  express.raw({ type: "application/zip", limit: "100mb" }),
);

app.use("/api/maps", mapsRouter);

app.listen(PORT, () => {
  console.log(`[map-server] http://localhost:${PORT}`);
  console.log(`[map-server] API: /api/maps  (list · get · save)`);
});
