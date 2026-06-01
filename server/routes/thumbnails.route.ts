import { Router } from "express";
import type { Request, Response } from "express";
import express from "express";
import { promises as fs } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const THUMBNAILS_FILE = path.resolve(__dirname, "../../assets/thumbnails.json");

export const thumbnailsRouter = Router();

thumbnailsRouter.use(express.json({ limit: "50mb" }));

async function readDb(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await fs.readFile(THUMBNAILS_FILE, "utf-8"));
  } catch {
    return {};
  }
}

async function writeDb(db: Record<string, string>): Promise<void> {
  await fs.writeFile(THUMBNAILS_FILE, JSON.stringify(db) + "\n");
}

/** GET /api/thumbnails — return all stored thumbnail data URLs. */
thumbnailsRouter.get("/", async (_req: Request, res: Response) => {
  res.json(await readDb());
});

/**
 * POST /api/thumbnails — upsert one or more thumbnails.
 * Body: { [key: string]: string }  (key → base64 data URL)
 */
thumbnailsRouter.post("/", async (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown>;
  if (typeof body !== "object" || body === null) {
    res.status(400).json({ error: "Expected a JSON object" });
    return;
  }
  // Validate every value is a data URL string to avoid storing arbitrary data.
  const entries: Record<string, string> = {};
  for (const [k, v] of Object.entries(body)) {
    if (typeof v === "string" && v.startsWith("data:image/")) {
      entries[k] = v;
    }
  }
  if (Object.keys(entries).length === 0) {
    res.status(400).json({ error: "No valid entries" });
    return;
  }
  try {
    const db = await readDb();
    Object.assign(db, entries);
    await writeDb(db);
    res.json({ ok: true, saved: Object.keys(entries).length });
  } catch {
    res.status(500).json({ error: "Could not write thumbnails" });
  }
});
