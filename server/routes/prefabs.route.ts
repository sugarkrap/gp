import { Router } from "express";
import type { Request, Response } from "express";
import express from "express";
import { promises as fs } from "fs";
import path from "path";
import { ASSETS_DIR } from "../assets-dir.js";

const PREFABS_DIR = path.resolve(ASSETS_DIR, "prefabs");

export const prefabsRouter = Router();
prefabsRouter.use(express.json({ limit: "1mb" }));

function safePrefabPath(id: string): string | null {
  const resolved = path.resolve(PREFABS_DIR, `${id}.json`);
  if (!resolved.startsWith(PREFABS_DIR + path.sep)) return null;
  return resolved;
}

/** GET /api/prefabs — list all prefabs */
prefabsRouter.get("/", async (_req: Request, res: Response) => {
  try {
    await fs.mkdir(PREFABS_DIR, { recursive: true });
    const files = await fs.readdir(PREFABS_DIR);
    const prefabs = await Promise.all(
      files
        .filter((f) => f.endsWith(".json"))
        .map(async (f) => {
          const raw = await fs.readFile(path.join(PREFABS_DIR, f), "utf-8");
          return JSON.parse(raw);
        }),
    );
    res.json({ prefabs });
  } catch {
    res.json({ prefabs: [] });
  }
});

/** GET /api/prefabs/:id */
prefabsRouter.get("/:id", async (req: Request, res: Response) => {
  const filePath = safePrefabPath(req.params["id"] ?? "");
  if (!filePath) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    res.json(JSON.parse(raw));
  } catch {
    res.status(404).json({ error: "Not found" });
  }
});

/** POST /api/prefabs — create new prefab */
prefabsRouter.post("/", async (req: Request, res: Response) => {
  const prefab = req.body as { id?: string };
  if (!prefab?.id) { res.status(400).json({ error: "Missing id" }); return; }
  const filePath = safePrefabPath(prefab.id);
  if (!filePath) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    await fs.mkdir(PREFABS_DIR, { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(prefab, null, 2) + "\n");
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** PUT /api/prefabs/:id — update existing prefab */
prefabsRouter.put("/:id", async (req: Request, res: Response) => {
  const id = req.params["id"] ?? "";
  const filePath = safePrefabPath(id);
  if (!filePath) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    await fs.writeFile(filePath, JSON.stringify(req.body, null, 2) + "\n");
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** DELETE /api/prefabs/:id */
prefabsRouter.delete("/:id", async (req: Request, res: Response) => {
  const filePath = safePrefabPath(req.params["id"] ?? "");
  if (!filePath) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    await fs.unlink(filePath);
    res.json({ ok: true });
  } catch {
    res.status(404).json({ error: "Not found" });
  }
});
