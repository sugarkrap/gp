#!/usr/bin/env node
/**
 * sync-catalog.js
 *
 * Adds entries for any .gltf file in assets/models/ that has no matching entry
 * in assets/objects.json. Existing entries are never touched.
 *
 * Usage: node tools/sync-catalog.js
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(__dirname, "../assets/models");
const JSON_FILE = path.resolve(__dirname, "../assets/objects.json");

function findGltfFiles(dir, base = dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findGltfFiles(full, base));
    } else if (entry.isFile() && entry.name.endsWith(".gltf")) {
      results.push(path.relative(base, full));
    }
  }
  return results.sort();
}

function getSubcategory(relPath) {
  const parts = relPath.split("/");
  if (parts.length === 1) return inferRootSubcategory(parts[0]);
  const top = parts[0];
  if (/^Car\s+\d+$/i.test(top)) return "vehicles";
  if (top === "Cones & Barriers") return parts[1].toLowerCase().replace(/\s+/g, "-");
  if (top.startsWith("Shacks")) return "shacks";
  return top.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function inferRootSubcategory(filename) {
  const n = filename.toLowerCase();
  if (n.includes("building")) return "buildings";
  if (n.includes("barrier") || n.includes("cone") || n.includes("bollard")) return "barriers";
  if (n.includes("car") || n.includes("suv")) return "vehicles";
  if (
    n.includes("chair") ||
    n.includes("couch") ||
    n.includes("fridge") ||
    n.includes("shelf") ||
    n.includes("vase") ||
    n.includes("mattress")
  )
    return "furniture";
  return "props";
}

function toId(relPath) {
  return (
    "obj-model-" +
    relPath
      .replace(/\.gltf$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
  );
}

function toName(relPath) {
  return path
    .basename(relPath, ".gltf")
    .replace(/[-_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const existing = JSON.parse(fs.readFileSync(JSON_FILE, "utf8"));
const existingUrls = new Set(existing.map((e) => e.modelUrl));

const gltfFiles = findGltfFiles(MODELS_DIR);

const newEntries = [];
for (const rel of gltfFiles) {
  const modelUrl = "/models/" + rel.split(path.sep).join("/");
  if (existingUrls.has(modelUrl)) continue;
  newEntries.push({
    id: toId(rel),
    name: toName(rel),
    type: "model",
    kind: "mesh",
    category: "static",
    subcategory: getSubcategory(rel.split(path.sep).join("/")),
    defaultColor: "#ffffff",
    modelUrl,
    previewUrl: modelUrl.replace(/\.gltf$/, "_preview.png"),
  });
}

if (newEntries.length === 0) {
  console.log("✓ Catalog is already up to date — no missing entries.");
  process.exit(0);
}

fs.writeFileSync(JSON_FILE, JSON.stringify([...existing, ...newEntries], null, 2) + "\n");
console.log(`Added ${newEntries.length} new catalog entry/entries:`);
for (const e of newEntries) {
  console.log(`  + ${e.name}  (${e.modelUrl})`);
}
