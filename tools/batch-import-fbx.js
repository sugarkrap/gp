#!/usr/bin/env node
/**
 * batch-import-fbx.js
 *
 * Batch convert FBX models from tools/import/ to glTF in assets/models/.
 * Expects:
 *   tools/import/models/*.fbx
 *   tools/import/textures/<basename>.png
 *
 * For each FBX, runs Blender to:
 *   1. Import the FBX
 *   2. Attach the matching PNG texture to the material's Base Color
 *   3. Export as GLTF_SEPARATE to assets/models/<category>/
 *
 * Then generates collision bounds, preview, and updates the catalog.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";
import { analyzeCollisionBounds, saveCollisionMetadata } from "./collision-bounds.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const IMPORT_MODELS_DIR = path.join(ROOT, "tools", "import", "models");
const IMPORT_TEXTURES_DIR = path.join(ROOT, "tools", "import", "textures");
const ASSETS_MODELS_DIR = path.join(ROOT, "assets", "models");
const OBJECTS_FILE = path.join(ROOT, "assets", "objects.json");

function isBlenderAvailable() {
  try {
    const result = spawnSync("blender", ["--version"], { stdio: "pipe" });
    return result.status === 0;
  } catch {
    return false;
  }
}

function getCategory(name) {
  const lower = name.toLowerCase();
  if (lower.startsWith("tree")) return "trees";
  if (lower.startsWith("bush")) return "bushes";
  return "props";
}

function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function toId(slug) {
  return "obj-model-" + slug;
}

function buildBlenderScript(fbxPath, texPath, outPath) {
  return `
import bpy
import os
import addon_utils

fbx_path = ${JSON.stringify(fbxPath)}
tex_path = ${texPath ? JSON.stringify(texPath) : "None"}
out_path = ${JSON.stringify(outPath)}

# Work around a Blender 5.x bug: the bundled FBX importer crashes reading lights
# (\`CyclesLightSettings\` lost \`cast_shadow\`), guarded only by hasattr(lamp,'cycles').
# Disabling the Cycles add-on removes that property so the buggy line is skipped.
try:
    addon_utils.disable("cycles")
except Exception:
    pass

os.makedirs(os.path.dirname(out_path), exist_ok=True)

# Clear scene
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()

# Import FBX (use_image_search loads textures embedded in / shipped beside the FBX)
bpy.ops.import_scene.fbx(filepath=fbx_path, use_image_search=True)

# Attach an external texture only when one was supplied. Otherwise keep the
# materials Blender built from the FBX itself, which may include embedded textures.
if tex_path:
    for obj in bpy.context.selected_objects:
        if obj.type == 'MESH' and obj.data.materials:
            mat = obj.data.materials[0]
            if mat and mat.use_nodes:
                nodes = mat.node_tree.nodes
                links = mat.node_tree.links
                bsdf = nodes.get('Principled BSDF')
                if bsdf:
                    tex_node = nodes.new('ShaderNodeTexImage')
                    tex_node.location = (bsdf.location.x - 300, bsdf.location.y + 150)
                    img = bpy.data.images.load(tex_path)
                    tex_node.image = img
                    links.new(tex_node.outputs['Color'], bsdf.inputs['Base Color'])
                    # Enable alpha cutout so transparent areas in the PNG render correctly
                    links.new(tex_node.outputs['Alpha'], bsdf.inputs['Alpha'])
                    mat.blend_method = 'CLIP'
                    mat.alpha_threshold = 0.5

# Export glTF (GLTF_SEPARATE writes any embedded textures next to the .gltf)
bpy.ops.export_scene.gltf(
    filepath=out_path,
    check_existing=False,
    export_format='GLTF_SEPARATE',
    export_image_format='AUTO',
    export_yup=True,
)
print(f"✓ Exported: {out_path}")
`;
}

async function processFbx(fbxFile) {
  const baseName = path.basename(fbxFile, ".fbx");
  const texPath = path.join(IMPORT_TEXTURES_DIR, `${baseName}.png`);
  const hasTexture = fs.existsSync(texPath);

  if (!hasTexture) {
    // No matching PNG — still import; the FBX may carry its own embedded textures.
    console.log(`  ℹ No external texture for ${baseName}; using the FBX's embedded textures`);
  }

  const category = getCategory(baseName);
  const outDir = path.join(ASSETS_MODELS_DIR, category);
  const outPath = path.join(outDir, `${baseName}.gltf`);

  fs.mkdirSync(outDir, { recursive: true });

  const script = buildBlenderScript(fbxFile, hasTexture ? texPath : null, outPath);
  const scriptPath = path.join(ROOT, "uploads", "temp", `blender-${baseName}.py`);
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, script);

  console.log(`  Converting ${baseName} → ${category}/${baseName}.gltf`);

  const result = spawnSync("blender", [
    "--background",
    "--python-exit-code", "1", // make an unhandled script error a non-zero exit
    "--python", scriptPath,
  ], { stdio: "pipe" });

  // Clean up temp script
  try { fs.unlinkSync(scriptPath); } catch {}

  if (result.status !== 0) {
    console.error(`  ✗ Blender failed for ${baseName}`);
    if (result.stderr) console.error(result.stderr.toString());
    return null;
  }

  // Blender can exit 0 without producing output (e.g. a cancelled importer);
  // never register a catalog entry for a glTF that wasn't actually written.
  if (!fs.existsSync(outPath)) {
    console.error(`  ✗ ${baseName}: Blender reported success but no glTF was written`);
    if (result.stderr) console.error(result.stderr.toString());
    return null;
  }

  // Generate collision bounds
  if (fs.existsSync(outPath)) {
    const bounds = await analyzeCollisionBounds(outPath);
    if (bounds) saveCollisionMetadata(outPath, bounds);
  }

  // Preview thumbnails for imported models are rendered client-side by
  // ModelPreviewService (from the model URL), so no server-side _preview.png
  // is generated here.

  const relPath = path.relative(ASSETS_MODELS_DIR, outPath).split(path.sep).join("/");
  return {
    id: toId(category + "-" + baseName),
    name: baseName.replace(/[-_]/g, " ").replace(/\\b\\w/g, (c) => c.toUpperCase()),
    type: "model",
    kind: "mesh",
    category: "static",
    subcategory: category,
    defaultColor: "#ffffff",
    modelUrl: "/models/" + relPath,
    previewUrl: "/models/" + relPath.replace(/\.gltf$/, "_preview.png"),
  };
}

async function main() {
  if (!isBlenderAvailable()) {
    console.error("❌ Blender not found in PATH. Cannot convert FBX files.");
    process.exit(1);
  }

  const fbxFiles = fs.readdirSync(IMPORT_MODELS_DIR)
    .filter((f) => f.toLowerCase().endsWith(".fbx"))
    .map((f) => path.join(IMPORT_MODELS_DIR, f))
    .sort();

  if (fbxFiles.length === 0) {
    console.log("✓ No FBX files found in tools/import/models/");
    return;
  }

  console.log(`📦 Found ${fbxFiles.length} FBX file(s) to convert\n`);

  const newEntries = [];
  for (const fbxFile of fbxFiles) {
    const entry = await processFbx(fbxFile);
    if (entry) newEntries.push(entry);
  }

  if (newEntries.length === 0) {
    console.log("\n✗ No models were successfully converted.");
    return;
  }

  // Update objects.json
  let objects = [];
  try {
    objects = JSON.parse(fs.readFileSync(OBJECTS_FILE, "utf8"));
  } catch {
    // File may not exist yet
  }

  const existingIds = new Set(objects.map((o) => o.id));
  const added = [];
  for (const entry of newEntries) {
    if (!existingIds.has(entry.id)) {
      objects.push(entry);
      added.push(entry);
    }
  }

  fs.writeFileSync(OBJECTS_FILE, JSON.stringify(objects, null, 2) + "\n");

  console.log("\n" + "=".repeat(50));
  console.log("📊 Summary");
  console.log("=".repeat(50));
  console.log(`✓ Converted: ${newEntries.length}`);
  console.log(`✓ Catalog entries added: ${added.length}`);
  for (const e of added) {
    console.log(`  + ${e.name} → ${e.modelUrl}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
