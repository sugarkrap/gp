#!/usr/bin/env node
/**
 * sync-textures.js
 *
 * Scans assets/textures/ for texture sets (subdirectories containing PBR maps)
 * and adds missing entries to assets/textures.json.
 * Existing entries are never modified.
 *
 * Usage: node tools/sync-textures.js
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEXTURES_DIR = path.resolve(__dirname, "../assets/textures");
const JSON_FILE = path.resolve(__dirname, "../assets/textures.json");

// Candidates for each map slot, in priority order.
const COLOR_SUFFIXES      = ["_Color.jpg", "_Color.png", "_Diffuse.jpg", "_Diffuse.png", "_BaseColor.jpg", "_BaseColor.png"];
const NORMAL_SUFFIXES     = ["_NormalGL.jpg", "_NormalGL.png", "_Normal.jpg", "_Normal.png"];
const ROUGHNESS_SUFFIXES  = ["_Roughness.jpg", "_Roughness.png"];

function findMap(dir, files, suffixes) {
  for (const suffix of suffixes) {
    const match = files.find((f) => f.endsWith(suffix));
    if (match) return "/textures/" + path.basename(dir) + "/" + match;
  }
  return undefined;
}

function toId(dirName) {
  return "tex-" + dirName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function toName(dirName) {
  // "Ground034_1K-JPG" → "Ground034 1K"
  return dirName
    .replace(/[-_](JPG|PNG|JPEG|1K|2K|4K|8K)$/gi, "")
    .replace(/[-_]+/g, " ")
    .trim();
}

// Load or initialise the catalog.
const existing = fs.existsSync(JSON_FILE)
  ? JSON.parse(fs.readFileSync(JSON_FILE, "utf8"))
  : [];

const existingIds = new Set(existing.map((e) => e.id));

// Scan subdirectories only — loose files (waternormals.jpg etc.) are skipped.
const dirs = fs.readdirSync(TEXTURES_DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name);

const newEntries = [];

for (const dirName of dirs) {
  const id = toId(dirName);
  if (existingIds.has(id)) continue;

  const dirPath = path.join(TEXTURES_DIR, dirName);
  const files = fs.readdirSync(dirPath);

  const url         = findMap(dirPath, files, COLOR_SUFFIXES);
  const normalUrl   = findMap(dirPath, files, NORMAL_SUFFIXES);
  const roughnessUrl = findMap(dirPath, files, ROUGHNESS_SUFFIXES);

  // Skip dirs with no recognisable color map.
  if (!url) continue;

  newEntries.push({
    id,
    name: toName(dirName),
    color: "#888888",
    url,
    ...(normalUrl    && { normalUrl }),
    ...(roughnessUrl && { roughnessUrl }),
  });
}

if (newEntries.length === 0) {
  console.log("✓ Texture catalog is already up to date — no missing entries.");
  process.exit(0);
}

fs.writeFileSync(JSON_FILE, JSON.stringify([...existing, ...newEntries], null, 2) + "\n");
console.log(`Added ${newEntries.length} new texture entry/entries:`);
for (const e of newEntries) {
  console.log(`  + ${e.name}  (${e.url})`);
}
