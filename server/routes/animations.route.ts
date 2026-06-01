import { Router } from "express";
import type { Request, Response } from "express";
import { promises as fs } from "fs";
import path from "path";
import { ASSETS_DIR } from "../assets-dir.js";

const ANIMATIONS_FILE = path.resolve(ASSETS_DIR, "animations.json");

export const animationsRouter = Router();

/** GET /api/animations — return all animation entries from animations.json */
animationsRouter.get("/", async (_req: Request, res: Response) => {
  try {
    const data = await fs.readFile(ANIMATIONS_FILE, "utf-8");
    res.json({ animations: JSON.parse(data) });
  } catch {
    res.json({ animations: [] });
  }
});
