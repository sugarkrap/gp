#!/usr/bin/env node
/**
 * build-canonical-rig.js
 *
 * Generates tools/rigs/canonical-rig.gltf — the single source-of-truth Mixamo
 * skeleton that every animation is retargeted onto. Built by importing a
 * reference character FBX, deleting its mesh, and exporting the armature only.
 *
 * All character models in this project share this exact 33-bone Mixamo rig, so
 * one canonical skeleton is enough: animations baked onto it bind by name to any
 * character at runtime with no per-frame retargeting.
 *
 * Usage: node tools/build-canonical-rig.js [referenceCharacter.fbx]
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const REF_FBX = process.argv[2] ?? path.join(ROOT, "tools", "import", "models", "Character_01.fbx");
const OUT = path.join(ROOT, "tools", "rigs", "canonical-rig.gltf");

const script = `
import bpy, os
ref = ${JSON.stringify(REF_FBX)}
out = ${JSON.stringify(OUT)}
os.makedirs(os.path.dirname(out), exist_ok=True)

bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()
bpy.ops.import_scene.fbx(filepath=ref)

# Keep only the armature; drop all meshes so the rig is mesh-free.
for obj in list(bpy.data.objects):
    if obj.type == 'MESH':
        bpy.data.objects.remove(obj, do_unlink=True)

# Drop any imported actions — the canonical rig carries no animation.
for act in list(bpy.data.actions):
    bpy.data.actions.remove(act)

bpy.ops.export_scene.gltf(
    filepath=out,
    check_existing=False,
    export_format='GLTF_SEPARATE',
    export_yup=True,
    export_animations=False,
)
print("canonical rig exported:", out)
`;

const tmp = path.join(ROOT, "uploads", "temp", "build-canonical-rig.py");
fs.mkdirSync(path.dirname(tmp), { recursive: true });
fs.writeFileSync(tmp, script);

console.log(`Building canonical rig from ${path.basename(REF_FBX)} → tools/rigs/canonical-rig.gltf`);
const res = spawnSync("blender", ["--background", "--python", tmp], { stdio: "inherit" });
try { fs.unlinkSync(tmp); } catch {}

if (res.status !== 0) { console.error("✗ Blender failed"); process.exit(1); }
console.log("✓ Done");
