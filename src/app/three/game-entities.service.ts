import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GameSceneService } from "./game-scene.service";
import { AssetRegistryService } from "../common/services/asset-registry.service";
import type { ParsedMapObject, ParsedMapSpawner } from "../common/models/map.model";
import { IntelligentCubeEntity } from "./entities/intelligent-cube.entity";
import { StaticEntity } from "./entities/static-entity";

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

  get spawnEntries(): readonly SpawnEntry[] { return this._spawnEntries; }
  get entityEntries(): readonly EntityEntry[] { return this._entityEntries; }
  get entities(): readonly GameEntity[] { return this._entities; }

  async spawnObjects(objects: ParsedMapObject[]): Promise<void> {
    const texLoader = new THREE.TextureLoader();
    const gltfLoader = new GLTFLoader();
    const modelPromises: Promise<void>[] = [];

    for (const obj of objects) {
      const root = new THREE.Group();
      root.position.set(obj.position.x, obj.position.y, obj.position.z);
      root.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);

      if (obj.kind === "mesh" && obj.type === "model") {
        const modelUrl =
          obj.modelUrl ??
          this.registry.objects().find((o) => o.id === obj.defId)?.modelUrl;
        if (!modelUrl) continue;
        root.userData["spawnId"] = obj.id;
        this.sceneSvc.scene.add(root);
        this._spawnEntries.push({ id: obj.id, name: obj.name, type: obj.type, color: obj.color, group: root });
        modelPromises.push(
          new Promise<void>((resolve) => {
            gltfLoader.load(
              modelUrl,
              (gltf) => {
                gltf.scene.traverse((node: THREE.Object3D) => {
                  if ((node as THREE.Mesh).isMesh) {
                    (node as THREE.Mesh).castShadow = true;
                    (node as THREE.Mesh).receiveShadow = true;
                  }
                  node.userData["spawnId"] = obj.id;
                });
                root.add(gltf.scene);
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
          const light = new THREE.PointLight(lightColor, obj.intensity ?? 1.5, 12, 1.4);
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
        const rimLight = new THREE.PointLight(
          new THREE.Color(obj.rimColor ?? "#ffffff"),
          obj.rimIntensity ?? 0.8,
          8, 2,
        );
        rimLight.position.set(0, 1.2, 0);
        root.add(rimLight);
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
        const rimLight = new THREE.PointLight(
          new THREE.Color(sp.rimColor ?? "#ffffff"),
          sp.rimIntensity ?? 0.8,
          8, 2,
        );
        rimLight.position.set(0, 1.2, 0);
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
    for (const entry of this._spawnEntries) {
      this.sceneSvc.scene?.remove(entry.group);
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

  dispose(): void {
    this.disposeObjects();
    this.disposeEntities();
  }
}
