import { Router } from "express";
import type { Request, Response } from "express";
import { promises as fs } from "fs";
import path from "path";
import { ASSETS_DIR } from "../assets-dir.js";

const DECALS_DIR = path.resolve(ASSETS_DIR, "decals");

export const decalsRouter = Router();

/** GET /api/decals — scan assets/decals/ and return structured decal texture entries. */
decalsRouter.get("/", async (_req: Request, res: Response) => {
  try {
    await fs.mkdir(DECALS_DIR, { recursive: true });
    const subdirs = (await fs.readdir(DECALS_DIR, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);

    const entries: {
      id: string;
      name: string;
      color: string;
      url: string;
      normalUrl?: string;
      isDecal: true;
    }[] = [];

    for (const dir of subdirs) {
      const dirPath = path.join(DECALS_DIR, dir);
      const files = await fs.readdir(dirPath);

      // Find all color maps: files matching *_color_N.png/jpg
      const colorFiles = files.filter((f) => /_color_\d+\.(png|jpg|jpeg)$/i.test(f));

      for (const colorFile of colorFiles) {
        // Extract the variant number from the filename (e.g. blood_color_3.png → 3)
        const match = colorFile.match(/_color_(\d+)\.(png|jpg|jpeg)$/i);
        if (!match) continue;
        const n = match[1];
        const ext = match[2];

        // Look for matching normal map: same prefix + _normal_N
        const prefix = colorFile.replace(/_color_\d+\.(png|jpg|jpeg)$/i, "");
        const normalFile = files.find((f) =>
          new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_normal_${n}\\.(png|jpg|jpeg)$`, "i").test(f),
        );

        const dirSlug = dir.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const id = `decal-${dirSlug}-${n}`;
        const displayName =
          dir.replace(/[-_]+/g, " ").trim() + " " + n;

        entries.push({
          id,
          name: displayName,
          color: "#888888",
          url: `/decals/${dir}/${colorFile}`,
          ...(normalFile ? { normalUrl: `/decals/${dir}/${normalFile}` } : {}),
          isDecal: true,
        });
      }
    }

    // Sort by id for stable ordering
    entries.sort((a, b) => a.id.localeCompare(b.id));
    res.json({ decals: entries });
  } catch (err) {
    res.status(500).json({ error: "Could not scan decals directory" });
  }
});
