import { Router } from "express";
import type { Request, Response } from "express";
import multer from "multer";
import { spawn, spawnSync } from "child_process";
import path from "path";
import fs from "fs";
import { analyzeCollisionBounds, saveCollisionMetadata } from "../../tools/collision-bounds.js";
import { NodeIO } from "@gltf-transform/core";
import { KHRDracoMeshCompression } from "@gltf-transform/extensions";
import { weld, dedup, quantize } from "@gltf-transform/functions";
import draco3d from "draco3dgltf";
import { ASSETS_DIR } from "../assets-dir.js";
import { moduleDir } from "../module-dir.js";

const __dirname = moduleDir(import.meta.url);
// ROOT stays project-relative: the import/convert pipeline below shells out to
// the `tools/` scripts and writes to `uploads/`, which only exist in the dev
// project tree. These editor endpoints are not used by the packaged game.
const ROOT = path.resolve(__dirname, "../..");
const MODELS_DIR = path.resolve(ASSETS_DIR, "models");
const OBJECTS_FILE = path.resolve(ASSETS_DIR, "objects.json");
const TOOLS_DIR = path.resolve(ROOT, "tools");
const BLENDER_EXPORT_SCRIPT = path.join(TOOLS_DIR, "export_blend_to_gltf.py");
const BLENDER_IMPORT_EXPORT_SCRIPT = path.join(TOOLS_DIR, "import_and_export_gltf.py");
const BLENDER_PREVIEW_SCRIPT = path.join(TOOLS_DIR, "render_preview.py");
const BLENDER_EXPORT_MIXAMO_FBX_SCRIPT = path.join(TOOLS_DIR, "export_mixamo_fbx.py");
const PROP_ANIM_DIR = path.resolve(ASSETS_DIR, "prop-animations");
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

/**
 * POST /api/tools/export-mixamo-fbx
 * Body: { animId: string, boneMap: { [originalBoneName]: "mixamorig:Name" } }
 * Reads the saved prop animation, resolves the model GLTF path from objects.json,
 * runs Blender with export_mixamo_fbx.py, and streams the resulting FBX as a download.
 */
toolsRouter.post("/export-mixamo-fbx", async (req: Request, res: Response) => {
  const { animId, boneMap } = req.body as { animId?: string; boneMap?: Record<string, string> };

  if (!animId || !/^[a-zA-Z0-9\-_]+$/.test(animId)) {
    res.status(400).json({ error: "Invalid animId" });
    return;
  }
  if (!boneMap || typeof boneMap !== "object") {
    res.status(400).json({ error: "boneMap is required" });
    return;
  }
  if (!isBlenderAvailable()) {
    res.status(503).json({ error: "Blender is not available on this server" });
    return;
  }

  const animPath = path.join(PROP_ANIM_DIR, `${animId}.json`);
  let animData: { objectId?: string; name?: string; [k: string]: unknown };
  try {
    animData = JSON.parse(await fs.promises.readFile(animPath, "utf-8"));
  } catch {
    res.status(404).json({ error: "Animation not found" });
    return;
  }

  const objectId = animData.objectId as string | undefined;
  if (!objectId) {
    res.status(400).json({ error: "Animation has no objectId" });
    return;
  }

  let objects: Array<{ id: string; modelUrl?: string }> = [];
  try {
    objects = JSON.parse(await fs.promises.readFile(OBJECTS_FILE, "utf-8"));
  } catch {
    res.status(500).json({ error: "Failed to read objects.json" });
    return;
  }

  const obj = objects.find((o) => o.id === objectId);
  if (!obj?.modelUrl) {
    res.status(404).json({ error: `Object '${objectId}' not found in registry` });
    return;
  }

  // "/models/slug/slug.gltf" → MODELS_DIR/slug/slug.gltf
  const relPath = obj.modelUrl.replace(/^\/models\//, "");
  const modelPath = path.join(MODELS_DIR, relPath);
  if (!fs.existsSync(modelPath)) {
    res.status(404).json({ error: `Model file not found: ${obj.modelUrl}` });
    return;
  }

  const tmpDir = path.resolve(ROOT, "uploads/temp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpId = `mixamo-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const boneMapPath = path.join(tmpDir, `${tmpId}-map.json`);
  const outFbxPath  = path.join(tmpDir, `${tmpId}.fbx`);

  const cleanup = () => {
    try { fs.unlinkSync(boneMapPath); } catch { /* ignore */ }
    try { fs.unlinkSync(outFbxPath);  } catch { /* ignore */ }
  };

  try {
    await fs.promises.writeFile(boneMapPath, JSON.stringify(boneMap));

    const result = spawnSync("blender", [
      "--background",
      "--python", BLENDER_EXPORT_MIXAMO_FBX_SCRIPT,
      "--",
      "--model", modelPath,
      "--anim",  animPath,
      "--map",   boneMapPath,
      "--out",   outFbxPath,
    ], { stdio: "pipe", timeout: 120_000 });

    if (result.status !== 0) {
      const detail = (result.stderr?.toString() ?? "") || (result.stdout?.toString() ?? "");
      console.error("[export-mixamo-fbx] Blender failed:\n", detail);
      cleanup();
      res.status(500).json({ error: "FBX export failed", details: detail.slice(-2000) });
      return;
    }

    if (!fs.existsSync(outFbxPath)) {
      cleanup();
      res.status(500).json({ error: "FBX file was not produced" });
      return;
    }

    const safeName = ((animData.name as string) ?? "animation").replace(/[^a-z0-9_\-]/gi, "_");
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}.fbx"`);

    const stream = fs.createReadStream(outFbxPath);
    stream.on("end",   cleanup);
    stream.on("error", cleanup);
    stream.pipe(res);
  } catch (err) {
    cleanup();
    res.status(500).json({ error: (err as Error).message });
  }
});
