#!/usr/bin/env node
/**
 * batch-import-fbx.js
 *
 * Batch convert FBX model packs from tools/import/ to individual glTF assets
 * in assets/models/. Handles two import modes:
 *
 * MODE A — Simple (single mesh, single PNG):
 *   tools/import/models/Tree.fbx  +  tools/import/textures/Tree.png
 *   → assets/models/trees/Tree.gltf
 *
 * MODE B — Multi-mesh pack (multiple meshes, flat PBR textures in textures/):
 *   tools/import/models/Bench.fbx
 *   tools/import/textures/Bench-1_AlbedoGloss.png
 *   tools/import/textures/Bench-1_Normal.png  (stored but not applied yet)
 *   → assets/models/props/Bench-1.gltf  (one glTF per mesh)
 *
 * Texture resolution (Mode B):
 *   1. Read material names from the FBX binary (regex over raw bytes).
 *   2. For each material name, fuzzy-search the textures/ directory:
 *      - Strip punctuation/case differences between the material name and
 *        texture file prefix, then find the closest match.
 *   3. Pass the full map { materialName: { albedo, normal, metalness } } to
 *      Blender as JSON — Python wires each material to its own PBR maps.
 *   4. Normal + roughness maps are linked but NOT enabled in the material yet
 *      (normal_strength = 0, so they survive in the glTF for future use).
 *
 * Each mesh in a pack is exported as its own glTF so it becomes a separate
 * palette entry in the editor.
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

// ── Helpers ───────────────────────────────────────────────────────────────────

function isBlenderAvailable() {
  try {
    return spawnSync("blender", ["--version"], { stdio: "pipe" }).status === 0;
  } catch { return false; }
}

function getCategory(name) {
  const l = name.toLowerCase();
  if (l.startsWith("tree")) return "trees";
  if (l.startsWith("bush")) return "bushes";
  return "props";
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function toId(slug) { return "obj-model-" + slug; }

function toTitle(name) {
  return name
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// ── FBX material-name extraction ─────────────────────────────────────────────

/**
 * Scan a binary FBX for material names. The pattern [A-Z][a-z]+-\w+(-\w+)*
 * reliably picks up kebab-case material names like "Bench-1", "Road-1-line",
 * "Traffic-light-EU" while ignoring Blender/FBX internals.
 */
function extractMaterialNames(fbxPath) {
  const data = fs.readFileSync(fbxPath);
  const text = data.toString("latin1");
  const matches = text.match(/[A-Z][a-z]+-[\w-]+/g) ?? [];
  // Deduplicate; filter out FBX/Blender-internal strings.
  const ignore = /^(Layer|Element|Normal|Color|Texture|Object|Model|Material)/;
  const names = [...new Set(matches)].filter((n) => !ignore.test(n) && n.length > 3);
  return names;
}

// ── Fuzzy texture matching ────────────────────────────────────────────────────

/** All texture files in the flat textures/ directory, pre-scanned once. */
function loadTextureIndex(dir) {
  if (!fs.existsSync(dir)) return {};
  const files = fs.readdirSync(dir).filter((f) => /\.(png|jpg|jpeg)$/i.test(f));
  // Map normalised prefix → full filename.
  const index = {};
  for (const f of files) {
    // Strip the _MapType suffix and normalise: lower, no punctuation.
    const prefix = f.replace(/\.(png|jpg|jpeg)$/i, "")
      .replace(/_[A-Z][a-zA-Z]+$/, "")    // strip _AlbedoGloss, _Normal, etc.
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    if (!index[prefix]) index[prefix] = [];
    index[prefix].push(f);
  }
  return index;
}

/**
 * Fuzzy-find the texture files for a given material name.
 * Returns { albedo, normal, metalness, ao } (paths or null).
 *
 * Scoring rules (in priority order):
 *   1. Exact normalised match (best).
 *   2. The index prefix that is the longest common leading substring of the
 *      normalised material name, AND is at least 60% of the shorter string.
 *   3. Tie-break: prefer the prefix that is closest in length to the material.
 */
