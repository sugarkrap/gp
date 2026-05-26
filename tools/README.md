# Model Converter Tooling

This directory contains automated tools for converting and optimizing 3D models from various formats (.blend, .fbx, .glb) into optimized glTF 2.0 format with Draco mesh compression.

## Features

- **Automatic format detection** — Scans `assets/models/` recursively for .blend, .fbx, .glb, and .gltf files
- **Smart deduplication** — When multiple formats of the same asset exist, selects the highest-fidelity version:
  - `.blend` (100 points) — Most complete, baked textures
  - `.fbx` (80 points) — Good fidelity, often has textures
  - `.glb` (70 points) — Already compressed, may lose info
  - `.gltf` (60 points) — Already converted
- **Format conversion** — Converts to standardized glTF 2.0 format for web compatibility
- **Preview generation** — Automatically renders a 512×512 preview image (`_preview.png`) for each model
- **Interactive mode** — Review each conversion before proceeding
- **Dry-run mode** — See what would be converted without making changes
- **Automatic cleanup** — Removes original files after successful conversion and removes duplicate formats

## Prerequisites

### Required

- **Node.js** 16+ (for the main converter script)
- **pnpm** or **npm** (for dependency management)

### Optional but Recommended

- **FBX2gltf** (for .fbx conversion) — Preferred method, much faster than Blender
  - Download: https://github.com/facebookincubator/FBX2glTF/releases
  - Extract `FBX2glTF.exe` to `tools/bin/` folder
  - Conversion is ~50% faster than Blender

- **Blender 3.0+** (fallback for .blend and .fbx)
  - Must be available as `blender` command in PATH
  - Download: https://www.blender.org/download/
  - Only needed if FBX2gltf is not available for .fbx files

## Installation

### Dependencies

```bash
# Dependencies are already installed in the project
# But if needed, reinstall them:
pnpm add -D @gltf-transform/core draco3dgltf
```

### FBX2gltf Setup (Recommended for .fbx files)

**Automatic Download:**

```bash
pnpm download-fbx2gltf
```

This will automatically fetch the latest FBX2gltf binary for your platform and place it in `tools/bin/`.

**Manual Download:**
See [tools/bin/README.md](./bin/README.md) for detailed manual installation instructions.

Once installed, the converter will automatically use FBX2gltf for all .fbx files (~50% faster than Blender!).

## Usage

### Basic Conversion (Dry Run)

See what would be converted without making changes:

```bash
pnpm convert-models:dry-run
```

### Convert All Models

```bash
pnpm convert-models
```

### Interactive Mode

Review each model before converting:

```bash
pnpm convert-models:interactive
```

## Scripts

### `convert-models.js`

**Main conversion orchestrator**

- Finds all model files in `assets/models/`
- Groups by base name and selects highest-quality version
- Converts via Blender (for .blend) or copies (for .glb)
- Applies Draco compression
- Generates preview images
- Removes duplicates and originals after success

**Options:**

- `--interactive` — Ask for confirmation before each conversion
- `--dry-run` — Show what would be converted without making changes

**Output:**

- `.gltf` files (with optional `.bin` and textures in separate folder)
- `_preview.png` for each model (512×512 isometric render)
- Summary of conversions, skips, and failures

### `export_blend_to_gltf.py`

**Blender Python script**

- Called by Blender in headless mode: `blender --background file.blend --python export_blend_to_gltf.py -- output.gltf`
- Exports with Draco-compatible settings
- Preserves materials and textures
- Outputs separate .gltf, .bin, and texture files

### `render_preview.py`

**Blender Python script for preview generation**

- Called by Blender in headless mode: `blender --background file.blend --python render_preview.py -- output.png`
- Sets up isometric camera angle
- Adds key and fill lighting
- Renders 512×512 PNG preview
- Uses Cycles for high-quality output

## Workflow Example

1. **Prepare your assets** — Place all model files in `assets/models/` (subdirectories are supported)

2. **Preview conversions** — See what will be converted:

   ```bash
   pnpm convert-models:dry-run
   ```

3. **Interactively convert** — Review each one:

   ```bash
   pnpm convert-models:interactive
   ```

4. **Auto-convert** — Let it run to completion:

   ```bash
   pnpm convert-models
   ```

5. **Check results** — Look for:
   - `.gltf` files in the same directory as originals
   - `_preview.png` images for editor preview UI
   - Original files removed after successful conversion

## Output Structure

```
assets/models/
├── Shacks Shanties Sheds and Gantries 0001/
│   ├── Barrel.gltf          ← Converted from .blend
│   ├── Barrel.bin
│   ├── Barrel_preview.png   ← Preview image
│   ├── Chainlink Fence.gltf
│   ├── Chainlink Fence.bin
│   ├── Chainlink Fence_preview.png
│   └── [textures...].png
├── Cones & Barriers/
│   ├── Cones/
│   │   ├── Construction_cone.gltf    ← Kept highest-quality (was .fbx)
│   │   ├── Construction_cone.bin
│   │   ├── Construction_cone_preview.png
│   │   └── [.fbx and .glb removed]
│   └── ...
├── barrel.gltf              ← Converted from .glb
├── barrel.bin
├── barrel_preview.png
└── ...
```

## Troubleshooting

### Blender not found

If you see: `⚠ Blender not found in PATH. Cannot convert .blend files.`

**Solution:**

1. Install Blender from https://www.blender.org/download/
2. Ensure it's in your system PATH, or
3. Create a symlink: `ln -s /path/to/blender blender` in your PATH

### Conversion failed

Check the error message for:

- **FBX → glTF**: Requires Blender or FBX2gltf external tool
- **Memory issues**: Large models may fail; try one-by-one with `--interactive`
- **Texture not found**: Blender may not find relative texture paths; ensure textures are colocated

### Draco compression errors

If Draco fails to apply but glTF was created, the model will still be valid (just uncompressed). This is not fatal.

## Performance Notes

- **Conversion time**: 5-30 seconds per model (depends on complexity and format)
- **File format**: Output is standard glTF 2.0 (compatible with Three.js, Babylon.js, etc.)
- **Optional optimization**: Draco mesh compression can be applied separately for 30-70% file size reduction

For a full batch of 92 models: ~2-4 hours depending on machine specs and whether Blender is installed.

## Future Enhancements

- Support for additional formats (.obj, .usdz, .ply)
- Multi-threaded batch conversion
- Custom Draco compression levels
- Automatic LOD generation (multiple detail levels)
- Texture optimization (resizing, compression)
- Metadata extraction (bounds, vertex count, material info)

## License

These tools are part of the Portail project.
