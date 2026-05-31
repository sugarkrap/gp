import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { retargetClip } from "./animation-retarget";
import { propAnimationToClip, fetchPropAnimation } from "./prop-clip";
import { GameSceneService } from "./game-scene.service";
import { AssetRegistryService } from "../common/services/asset-registry.service";
import type { ParsedMapObject, ParsedMapSpawner } from "../common/models/map.model";
import { IntelligentCubeEntity } from "./entities/intelligent-cube.entity";
import { StaticEntity } from "./entities/static-entity";
import { WorldOBB, worldObbsFromCollision } from "./static-bounds";
import type { CollisionFile } from "../common/models/bounding-box.model";

/** Minimal contract shared by all entity types. */
export interface GameEntity {
  readonly group: THREE.Group;
  readonly isStatic: boolean;
  update(
    delta: number,
    getFloor: (x: number, z: number) => number,
    playerPos: THREE.Vector3,
  ): void;
  dispose(): void;
}

/** Metadata + Three.js group for a spawned scene object. */
export interface SpawnEntry {
  id: string;
  name: string;
  type: string;
  color: string;
  group: THREE.Group;
}

/** Metadata + Three.js group for a spawner entity. */
export interface EntityEntry {
  id: string;
  name: string;
  type: string;
  group: THREE.Group;
}

