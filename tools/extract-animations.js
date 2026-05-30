#!/usr/bin/env node
/**
 * extract-animations.js
 *
 * Batch extract animations from FBX files in tools/import/animations/
 * and convert them to glTF in assets/animations/.
 *
 * For each FBX, runs Blender to:
 *   1. Import the FBX
 *   2. Export as glTF with animations preserved (ACTIONS mode)
 *
 * Then updates assets/animations.json catalog.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const IMPORT_ANIMATIONS_DIR = path.join(ROOT, "tools", "import", "animations");
const ASSETS_ANIMATIONS_DIR = path.join(ROOT, "assets", "animations");
const ANIMATIONS_FILE = path.join(ROOT, "assets", "animations.json");

function isBlenderAvailable() {
  try {
    const result = spawnSync("blender", ["--version"], { stdio: "pipe" });
    return result.status === 0;
  } catch {
    return false;
  }
}

function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function toId(slug) {
  return "anim-" + slug;
}

function buildBlenderScript(fbxPath, outPath) {
  return `
import bpy
import os

fbx_path = ${JSON.stringify(fbxPath)}
out_path = ${JSON.stringify(outPath)}

os.makedirs(os.path.dirname(out_path), exist_ok=True)

# Clear scene
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()

# Import FBX
bpy.ops.import_scene.fbx(filepath=fbx_path)

# Export glTF with animations
bpy.ops.export_scene.gltf(
    filepath=out_path,
    check_existing=False,
    export_format='GLTF_SEPARATE',
    export_image_format='AUTO',
    export_yup=True,
    export_animation_mode='ACTIONS',
    export_bake_animation=True,
    export_optimize_animation_size=True,
)
print(f"✓ Exported: {out_path}")
`;
}

function extractClipNames(gltfPath) {
  try {
    const data = JSON.parse(fs.readFileSync(gltfPath, "utf8"));
    if (data.animations && Array.isArray(data.animations)) {
      return data.animations.map((a, i) => a.name || `Animation_${i}`);
    }
  } catch {
    // ignore parse errors
  }
  return [];
}

async function processFbx(fbxFile) {
  const baseName = path.basename(fbxFile, ".fbx");
  const outDir = ASSETS_ANIMATIONS_DIR;
  const outPath = path.join(outDir, `${baseName}.gltf`);

  fs.mkdirSync(outDir, { recursive: true });

  const script = buildBlenderScript(fbxFile, outPath);
  const scriptPath = path.join(ROOT, "uploads", "temp", `blender-anim-${baseName}.py`);
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, script);

  console.log(`  Converting ${baseName} → animations/${baseName}.gltf`);

  const result = spawnSync("blender", [
    "--background",
    "--python", scriptPath,
  ], { stdio: "pipe" });

  // Clean up temp script
  try { fs.unlinkSync(scriptPath); } catch {}

  if (result.status !== 0) {
    console.error(`  ✗ Blender failed for ${baseName}`);
    if (result.stderr) console.error(result.stderr.toString());
    return null;
  }

  const clips = extractClipNames(outPath);
  const relPath = path.relative(path.join(ROOT, "assets"), outPath).split(path.sep).join("/");

  return {
    id: toId(slugify(baseName)),
    name: baseName.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    url: "/" + relPath,
    clips,
  };
}

async function main() {
  if (!isBlenderAvailable()) {
    console.error("❌ Blender not found in PATH. Cannot extract animations.");
    process.exit(1);
  }

  if (!fs.existsSync(IMPORT_ANIMATIONS_DIR)) {
    console.log("✓ No animations import directory found.");
    return;
  }

  const fbxFiles = fs.readdirSync(IMPORT_ANIMATIONS_DIR)
    .filter((f) => f.toLowerCase().endsWith(".fbx"))
    .map((f) => path.join(IMPORT_ANIMATIONS_DIR, f))
    .sort();

  if (fbxFiles.length === 0) {
    console.log("✓ No FBX files found in tools/import/animations/");
    return;
  }

  console.log(`🎬 Found ${fbxFiles.length} animation FBX file(s) to process\n`);

  const newEntries = [];
  for (const fbxFile of fbxFiles) {
    const entry = await processFbx(fbxFile);
    if (entry) newEntries.push(entry);
  }

  if (newEntries.length === 0) {
    console.log("\n✗ No animations were successfully extracted.");
    return;
  }

  // Update animations.json
  let animations = [];
  try {
    animations = JSON.parse(fs.readFileSync(ANIMATIONS_FILE, "utf8"));
  } catch {
    // File may not exist yet
  }

  const existingIds = new Set(animations.map((a) => a.id));
  const added = [];
  const updated = [];

  for (const entry of newEntries) {
    if (!existingIds.has(entry.id)) {
      animations.push(entry);
      added.push(entry);
      existingIds.add(entry.id);
    } else {
      const idx = animations.findIndex((a) => a.id === entry.id);
      if (idx !== -1) {
        animations[idx] = entry;
        updated.push(entry);
      }
    }
  }

  fs.writeFileSync(ANIMATIONS_FILE, JSON.stringify(animations, null, 2) + "\n");

  console.log("\n" + "=".repeat(50));
  console.log("📊 Summary");
  console.log("=".repeat(50));
  console.log(`✓ Processed: ${newEntries.length}`);
  if (added.length) console.log(`✓ Added: ${added.length}`);
  if (updated.length) console.log(`✓ Updated: ${updated.length}`);
  for (const e of newEntries) {
    const clipInfo = e.clips.length > 0 ? ` (${e.clips.length} clips: ${e.clips.join(", ")})` : "";
    console.log(`  + ${e.name} → ${e.url}${clipInfo}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
