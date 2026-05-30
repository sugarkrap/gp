import { Router } from "express";
import type { Request, Response } from "express";
import multer from "multer";
import { spawn, spawnSync } from "child_process";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { analyzeCollisionBounds, saveCollisionMetadata } from "../../tools/collision-bounds.js";
import { NodeIO } from "@gltf-transform/core";
import { KHRDracoMeshCompression } from "@gltf-transform/extensions";
import { weld, dedup, quantize } from "@gltf-transform/functions";
import draco3d from "draco3dgltf";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const MODELS_DIR = path.resolve(ROOT, "assets/models");
const OBJECTS_FILE = path.resolve(ROOT, "assets/objects.json");
const TOOLS_DIR = path.resolve(ROOT, "tools");
const BLENDER_EXPORT_SCRIPT = path.join(TOOLS_DIR, "export_blend_to_gltf.py");
const BLENDER_IMPORT_EXPORT_SCRIPT = path.join(TOOLS_DIR, "import_and_export_gltf.py");
const BLENDER_PREVIEW_SCRIPT = path.join(TOOLS_DIR, "render_preview.py");
const FBX2GLTF_BIN = path.join(TOOLS_DIR, "bin", process.platform === "win32" ? "FBX2glTF.exe" : "FBX2glTF");

export const toolsRouter = Router();

const upload = multer({ dest: path.resolve(ROOT, "uploads/temp") });

function runScript(script: string, args: string[], cwd: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("node", [script, ...args], { cwd });
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("close", (code) => resolve({ ok: code === 0, out: out.trim() }));
    child.on("error", (err) => resolve({ ok: false, out: err.message }));
  });
}

function isBlenderAvailable(): boolean {
  try {
    const result = spawnSync("blender", ["--version"], { stdio: "pipe" });
    return result.status === 0;
  } catch {
    return false;
  }
}