@Injectable({ providedIn: "root" })
export class GameEntitiesService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly registry = inject(AssetRegistryService);

  private _spawnEntries: SpawnEntry[] = [];
  private _entities: GameEntity[] = [];
  private _entityEntries: EntityEntry[] = [];
  /**
   * World-space oriented bounding boxes for every spawned static obstacle.
   * Built from each model's `.collision.json` — preferring user-edited
   * `boxes[]` when present, otherwise the auto-generated AABB fallback.
   */
  private _staticBounds: WorldOBB[] = [];

  get spawnEntries(): readonly SpawnEntry[] { return this._spawnEntries; }
  get entityEntries(): readonly EntityEntry[] { return this._entityEntries; }
  get entities(): readonly GameEntity[] { return this._entities; }
  get staticBounds(): readonly WorldOBB[] { return this._staticBounds; }

  async spawnObjects(objects: ParsedMapObject[]): Promise<void> {
    const texLoader = new THREE.TextureLoader();
    const gltfLoader = new GLTFLoader();
    const modelPromises: Promise<void>[] = [];

    for (const obj of objects) {
      const root = new THREE.Group();
      root.position.set(obj.position.x, obj.position.y, obj.position.z);
      root.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);

      if (obj.kind === "mesh" && obj.type === "model") {
        const useBaked = !!obj.bakedModelUrl;
        const modelUrl =
          obj.bakedModelUrl ??
          obj.modelUrl ??
          this.registry.objects().find((o) => o.id === obj.defId)?.modelUrl;
        if (!modelUrl) continue;
        root.userData["spawnId"] = obj.id;
        this.sceneSvc.scene.add(root);
        this._spawnEntries.push({ id: obj.id, name: obj.name, type: obj.type, color: obj.color, group: root });
        modelPromises.push(
          new Promise<void>((resolve) => {
            const encodedUrl = modelUrl.split("/").map((s) => encodeURIComponent(s)).join("/");
            gltfLoader.load(
              encodedUrl,
              (gltf) => {
                gltf.scene.traverse((node: THREE.Object3D) => {
                  if ((node as THREE.Mesh).isMesh) {
                    (node as THREE.Mesh).castShadow = true;
                    (node as THREE.Mesh).receiveShadow = true;
                  }
                  node.userData["spawnId"] = obj.id;
                });
                this.fixMaterialTransparency(gltf.scene);
                root.add(gltf.scene);

                if (useBaked) {
                  // Baked model already has rotation/scale in geometry;
                  // only apply position. Scale defaults to 1,1,1.
                  root.rotation.set(0, 0, 0);
                  root.scale.set(1, 1, 1);
                } else {
                  // Apply saved transforms to original model
                  root.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);
                  const sc = obj.scale ?? { x: 1, y: 1, z: 1 };
                  root.scale.set(sc.x, sc.y, sc.z);
                }

                // Fused clips (layered) take precedence, then a single prop clip,
                // then an embedded clip.
                if (!useBaked && obj.fusedAnimationIds?.length) {
                  const mixer = new THREE.AnimationMixer(gltf.scene);
                  root.userData["mixer"] = mixer;
                  void Promise.all(obj.fusedAnimationIds.map((id) => fetchPropAnimation(id))).then((anims) => {
                    for (const anim of anims) {
                      if (!anim) continue;
                      mixer.clipAction(propAnimationToClip(anim)).setLoop(THREE.LoopRepeat, Infinity).play();
                    }
                  });
                } else if (!useBaked && obj.propAnimationId) {
                  void fetchPropAnimation(obj.propAnimationId).then((anim) => {
                    if (!anim) return;
                    const mixer = new THREE.AnimationMixer(gltf.scene);
                    mixer
                      .clipAction(propAnimationToClip(anim))
                      .setLoop(THREE.LoopRepeat, Infinity)
                      .play();
                    root.userData["mixer"] = mixer;
                  });
                } else if (!useBaked && obj.animationClip && gltf.animations && gltf.animations.length > 0) {
                  const clip = gltf.animations.find((a) => a.name === obj.animationClip);
                  if (clip) {
                    const mixer = new THREE.AnimationMixer(gltf.scene);
                    // Retarget remaps bone names and drops Z-up position/scale tracks.
                    mixer.clipAction(retargetClip(gltf.scene, clip)).play();
                    // Store mixer on the root so it can be updated
                    root.userData["mixer"] = mixer;
                  }
                }

                // Load collision bounds → one or more world-space OBBs.
                const collisionUrl = encodedUrl.replace(/\.gltf$/, ".collision.json");
                fetch(collisionUrl)
                  .then((r) => r.ok ? r.json() as Promise<CollisionFile> : null)
                  .then((data) => {
                    root.updateWorldMatrix(true, false);
                    for (const obb of worldObbsFromCollision(data, root.matrixWorld)) {
                      this._staticBounds.push(obb);
                    }
                  })
                  .catch(() => { /* no collision file — skip */ });

                resolve();
              },
              undefined,
              (err) => { console.warn("[Game] Failed to load model", modelUrl, err); resolve(); },
            );
          }),
        );
        continue;
      } else if (obj.kind === "mesh") {
        const size = 0.6;
        const geo =
          obj.type === "cube"
            ? new THREE.BoxGeometry(size, size, size)
            : new THREE.SphereGeometry(size / 2, 16, 16);
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(obj.color),
          roughness: 0.5,
        });
        if (obj.textureId) {
          const texDef = this.registry.textures().find((t) => t.id === obj.textureId);
          if (texDef?.url) {
            mat.map = texLoader.load(texDef.url, (t: THREE.Texture) => {
              t.wrapS = t.wrapT = THREE.RepeatWrapping;
            });
            if (texDef.normalUrl) mat.normalMap = texLoader.load(texDef.normalUrl);
            if (texDef.roughnessUrl) mat.roughnessMap = texLoader.load(texDef.roughnessUrl);
          }
        }
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.y = size / 2;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        root.add(mesh);
      } else if (obj.kind === "light") {
        const lightColor = new THREE.Color(obj.color);
        if (obj.type === "light-point") {
          const light = new THREE.PointLight(lightColor, obj.intensity ?? 1.5, obj.lightRange ?? 12, 1.4);
          light.position.y = 1.2;
          root.add(light);
        } else {
          const dl = new THREE.DirectionalLight(lightColor, obj.intensity ?? 1.0);
          dl.position.set(0, 3, 0);
          const target = new THREE.Object3D();
          target.position.set(0, 0, 0);
          root.add(target);
          dl.target = target;
          root.add(dl);
        }
      } else if (obj.kind === "particle") {
        const COUNT = 80;
        const positions = new Float32Array(COUNT * 3);
        for (let i = 0; i < COUNT; i++) {
          positions[i * 3] = (Math.random() - 0.5) * 0.8;
          positions[i * 3 + 1] = Math.random() * 0.8;
          positions[i * 3 + 2] = (Math.random() - 0.5) * 0.8;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        root.add(new THREE.Points(geo, new THREE.PointsMaterial({
          color: new THREE.Color(obj.color),
          size: 0.08,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
        })));
      }

      root.userData["spawnId"] = obj.id;
      root.traverse((child: THREE.Object3D) => { child.userData["spawnId"] = obj.id; });

      if (obj.rimLight) {
        const rimLight = new THREE.DirectionalLight(
          new THREE.Color(obj.rimColor ?? "#ffffff"),
          obj.rimIntensity ?? 0.8,
        );
        // Middle-bottom of the model, aimed straight up into it.
        rimLight.position.set(0, 0, 0);
        rimLight.target.position.set(0, 1, 0);
        rimLight.add(rimLight.target);
        root.add(rimLight);
      }

      if (obj.shadow && !obj.shadowBaked && obj.kind === "mesh") {
        const shadowMesh = this.buildShadowMesh(obj, obj.position);
        this.sceneSvc.scene.add(shadowMesh);
        root.userData["shadowMesh"] = shadowMesh;
      }

      this.sceneSvc.scene.add(root);
      this._spawnEntries.push({ id: obj.id, name: obj.name, type: obj.type, color: obj.color, group: root });
    }

    await Promise.all(modelPromises);
  }

  spawnEntities(spawners: ParsedMapSpawner[]): void {
    this.disposeEntities();

    for (const sp of spawners) {
      const pos = new THREE.Vector3(sp.position.x, sp.position.y, sp.position.z);
      let entity: GameEntity | null = null;
      if (sp.entityType === "intelligent-cube") entity = new IntelligentCubeEntity(pos);
      else if (sp.entityType === "static") entity = new StaticEntity(pos);
      if (!entity) continue;

      entity.group.rotation.y = sp.rotationY;
      entity.group.traverse((child: THREE.Object3D) => { child.userData["entityId"] = sp.id; });

      if (sp.rimLight) {
        const rimLight = new THREE.DirectionalLight(
          new THREE.Color(sp.rimColor ?? "#ffffff"),
          sp.rimIntensity ?? 0.8,
        );
        // Middle-bottom of the model, aimed straight up into it.
        rimLight.position.set(0, 0, 0);
        rimLight.target.position.set(0, 1, 0);
        rimLight.add(rimLight.target);
        entity.group.add(rimLight);
      }

      this.sceneSvc.scene.add(entity.group);
      this._entities.push(entity);
      this._entityEntries.push({ id: sp.id, name: sp.name, type: sp.entityType, group: entity.group });
    }
  }

  /** Push overlapping dynamic entities apart. Call once per frame. */
  separate(minDist: number): void {
    for (let i = 0; i < this._entities.length - 1; i++) {
      for (let j = i + 1; j < this._entities.length; j++) {
        const a = this._entities[i];
        const b = this._entities[j];
        if (a.isStatic && b.isStatic) continue;
        const dx = b.group.position.x - a.group.position.x;
        const dz = b.group.position.z - a.group.position.z;
        const distSq = dx * dx + dz * dz;
        if (distSq === 0 || distSq >= minDist * minDist) continue;
        const dist = Math.sqrt(distSq);
        const push = minDist - dist;
        const nx = dx / dist;
        const nz = dz / dist;
        if (a.isStatic) {
          b.group.position.x += nx * push;
          b.group.position.z += nz * push;
        } else if (b.isStatic) {
          a.group.position.x -= nx * push;
          a.group.position.z -= nz * push;
        } else {
          a.group.position.x -= nx * push * 0.5;
          a.group.position.z -= nz * push * 0.5;
          b.group.position.x += nx * push * 0.5;
          b.group.position.z += nz * push * 0.5;
        }
      }
    }
  }

  disposeObjects(): void {
    this._staticBounds = [];
    for (const entry of this._spawnEntries) {
      this.sceneSvc.scene?.remove(entry.group);
      const shadowMesh = entry.group.userData["shadowMesh"] as THREE.Mesh | undefined;
      if (shadowMesh) {
        this.sceneSvc.scene?.remove(shadowMesh);
        shadowMesh.geometry?.dispose();
        const mat = shadowMesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else (mat as THREE.Material)?.dispose();
      }
      entry.group.traverse((child: THREE.Object3D) => {
        if ((child as THREE.Mesh).isMesh) {
          (child as THREE.Mesh).geometry?.dispose();
          const mat = (child as THREE.Mesh).material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else (mat as THREE.Material)?.dispose();
        }
      });
    }
    this._spawnEntries = [];
  }

  disposeEntities(): void {
    for (const e of this._entities) {
      this.sceneSvc.scene?.remove(e.group);
      e.dispose();
    }
    this._entities = [];
    this._entityEntries = [];
  }

  private buildShadowMesh(obj: ParsedMapObject, basePos: { x: number; y: number; z: number }): THREE.Mesh {
    const blur = obj.shadowBlur ?? 0;
    const canvasSize = 128;
    const blurPx = Math.round(blur * 48);
    const paddedSize = canvasSize + blurPx * 2;

    const canvas = document.createElement("canvas");
    canvas.width = paddedSize;
    canvas.height = paddedSize;
    const ctx = canvas.getContext("2d")!;

    if (blurPx > 0) {
      ctx.filter = `blur(${blurPx}px)`;
    }

    if (blur === 0) {
      ctx.fillStyle = `rgba(0,0,0,${1 - blur * 0.6})`;
      ctx.fillRect(0, 0, paddedSize, paddedSize);
    } else {
      const center = paddedSize / 2;
      const radius = canvasSize / 2;
      const grad = ctx.createRadialGradient(center, center, 0, center, center, radius);
      const maxOpacity = 1 - blur * 0.6;
      grad.addColorStop(0, `rgba(0,0,0,${maxOpacity})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, paddedSize, paddedSize);
    }

    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: new THREE.Color(obj.shadowColor ?? "#000000"),
      transparent: true,
      opacity: obj.shadowOpacity ?? 0.5,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.name = "shadow";

    const dist = obj.shadowDistance ?? 1.5;
    const rad = ((obj.shadowDirection ?? 0) * Math.PI) / 180;
    // World-space shadow position
    mesh.position.set(
      basePos.x - Math.sin(rad) * dist * 0.3,
      basePos.y + 0.02,
      basePos.z - Math.cos(rad) * dist * 0.3,
    );
    mesh.scale.set(dist * 0.8, dist * 1.2, 1);
    mesh.rotation.z = -rad;

    return mesh;
  }

  /** Update animation mixers on all spawned objects. Call once per frame. */
  updateAnimations(delta: number): void {
    for (const entry of this._spawnEntries) {
      const mixer = entry.group.userData["mixer"] as THREE.AnimationMixer | undefined;
      if (mixer) {
        mixer.update(delta);
      }
    }
  }

  dispose(): void {
    this.disposeObjects();
    this.disposeEntities();
  }

  /**
   * Safety-net for textured glTF materials that FBX→glTF converters mis-flag.
   *
   * Two failure modes, both fixed by turning the material into an opaque
   * alpha-cutout (depthWrite on, hard alphaTest):
   *   • alphaMode omitted  → opaque material whose texture has alpha holes
   *     that never get discarded.
   *   • alphaMode "BLEND"  → material.transparent=true (so depthWrite=false),
   *     which on a solid mesh causes back/overlapping faces to blend in
   *     arbitrary draw order — the dark "Z-fighting" triangles on characters.
   *
   * Genuinely translucent materials (opacity < 1) are left untouched.
   */
  private fixMaterialTransparency(model: THREE.Group): void {
    model.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          const std = mat as THREE.MeshStandardMaterial;
          if (std.isMeshStandardMaterial && std.map && std.alphaTest === 0 && std.opacity >= 1) {
            std.transparent = false;
            std.depthWrite = true;
            std.alphaTest = 0.5;
            std.needsUpdate = true;
          }
        }
      }
    });
  }
}