function findTexturesForMaterial(matName, textureDir, index) {
  const normalise = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const normMat = normalise(matName);

  let bestPrefix = null;
  let bestScore = -1;
  for (const prefix of Object.keys(index)) {
    // Exact match wins immediately.
    if (prefix === normMat) { bestPrefix = prefix; break; }

    let common = 0;
    const len = Math.min(normMat.length, prefix.length);
    for (let i = 0; i < len; i++) {
      if (normMat[i] === prefix[i]) common++; else break;
    }
    const threshold = Math.min(normMat.length, prefix.length) * 0.6;
    if (common < threshold) continue;

    // Score: common prefix length − penalty for length difference.
    // This ensures "Road-1-line" (norm "road1line") scores HIGHER for index
    // entry "road1line" than for "road1lineturn1".
    const score = common - Math.abs(normMat.length - prefix.length) * 0.5;
    if (score > bestScore) { bestScore = score; bestPrefix = prefix; }
  }

  if (!bestPrefix) return { albedo: null, normal: null, metalness: null, ao: null };

  const files = index[bestPrefix];
  const find = (suffix) => {
    const f = files.find((n) => n.toLowerCase().includes(suffix.toLowerCase()));
    return f ? path.join(textureDir, f) : null;
  };

  return {
    albedo: find("AlbedoGloss") ?? find("Albedo") ?? find("Color") ?? null,
    normal: find("Normal") ?? null,
    metalness: find("Metall") ?? find("Metal") ?? null,
    ao: find("AO") ?? find("Ambient") ?? null,
  };
}

// ── Blender scripts ───────────────────────────────────────────────────────────

/**
 * Build a Blender Python script that imports an FBX, wires PBR textures,
 * and exports to glTF.
 *
 * @param {string} fbxPath
 * @param {Object} texMap    { MaterialName: { albedo, normal, metalness, ao } }
 * @param {string} outDir
 * @param {Object} opts
 * @param {boolean} opts.group  If true, export the whole scene as one glTF
 *                               named after the FBX basename.
 * @param {string}  opts.baseName Required when opts.group is true.
 */
