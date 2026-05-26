# FBX2gltf Binary Installation

This directory should contain the FBX2gltf executable for your platform.

## How to Install

### Option 1: Automatic Download (Recommended)

```bash
cd .. && pnpm download-fbx2gltf
```

### Option 2: Manual Download

#### Windows

1. Visit: https://github.com/facebookincubator/FBX2glTF/releases
2. Download the latest `FBX2glTF-v*-win64.exe`
3. Place it in this directory and rename to `FBX2glTF.exe`
4. Test: Open PowerShell and run: `.\FBX2glTF.exe --version`

#### macOS

1. Visit: https://github.com/facebookincubator/FBX2glTF/releases
2. Download the latest `FBX2glTF-v*-macos.zip`
3. Extract to this directory
4. Make executable: `chmod +x FBX2glTF`
5. Test: Run: `./FBX2glTF --version`

#### Linux

1. Visit: https://github.com/facebookincubator/FBX2glTF/releases
2. Download the latest `FBX2glTF-v*-linux.zip`
3. Extract to this directory
4. Make executable: `chmod +x FBX2glTF`
5. Test: Run: `./FBX2glTF --version`

## Verification

Once installed, the model converter will automatically detect it and show:

```
✓ FBX2gltf available - will convert X .fbx file(s)
```

## Why FBX2gltf?

FBX2gltf is a specialized tool for converting FBX files to glTF format:

- **Fast**: ~50% faster than Blender
- **Reliable**: Official tool from Meta
- **Standalone**: No need to launch Blender for FBX conversion
- **Lightweight**: Single executable, no dependencies

## Direct Links

- **Latest Release**: https://github.com/facebookincubator/FBX2glTF/releases/latest
- **Project**: https://github.com/facebookincubator/FBX2glTF
