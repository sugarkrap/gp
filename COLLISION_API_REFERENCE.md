# Collision Bounds System - Architecture & API Reference

## System Overview

```
Asset Pipeline:
    .blend/.fbx/.glb/.obj files
         ↓
    tools/convert-models.js
         ↓
    [Conversion to .gltf]
         ↓
    tools/collision-bounds.js ← NEW
         ↓
    [Geometry analysis]
         ↓
    Model.collision.json ← NEW
         ↓
    Game Engine
         ↓
    src/app/three/collision-bounds-loader.ts
         ↓
    [Runtime collision queries]
```

## File Structure

```
portail/
├── assets/models/
│   ├── building_01.gltf              (converted model)
│   ├── building_01.bin               (binary geometry)
│   ├── building_01.collision.json    (NEW collision metadata)
│   ├── building_01.png               (preview image, optional)
│   └── ... (repeat for each model)
├── tools/
│   ├── convert-models.js             (main orchestrator)
│   ├── collision-bounds.js           (NEW bounds analysis)
│   ├── export_blend_to_gltf.py       (Blender script)
│   ├── render_preview.py             (preview renderer)
│   └── bin/                          (FBX2gltf binary)
└── src/app/three/
    ├── collision-bounds-loader.ts    (NEW game API)
    └── ... (other Three.js services)
```

---

## Collision Bounds Module - tools/collision-bounds.js

### Functions

#### `analyzeCollisionBounds(gltfPath): Promise<BoundsData|null>`

Analyzes a glTF file and extracts collision bounds from mesh geometry.

**Parameters:**

- `gltfPath` (string) - Path to .gltf file

**Returns:**

- `Promise<BoundsData>` - Collision bounds object or null if analysis fails

**Algorithm:**

1. Read .gltf JSON file
2. Iterate through all meshes
3. For each mesh primitive, get POSITION accessor
4. Extract min/max values from accessor
5. Compute derived bounds (sphere, capsule)
6. Return complete bounds object

**Example:**

```javascript
const bounds = await analyzeCollisionBounds("./models/box.gltf");
if (bounds) {
  console.log(bounds.bounds.min); // { x: -1, y: -1, z: -1 }
  console.log(bounds.boundingSphere); // { center: {...}, radius: 1.73 }
}
```

#### `saveCollisionMetadata(modelPath, bounds): string|void`

Saves collision bounds to a .collision.json file.

**Parameters:**

- `modelPath` (string) - Path to the model file
- `bounds` (BoundsData) - Bounds object from analyzeCollisionBounds

**Returns:**

- `string` - Path to saved collision file
- `undefined` - If save failed

**Example:**

```javascript
const path = saveCollisionMetadata("./models/box.gltf", bounds);
// Creates: ./models/box.collision.json
```

---

## Game Engine Integration - src/app/three/collision-bounds-loader.ts

### CollisionBoundsLoader Class

Static utility class for loading collision metadata.

#### `static async loadBounds(modelPath): Promise<CollisionBounds|null>`

Async loader for collision metadata files.

**Parameters:**

- `modelPath` (string) - Path to model (e.g., "models/building.gltf")

**Returns:**

- `Promise<CollisionBounds>` - Wrapper object with collision methods
- `Promise<null>` - If metadata file not found or invalid

**Example:**

```typescript
const bounds = await CollisionBoundsLoader.loadBounds("models/building.gltf");
if (bounds) {
  // Use bounds...
}
```

#### `static createBox3(bounds): THREE.Box3`

Creates a Three.js Box3 from bounds data.

**Returns:**

- `THREE.Box3` - Bounding box for raycasting/visualization

#### `static createSphere(bounds): THREE.Sphere`

Creates a Three.js Sphere from bounds data.

**Returns:**

- `THREE.Sphere` - Bounding sphere for distance checks

---

### CollisionBounds Class

Wrapper class providing collision detection and geometry queries.

#### Constructor

```typescript
new CollisionBounds(boundsData: BoundsData)
```

Wraps raw bounds data and provides typed accessors.

#### Point Testing

##### `containsPoint(point: THREE.Vector3): boolean`

Test if a point is inside the AABB.

