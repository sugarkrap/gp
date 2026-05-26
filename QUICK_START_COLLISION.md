# Model Conversion & Collision Bounds - Quick Start Guide

## One-Command Model Processing

To convert all models in `assets/models/` and automatically generate collision bounds:

```bash
pnpm convert-models
```

This single command:

1. ✅ Scans for `.blend`, `.fbx`, `.glb`, `.obj`, `.gltf` files
2. ✅ Selects the highest-quality version of each model
3. ✅ Converts to optimized `.gltf` format
4. ✅ **NEW**: Generates collision bounds (`.collision.json`)
5. ✅ Removes duplicate lower-quality source files
6. ✅ Optionally creates preview images

## What Gets Generated

For each model processed, you'll get:

```
assets/models/my_building.gltf              ← Optimized 3D model
assets/models/my_building.bin               ← Binary data
assets/models/my_building.collision.json    ← Physics metadata (NEW!)
assets/models/my_building.png               ← Preview image (if Blender installed)
```

## Using Collision Bounds in Your Game

### Option 1: Simple Distance Check

```typescript
import { CollisionBoundsLoader } from "./three/collision-bounds-loader";

const bounds = await CollisionBoundsLoader.loadBounds("models/my_model.gltf");
const distance = bounds.distanceToPoint(playerPosition);

if (distance < 5) {
  console.log("Player is close!");
}
```

### Option 2: Point-in-Bounds Test

```typescript
if (bounds.containsPoint(playerPosition)) {
  console.log("Player is inside the collision volume");
}
```

### Option 3: Box-to-Box Collision

```typescript
if (bounds1.intersectsAABB(bounds2)) {
  console.log("Objects are colliding!");
}
```

### Option 4: Sphere Collision

```typescript
if (bounds.intersectsSphere(boundingSphere)) {
  console.log("Sphere overlaps with model bounds");
}
```

## Collision Data Structure

Each `.collision.json` contains all these shapes (pick what you need):

```typescript
{
  // Axis-Aligned Bounding Box
  "bounds": { "min": {...}, "max": {...} },
  "center": { "x": 0, "y": 1, "z": 0 },
  "size": { "x": 2, "y": 3, "z": 2 },

  // Bounding Sphere (for distance/radius checks)
  "boundingSphere": {
    "center": { "x": 0, "y": 1, "z": 0 },
    "radius": 2.5
  },

  // Capsule (for character collision)
  "capsule": {
    "center": { "x": 0, "y": 1, "z": 0 },
    "radius": 0.5,
    "height": 2
  },

  // Half-extents for Oriented Bounding Box
  "boundingBox": {
    "center": { "x": 0, "y": 1, "z": 0 },
    "halfExtents": { "x": 1, "y": 1.5, "z": 1 }
  }
}
```

## Three.js Integration

Create Box/Sphere helpers from collision bounds:

```typescript
// Get Three.js Box3 for raycasting or visualization
const box3 = bounds.getBox3();

// Get Three.js Sphere for distance-based effects
const sphere = bounds.getSphere();

// Visualize collision bounds (debug mode)
const helper = new THREE.BoxHelper(object3d, 0xff0000);
scene.add(helper);
```

## Conversion Options

### Preview what will be converted (no changes)

```bash
pnpm convert-models:dry-run
```

### Review each conversion interactively

```bash
pnpm convert-models:interactive
```

### Just convert (no questions asked)

```bash
pnpm convert-models
```

## Troubleshooting

### "Collision metadata not found"

- Model may not have valid geometry or meshes
- Verify the `.gltf` file exists and is valid
- Re-run `pnpm convert-models` to regenerate metadata

### Models not converting

- Ensure Blender is installed for `.blend` and `.obj` files
- Or download FBX2gltf: `pnpm download-fbx2gltf`
- Check `pnpm convert-models:dry-run` output for details

### Performance concerns

- All collision bounds are **pre-computed** (no runtime overhead)
- Collision tests use simple box/sphere math (O(1) performance)
- Load bounds lazily on-demand to reduce memory

## Complete Example

```typescript
import {
  CollisionBoundsLoader,
  CollisionBounds,
} from "./three/collision-bounds-loader";
import * as THREE from "three";

async function setupCollisions(scene: THREE.Scene) {
  // Load collision data
  const bounds = await CollisionBoundsLoader.loadBounds("models/building.gltf");

  if (!bounds) {
    console.warn("No collision data found");
    return;
  }

  // Use for gameplay logic
  const isPlayerInBuilding = bounds.containsPoint(player.position);

  // Or check distance to nearest building
  const distanceToBuilding = bounds.distanceToPoint(player.position);
  if (distanceToBuilding < 10) {
    activateProximityUI();
  }

  // Debug visualization (optional)
  const box3 = bounds.getBox3();
  if (box3) {
    const helper = new THREE.BoxHelper(new THREE.Object3D(), 0xff0000);
    scene.add(helper);
  }
}

// In your game loop
setupCollisions(scene);
```

---

That's it! Just run `pnpm convert-models` and start using collision bounds in your game.
