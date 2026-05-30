import { Router } from "express";
import type { Request, Response } from "express";
import { promises as fs } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEXTURES_FILE = path.resolve(__dirname, "../../assets/textures.json");
const ASSETS_DIR = path.resolve(__dirname, "../../assets");

export const texturesRouter = Router();

/** GET /api/textures — return all texture entries from textures.json */
texturesRouter.get("/", async (_req: Request, res: Response) => {
  try {
    const data = await fs.readFile(TEXTURES_FILE, "utf-8");
    res.json({ textures: JSON.parse(data) });
  } catch {
    res.json({ textures: [] });
  }
});

/** DELETE /api/textures/:id — remove catalog entry and delete texture directory from disk */
texturesRouter.delete("/:id", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  try {
    const data = await fs.readFile(TEXTURES_FILE, "utf-8");
    const textures = JSON.parse(data) as { id: string; url?: string }[];
    const target = textures.find((t) => t.id === id);
    if (!target) { res.status(404).json({ error: "Texture not found" }); return; }

    // Remove from catalog.
    const filtered = textures.filter((t) => t.id !== id);
    await fs.writeFile(TEXTURES_FILE, JSON.stringify(filtered, null, 2) + "\n");

    // Delete the texture directory from disk if url is present.
    if (target.url) {
      // url is like /textures/DirName/file.jpg — extract the subdirectory
      const rel = target.url.replace(/^\/textures\//, "textures/");
      const dirPath = path.resolve(ASSETS_DIR, path.dirname(rel));

      // Safety: must stay inside assets/textures/
      const texturesDir = path.resolve(ASSETS_DIR, "textures");
      if (dirPath !== texturesDir && dirPath.startsWith(texturesDir + path.sep)) {
        await fs.rm(dirPath, { recursive: true, force: true });
      }
    }

    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: "Could not delete texture" });
  }
});
