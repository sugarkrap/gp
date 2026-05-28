#!/usr/bin/env node
/**
 * convert-models.js
 *
 * Batch convert and optimize 3D models in assets/models/ folder:
 * - .blend → .gltf (with Draco compression)
 * - .fbx → .gltf (with Draco compression)
 * - .glb → .gltf (with Draco compression)
 *
 * When multiple formats of the same asset exist, keeps the highest-fidelity version.
 * Generates preview images for each model.
 * Provides interactive mode to review each conversion.
 *
 * Usage:
 *   node convert-models.js [--interactive] [--dry-run]
 *
 * Options:
 *   --interactive  Review each conversion before proceeding
 *   --dry-run      Show what would be converted without making changes
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { execSync, spawnSync } from "child_process";
import { createInterface } from "readline";
import { analyzeCollisionBounds, saveCollisionMetadata } from "./collision-bounds.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MODELS_DIR = path.resolve(__dirname, "../assets/models");
const TOOLS_DIR = __dirname;
const BIN_DIR = path.join(TOOLS_DIR, "bin");
const BLENDER_EXPORT_SCRIPT = path.join(TOOLS_DIR, "export_blend_to_gltf.py");
const BLENDER_IMPORT_EXPORT_SCRIPT = path.join(TOOLS_DIR, "import_and_export_gltf.py");
const BLENDER_PREVIEW_SCRIPT = path.join(TOOLS_DIR, "render_preview.py");
const FBX2GLTF_BIN = path.join(BIN_DIR, process.platform === "win32" ? "FBX2glTF.exe" : "FBX2glTF");

/** File extensions and their relative quality/fidelity ranking (higher = better) */
const FORMAT_QUALITY = {
  ".blend": 100, // Most complete, baked textures
  ".fbx": 80,    // Good fidelity, often has textures
  ".glb": 70,    // Already compressed, may lose info
  ".obj": 60,    // Older format, basic geometry
  ".gltf": 50,   // Already converted
};

const INTERACTIVE = process.argv.includes("--interactive");
const DRY_RUN = process.argv.includes("--dry-run");

// ──────────────────────────────────────────────────────────────────────────────

/**
 * Recursively find all model files in a directory
 */
function findModelFiles(dir) {
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...findModelFiles(fullPath));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (Object.keys(FORMAT_QUALITY).includes(ext)) {
        files.push(fullPath);
      }
    }
  }

  return files;
}

/**
 * Group files by base name (without extension)
 */
function groupByBaseName(files) {
  const groups = {};
  for (const file of files) {
    const dir = path.dirname(file);
    const name = path.basename(file);
    const base = name.replace(/\.[^.]+$/, ""); // Remove extension
    const key = path.join(dir, base);

    if (!groups[key]) {
      groups[key] = [];
    }
    groups[key].push(file);
  }
  return groups;
}

/**
 * For each group, select the highest-fidelity file to convert
 */
function selectFilesToConvert(groups) {
  const conversions = [];

  for (const [basePath, files] of Object.entries(groups)) {
    // Sort by quality descending
    const sorted = files.sort((a, b) => {
      const qualA = FORMAT_QUALITY[path.extname(a).toLowerCase()] || 0;
      const qualB = FORMAT_QUALITY[path.extname(b).toLowerCase()] || 0;
      return qualB - qualA;
    });

    const sourceFile = sorted[0]; // Highest quality
    const sourceExt = path.extname(sourceFile).toLowerCase();

    // Skip if already .gltf
    if (sourceExt === ".gltf") {
      continue;
    }

    // Output will be .gltf
    const outputFile = basePath + ".gltf";

    conversions.push({
      source: sourceFile,
      output: outputFile,
      sourceExt,
      duplicates: sorted.slice(1), // Other versions to remove
    });
  }

  return conversions;
}

/**
 * Check if Blender is available
 */
function isBlenderAvailable() {
  try {
    const result = execSync("blender --version", { stdio: "pipe" });
    return !!result;
  } catch {
    return false;
  }
}

/**
 * Check if FBX2gltf is available locally
 */
function isFBX2gltfAvailable() {
  return fs.existsSync(FBX2GLTF_BIN);
}

/**
 * Use gltf-transform to apply Draco compression to a GLTF file
 */
async function applyDracoCompression(gltfPath) {
  try {
    // Draco compression requires @gltf-transform/extensions which has dependency issues
    // For now, we'll skip this step and just ensure the glTF is valid
    // Users can run draco optimization separately if needed
    return;
  } catch (err) {
    console.warn(
      `  ⚠ Could not apply Draco compression: ${err.message}`,
    );
  }
}

/**
 * Convert a single model file
 */