function isFBX2gltfAvailable(): boolean {
  return fs.existsSync(FBX2GLTF_BIN);
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function toId(slug: string): string {
  return "obj-model-" + slug;
}

async function convertSourceToGltf(sourcePath: string, outputPath: string, ext: string): Promise<boolean> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  if (ext === ".blend") {
    const result = spawnSync("blender", [
      "--background", sourcePath,
      "--python", BLENDER_EXPORT_SCRIPT,
      "--", outputPath,
    ]);
    return result.status === 0;
  }

  if (ext === ".fbx") {
    if (isFBX2gltfAvailable()) {
      const result = spawnSync(FBX2GLTF_BIN, ["-i", sourcePath, "-o", outputPath]);
      if (result.status === 0) return true;
    }
    if (isBlenderAvailable()) {
      const result = spawnSync("blender", [
        "--background",
        "--python", BLENDER_IMPORT_EXPORT_SCRIPT,
        "--", sourcePath, outputPath,
      ]);
      return result.status === 0;
    }
    return false;
  }

  if (ext === ".obj") {
    const result = spawnSync("blender", [
      "--background",
      "--python", BLENDER_IMPORT_EXPORT_SCRIPT,
      "--", sourcePath, outputPath,
    ]);
    return result.status === 0;
  }

  if (ext === ".glb" || ext === ".gltf") {
    // Use gltf-transform to read (glb or gltf) and always write as .gltf
    try {
      const io = new NodeIO();
      const doc = await io.read(sourcePath);
      await io.write(outputPath, doc);
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

async function simplifyGltf(gltfPath: string): Promise<boolean> {
  try {
    const encoder = await draco3d.createEncoderModule();
    const decoder = await draco3d.createDecoderModule();

    const io = new NodeIO()
      .registerExtensions([KHRDracoMeshCompression])
      .registerDependencies({
        "draco3d.encoder": encoder,
        "draco3d.decoder": decoder,
      });

    const doc = await io.read(gltfPath);

    await doc.transform(
      weld({ tolerance: 0.0001 }),
      dedup(),
      quantize(),
    );

    // Apply Draco compression to all mesh primitives
    doc.createExtension(KHRDracoMeshCompression)
      .setRequired(true)
      .setEncoderOptions({
        method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER,
        quantizationBits: {
          POSITION: 14,
          NORMAL: 10,
          TEX_COORD: 10,
          COLOR: 8,
          GENERIC: 8,
        },
      });

    await io.write(gltfPath, doc);
    return true;
  } catch (err) {
    console.warn("[import-model] Simplification failed:", (err as Error).message);
    return false;
  }
}

async function generatePreview(modelPath: string): Promise<string | null> {
  if (!isBlenderAvailable()) return null;
  const outputPng = modelPath.replace(/\.[^.]+$/, "_preview.png");
  const result = spawnSync("blender", [
    "--background", modelPath,
    "--python", BLENDER_PREVIEW_SCRIPT,
    "--", outputPng,
  ]);
  return result.status === 0 ? outputPng : null;
}

/** POST /api/tools/sync-textures — scan assets/textures/ and update textures.json */
toolsRouter.post("/sync-textures", async (_req: Request, res: Response) => {
  const result = await runScript("tools/sync-textures.js", [], ROOT);
  res.json({ ok: result.ok, stdout: result.out, stderr: "" });
});

toolsRouter.post("/generate-collision", async (req: Request, res: Response) => {
  const all = (req.body as { all?: boolean })?.all ?? false;

  const collision = await runScript("tools/generate-collision.js", all ? ["--all"] : [], ROOT);
  const catalog   = await runScript("tools/sync-catalog.js",   [], ROOT);
  const textures  = await runScript("tools/sync-textures.js",  [], ROOT);

  const stdout = [collision.out, catalog.out, textures.out].filter(Boolean).join("\n\n");
  res.json({ ok: collision.ok && catalog.ok && textures.ok, stdout, stderr: "" });
});

/**
 * POST /api/tools/import-model
 * Upload a model file, convert to glTF, optionally simplify, generate preview & collision,
 * and register it in assets/objects.json.
 */
toolsRouter.post("/import-model", upload.single("file"), async (req: Request, res: Response) => {
  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) {
    res.status(400).json({ error: "No file uploaded" });
    return;
  }

  const name = (req.body.name as string)?.trim() || path.basename(file.originalname, path.extname(file.originalname));
  const simplify = (req.body.simplify as string) === "true";
  const slug = slugify(name);
  const id = toId(slug);

  const tempPath = file.path;
  const originalExt = path.extname(file.originalname).toLowerCase();
  const outDir = path.join(MODELS_DIR, slug);
  const gltfPath = path.join(outDir, `${slug}.gltf`);

  try {
    // 1. Ensure output directory exists
    fs.mkdirSync(outDir, { recursive: true });

    // 2. Convert (or copy) to glTF
    const converted = await convertSourceToGltf(tempPath, gltfPath, originalExt);
    if (!converted) {
      res.status(500).json({ error: "Model conversion failed" });
      return;
    }

    // 3. Simplify if requested and format supports it
    if (simplify && (originalExt === ".gltf" || originalExt === ".glb")) {
      if (fs.existsSync(gltfPath)) {
        await simplifyGltf(gltfPath);
      }
    }

    // 4. Generate collision bounds
    if (fs.existsSync(gltfPath)) {
      const bounds = await analyzeCollisionBounds(gltfPath);
      if (bounds) saveCollisionMetadata(gltfPath, bounds);
    }

    // 5. Generate preview
    const previewPath = await generatePreview(gltfPath);

    // 6. Update objects.json
    let objects: any[] = [];
    try {
      const data = await fs.promises.readFile(OBJECTS_FILE, "utf8");
      objects = JSON.parse(data);
    } catch {
      // File may not exist yet
    }

    // Remove existing entry with same ID if present
    objects = objects.filter((o) => o.id !== id);

    const relModelPath = "/models/" + path.relative(MODELS_DIR, gltfPath).split(path.sep).join("/");
    const relPreviewPath = previewPath
      ? "/models/" + path.relative(MODELS_DIR, previewPath).split(path.sep).join("/")
      : relModelPath.replace(/\.[^.]+$/, "_preview.png");

    const newEntry = {
      id,
      name,
      type: "model",
      kind: "mesh",
      category: "static",
      subcategory: "props",
      defaultColor: "#ffffff",
      modelUrl: relModelPath,
      previewUrl: relPreviewPath,
    };

    objects.push(newEntry);
    await fs.promises.writeFile(OBJECTS_FILE, JSON.stringify(objects, null, 2) + "\n");

    // 7. Clean up temp file
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }

    res.json({ ok: true, object: newEntry });
  } catch (err) {
    // Clean up on error
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    res.status(500).json({ error: (err as Error).message });
  }
});
