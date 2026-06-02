#!/usr/bin/env node
/**
 * dedup-objects.js
 *
 * One-shot cleanup for assets/objects.json: removes entries whose modelUrl
 * is already covered by another entry (keeping the last-seen / most complete
 * one), then writes the result back. Also fixes entries that are missing the
 * required type/kind/category fields.
 *
 * Run: node tools/dedup-objects.js
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE = path.join(ROOT, "assets", "objects.json");

const raw = fs.readFileSync(FILE, "utf8");
const objects = JSON.parse(raw);

const before = objects.length;

// Normalise missing fields so all entries are schema-conformant.
for (const o of objects) {
  o.type        ??= "model";
  o.kind        ??= "mesh";
  o.category    ??= "static";
  o.defaultColor ??= "#ffffff";
}

// Deduplicate by modelUrl — last entry wins (most recent import is freshest).
const byUrl = new Map();
for (const o of objects) {
  if (o.modelUrl) byUrl.set(o.modelUrl, o);
}

// Keep objects without a modelUrl (e.g. solid-color primitives) verbatim.
const noUrl = objects.filter((o) => !o.modelUrl);

const deduped = [...noUrl, ...byUrl.values()];
const after = deduped.length;

fs.writeFileSync(FILE, JSON.stringify(deduped, null, 2) + "\n");

console.log(`✓ Deduplicated objects.json`);
console.log(`  Before: ${before} entries`);
console.log(`  After:  ${after} entries  (removed ${before - after} duplicate(s))`);