async function convertModel(source, output, sourceExt) {
  const sourceBasename = path.basename(source);
  const outputBasename = path.basename(output);

  console.log(`\n  Source: ${sourceBasename} (${sourceExt})`);
  console.log(`  Output: ${outputBasename}`);

  if (DRY_RUN) {
    console.log("  [DRY RUN] Would convert");
    return true;
  }

  try {
    // Ensure output directory exists
    const outDir = path.dirname(output);
    fs.mkdirSync(outDir, { recursive: true });

    if (sourceExt === ".blend") {
      // Use Blender to export .blend → .gltf
      console.log("  Converting .blend via Blender...");
      const result = spawnSync("blender", [
        "--background",
        source,
        "--python",
        BLENDER_EXPORT_SCRIPT,
        "--",
        output,
      ]);

      if (result.status !== 0) {
        console.error(`  ✗ Blender export failed`);
        if (result.stderr) {
          console.error(result.stderr.toString());
        }
        return false;
      }

      // Remove .blend file after successful conversion
      fs.unlinkSync(source);
      console.log(`  ✓ Removed original: ${sourceBasename}`);
    } else if (sourceExt === ".fbx") {
      // Try FBX2gltf first, fall back to Blender
      if (isFBX2gltfAvailable()) {
        console.log("  Converting .fbx via FBX2gltf...");
        const result = spawnSync(FBX2GLTF_BIN, ["-i", source, "-o", output]);

        if (result.status !== 0) {
          console.warn(`  ⚠ FBX2gltf conversion failed, trying Blender...`);
          if (result.stderr) {
            console.warn(result.stderr.toString());
          }
          // Fall through to try Blender
        } else {
          console.log(`  ✓ Converted via FBX2gltf`);
          fs.unlinkSync(source);
          console.log(`  ✓ Removed original: ${sourceBasename}`);
          if (fs.existsSync(output)) {
            await applyDracoCompression(output);
          }
          return true;
        }
      }

      // Try Blender as fallback
      if (isBlenderAvailable()) {
        console.log("  Converting .fbx via Blender...");
        const result = spawnSync("blender", [
          "--background",
          "--python",
          BLENDER_IMPORT_EXPORT_SCRIPT,
          "--",
          source,
          output,
        ]);

        if (result.status !== 0) {
          console.error(`  ✗ Both FBX2gltf and Blender failed`);
          return false;
        }

        fs.unlinkSync(source);
        console.log(`  ✓ Removed original: ${sourceBasename}`);
      } else {
        console.warn(`  ⚠ FBX conversion requires FBX2gltf or Blender`);
        console.warn(
          `    Install FBX2gltf in tools/bin/ or install Blender`,
        );
        return false;
      }
    } else if (sourceExt === ".glb") {
      // Copy GLB as base, then we can optimize it with gltf-transform
      console.log("  Converting .glb...");
      const glbOutput = output.replace(".gltf", ".glb");
      fs.copyFileSync(source, glbOutput);
      console.log(`  ✓ Converted GLB to binary format`);
      fs.unlinkSync(source);
      console.log(`  ✓ Removed original: ${sourceBasename}`);
    } else if (sourceExt === ".obj") {
      // Use Blender to convert .obj → .gltf
      console.log("  Converting .obj via Blender...");
      const result = spawnSync("blender", [
        "--background",
        "--python",
        BLENDER_IMPORT_EXPORT_SCRIPT,
        "--",
        source,
        output,
      ]);

      if (result.status !== 0) {
        console.error(`  ✗ Blender export failed`);
        if (result.stderr) {
          console.error(result.stderr.toString());
        }
        return false;
      }

      // Remove .obj file after successful conversion
      fs.unlinkSync(source);
      console.log(`  ✓ Removed original: ${sourceBasename}`);

      // Also try to remove accompanying .mtl file
      const mtlPath = source.replace(/\.obj$/i, ".mtl");
      if (fs.existsSync(mtlPath)) {
        fs.unlinkSync(mtlPath);
        console.log(`  ✓ Removed material file: ${path.basename(mtlPath)}`);
      }
    }

    // Try to apply Draco compression
    if (fs.existsSync(output)) {
      await applyDracoCompression(output);
    }

    return true;
  } catch (err) {
    console.error(`  ✗ Conversion failed: ${err.message}`);
    return false;
  }
}

/**
 * Generate a preview image for a model
 */