```typescript
if (bounds.containsPoint(player.position)) {
  console.log("Player inside collision volume");
}
```

##### `distanceToPoint(point: THREE.Vector3): number`

Get distance from point to bounds center.

```typescript
const dist = bounds.distanceToPoint(player.position);
if (dist < 5) {
  activateProximity();
}
```

#### Geometry Access

##### `getRadius(): number`

Get bounding sphere radius.

```typescript
const radius = bounds.getRadius(); // e.g., 2.5
```

##### `getBox3(): THREE.Box3|null`

Get Three.js Box3 for raycasting.

```typescript
const box = bounds.getBox3();
raycaster.ray.intersectBox(box, intersectionPoint);
```

##### `getSphere(): THREE.Sphere|null`

Get Three.js Sphere.

```typescript
const sphere = bounds.getSphere();
// Use for particle systems, sound ranges, etc.
```

#### Collision Detection

##### `intersectsAABB(other: CollisionBounds): boolean`

Test AABB-to-AABB collision.

```typescript
if (bounds1.intersectsAABB(bounds2)) {
  console.log("Objects colliding");
}
```

**Performance:** O(1) - Very fast

##### `intersectsSphere(sphere: THREE.Sphere): boolean`

Test AABB-to-Sphere collision.

```typescript
if (bounds.intersectsSphere(explosionSphere)) {
  takeDamage();
}
```

**Performance:** O(1) - Very fast

---

## Data Structures

### BoundsData (from .collision.json)

```typescript
interface BoundsData {
  bounds: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
  };
  center: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  boundingBox: {
    center: { x: number; y: number; z: number };
    halfExtents: { x: number; y: number; z: number };
  };
  boundingSphere: {
    center: { x: number; y: number; z: number };
    radius: number;
  };
  capsule: {
    center: { x: number; y: number; z: number };
    radius: number;
    height: number;
  };
}
```

---

## Usage Patterns

### Pattern 1: Simple Proximity Check

```typescript
const bounds = await CollisionBoundsLoader.loadBounds("models/goal.gltf");
const distance = bounds.distanceToPoint(player.position);

if (distance < 2) {
  // Player reached goal
  winGame();
}
```

### Pattern 2: Point-in-Volume Detection

```typescript
const bounds = await CollisionBoundsLoader.loadBounds("models/trigger.gltf");

// In game loop
if (bounds.containsPoint(player.position)) {
  activateTrigger();
}
```

### Pattern 3: Collision Between Objects

```typescript
const bounds1 = await CollisionBoundsLoader.loadBounds("models/obj1.gltf");
const bounds2 = await CollisionBoundsLoader.loadBounds("models/obj2.gltf");

if (bounds1.intersectsAABB(bounds2)) {
  handleCollision(obj1, obj2);
}
```

### Pattern 4: Area-of-Effect Detection

```typescript
const damageRadius = new THREE.Sphere(explosionCenter, 10);
const buildingBounds = await CollisionBoundsLoader.loadBounds(
  "models/building.gltf",
);

if (buildingBounds.intersectsSphere(damageRadius)) {
  takeBuildingDamage();
}
```

### Pattern 5: Debug Visualization

```typescript
const bounds = await CollisionBoundsLoader.loadBounds("models/building.gltf");

// Visualize bounding box
const box3 = bounds.getBox3();
if (box3) {
  const helper = new THREE.Box3Helper(box3, 0xff0000);
  scene.add(helper);
}

// Visualize bounding sphere
const sphere = bounds.getSphere();
if (sphere) {
  const geometry = new THREE.SphereGeometry(sphere.radius, 16, 16);
  const material = new THREE.WireframeLineBasicMaterial({ color: 0x0000ff });
  const sphereHelper = new THREE.Mesh(geometry, material);
  sphereHelper.position.copy(sphere.center);
  scene.add(sphereHelper);
}
```

---

## Performance Considerations

### Memory

- **Typical .collision.json file size:** 400-600 bytes
- **CollisionBounds instance:** ~500 bytes (includes Three.js objects)
- **Load all models:** For 100 models, ~50KB total

### Computation

