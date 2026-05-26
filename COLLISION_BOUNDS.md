# Collision Bounds System

## Overview

The collision bounds system automatically generates and manages physics metadata for converted 3D models. When models are converted from `.blend`, `.fbx`, `.glb`, or `.obj` formats to `.gltf`, the converter analyzes the geometry and generates collision bounds data.

## Features

### Automatic Bounds Generation

During model conversion (`pnpm convert-models`), the system:

1. Analyzes the converted glTF model geometry
2. Extracts bounding box information from all mesh primitives
3. Generates multiple collision shape representations
4. Saves metadata to a `.collision.json` file alongside the model

### Multiple Collision Shapes

For each model, the system generates:

- **AABB** (Axis-Aligned Bounding Box): Simple box collision

  ```json
  {
    "bounds": {
      "min": { "x": -1, "y": -1, "z": -1 },
      "max": { "x": 1, "y": 1, "z": 1 }
    },
    "boundingBox": {
      "center": { "x": 0, "y": 0, "z": 0 },
      "halfExtents": { "x": 1, "y": 1, "z": 1 }
    }
  }
  ```

- **Bounding Sphere**: For quick distance/radius checks

  ```json
  {
    "boundingSphere": {
      "center": { "x": 0, "y": 0, "z": 0 },
      "radius": 1.73
    }
  }
  ```

- **Capsule**: For character/player collision (cylinder + hemispheres)
  ```json
  {
    "capsule": {
      "center": { "x": 0, "y": 0, "z": 0 },
      "radius": 1,
      "height": 2
    }
  }
  ```

## Usage in Game Engine

### Loading Collision Bounds

```typescript
import {
  CollisionBoundsLoader,
  CollisionBounds,
} from "./collision-bounds-loader";

// Load bounds for a model
const bounds = await CollisionBoundsLoader.loadBounds(
  "models/building_01.gltf",
);

if (bounds) {
  console.log("Bounds loaded:", bounds.center, bounds.size);
}
```

### Collision Detection

```typescript
// Point-in-bounds test
if (bounds.containsPoint(playerPosition)) {
  console.log("Player inside collision volume");
}

// Distance check
const distance = bounds.distanceToPoint(playerPosition);
if (distance < 5) {
  console.log("Player is close to object");
}

// AABB vs AABB collision
if (bounds1.intersectsAABB(bounds2)) {
  console.log("Objects are colliding");
}

// AABB vs Sphere collision
if (bounds.intersectsSphere(sphere)) {
  console.log("Sphere is inside/colliding with bounds");
}
```

### Creating Three.js Helpers

```typescript
// Get Box3 for raycasting or visualization
const box3 = bounds.getBox3();

// Get Sphere for distance-based effects
const sphere = bounds.getSphere();

// Get bounding radius
const radius = bounds.getRadius();
```

## Generated Files

For each converted model, you'll find:

```
assets/models/
├── my_model.gltf              (converted geometry)
├── my_model.bin               (binary data)
├── my_model.collision.json    (NEW: collision metadata)
└── my_model.png               (preview image, if Blender is available)
```

## Example Collision Bounds File

```json
{
  "bounds": {
    "min": { "x": -2.5, "y": 0, "z": -1.8 },
    "max": { "x": 2.5, "y": 4.2, "z": 1.8 }
  },
  "center": { "x": 0, "y": 2.1, "z": 0 },
  "size": { "x": 5, "y": 4.2, "z": 3.6 },
  "boundingBox": {
    "center": { "x": 0, "y": 2.1, "z": 0 },
    "halfExtents": { "x": 2.5, "y": 2.1, "z": 1.8 }
  },
  "boundingSphere": {
    "center": { "x": 0, "y": 2.1, "z": 0 },
    "radius": 3.84
  },
  "capsule": {
    "center": { "x": 0, "y": 2.1, "z": 0 },
    "radius": 1.8,
    "height": 4.2
  }
}
```

## Integration with Three.js Scene

To add collision bounds visualization to your game:

```typescript
import {
  BoxHelper,
  SphereGeometry,
  LineBasicMaterial,
  LineSegments,
} from "three";

// Visualize AABB (debug mode)
const aabbBox = new BoxHelper(obj3d, 0x00ff00);
scene.add(aabbBox);

// Or use loaded bounds
const box3 = bounds.getBox3();
if (box3) {
  const aabbHelper = new BoxHelper(obj3d, 0xff0000);
  aabbHelper.setFromObject(obj3d);
  scene.add(aabbHelper);
}

// Visualize bounding sphere
const sphere = bounds.getSphere();
if (sphere) {
  const sphereGeo = new SphereGeometry(sphere.radius, 16, 16);
  const sphereMat = new LineBasicMaterial({ color: 0x0000ff });
  const sphereHelper = new LineSegments(sphereGeo, sphereMat);
  sphereHelper.position.copy(sphere.center);
  scene.add(sphereHelper);
}
```

## Performance Considerations

- **AABB tests** are fastest (O(1) constant time)
- **Sphere tests** are good for distance-based effects
- **Capsule tests** useful for character/player collision
- Collision bounds are **auto-generated at conversion time** — no runtime computation needed
- Load collision data lazily (on-demand) to reduce initial memory footprint

## Conversion Script Changes

The `tools/convert-models.js` script now:

1. Converts models to .gltf
2. Generates preview images (if Blender available)
3. **NEW**: Analyzes geometry and saves collision bounds
4. Removes duplicate source files

All in one step:

```bash
pnpm convert-models           # Full conversion with collision analysis
pnpm convert-models:dry-run   # Preview what will be converted
pnpm convert-models:interactive # Review each conversion before proceeding
```

## Troubleshooting

### Collision bounds not generated

- Ensure the glTF file contains valid mesh primitives with POSITION accessors
- Check that the model was successfully converted (output file exists)
- Look for warnings in the console during conversion

### Missing collision metadata for some models

- Models with no geometry/meshes will not generate bounds
- Re-run conversion with `pnpm convert-models` to regenerate missing metadata

### Bounds seem incorrect

- Verify the original model in a glTF viewer
- Check the `.collision.json` file contents
- Ensure the model wasn't scaled unexpectedly during conversion