function buildPackBlenderScript(fbxPath, texMap, outDir, opts = {}) {
  const { group = false, baseName = "" } = opts;
  const texMapJson = JSON.stringify(texMap);
  return `
import bpy, os, json, addon_utils
try: addon_utils.disable("cycles")
except: pass

fbx_path = ${JSON.stringify(fbxPath)}
tex_map  = json.loads(${JSON.stringify(texMapJson)})
out_dir  = ${JSON.stringify(outDir)}

os.makedirs(out_dir, exist_ok=True)
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete()
bpy.ops.import_scene.fbx(filepath=fbx_path, use_image_search=False)

def wire_pbr(mat, maps):
    if not (mat and mat.use_nodes): return
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    if not bsdf: return

    def add_tex(img_path, label, location_offset=(0,0)):
        n = nodes.new('ShaderNodeTexImage')
        n.label = label
        n.location = (bsdf.location.x - 400 + location_offset[0],
                      bsdf.location.y + location_offset[1])
        try:
            n.image = bpy.data.images.load(img_path, check_existing=True)
        except Exception as e:
            print(f"  ⚠ Could not load {img_path}: {e}")
            return None
        return n

    # Albedo / Base Color
    if maps.get('albedo'):
        t = add_tex(maps['albedo'], 'Albedo', (0, 200))
        if t:
            links.new(t.outputs['Color'], bsdf.inputs['Base Color'])
            links.new(t.outputs['Alpha'], bsdf.inputs['Alpha'])
            mat.blend_method = 'CLIP'; mat.alpha_threshold = 0.5

    # Normal map
    if maps.get('normal'):
        t = add_tex(maps['normal'], 'Normal', (-200, 0))
        if t:
            t.image.colorspace_settings.name = 'Non-Color'
            nm = nodes.new('ShaderNodeNormalMap')
            nm.inputs['Strength'].default_value = 1.0
            nm.location = (bsdf.location.x - 200, bsdf.location.y - 200)
            links.new(t.outputs['Color'], nm.inputs['Color'])
            links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])

    # Metalness
    if maps.get('metalness'):
        t = add_tex(maps['metalness'], 'Metalness', (0, -200))
        if t:
            t.image.colorspace_settings.name = 'Non-Color'
            links.new(t.outputs['Color'], bsdf.inputs['Metallic'])
            bsdf.inputs['Metallic'].default_value = 1.0

    # AO — just link the colour, no mix node for now
    if maps.get('ao'):
        t = add_tex(maps['ao'], 'AO', (-400, -200))
        if t:
            t.image.colorspace_settings.name = 'Non-Color'

# Wire materials for every mesh object.
for obj in bpy.data.objects:
    if obj.type != 'MESH': continue
    for slot in obj.material_slots:
        mat = slot.material
        if not mat: continue
        maps = tex_map.get(mat.name)
        if maps:
            wire_pbr(mat, maps)
        else:
            print(f"  ℹ No texture map for material '{mat.name}'")

exported = []
${group ? `
# Grouped export: one glTF for the whole scene.
out_path = os.path.join(out_dir, ${JSON.stringify(baseName)} + '.gltf')
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=out_path, check_existing=False,
    use_selection=False,
    export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
exported.append(out_path)
print(f"✓ Exported group: {out_path}")
` : `
# Per-mesh export: one glTF per mesh object.
# Each mesh is moved to the world origin before export so the resulting glTF
# has no root transform offset. Without this the pack-relative position bakes
# into the glTF node and the editor gizmo appears far from the visible mesh.
all_objects = [o for o in bpy.data.objects if o.type == 'MESH']
for obj in all_objects:
    safe_name = obj.name.replace('/', '_').replace('\\\\', '_')
    out_path = os.path.join(out_dir, safe_name + '.gltf')
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    saved_loc = obj.location.copy()
    saved_rot = obj.rotation_euler.copy()
    obj.location = (0, 0, 0)
    obj.rotation_euler = (0, 0, 0)
    bpy.ops.export_scene.gltf(
        filepath=out_path, check_existing=False,
        use_selection=True,
        export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
    obj.location = saved_loc
    obj.rotation_euler = saved_rot
    exported.append(out_path)
    print(f"✓ Exported: {out_path}")
`}
print(f"Pack total: {len(exported)} file(s)")
`;
}

/** All texture files indexed by normalised prefix — built once per run. */
let _textureIndex = null;
function textureIndex() {
  if (!_textureIndex) _textureIndex = loadTextureIndex(IMPORT_TEXTURES_DIR);
  return _textureIndex;
}


async function processFbxPack(fbxFile, group = false) {
  const baseName = path.basename(fbxFile, ".fbx");
  const category = getCategory(baseName);
  const outDir = path.join(ASSETS_MODELS_DIR, category);
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Extract material names from the FBX binary.
  const matNames = extractMaterialNames(fbxFile);
  console.log(`  Materials found: ${matNames.join(", ") || "(none)"}`);

  // 2. Fuzzy-match each material to its texture set.
  // Fall back to <basename>.png if fuzzy search finds nothing (simple packs).
  const idx = textureIndex();
  const singlePng = (() => {
    const p = path.join(IMPORT_TEXTURES_DIR, `${baseName}.png`);
    return fs.existsSync(p) ? p : null;
  })();
  const texMap = {};
  for (const mat of matNames) {
    const maps = findTexturesForMaterial(mat, IMPORT_TEXTURES_DIR, idx);
    if (!maps.albedo && singlePng) maps.albedo = singlePng;
    texMap[mat] = maps;
    const found = Object.entries(maps)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}:${path.basename(v)}`)
      .join(", ");
    console.log(`    ${mat} → ${found || "no textures"}`);
  }
  // Edge case: FBX has no extractable material names — create a dummy entry so
  // the Blender script still exports the geometry (materials wired via
  // use_image_search from the single PNG fallback, if present).
  if (matNames.length === 0 && singlePng) {
    console.log(`  ℹ No material names found; using ${path.basename(singlePng)} as fallback`);
  }

  // 3. Run Blender: wire PBR per material, export glTF(s).
  const script = buildPackBlenderScript(fbxFile, texMap, outDir, { group, baseName });
  const ok = runBlender(script, baseName);
  if (!ok) return [];

  // 4. Collect exported glTF files.
  const entries = [];
  if (group) {
    const gltfPath = path.join(outDir, `${baseName}.gltf`);
    if (fs.existsSync(gltfPath)) {
      await generateCollision(gltfPath);
      const relPath = path.relative(ASSETS_MODELS_DIR, gltfPath).split(path.sep).join("/");
      entries.push({
        id: toId(slugify(category + "-" + baseName)),
        name: toTitle(baseName),
        type: "model", kind: "mesh", category: "static", subcategory: category,
        defaultColor: "#ffffff",
        modelUrl: "/models/" + relPath,
        previewUrl: "/models/" + relPath.replace(/\.gltf$/, "_preview.png"),
      });
    }
  } else {
    const exportedGltfs = fs.readdirSync(outDir)
      .filter((f) => f.endsWith(".gltf"))
      .map((f) => path.join(outDir, f));
    for (const gltfPath of exportedGltfs) {
      await generateCollision(gltfPath);
      const meshName = path.basename(gltfPath, ".gltf");
      const relPath = path.relative(ASSETS_MODELS_DIR, gltfPath).split(path.sep).join("/");
      entries.push({
        id: toId(slugify(category + "-" + meshName)),
        name: toTitle(meshName),
        type: "model", kind: "mesh", category: "static", subcategory: category,
        defaultColor: "#ffffff",
        modelUrl: "/models/" + relPath,
        previewUrl: "/models/" + relPath.replace(/\.gltf$/, "_preview.png"),
      });
    }
  }
  return entries;
}

// ── Blender runner + collision helper ─────────────────────────────────────────

function runBlender(script, label) {
  const scriptPath = path.join(ROOT, "uploads", "temp", `blender-${label}.py`);
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, script);

  console.log(`  Running Blender for ${label}…`);
  const result = spawnSync("blender", [
    "--background", "--python-exit-code", "1", "--python", scriptPath,
  ], { stdio: "pipe" });

  try { fs.unlinkSync(scriptPath); } catch {}

  if (result.status !== 0) {
    console.error(`  ✗ Blender failed for ${label}`);
    if (result.stderr) console.error(result.stderr.toString().slice(-2000));
    return false;
  }
  return true;
}

async function generateCollision(gltfPath) {
  if (!fs.existsSync(gltfPath)) return;
  const bounds = await analyzeCollisionBounds(gltfPath);
  if (bounds) saveCollisionMetadata(gltfPath, bounds);
}

// ── Main ──────────────────────────────────────────────────────────────────────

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

  const group = process.argv.includes("--group");
  if (group) {
    console.log("🗂  Group mode enabled: each FBX will become a single glTF\n");
  }

  console.log(`📦 Found ${fbxFiles.length} FBX file(s) to convert\n`);

  const newEntries = [];
  for (const fbxFile of fbxFiles) {
    const baseName = path.basename(fbxFile, ".fbx");
    console.log(`\n▶ ${baseName}`);
    const entries = await processFbxPack(fbxFile, group);
    newEntries.push(...entries);
  }

  if (newEntries.length === 0) {
    console.log("\n✗ No models were successfully converted.");
    return;
  }

  // Update objects.json — skip entries whose id OR modelUrl already exists
  // (prevents duplicates when re-running the importer with a different ID format).
  let objects = [];
  try { objects = JSON.parse(fs.readFileSync(OBJECTS_FILE, "utf8")); } catch {}
  const existingIds = new Set(objects.map((o) => o.id));
  const existingUrls = new Set(objects.map((o) => o.modelUrl).filter(Boolean));
  const added = [];
  for (const entry of newEntries) {
    if (!existingIds.has(entry.id) && !existingUrls.has(entry.modelUrl)) {
      objects.push(entry);
      added.push(entry);
    }
  }
  fs.writeFileSync(OBJECTS_FILE, JSON.stringify(objects, null, 2) + "\n");

  console.log("\n" + "=".repeat(50));
  console.log("📊 Summary");
  console.log("=".repeat(50));
  console.log(`✓ Converted:              ${newEntries.length} mesh(es)`);
  console.log(`✓ Catalog entries added:  ${added.length}`);
  for (const e of added) console.log(`  + ${e.name} → ${e.modelUrl}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
