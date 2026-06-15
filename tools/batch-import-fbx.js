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
const IMPORT_MAT_DIR = path.join(ROOT, "tools", "import", "mat");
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

/**
 * Read Unity .mat files from tools/import/mat/ and return a map of
 *   materialName → { bumpScale }
 * The filename (without .mat) is the canonical material name used in the FBX.
 */
function loadMatFiles(matDir) {
  const result = new Map();
  if (!fs.existsSync(matDir)) return result;
  for (const f of fs.readdirSync(matDir)) {
    if (!f.endsWith(".mat")) continue;
    const matName = f.slice(0, -4);
    const content = fs.readFileSync(path.join(matDir, f), "utf8");
    const bumpMatch = content.match(/_BumpScale:\s*([\d.]+)/);
    result.set(matName, { bumpScale: bumpMatch ? parseFloat(bumpMatch[1]) : 1.0 });
  }
  return result;
}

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

/**
 * Exact texture lookup using the material name as a prefix.
 * Used for materials that have a corresponding .mat file — no fuzzy guessing.
 */
function findTexturesExact(matName, textureDir, index) {
  const prefix = matName.toLowerCase().replace(/[^a-z0-9]/g, "");
  const files = index[prefix];
  if (!files) return { albedo: null, normal: null, metalness: null, ao: null };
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
  const { group = false, baseName = "", texturesDir = "" } = opts;
  const texMapJson = JSON.stringify(texMap);
  return `
import bpy, os, json, addon_utils
try: addon_utils.disable("cycles")
except: pass

fbx_path = ${JSON.stringify(fbxPath)}
tex_map  = json.loads(${JSON.stringify(texMapJson)})
out_dir  = ${JSON.stringify(outDir)}
tex_dir  = ${JSON.stringify(texturesDir)}

os.makedirs(out_dir, exist_ok=True)
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete()
bpy.ops.import_scene.fbx(filepath=fbx_path, use_image_search=False)

# Fix broken image paths: FBX often references textures via absolute paths
# from the original author's machine. If the filepath doesn't exist, try to
# match by basename against our local textures/ directory.
if tex_dir and os.path.isdir(tex_dir):
    basename_map = {}
    for f in os.listdir(tex_dir):
        if f.lower().endswith(('.png', '.jpg', '.jpeg')):
            norm = os.path.basename(f).lower().replace(' ', '_')
            basename_map[norm] = os.path.join(tex_dir, f)
    for img in bpy.data.images:
        if not img.filepath:
            continue
        abs_path = bpy.path.abspath(img.filepath)
        if os.path.exists(abs_path):
            continue
        base = os.path.basename(img.filepath).lower().replace(' ', '_')
        if base in basename_map:
            img.filepath = basename_map[base]
            print(f"  🔧 Fixed image path: {base} → {basename_map[base]}")

def wire_pbr(mat, maps):
    if not (mat and mat.use_nodes): return
    # Clear nodes the FBX importer created — prevents embedded textures
    # (e.g. "Image") from leaking into the exported glTF.
    mat.node_tree.nodes.clear()
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links

    out  = nodes.new('ShaderNodeOutputMaterial'); out.location  = (400, 0)
    bsdf = nodes.new('ShaderNodeBsdfPrincipled'); bsdf.location = (0, 0)
    links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
    bsdf.inputs['Metallic'].default_value = 0.0
    mat.blend_method = 'OPAQUE'

    def add_tex(img_path, label, loc):
        n = nodes.new('ShaderNodeTexImage')
        n.label = label; n.location = loc
        try:
            n.image = bpy.data.images.load(img_path, check_existing=True)
        except Exception as e:
            print(f"  ⚠ Could not load {img_path}: {e}")
            return None
        return n

    # Albedo (AlbedoGloss): RGB → Base Color only.
    # The Alpha channel stores Unity smoothness but connecting it via a Math node
    # causes Blender's glTF exporter to bake the whole colour image into
    # metallicRoughnessTexture, whose Green channel then reads near-zero on
    # dark surfaces → roughness ≈ 0 → mirror-like → black with no env map.
    # Roads are matte, so a constant high roughness is correct and clean.
    if maps.get('albedo'):
        t = add_tex(maps['albedo'], 'Albedo', (-700, 200))
        if t:
            links.new(t.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.85

    # Normal map
    if maps.get('normal'):
        t = add_tex(maps['normal'], 'Normal', (-700, -100))
        if t:
            t.image.colorspace_settings.name = 'Non-Color'
            nm = nodes.new('ShaderNodeNormalMap')
            nm.inputs['Strength'].default_value = maps.get('bumpScale', 1.0)
            nm.location = (-300, -200)
            links.new(t.outputs['Color'], nm.inputs['Color'])
            links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])

    # Metalness (separate map, if present)
    if maps.get('metalness'):
        t = add_tex(maps['metalness'], 'Metalness', (-700, -300))
        if t:
            t.image.colorspace_settings.name = 'Non-Color'
            links.new(t.outputs['Color'], bsdf.inputs['Metallic'])

    # AO (not wired into the shader yet, but loaded so it survives in the glTF)
    if maps.get('ao'):
        add_tex(maps['ao'], 'AO', (-700, -450))

# Wire materials for every mesh object.
# Only rebuild nodes when we found external textures — otherwise preserve
# whatever the FBX importer loaded (including embedded textures).
for obj in bpy.data.objects:
    if obj.type != 'MESH': continue
    for slot in obj.material_slots:
        mat = slot.material
        if not mat: continue
        maps = tex_map.get(mat.name)
        has_textures = maps and any(v for k, v in maps.items() if k != 'bumpScale')
        if has_textures:
            wire_pbr(mat, maps)
        else:
            print(f"  ℹ Preserving imported nodes for material '{mat.name}' (no external textures found)")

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
# _mc objects are Unity mesh-collider duplicates — skip them entirely since
# our pipeline uses .collision.json instead of in-mesh geometry.
# Each mesh is moved to the world origin before export so the resulting glTF
# has no root transform offset. Without this the pack-relative position bakes
# into the glTF node and the editor gizmo appears far from the visible mesh.
all_objects = [o for o in bpy.data.objects if o.type == 'MESH' and not o.name.lower().endswith('_mc')]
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

  // 1. Read .mat files — these give exact material names and bump scale values.
  const matData = loadMatFiles(IMPORT_MAT_DIR);

  // 2. Extract material names from the FBX binary (catches names without .mat files).
  const regexNames = extractMaterialNames(fbxFile);

  // Merge: mat-file names take precedence; binary regex fills in the rest.
  const allMatNames = [...new Set([...matData.keys(), ...regexNames])];
  console.log(`  Materials found: ${allMatNames.join(", ") || "(none)"}`);

  // 3. Build texture map: exact lookup for mat-backed materials, fuzzy for the rest.
  const idx = textureIndex();
  const singlePng = (() => {
    const p = path.join(IMPORT_TEXTURES_DIR, `${baseName}.png`);
    return fs.existsSync(p) ? p : null;
  })();
  const texMap = {};
  for (const mat of allMatNames) {
    const hasMat = matData.has(mat);
    const maps = hasMat
      ? findTexturesExact(mat, IMPORT_TEXTURES_DIR, idx)
      : findTexturesForMaterial(mat, IMPORT_TEXTURES_DIR, idx);
    if (!maps.albedo && singlePng) maps.albedo = singlePng;
    // Carry bumpScale from the .mat file (defaults to 1.0 if no .mat).
    maps.bumpScale = matData.get(mat)?.bumpScale ?? 1.0;
    texMap[mat] = maps;
    const found = Object.entries(maps)
      .filter(([k, v]) => v && k !== "bumpScale")
      .map(([k, v]) => `${k}:${path.basename(v)}`)
      .join(", ");
    console.log(`    ${mat} → ${found || "no textures"}${hasMat ? " [.mat]" : ""}`);
  }
  if (allMatNames.length === 0 && singlePng) {
    console.log(`  ℹ No material names found; using ${path.basename(singlePng)} as fallback`);
  }

  // 3. Run Blender: wire PBR per material, export glTF(s).
  const script = buildPackBlenderScript(fbxFile, texMap, outDir, { group, baseName, texturesDir: IMPORT_TEXTURES_DIR });
  const gltfSnapshot = snapshotGltfMtimes(outDir);
  const ok = runBlender(script, baseName);
  if (!ok) return [];

  // 4. Collect exported glTF files (new or overwritten only — skip untouched neighbours).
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
    for (const gltfPath of newOrModifiedGltfs(outDir, gltfSnapshot)) {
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

// ── DAE support ──────────────────────────────────────────────────────────────

/**
 * Parse material names from a COLLADA .dae file.
 * Returns names from <material name="..."> entries in the XML.
 */
function extractMaterialNamesFromDae(daePath) {
  const content = fs.readFileSync(daePath, "utf8");
  const matches = [...content.matchAll(/<material[^>]+name="([^"]+)"/g)];
  return [...new Set(matches.map((m) => m[1]))];
}

/**
 * Read the unit scale from a COLLADA file (<unit meter="..." />).
 * Returns the scale factor to convert DAE units → metres (e.g. 0.0254 for inches).
 */
function readDaeUnitScale(daePath) {
  const content = fs.readFileSync(daePath, "utf8");
  const m = content.match(/<unit[^>]+meter="([\d.e+-]+)"/);
  return m ? parseFloat(m[1]) : 1.0;
}

/**
 * Convert a DAE file to a combined glTF using the assimp CLI.
 * Returns the path of the temp glTF, or null on failure.
 */
function daeToGltfViaAssimp(daePath) {
  const baseName = path.basename(daePath, ".dae");
  // Place the temp glTF next to the DAE so relative texture paths (e.g.
  // "Pack_Road_Extended/foo.jpg") resolve correctly when Blender imports it.
  const tempGltf = path.join(path.dirname(daePath), `${baseName}_assimp_tmp.gltf`);

  console.log(`  Converting DAE → glTF via assimp…`);
  const result = spawnSync("assimp", ["export", daePath, tempGltf], { stdio: "pipe" });
  if (result.status !== 0) {
    console.error(`  ✗ assimp failed`);
    if (result.stderr) console.error(result.stderr.toString().slice(-1000));
    return null;
  }
  return fs.existsSync(tempGltf) ? tempGltf : null;
}

/**
 * Build a Blender Python script that imports an intermediate glTF (produced by
 * assimp from a DAE) and exports each mesh as a separate glTF.
 * Textures are already wired by assimp — we just ensure good material defaults.
 */
function buildDaeBlenderScript(gltfPath, outDir, opts = {}) {
  const { group = false, baseName = "", unitScale = 1.0 } = opts;
  return `
import bpy, os
gltf_path  = ${JSON.stringify(gltfPath)}
out_dir    = ${JSON.stringify(outDir)}
unit_scale = ${unitScale}
os.makedirs(out_dir, exist_ok=True)
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete()

# Import the assimp-converted glTF (textures already wired, axis already correct).
bpy.ops.import_scene.gltf(filepath=gltf_path)

# Apply the DAE unit scale (assimp doesn't convert units when exporting to glTF).
# e.g. unit_scale=0.0254 converts inch-space coordinates to metres.
if abs(unit_scale - 1.0) > 1e-6:
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.transform.resize(value=(unit_scale, unit_scale, unit_scale))
    bpy.ops.object.transform_apply(scale=True)

# Ensure all materials are opaque + matte so nothing renders black.
for mat in bpy.data.materials:
    if not mat.use_nodes: continue
    mat.blend_method = 'OPAQUE'
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if not bsdf: continue
    if bsdf.inputs['Roughness'].default_value < 0.1:
        bsdf.inputs['Roughness'].default_value = 0.85
    bsdf.inputs['Metallic'].default_value = 0.0

# Fix materials: force opaque + matte roughness so nothing renders black.
for mat in bpy.data.materials:
    if not mat.use_nodes: continue
    mat.blend_method = 'OPAQUE'
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if not bsdf: continue
    bsdf.inputs['Roughness'].default_value = 0.85
    bsdf.inputs['Metallic'].default_value = 0.0

exported = []
${group ? `
# Grouped export: one glTF for the whole scene.
out_path = os.path.join(out_dir, ${JSON.stringify(baseName)} + '.gltf')
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=out_path, check_existing=False, use_selection=False,
    export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
exported.append(out_path)
print(f"✓ Exported group: {out_path}")
` : `
# Per-mesh export — skip _mc variants (Unity convention, kept for consistency).
all_objects = [o for o in bpy.data.objects if o.type == 'MESH' and not o.name.lower().endswith('_mc')]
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
        filepath=out_path, check_existing=False, use_selection=True,
        export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
    obj.location = saved_loc
    obj.rotation_euler = saved_rot
    exported.append(out_path)
    print(f"✓ Exported: {out_path}")
`}
print(f"DAE total: {len(exported)} file(s)")
`;
}

async function processDaePack(daeFile, group = false) {
  const baseName = path.basename(daeFile, ".dae");
  const category = getCategory(baseName);
  const outDir = path.join(ASSETS_MODELS_DIR, category);
  fs.mkdirSync(outDir, { recursive: true });

  const matNames = extractMaterialNamesFromDae(daeFile);
  console.log(`  Materials found: ${matNames.length} (${matNames.slice(0, 4).join(", ")}${matNames.length > 4 ? "…" : ""})`);

  // Step 1: DAE → combined glTF via assimp (Blender 4+ dropped the COLLADA importer).
  // The temp glTF is placed next to the DAE so its relative texture paths resolve.
  const tempGltf = daeToGltfViaAssimp(daeFile);
  if (!tempGltf) return [];

  // Read the unit scale so Blender can correct the coordinates assimp left unconverted.
  const unitScale = readDaeUnitScale(daeFile);
  if (Math.abs(unitScale - 1.0) > 1e-6) {
    console.log(`  Unit scale: ${unitScale} (${(1 / unitScale).toFixed(1)} units/metre)`);
  }

  // Step 2: Blender splits the combined glTF into per-mesh exports with material fixes.
  const script = buildDaeBlenderScript(tempGltf, outDir, { group, baseName, unitScale });
  const gltfSnapshot = snapshotGltfMtimes(outDir);
  const ok = runBlender(script, baseName);

  // Clean up temp files
  try {
    fs.unlinkSync(tempGltf);
    const tempBin = tempGltf.replace(".gltf", ".bin");
    if (fs.existsSync(tempBin)) fs.unlinkSync(tempBin);
  } catch {}
  if (!ok) return [];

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
    for (const gltfPath of newOrModifiedGltfs(outDir, gltfSnapshot)) {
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

// ── Helpers for tracking which glTFs were actually produced ───────────────────

/** Record current mtime for every .gltf in dir so we can detect new/overwritten files. */
function snapshotGltfMtimes(dir) {
  const snap = new Map();
  if (!fs.existsSync(dir)) return snap;
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(".gltf"))
      snap.set(f, fs.statSync(path.join(dir, f)).mtimeMs);
  }
  return snap;
}

/** Return full paths of .gltf files that are new or were modified since the snapshot. */
function newOrModifiedGltfs(dir, snapshot) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => {
      if (!f.endsWith(".gltf")) return false;
      const prev = snapshot.get(f);
      return prev === undefined || fs.statSync(path.join(dir, f)).mtimeMs > prev;
    })
    .map((f) => path.join(dir, f));
}

// ── .blend support ────────────────────────────────────────────────────────────

/**
 * Build a Blender Python script that operates on an already-open .blend scene
 * (passed as the first CLI argument to blender) and exports glTFs from it.
 */
function buildBlendBlenderScript(outDir, opts = {}) {
  const { group = false, baseName = "", texturesDir = "" } = opts;
  return `
import bpy, os
out_dir  = ${JSON.stringify(outDir)}
tex_dir  = ${JSON.stringify(texturesDir)}
os.makedirs(out_dir, exist_ok=True)

# Fix broken image paths: .blend files often store absolute paths from the
# author's machine. Build a basename → local path index and remap anything
# that can't be found at its stored path.
if tex_dir and os.path.isdir(tex_dir):
    basename_map = {}
    for f in os.listdir(tex_dir):
        if f.lower().endswith(('.png', '.jpg', '.jpeg')):
            norm = os.path.basename(f).lower().replace(' ', '_')
            basename_map[norm] = os.path.join(tex_dir, f)
    for img in bpy.data.images:
        if not img.filepath:
            continue
        abs_path = bpy.path.abspath(img.filepath)
        if os.path.exists(abs_path):
            continue
        base = os.path.basename(img.filepath).lower().replace(' ', '_')
        if base in basename_map:
            img.filepath = basename_map[base]
            img.reload()
            print(f"  Fixed image path: {base} → {basename_map[base]}")

# Ensure reasonable material defaults (blend file may have cycles-only materials).
for mat in bpy.data.materials:
    if not mat.use_nodes:
        mat.use_nodes = True
    mat.blend_method = 'OPAQUE'
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        if bsdf.inputs['Roughness'].default_value < 0.1:
            bsdf.inputs['Roughness'].default_value = 0.85

exported = []
${group ? `
out_path = os.path.join(out_dir, ${JSON.stringify(baseName)} + '.gltf')
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=out_path, check_existing=False, use_selection=False,
    export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
exported.append(out_path)
print(f"✓ Exported group: {out_path}")
` : `
all_objects = [o for o in bpy.data.objects if o.type == 'MESH' and not o.name.lower().endswith('_mc')]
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
        filepath=out_path, check_existing=False, use_selection=True,
        export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
    obj.location = saved_loc
    obj.rotation_euler = saved_rot
    exported.append(out_path)
    print(f"✓ Exported: {out_path}")
`}
print(f"Blend total: {len(exported)} file(s)")
`;
}

async function processBlendPack(blendFile, group = false) {
  const baseName = path.basename(blendFile, ".blend");
  const category = getCategory(baseName);
  const outDir = path.join(ASSETS_MODELS_DIR, category);
  fs.mkdirSync(outDir, { recursive: true });

  const script = buildBlendBlenderScript(outDir, { group, baseName, texturesDir: IMPORT_TEXTURES_DIR });
  const gltfSnapshot = snapshotGltfMtimes(outDir);
  const ok = runBlender(script, baseName, blendFile);
  if (!ok) return [];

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
    for (const gltfPath of newOrModifiedGltfs(outDir, gltfSnapshot)) {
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

// ── GLB support ───────────────────────────────────────────────────────────────

/**
 * Build a Blender Python script that imports a GLB file and exports each mesh
 * as a separate glTF. GLBs are already in glTF format so no assimp step is
 * needed — Blender's native importer handles them directly.
 */
function buildGlbBlenderScript(glbPath, outDir, opts = {}) {
  const { group = false, baseName = "" } = opts;
  return `
import bpy, os
glb_path = ${JSON.stringify(glbPath)}
out_dir  = ${JSON.stringify(outDir)}
os.makedirs(out_dir, exist_ok=True)
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete()

bpy.ops.import_scene.gltf(filepath=glb_path)

# Ensure reasonable material defaults.
for mat in bpy.data.materials:
    if not mat.use_nodes: continue
    mat.blend_method = 'OPAQUE'
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if not bsdf: continue
    if bsdf.inputs['Roughness'].default_value < 0.1:
        bsdf.inputs['Roughness'].default_value = 0.85
    bsdf.inputs['Metallic'].default_value = 0.0

exported = []
${group ? `
# Grouped export: one glTF for the whole scene.
out_path = os.path.join(out_dir, ${JSON.stringify(baseName)} + '.gltf')
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=out_path, check_existing=False, use_selection=False,
    export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
exported.append(out_path)
print(f"✓ Exported group: {out_path}")
` : `
# Per-mesh export — skip _mc variants (Unity mesh-collider duplicates).
all_objects = [o for o in bpy.data.objects if o.type == 'MESH' and not o.name.lower().endswith('_mc')]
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
        filepath=out_path, check_existing=False, use_selection=True,
        export_format='GLTF_SEPARATE', export_image_format='AUTO', export_yup=True)
    obj.location = saved_loc
    obj.rotation_euler = saved_rot
    exported.append(out_path)
    print(f"✓ Exported: {out_path}")
`}
print(f"GLB total: {len(exported)} file(s)")
`;
}

async function processGlbPack(glbFile, group = false) {
  const baseName = path.basename(glbFile, ".glb");
  const category = getCategory(baseName);
  const outDir = path.join(ASSETS_MODELS_DIR, category);
  fs.mkdirSync(outDir, { recursive: true });

  const script = buildGlbBlenderScript(glbFile, outDir, { group, baseName });
  const gltfSnapshot = snapshotGltfMtimes(outDir);
  const ok = runBlender(script, baseName);
  if (!ok) return [];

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
    for (const gltfPath of newOrModifiedGltfs(outDir, gltfSnapshot)) {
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

function runBlender(script, label, blendFile = null) {
  const scriptPath = path.join(ROOT, "uploads", "temp", `blender-${label}.py`);
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, script);

  console.log(`  Running Blender for ${label}…`);
  // .blend files are passed as the first positional argument so Blender opens
  // the scene before executing the Python script.
  const args = blendFile
    ? [blendFile, "--background", "--python-exit-code", "1", "--python", scriptPath]
    : ["--background", "--python-exit-code", "1", "--python", scriptPath];
  const result = spawnSync("blender", args, { stdio: "pipe" });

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
    console.error("❌ Blender not found in PATH. Cannot convert models.");
    process.exit(1);
  }

  const allFiles = fs.readdirSync(IMPORT_MODELS_DIR)
    .filter((f) => /\.(fbx|dae|blend|glb)$/i.test(f))
    .map((f) => path.join(IMPORT_MODELS_DIR, f))
    .sort();

  if (allFiles.length === 0) {
    console.log("✓ No FBX/DAE/BLEND/GLB files found in tools/import/models/");
    return;
  }

  const group = process.argv.includes("--group");
  if (group) {
    console.log("🗂  Group mode enabled: each pack will become a single glTF\n");
  }

  const fbxCount = allFiles.filter((f) => /\.fbx$/i.test(f)).length;
  const daeCount = allFiles.filter((f) => /\.dae$/i.test(f)).length;
  const blendCount = allFiles.filter((f) => /\.blend$/i.test(f)).length;
  const glbCount = allFiles.filter((f) => /\.glb$/i.test(f)).length;
  console.log(`📦 Found ${fbxCount} FBX + ${daeCount} DAE + ${blendCount} BLEND + ${glbCount} GLB file(s) to convert\n`);

  const newEntries = [];
  for (const file of allFiles) {
    const ext = path.extname(file).toLowerCase();
    const baseName = path.basename(file, ext);
    console.log(`\n▶ ${baseName} (${ext})`);
    const entries = ext === ".dae"
      ? await processDaePack(file, group)
      : ext === ".blend"
        ? await processBlendPack(file, group)
        : ext === ".glb"
          ? await processGlbPack(file, group)
          : await processFbxPack(file, group);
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
