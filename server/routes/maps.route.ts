import { Router } from "express";
import type { Request, Response } from "express";
import { promises as fs } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAPS_DIR = path.resolve(__dirname, "../../assets/maps");

export const mapsRouter = Router();

/** Strips anything that isn't alphanumeric, dash, or underscore. */
function sanitizeName(raw: string): string | null {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "");
  return clean.length > 0 && clean.length <= 64 ? clean : null;
}

/** GET /api/maps — list all saved maps (names without .zip). */
mapsRouter.get("/", async (_req: Request, res: Response) => {
  try {
    await fs.mkdir(MAPS_DIR, { recursive: true });
    const files = await fs.readdir(MAPS_DIR);
    const maps = files
      .filter((f) => f.endsWith(".zip"))
      .map((f) => ({ name: f.slice(0, -4) }));
    res.json({ maps });
  } catch {
    res.status(500).json({ error: "Could not read maps directory" });
  }
});

/** GET /api/maps/:name — download a map zip as binary. */
mapsRouter.get("/:name", async (req: Request, res: Response) => {
  const name = sanitizeName(req.params["name"] ?? "");
  if (!name) { res.status(400).json({ error: "Invalid map name" }); return; }

  const filePath = path.join(MAPS_DIR, `${name}.zip`);
  try {
    const data = await fs.readFile(filePath);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${name}.zip"`);
    res.send(data);
  } catch {
    res.status(404).json({ error: "Map not found" });
  }
});

/** POST /api/maps/:name — save or overwrite a map zip (raw binary body). */
mapsRouter.post(
  "/:name",
  async (req: Request, res: Response) => {
    const name = sanitizeName(req.params["name"] ?? "");
    if (!name) { res.status(400).json({ error: "Invalid map name" }); return; }
    if (!Buffer.isBuffer(req.body)) {
      res.status(400).json({ error: "Expected raw zip body (application/zip)" });
      return;
    }

    const filePath = path.join(MAPS_DIR, `${name}.zip`);
    try {
      await fs.mkdir(MAPS_DIR, { recursive: true });
      await fs.writeFile(filePath, req.body);
      res.json({ ok: true, name });
    } catch {
      res.status(500).json({ error: "Could not write map file" });
    }
  },
);
