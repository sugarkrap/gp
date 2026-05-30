#!/usr/bin/env node
/**
 * extract-animations.js
 *
 * Batch-import animation FBX files from tools/import/animations/ and retarget
 * them onto the canonical Mixamo skeleton, producing animation-only glTF files
 * in assets/animations/ whose bones are named `mixamorig:*` — so every clip
 * binds by name to any character at runtime (see tools/retarget.py).
 *
 * Supports all source rigs described in tools/rigs/bone-maps.json:
 *   - Mixamo   → identity (no retarget, just FBX→glTF, clip names cleaned)
 *   - UE/UAL   → retargeted via per-bone offsets captured at a reference pose
 *   - others   → add a rig entry + bone map to bone-maps.json
 *
 * Then updates the assets/animations.json catalog.
 *
 * Prereqs: Blender on PATH, and tools/rigs/canonical-rig.gltf
 * (run `node tools/build-canonical-rig.js` once if it's missing).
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
const BONE_MAPS = path.join(ROOT, "tools", "rigs", "bone-maps.json");
const CANONICAL_RIG = path.join(ROOT, "tools", "rigs", "canonical-rig.gltf");
const RETARGET_PY = path.join(ROOT, "tools", "retarget.py");

function isBlenderAvailable() {
  try {
    return spawnSync("blender", ["--version"], { stdio: "pipe" }).status === 0;
  } catch {
    return false;
  }
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function toId(slug) {
  return "anim-" + slug;
}

function titleize(name) {
  return name.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function processFbx(fbxFile) {
  const baseName = path.basename(fbxFile, ".fbx");
  const outPath = path.join(ASSETS_ANIMATIONS_DIR, `${baseName}.gltf`);
  fs.mkdirSync(ASSETS_ANIMATIONS_DIR, { recursive: true });

  console.log(`  Retargeting ${baseName} → animations/${baseName}.gltf`);

  const result = spawnSync("blender", [
    "--background",
    "--python", RETARGET_PY,
    "--",
    "--source", fbxFile,
    "--out", outPath,
    "--bone-maps", BONE_MAPS,
    "--canonical", CANONICAL_RIG,
    "--rig", "auto",
  ], { stdio: "pipe" });

  const stdout = result.stdout ? result.stdout.toString() : "";
  if (result.status !== 0) {
    console.error(`  ✗ Blender failed for ${baseName}`);
    if (result.stderr) console.error(result.stderr.toString().split("\n").slice(-15).join("\n"));
    return null;
  }

  const line = stdout.split("\n").find((l) => l.startsWith("RESULT:"));
  if (!line) {
    console.error(`  ✗ No result from retarget for ${baseName}`);
    return null;
  }
  const { rig, identity, clips } = JSON.parse(line.slice("RESULT:".length));
  console.log(`    rig=${rig} ${identity ? "(identity)" : "(retargeted)"}, ${clips.length} clips`);

  const relPath = path.relative(path.join(ROOT, "assets"), outPath).split(path.sep).join("/");
  return {
    id: toId(slugify(baseName)),
    name: titleize(baseName),
    url: "/" + relPath,
    clips,
    sourceRig: rig,
    retargeted: !identity,
  };
}

function main() {
  if (!isBlenderAvailable()) {
    console.error("❌ Blender not found in PATH. Cannot extract animations.");
    process.exit(1);
  }
  if (!fs.existsSync(CANONICAL_RIG)) {
    console.error("❌ Canonical rig missing. Run: node tools/build-canonical-rig.js");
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
    const entry = processFbx(fbxFile);
    if (entry) newEntries.push(entry);
  }

  if (newEntries.length === 0) {
    console.log("\n✗ No animations were successfully extracted.");
    return;
  }

  let animations = [];
  try {
    animations = JSON.parse(fs.readFileSync(ANIMATIONS_FILE, "utf8"));
  } catch {
    // File may not exist yet
  }

  const added = [], updated = [];
  for (const entry of newEntries) {
    const idx = animations.findIndex((a) => a.id === entry.id);
    if (idx === -1) { animations.push(entry); added.push(entry); }
    else { animations[idx] = entry; updated.push(entry); }
  }

  fs.writeFileSync(ANIMATIONS_FILE, JSON.stringify(animations, null, 2) + "\n");

  console.log("\n" + "=".repeat(50));
  console.log("📊 Summary");
  console.log("=".repeat(50));
  console.log(`✓ Processed: ${newEntries.length}` + (added.length ? ` | added: ${added.length}` : "") + (updated.length ? ` | updated: ${updated.length}` : ""));
  for (const e of newEntries) {
    console.log(`  + ${e.name} → ${e.url} (${e.clips.length} clips, ${e.sourceRig})`);
  }
}

main();
