import { Router } from "express";
import express from "express";
import type { Request, Response } from "express";
import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { triggerRefresh } from "../dev-broadcast.js";
import { ASSETS_DIR } from "../assets-dir.js";

const PROP_ANIM_DIR = path.resolve(ASSETS_DIR, "prop-animations");

// Fire-and-forget so this module has no top-level await (keeps it bundleable
// into a CommonJS file for the packaged Electron app).
void fs.mkdir(PROP_ANIM_DIR, { recursive: true }).catch(() => {});

function isValidId(id: string): boolean {
  return /^[a-zA-Z0-9\-_]+$/.test(id);
}

export const propAnimationsRouter = Router();

// Sampled FBX-imported clips can be a few MB of keyframes — well over the
// 100 kb express.json default, which otherwise 413s the save.
propAnimationsRouter.use(express.json({ limit: "32mb" }));

/** GET /api/prop-animations?objectId=xxx */
propAnimationsRouter.get("/", async (req: Request, res: Response) => {
  const objectId = req.query["objectId"] as string | undefined;
  try {
    const files = await fs.readdir(PROP_ANIM_DIR).catch(() => [] as string[]);
    const anims: unknown[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const data = JSON.parse(await fs.readFile(path.join(PROP_ANIM_DIR, file), "utf-8")) as { objectId?: string };
        if (!objectId || data.objectId === objectId) anims.push(data);
      } catch {
        // skip malformed files
      }
    }
    res.json({ animations: anims });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

/** GET /api/prop-animations/:id */
propAnimationsRouter.get("/:id", async (req: Request, res: Response) => {
  const id = req.params["id"] ?? "";
  if (!isValidId(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const data = await fs.readFile(path.join(PROP_ANIM_DIR, `${id}.json`), "utf-8");
    res.json(JSON.parse(data));
  } catch {
    res.status(404).json({ error: "Not found" });
  }
});

/** POST /api/prop-animations — create or update */
propAnimationsRouter.post("/", async (req: Request, res: Response) => {
  const body = req.body as { id?: string; [k: string]: unknown };
  const id = body.id && isValidId(body.id) ? body.id : randomUUID();
  const anim = { ...body, id };
  try {
    await fs.writeFile(path.join(PROP_ANIM_DIR, `${id}.json`), JSON.stringify(anim, null, 2));
    triggerRefresh();
    res.json({ ok: true, id });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

/** DELETE /api/prop-animations/:id */
propAnimationsRouter.delete("/:id", async (req: Request, res: Response) => {
  const id = req.params["id"] ?? "";
  if (!isValidId(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    await fs.unlink(path.join(PROP_ANIM_DIR, `${id}.json`));
    triggerRefresh();
    res.json({ ok: true });
  } catch {
    res.status(404).json({ error: "Not found" });
  }
});
