#!/usr/bin/env node
/**
 * generate-collision.js
 *
 * Scans assets/models/ for .gltf files that are missing a .collision.json
 * and generates the missing metadata.
 *
 * Usage:
 *   node tools/generate-collision.js           # only missing
 *   node tools/generate-collision.js --all     # regenerate all
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { analyzeCollisionBounds, saveCollisionMetadata } from "./collision-bounds.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(__dirname, "../assets/models");
const REGENERATE_ALL = process.argv.includes("--all");

function findGltfFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findGltfFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".gltf")) {
      results.push(full);
    }
  }
  return results;
}

const gltfFiles = findGltfFiles(MODELS_DIR);

const targets = REGENERATE_ALL
  ? gltfFiles
  : gltfFiles.filter((f) => !fs.existsSync(f.replace(/\.gltf$/, ".collision.json")));

if (targets.length === 0) {
  console.log("✓ All models already have collision data.");
  process.exit(0);
}

console.log(`Generating collision data for ${targets.length} model(s)...\n`);

let ok = 0;
let skipped = 0;

for (const gltfPath of targets) {
  const label = path.relative(MODELS_DIR, gltfPath);
  const bounds = await analyzeCollisionBounds(gltfPath);
  if (bounds) {
    saveCollisionMetadata(gltfPath, bounds);
    console.log(`  ✓ ${label}`);
    ok++;
  } else {
    console.log(`  ⚠ ${label} — no mesh bounds found, skipped`);
    skipped++;
  }
}

console.log(`\nDone: ${ok} generated, ${skipped} skipped.`);
