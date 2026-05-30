import { Router } from "express";
import type { Request, Response } from "express";
import { promises as fs } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OBJECTS_FILE = path.resolve(__dirname, "../../assets/objects.json");
const ASSETS_DIR = path.resolve(__dirname, "../../assets");

export const objectsRouter = Router();

/** GET /api/objects — return all model objects from objects.json */
objectsRouter.get("/", async (_req: Request, res: Response) => {
  try {
    const data = await fs.readFile(OBJECTS_FILE, "utf-8");
    res.json({ objects: JSON.parse(data) });
  } catch {
    res.json({ objects: [] });
  }
});

async function tryUnlink(filePath: string): Promise<void> {
  try { await fs.unlink(filePath); } catch { /* already gone */ }
}

/** DELETE /api/objects/:id — remove catalog entry and delete model files from disk */
objectsRouter.delete("/:id", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  try {
    const data = await fs.readFile(OBJECTS_FILE, "utf-8");
    const objects = JSON.parse(data) as { id: string; modelUrl?: string }[];
    const target = objects.find((o) => o.id === id);
    if (!target) { res.status(404).json({ error: "Object not found" }); return; }

    // Remove from catalog.
    const filtered = objects.filter((o) => o.id !== id);
    await fs.writeFile(OBJECTS_FILE, JSON.stringify(filtered, null, 2) + "\n");

    // Delete model files from disk if modelUrl is present.
    if (target.modelUrl) {
      // modelUrl is a web path like /models/Foo/Bar.gltf — map to assets/models/…
      const rel = target.modelUrl.replace(/^\/models\//, "models/");
      const gltfPath = path.resolve(ASSETS_DIR, rel);

      // Safety check: must stay inside assets/models/
      const modelsDir = path.resolve(ASSETS_DIR, "models");
      if (!gltfPath.startsWith(modelsDir + path.sep) && gltfPath !== modelsDir) {
        res.status(400).json({ error: "Unsafe model path" });
        return;
      }

      const base = gltfPath.replace(/\.gltf$/, "");
      await Promise.all([
        tryUnlink(gltfPath),
        tryUnlink(base + ".collision.json"),
        tryUnlink(base + "_preview.png"),
      ]);
    }

    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: "Could not delete object" });
  }
});
