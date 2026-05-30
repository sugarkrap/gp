#!/usr/bin/env node
/**
 * generate-models-registry.js
 *
 * Scans assets/models/ for all .gltf files and writes
 * src/app/common/models/generated-model-objects.ts.
 *
 * Run: pnpm generate-models
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(__dirname, "../assets/models");
const OUT_FILE = path.resolve(
  __dirname,
  "../src/app/common/models/generated-model-objects.ts",
);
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

const gltfFiles = findGltfFiles(MODELS_DIR);

const entries = gltfFiles.map((rel) => {
  const modelUrl = "/models/" + rel.split(path.sep).join("/");
  const previewUrl = modelUrl.replace(/\.gltf$/, "_preview.png");
  return {
    id: toId(rel),
    name: toName(rel),
    subcategory: getSubcategory(rel.split(path.sep).join("/")),
    modelUrl,
    previewUrl,
  };
});

const lines = entries.map(
  (e) =>
    `  {\n` +
    `    id: ${JSON.stringify(e.id)},\n` +
    `    name: ${JSON.stringify(e.name)},\n` +
    `    type: "model" as const,\n` +
    `    kind: "mesh" as const,\n` +
    `    category: "static" as const,\n` +
    `    subcategory: ${JSON.stringify(e.subcategory)},\n` +
    `    defaultColor: "#ffffff",\n` +
    `    modelUrl: ${JSON.stringify(e.modelUrl)},\n` +
    `    previewUrl: ${JSON.stringify(e.previewUrl)},\n` +
    `  }`,
);

const output =
  `import { GameObject } from "./game-object.model";\n\n` +
  `/** Auto-generated — run \`pnpm generate-models\` to update. */\n` +
  `export const GENERATED_MODEL_OBJECTS: (GameObject & { previewUrl: string })[] = [\n` +
  lines.join(",\n") +
  `\n];\n`;

fs.writeFileSync(OUT_FILE, output);
console.log(`Wrote ${entries.length} models to ${path.relative(process.cwd(), OUT_FILE)}`);

// Also write objects.json for runtime API consumption.
// Only write if the file doesn't already exist, to preserve manual deletions.
if (!fs.existsSync(JSON_FILE)) {
  fs.writeFileSync(JSON_FILE, JSON.stringify(entries, null, 2) + "\n");
  console.log(`Wrote ${entries.length} models to ${path.relative(process.cwd(), JSON_FILE)}`);
} else {
  console.log(`Skipped ${path.relative(process.cwd(), JSON_FILE)} (already exists — delete it to regenerate)`);
}