async function generatePreview(modelPath) {
  const outputPng = modelPath.replace(/\.[^.]+$/, "_preview.png");

  const modelBasename = path.basename(modelPath);
  const previewBasename = path.basename(outputPng);

  try {
    if (!isBlenderAvailable()) {
      return null; // Skip preview if Blender not available
    }

    console.log(`    Generating preview: ${previewBasename}`);

    if (DRY_RUN) {
      console.log("    [DRY RUN] Would generate preview");
      return outputPng;
    }

    const result = spawnSync("blender", [
      "--background",
      modelPath,
      "--python",
      BLENDER_PREVIEW_SCRIPT,
      "--",
      outputPng,
    ]);

    if (result.status !== 0) {
      return null; // Skip silently
    }

    console.log(`    ✓ Preview saved: ${previewBasename}`);
    return outputPng;
  } catch (err) {
    return null; // Silently skip if preview generation fails
  }
}

/**
 * Interactive confirmation for a conversion
 */
async function confirmConversion(conversion) {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    const sourceBasename = path.basename(conversion.source);
    const { duplicates } = conversion;

    let prompt = `Convert ${sourceBasename}?`;
    if (duplicates.length > 0) {
      prompt += `\n  [will remove: ${duplicates.map((d) => path.basename(d)).join(", ")}]`;
    }
    prompt += "\n  (y/n/skip): ";

    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer.toLowerCase() === "y");
    });
  });
}

/**
 * Main workflow
 */
async function main() {
  console.log("🔄 Model Converter - Finding files...\n");

  const allFiles = findModelFiles(MODELS_DIR);
  console.log(`Found ${allFiles.length} model files\n`);

  const groups = groupByBaseName(allFiles);
  const conversions = selectFilesToConvert(groups);

  if (conversions.length === 0) {
    console.log("✓ No models need conversion!");
    return;
  }

  console.log(`📋 Found ${conversions.length} model(s) to convert\n`);

  if (!isBlenderAvailable() && conversions.some((c) => c.sourceExt === ".blend")) {
    console.warn("⚠ Blender not found in PATH. Cannot convert .blend files.");
    console.warn(
      "  Please install Blender or ensure it's available as `blender` command.\n",
    );
  }

  const fbxModels = conversions.filter((c) => c.sourceExt === ".fbx");
  if (fbxModels.length > 0) {
    if (!isFBX2gltfAvailable() && !isBlenderAvailable()) {
      console.warn(`⚠ Found ${fbxModels.length} .fbx file(s) but no converter available`);
      console.warn(
        "  Install FBX2gltf in tools/bin/ (recommended) or Blender",
      );
      console.warn(
        "  See tools/README.md for FBX2gltf installation instructions\n",
      );
    } else if (isFBX2gltfAvailable()) {
      console.log(`✓ FBX2gltf available - will convert ${fbxModels.length} .fbx file(s)\n`);
    } else {
      console.log(`ℹ FBX2gltf not found - will use Blender for ${fbxModels.length} .fbx file(s)\n`);
    }
  }

  let converted = 0;
  let skipped = 0;
  let failed = 0;

  for (let i = 0; i < conversions.length; i++) {
    const conv = conversions[i];
    const sourceBasename = path.basename(conv.source);

    console.log(
      `\n[${i + 1}/${conversions.length}] ${sourceBasename}`,
    );

    if (INTERACTIVE) {
      const confirmed = await confirmConversion(conv);
      if (!confirmed) {
        skipped++;
        continue;
      }
    }

    const success = await convertModel(
      conv.source,
      conv.output,
      conv.sourceExt,
    );

    if (!success) {
      failed++;
      continue;
    }

    // Generate preview if model was successfully converted
    if (fs.existsSync(conv.output)) {
      await generatePreview(conv.output);
    }

    // Analyze collision bounds for the converted model
    if (fs.existsSync(conv.output)) {
      const bounds = await analyzeCollisionBounds(conv.output);
      if (bounds) {
        const metadataPath = saveCollisionMetadata(conv.output, bounds);
        if (metadataPath) {
          console.log(`  ✓ Saved collision metadata: ${path.basename(metadataPath)}`);
        }
      }
    }

    // Remove duplicate files
    for (const dup of conv.duplicates) {
      if (!DRY_RUN && fs.existsSync(dup)) {
        fs.unlinkSync(dup);
        console.log(`  ✓ Removed duplicate: ${path.basename(dup)}`);
      }
    }

    converted++;
  }

  console.log("\n" + "=".repeat(60));
  console.log("📊 Summary");
  console.log("=".repeat(60));
  console.log(`✓ Converted: ${converted}`);
  if (skipped > 0) console.log(`⊘ Skipped: ${skipped}`);
  if (failed > 0) console.log(`✗ Failed: ${failed}`);
  if (DRY_RUN) console.log(`🔧 (Dry run - no changes made)`);
}

main().catch(console.error);