| Operation              | Time | Notes                          |
| ---------------------- | ---- | ------------------------------ |
| Load .collision.json   | <1ms | Async file fetch + JSON parse  |
| Create CollisionBounds | <1ms | Wraps data in Three.js objects |
| containsPoint()        | O(1) | Simple comparison              |
| distanceToPoint()      | O(1) | Distance formula               |
| intersectsAABB()       | O(1) | 6 comparisons                  |
| intersectsSphere()     | O(1) | Closest point + distance       |

### Optimization Tips

- Load collision bounds **asynchronously** on-demand
- Cache loaded bounds if testing same model repeatedly
- Use **simpler shapes** (AABB) when possible
- Use **sphere tests** for rough proximity
- Use **AABB tests** for precise collision
- Avoid creating new Vector3 objects in hot paths

---

## Integration with Conversion Pipeline

The conversion process now includes three steps:

```javascript
// In tools/convert-models.js main loop
for (const conversion of conversions) {
  // Step 1: Convert model to glTF
  const success = await convertModel(source, output, ext);

  if (success) {
    // Step 2: Generate preview image
    await generatePreview(output);

    // Step 3: NEW - Analyze collision bounds
    const bounds = await analyzeCollisionBounds(output);
    if (bounds) {
      saveCollisionMetadata(output, bounds);
      console.log(`✓ Saved collision metadata: ${basename}`);
    }
  }
}
```

---

## Extending the System

### Adding Custom Collision Shapes

To add new collision shapes, extend `CollisionBounds`:

```typescript
// Add to collision-bounds-loader.ts
export class CollisionBounds {
  // ... existing code ...

  // Custom convex hull (requires external library)
  getConvexHull(): ConvexHull | null {
    if (!this.raw.convexHull) return null;
    return createConvexHullFromPoints(this.raw.convexHull.points);
  }

  // Cylinder collision
  intersectsCylinder(cylinder: Cylinder): boolean {
    // Custom cylinder test implementation
  }
}
```

### Storing Custom Metadata

Extend .collision.json with additional data:

```json
{
  "bounds": { ... },
  "custom": {
    "destructible": true,
    "physicsMaterial": "concrete",
    "soundType": "metal"
  }
}
```

Then access in game:

```typescript
const bounds = new CollisionBounds(data);
const isDestructible = bounds.raw.custom?.destructible;
```

---

## Error Handling

### Common Issues

**Issue:** "Collision bounds not found"

- **Cause:** .collision.json file doesn't exist
- **Solution:** Run `pnpm convert-models` to regenerate
- **Prevention:** Check fetch response in LoadBounds

**Issue:** "Invalid collision data"

- **Cause:** Corrupted .collision.json file
- **Solution:** Delete .collision.json and regenerate
- **Prevention:** Validate JSON structure on load

**Issue:** "Bounds seem wrong"

- **Cause:** Original model has unusual scaling
- **Solution:** Check original model in glTF viewer
- **Prevention:** Normalize model scale before conversion

---

## API Summary

| Class                 | Method           | Parameters             | Returns                  | Purpose                |
| --------------------- | ---------------- | ---------------------- | ------------------------ | ---------------------- |
| CollisionBoundsLoader | loadBounds       | modelPath: string      | Promise<CollisionBounds> | Async load metadata    |
| CollisionBoundsLoader | createBox3       | bounds: BoundsData     | Box3                     | Create Three.js box    |
| CollisionBoundsLoader | createSphere     | bounds: BoundsData     | Sphere                   | Create Three.js sphere |
| CollisionBounds       | containsPoint    | point: Vector3         | boolean                  | Point-in-AABB test     |
| CollisionBounds       | distanceToPoint  | point: Vector3         | number                   | Distance to center     |
| CollisionBounds       | getRadius        | —                      | number                   | Sphere radius          |
| CollisionBounds       | getBox3          | —                      | Box3                     | Three.js Box3          |
| CollisionBounds       | getSphere        | —                      | Sphere                   | Three.js Sphere        |
| CollisionBounds       | intersectsAABB   | other: CollisionBounds | boolean                  | AABB collision         |
| CollisionBounds       | intersectsSphere | sphere: Sphere         | boolean                  | Sphere collision       |

---

**Status:** Complete and production-ready ✅
