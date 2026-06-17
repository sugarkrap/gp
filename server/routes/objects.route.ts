import { Router } from "express";
import type { Request, Response } from "express";
import express from "express";
import { promises as fs } from "fs";
import path from "path";
import { triggerRefresh } from "../dev-broadcast.js";
import { ASSETS_DIR } from "../assets-dir.js";
import { analyzeCollisionBounds, saveCollisionMetadata } from "../../tools/collision-bounds.js";

const OBJECTS_FILE = path.resolve(ASSETS_DIR, "objects.json");
const MODELS_DIR = path.resolve(ASSETS_DIR, "models");

export const objectsRouter = Router();

// JSON body parser scoped to this router (the global parser only covers tools).
objectsRouter.use(express.json({ limit: "1mb" }));

/**
 * Resolve a catalog object's id → absolute on-disk path to its `.gltf`,
 * with a safety check that the path stays inside `assets/models/`.
 * Returns null if the id is unknown, missing modelUrl, or escapes the dir.
 */
async function resolveModelGltfPath(id: string): Promise<string | null> {
  let objects: { id: string; modelUrl?: string }[];
  try {
    objects = JSON.parse(await fs.readFile(OBJECTS_FILE, "utf-8"));
  } catch {
    return null;
  }
  const target = objects.find((o) => o.id === id);
  if (!target?.modelUrl) return null;

  const rel = target.modelUrl.replace(/^\/models\//, "models/");
  const abs = path.resolve(ASSETS_DIR, rel);
  if (!abs.startsWith(MODELS_DIR + path.sep)) return null;
  return abs;
}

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

/** DELETE /api/objects/bulk — remove multiple catalog entries atomically. */
objectsRouter.delete("/bulk", async (req: Request, res: Response) => {
  const ids: unknown = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    res.status(400).json({ error: "ids must be a non-empty array" });
    return;
  }
  const idSet = new Set(ids as string[]);
  try {
    const data = await fs.readFile(OBJECTS_FILE, "utf-8");
    const objects = JSON.parse(data) as { id: string; modelUrl?: string }[];
    const targets = objects.filter((o) => idSet.has(o.id));
    if (!targets.length) { res.status(404).json({ error: "None found" }); return; }

    // Single atomic write — no concurrent-write corruption.
    const filtered = objects.filter((o) => !idSet.has(o.id));
    await fs.writeFile(OBJECTS_FILE, JSON.stringify(filtered, null, 2) + "\n");

    // Delete model files for each removed entry.
    await Promise.all(
      targets.flatMap((target) => {
        if (!target.modelUrl) return [];
        const rel = target.modelUrl.replace(/^\/models\//, "models/");
        const gltfPath = path.resolve(ASSETS_DIR, rel);
        if (!gltfPath.startsWith(MODELS_DIR + path.sep)) return [];
        const base = gltfPath.replace(/\.gltf$/, "");
        return [
          tryUnlink(gltfPath),
          tryUnlink(base + ".collision.json"),
          tryUnlink(base + "_preview.png"),
        ];
      }),
    );

    await triggerRefresh?.();
    res.json({ ok: true, deleted: targets.length });
  } catch {
    res.status(500).json({ error: "Could not delete objects" });
  }
});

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

/**
 * GET /api/objects/:id/bounds — return the full `.collision.json` for a model,
 * or an empty object `{}` when no file exists yet (lets clients show "no
 * collision data" instead of treating a 404 as an error).
 */
objectsRouter.get("/:id/bounds", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  const gltfPath = await resolveModelGltfPath(id);
  if (!gltfPath) { res.status(404).json({ error: "Object or model not found" }); return; }
  const collisionPath = gltfPath.replace(/\.gltf$/, ".collision.json");
  try {
    const raw = await fs.readFile(collisionPath, "utf-8");
    res.json(JSON.parse(raw));
  } catch {
    res.json({}); // no file yet — fine
  }
});

/**
 * POST /api/objects/:id/bounds — write the user-edited `boxes` array into
 * the model's `.collision.json`, leaving the auto-generated AABB/sphere/etc.
 * fields intact so legacy consumers still work.
 */
objectsRouter.post("/:id/bounds", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  const body = req.body as { boxes?: unknown };
  if (!Array.isArray(body.boxes)) {
    res.status(400).json({ error: "Body must be { boxes: [...] }" });
    return;
  }
  const gltfPath = await resolveModelGltfPath(id);
  if (!gltfPath) { res.status(404).json({ error: "Object or model not found" }); return; }

  const collisionPath = gltfPath.replace(/\.gltf$/, ".collision.json");
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(await fs.readFile(collisionPath, "utf-8"));
  } catch {
    // First write for this model — start from an empty doc.
  }
  const next = { ...existing, boxes: body.boxes };
  try {
    await fs.writeFile(collisionPath, JSON.stringify(next, null, 2) + "\n");
    triggerRefresh();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * POST /api/objects/:id/cameras — write the user-edited `cameras` array into
 * the model's `.collision.json`, leaving all other fields intact.
 */
objectsRouter.post("/:id/cameras", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  const body = req.body as { cameras?: unknown };
  if (!Array.isArray(body.cameras)) {
    res.status(400).json({ error: "Body must be { cameras: [...] }" });
    return;
  }
  const gltfPath = await resolveModelGltfPath(id);
  if (!gltfPath) { res.status(404).json({ error: "Object or model not found" }); return; }

  const collisionPath = gltfPath.replace(/\.gltf$/, ".collision.json");
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(await fs.readFile(collisionPath, "utf-8"));
  } catch { /* first write */ }
  const next = { ...existing, cameras: body.cameras };
  try {
    await fs.writeFile(collisionPath, JSON.stringify(next, null, 2) + "\n");
    triggerRefresh();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * POST /api/objects/:id/lights — write the user-edited `lights` array into
 * the model's `.collision.json`, leaving all other fields intact.
 */
objectsRouter.post("/:id/lights", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  const body = req.body as { lights?: unknown };
  if (!Array.isArray(body.lights)) {
    res.status(400).json({ error: "Body must be { lights: [...] }" });
    return;
  }
  const gltfPath = await resolveModelGltfPath(id);
  if (!gltfPath) { res.status(404).json({ error: "Object or model not found" }); return; }

  const collisionPath = gltfPath.replace(/\.gltf$/, ".collision.json");
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(await fs.readFile(collisionPath, "utf-8"));
  } catch { /* first write */ }
  const next = { ...existing, lights: body.lights };
  try {
    await fs.writeFile(collisionPath, JSON.stringify(next, null, 2) + "\n");
    triggerRefresh();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * POST /api/objects/:id/water-zones — write the user-edited `waterZones`
 * array into the model's `.collision.json`, leaving all other fields intact.
 */
objectsRouter.post("/:id/water-zones", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  const body = req.body as { waterZones?: unknown };
  if (!Array.isArray(body.waterZones)) {
    res.status(400).json({ error: "Body must be { waterZones: [...] }" });
    return;
  }
  const gltfPath = await resolveModelGltfPath(id);
  if (!gltfPath) { res.status(404).json({ error: "Object or model not found" }); return; }

  const collisionPath = gltfPath.replace(/\.gltf$/, ".collision.json");
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(await fs.readFile(collisionPath, "utf-8"));
  } catch { /* first write */ }
  const next = { ...existing, waterZones: body.waterZones };
  try {
    await fs.writeFile(collisionPath, JSON.stringify(next, null, 2) + "\n");
    triggerRefresh();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * POST /api/objects/:id/mounts — write the user-edited `mounts` array into
 * the model's `.collision.json`, leaving all other fields intact.
 */
objectsRouter.post("/:id/mounts", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  const body = req.body as { mounts?: unknown };
  if (!Array.isArray(body.mounts)) {
    res.status(400).json({ error: "Body must be { mounts: [...] }" });
    return;
  }
  const gltfPath = await resolveModelGltfPath(id);
  if (!gltfPath) { res.status(404).json({ error: "Object or model not found" }); return; }

  const collisionPath = gltfPath.replace(/\.gltf$/, ".collision.json");
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(await fs.readFile(collisionPath, "utf-8"));
  } catch { /* first write */ }
  const next = { ...existing, mounts: body.mounts };
  try {
    await fs.writeFile(collisionPath, JSON.stringify(next, null, 2) + "\n");
    triggerRefresh();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * POST /api/objects/:id/bounds/reprocess — re-run analyzeCollisionBounds on
 * the model file, merge the fresh geometry fields into the collision file
 * (preserving hand-authored shapes/mounts/cameras/etc.), and return the new
 * bounds so the client can update its autoAabb seed immediately.
 */
objectsRouter.post("/:id/bounds/reprocess", async (req: Request, res: Response) => {
  const id = req.params["id"];
  if (!id) { res.status(400).json({ error: "Missing id" }); return; }
  const gltfPath = await resolveModelGltfPath(id);
  if (!gltfPath) { res.status(404).json({ error: "Object or model not found" }); return; }

  const bounds = await analyzeCollisionBounds(gltfPath);
  if (!bounds) { res.status(422).json({ error: "Could not compute bounds (no mesh data?)" }); return; }

  saveCollisionMetadata(gltfPath, bounds);
  triggerRefresh();
  res.json(bounds);
});
