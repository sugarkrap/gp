import { Injectable, signal, inject, Injector } from "@angular/core";
import * as THREE from "three";
import { Subscription } from "rxjs";
import { WebGPURenderer } from "three/webgpu";
import { StylePipeline } from "./style-pipeline";
import { StyleShaderService } from "./style-shader.service";
import { WaterService } from "./world/water.service";
import { WaterMesh } from "./world/water-mesh";
import { createSky } from "./world/sky-helper";
import { MapLoaderService } from "../common/services/map-loader.service";
import { AssetRegistryService } from "../common/services/asset-registry.service";
import type {
  ParsedMap,
  ParsedMapTile,
  ParsedMapObject,
  ParsedMapSpawner,
} from "../common/models/map.model";
import type { GameScript, GameScriptAPI } from "../../api/game-api.types";
import { UI } from "../../api/game-api.types";
import { FpsController } from "./controller/fps-controller";
import { CubeTalkingScript } from "../../gamescripts/cube-talking";
import { GameBridgeService } from "../../api/game-bridge.service";
import { IntelligentCubeEntity } from "./entities/intelligent-cube.entity";
import { StaticEntity } from "./entities/static-entity";

/** Minimal contract shared by all spawner-entity types. */
interface GameEntity {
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
  /** Entity type string (e.g. "intelligent-cube", "static"). */
  type: string;
  group: THREE.Group;
}

@Injectable({ providedIn: "root" })
export class ThreeService {
  private readonly style = inject(StyleShaderService);
  private readonly waterSvc = inject(WaterService);
  private readonly mapLoader = inject(MapLoaderService);
  private readonly registry = inject(AssetRegistryService);
  private readonly injector = inject(Injector);
  private readonly bridge = inject(GameBridgeService);
  fps = signal<number | null>(null);
  /** null = hidden. 0–100 = loading progress visible. */
  loadingProgress = signal<number | null>(null);

  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private renderer!: WebGPURenderer;
  private pipeline: StylePipeline | null = null;
  private water: WaterMesh | null = null;
  private terrainTiles: THREE.Mesh[] = [];
  private mapTilesData: ParsedMapTile[] = [];
  private spawnEntries: SpawnEntry[] = [];
  private entities: GameEntity[] = [];
  private entityEntries: EntityEntry[] = [];
  private fpsController: FpsController | null = null;
  private fpsRimLight: THREE.PointLight | null = null;
  private readonly scripts: GameScript[] = [new CubeTalkingScript()];
  private scriptAPI: GameScriptAPI | null = null;
  private scriptFrameToggle = false;
  private prevFrameTime = performance.now();
  private lastTime = performance.now();
  private frames = 0;
  private rafId = 0;
  private _prevCrouching = false;
  private _inputSub: Subscription | null = null;

  /** Routes keydown events to game scripts (only when FPS controller is active). */
  private readonly _onDocKeyDown = (e: KeyboardEvent): void => {
    if (!this.scriptAPI || this.fpsController?.frozen) return;
    for (const s of this.scripts) s.onKeyPressed?.(e.code, this.scriptAPI);
  };

  /** Release all GPU/WebGL resources and stop the animation loop. */
  private disposeAll(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    document.removeEventListener("keydown", this._onDocKeyDown);
    this._inputSub?.unsubscribe();
    this._inputSub = null;
    this.fpsController?.dispose();
    this.fpsController = null;
    this.pipeline?.dispose();
    this.pipeline = null;
    for (const m of this.terrainTiles) {
      this.scene?.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.terrainTiles = [];
    this.mapTilesData = [];
    for (const entry of this.spawnEntries) {
      this.scene?.remove(entry.group);
      entry.group.traverse((child: THREE.Object3D) => {
        if ((child as THREE.Mesh).isMesh) {
          (child as THREE.Mesh).geometry?.dispose();
          const mat = (child as THREE.Mesh).material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else (mat as THREE.Material)?.dispose();
        }
      });
    }
    this.spawnEntries = [];
    for (const e of this.entities) {
      this.scene?.remove(e.group);
      e.dispose();
    }
    this.entities = [];
    this.entityEntries = [];
    this.scriptAPI = null;
    this.water = null;
    try {
      (this.renderer as unknown as { dispose?: () => void })?.dispose?.();
    } catch (_) {
      /* ignore */
    }
  }

  async init(canvas: HTMLCanvasElement): Promise<void> {
    // Dispose any previously created renderer (e.g. navigating back to game route)
    // to avoid exhausting the browser's GPU context limit.
    this.disposeAll();

    // ─── Renderer ─────────────────────────────────────────────────────────────────
    // Skip the WebGPU path when no adapter is reachable: requesting and then
    // failing a WebGPU context permanently poisons the canvas, preventing the
    // WebGL fallback from getting a context on the same element.
    const gpuAdapter = navigator.gpu
      ? await navigator.gpu.requestAdapter().catch(() => null)
      : null;

    // Sanity-check that *some* GPU API works — gives a clearer error than
    // "this.gl is null" deep inside Three.js if the browser has neither.
    if (!gpuAdapter) {
      const probe = document.createElement("canvas").getContext("webgl2");
      if (!probe) {
        throw new Error(
          "No GPU backend available: neither WebGPU nor WebGL2 could be initialised. " +
            "Enable hardware acceleration in your browser settings (chrome://gpu or about:support).",
        );
      }
    }

    this.renderer = new WebGPURenderer({
      canvas,
      antialias: true,
      forceWebGL: !gpuAdapter,
    });
    await this.renderer.init();
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;

    // ─── Scene ────────────────────────────────────────────────────────────────
    this.scene = new THREE.Scene();

    // ─── Camera ───────────────────────────────────────────────────────────────
    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.1,
      20000,
    );
    this.camera.position.set(0, 2, 8);

    // ─── Lights ───────────────────────────────────────────────────────────────
    const ambient = new THREE.AmbientLight(0x1a2a4a, 0.2);
    this.scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0x9999cc, 0.35);
    dirLight.castShadow = true;
    this.scene.add(dirLight);

    // ─── Sky ──────────────────────────────────────────────────────────────────
    const sun = createSky(this.scene);
    dirLight.position.copy(sun.clone().multiplyScalar(50));

    // ─── Water ────────────────────────────────────────────────────────────────
    this.water = new WaterMesh(400, -0.05, sun);
    this.scene.add(this.water.mesh);

    // ─── FPS Controller ───────────────────────────────────────────────────────
    this.fpsController = new FpsController(this.camera, canvas);

    // ─── FPS rim light (cream, low intensity) ─────────────────────────────────
    this.fpsRimLight = new THREE.PointLight(0xfff5e0, 0.3, 6, 2);
    this.scene.add(this.fpsRimLight);

    // ─── Default map ──────────────────────────────────────────────────────────
    this.loadingProgress.set(0);
    try {
      const map = await this.mapLoader.load("/maps/test.zip", (pct) =>
        this.loadingProgress.set(pct),
      );
      this.applyMap(map);
    } catch (err) {
      console.warn(
        "[ThreeService] Could not load default map, using fallback ground.",
        err,
      );
      this.buildFallbackGround();
    } finally {
      this.loadingProgress.set(null);
    }

    // ─── Post-processing ──────────────────────────────────────────────────────
    this.pipeline = new StylePipeline(
      this.renderer,
      this.scene,
      this.camera,
      this.style,
    );

    window.addEventListener("resize", this.onResize.bind(this));
    document.addEventListener("keydown", this._onDocKeyDown);
    this._inputSub = this.bridge.gameInput$.subscribe((evt) => {
      if (!this.scriptAPI) return;
      for (const s of this.scripts)
        s.onInputEvent?.(evt.action, this.scriptAPI);
    });
    this.animate();

    // Lazily resolve GameApiService to avoid static circular imports, then
    // expose the API on window for dev-console debugging.
    void import("../../api/game-api.service").then(({ GameApiService }) => {
      const api = this.injector.get(GameApiService);
      this.scriptAPI = api;
      api.exposeOnWindow();
    });
  }

  /** Returns the active perspective camera (used by GameApiService raycasting). */
  getCameraRef(): THREE.PerspectiveCamera {
    return this.camera;
  }

  /** Returns the current list of spawned scene objects (read-only). */
  getSpawnEntries(): readonly SpawnEntry[] {
    return this.spawnEntries;
  }

  /** Returns the current list of entity entries (read-only). */
  getEntityEntries(): readonly EntityEntry[] {
    return this.entityEntries;
  }

  /** Freeze the FPS controller: stops movement and releases pointer lock. */
  freezeController(): void {
    this.fpsController?.freeze();
  }

  /** Restore the FPS controller after a freeze. */
  unfreezeController(): void {
    this.fpsController?.unfreeze();
  }

  /** Build terrain meshes from a parsed map and add them to the scene. */
  private applyMap(map: ParsedMap): void {
    this.mapTilesData = map.tiles;
    // Clear any previously loaded terrain
    for (const m of this.terrainTiles) {
      this.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.terrainTiles = [];

    const loader = new THREE.TextureLoader();
    // Default ground texture — same as editor default
    const groundTex = loader.load(
      "/textures/Ground034_1K-JPG/Ground034_1K-JPG_Color.jpg",
      (t: THREE.Texture) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(4, 4);
      },
    );

    for (const tile of map.tiles) {
      const segs = tile.segments;
      const size = tile.size;
      const geo = new THREE.PlaneGeometry(size, size, segs, segs);
      geo.rotateX(-Math.PI / 2);

      // Apply heights
      const pos = geo.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, tile.heights[i] ?? 0);
      pos.needsUpdate = true;
      geo.computeVertexNormals();

      // Vertex colours
      if (tile.colors && tile.colors.length === pos.count * 3) {
        geo.setAttribute("color", new THREE.BufferAttribute(tile.colors, 3));
      }

      const mat = new THREE.MeshStandardMaterial({
        map: groundTex,
        roughness: 0.85,
        metalness: 0,
        vertexColors: !!tile.colors,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(tile.col * size, 0, tile.row * size);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      this.scene.add(mesh);
      this.terrainTiles.push(mesh);
    }

    this.spawnObjects(map.objects);
    this.spawnEntities(map.spawners);
  }

  /** Spawn all scene objects from the parsed map into the game scene. */
  private spawnObjects(objects: ParsedMapObject[]): void {
    const texLoader = new THREE.TextureLoader();

    for (const obj of objects) {
      const root = new THREE.Group();
      root.position.set(obj.position.x, obj.position.y, obj.position.z);
      root.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);

      if (obj.kind === "mesh") {
        const size = 0.6;
        const geo =
          obj.type === "cube"
            ? new THREE.BoxGeometry(size, size, size)
            : new THREE.SphereGeometry(size / 2, 16, 16);

        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(obj.color),
          roughness: 0.5,
        });

        // Apply texture if one is set
        if (obj.textureId) {
          const texDef = this.registry
            .textures()
            .find((t) => t.id === obj.textureId);
          if (texDef?.url) {
            mat.map = texLoader.load(texDef.url, (t: THREE.Texture) => {
              t.wrapS = t.wrapT = THREE.RepeatWrapping;
            });
            if (texDef.normalUrl)
              mat.normalMap = texLoader.load(texDef.normalUrl);
            if (texDef.roughnessUrl)
              mat.roughnessMap = texLoader.load(texDef.roughnessUrl);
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
          const light = new THREE.PointLight(
            lightColor,
            obj.intensity ?? 1.5,
            12,
            1.4,
          );
          light.position.y = 1.2;
          root.add(light);
        } else {
          const dl = new THREE.DirectionalLight(
            lightColor,
            obj.intensity ?? 1.0,
          );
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
        const mat = new THREE.PointsMaterial({
          color: new THREE.Color(obj.color),
          size: 0.08,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
        });
        root.add(new THREE.Points(geo, mat));
      }

      // Tag every descendant so getFacingObject() can map a raycast hit back
      // to this entry without a second traversal.
      root.userData["spawnId"] = obj.id;
      root.traverse((child: THREE.Object3D) => {
        child.userData["spawnId"] = obj.id;
      });

      // Rim light (per-object, optional)
      if (obj.rimLight) {
        const rimLight = new THREE.PointLight(
          new THREE.Color(obj.rimColor ?? "#ffffff"),
          obj.rimIntensity ?? 0.8,
          8,
          2,
        );
        rimLight.position.set(0, 1.2, 0);
        root.add(rimLight);
      }

      this.scene.add(root);
      this.spawnEntries.push({
        id: obj.id,
        name: obj.name,
        type: obj.type,
        color: obj.color,
        group: root,
      });
    }
  }

  /** Spawn entity instances from the map's spawner list. */
  private spawnEntities(spawners: ParsedMapSpawner[]): void {
    for (const e of this.entities) {
      this.scene.remove(e.group);
      e.dispose();
    }
    this.entities = [];
    this.entityEntries = [];

    for (const sp of spawners) {
      let entity: GameEntity | null = null;
      if (sp.entityType === "intelligent-cube") {
        entity = new IntelligentCubeEntity(
          new THREE.Vector3(sp.position.x, sp.position.y, sp.position.z),
        );
      } else if (sp.entityType === "static") {
        entity = new StaticEntity(
          new THREE.Vector3(sp.position.x, sp.position.y, sp.position.z),
        );
      }
      if (!entity) continue;
      entity.group.rotation.y = sp.rotationY;
      // Tag every mesh so getFacingObject can resolve hits back to this entry.
      entity.group.traverse((child: THREE.Object3D) => {
        child.userData["entityId"] = sp.id;
      });

      // Rim light (per-spawner, optional)
      if (sp.rimLight) {
        const rimLight = new THREE.PointLight(
          new THREE.Color(sp.rimColor ?? "#ffffff"),
          sp.rimIntensity ?? 0.8,
          8,
          2,
        );
        rimLight.position.set(0, 1.2, 0);
        entity.group.add(rimLight);
      }
      this.scene.add(entity.group);
      this.entities.push(entity);
      this.entityEntries.push({
        id: sp.id,
        name: sp.name,
        type: sp.entityType,
        group: entity.group,
      });
    }
  }

  /** Minimal fallback when no map is available. */
  private buildFallbackGround(): void {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshStandardMaterial({ color: 0x222233 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.terrainTiles.push(ground);
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.pipeline?.setSize(window.innerWidth, window.innerHeight);
  }

  private getFloorHeight(x: number, z: number): number {
    for (const tile of this.mapTilesData) {
      const half = tile.size / 2;
      const cx = tile.col * tile.size;
      const cz = tile.row * tile.size;
      if (x < cx - half || x > cx + half) continue;
      if (z < cz - half || z > cz + half) continue;

      const segs = tile.segments;
      const n = segs + 1;
      // Normalised grid position [0, segs]
      const gx = ((x - cx) / tile.size + 0.5) * segs;
      const gz = ((z - cz) / tile.size + 0.5) * segs;
      const x0 = Math.max(0, Math.min(segs - 1, Math.floor(gx)));
      const z0 = Math.max(0, Math.min(segs - 1, Math.floor(gz)));
      const fx = gx - x0,
        fz = gz - z0;

      const h00 = tile.heights[z0 * n + x0] ?? 0;
      const h10 = tile.heights[z0 * n + (x0 + 1)] ?? 0;
      const h01 = tile.heights[(z0 + 1) * n + x0] ?? 0;
      const h11 = tile.heights[(z0 + 1) * n + (x0 + 1)] ?? 0;

      return (
        h00 * (1 - fx) * (1 - fz) +
        h10 * fx * (1 - fz) +
        h01 * (1 - fx) * fz +
        h11 * fx * fz
      );
    }
    return 0;
  }

  private animate(): void {
    this.rafId = requestAnimationFrame(this.animate.bind(this));

    const now = performance.now();
    const delta = Math.min((now - this.prevFrameTime) / 1000, 0.1); // cap at 100 ms
    this.prevFrameTime = now;

    this.fpsController?.update(delta, (x, z) => this.getFloorHeight(x, z));

    // Track FPS rim light to player position.
    if (this.fpsController && this.fpsRimLight) {
      this.fpsRimLight.position.copy(this.fpsController.position);
    }

    // Tick entities and push the player out of any that overlap.
    if (this.fpsController && this.entities.length > 0) {
      const playerPos = this.fpsController.position;
      for (const e of this.entities) {
        e.update(delta, (x, z) => this.getFloorHeight(x, z), playerPos);
      }
      // Re-sync camera with the (potentially pushed) player position.
      this.camera.position.copy(playerPos);
    }

    // Entity-to-entity separation (prevents cubes from overlapping each other).
    const ENTITY_SEP = 0.7; // min centre-to-centre distance in metres
    for (let i = 0; i < this.entities.length - 1; i++) {
      for (let j = i + 1; j < this.entities.length; j++) {
        const a = this.entities[i];
        const b = this.entities[j];
        if (a.isStatic && b.isStatic) continue;
        const dx = b.group.position.x - a.group.position.x;
        const dz = b.group.position.z - a.group.position.z;
        const distSq = dx * dx + dz * dz;
        if (distSq > 0 && distSq < ENTITY_SEP * ENTITY_SEP) {
          const dist = Math.sqrt(distSq);
          const push = ENTITY_SEP - dist;
          const nx = dx / dist;
          const nz = dz / dist;
          if (a.isStatic) {
            // Only push the dynamic entity (b) the full amount
            b.group.position.x += nx * push;
            b.group.position.z += nz * push;
          } else if (b.isStatic) {
            // Only push the dynamic entity (a) the full amount
            a.group.position.x -= nx * push;
            a.group.position.z -= nz * push;
          } else {
            // Both dynamic — share equally
            a.group.position.x -= nx * push * 0.5;
            a.group.position.z -= nz * push * 0.5;
            b.group.position.x += nx * push * 0.5;
            b.group.position.z += nz * push * 0.5;
          }
        }
      }
    }

    // Emit crouch state changes to the bridge so UI components can react.
    const crouching = this.fpsController?.isCrouching ?? false;
    if (crouching !== this._prevCrouching) {
      this._prevCrouching = crouching;
      this.bridge.emit(UI.CROUCH, crouching);
    }

    // Run game scripts at half the render rate to leave GPU headroom.
    this.scriptFrameToggle = !this.scriptFrameToggle;
    if (this.scriptFrameToggle && this.scriptAPI) {
      for (const s of this.scripts) s.update(this.scriptAPI);
    }

    if (this.water) {
      this.water.mesh.visible = this.waterSvc.enabled();
      this.water.update(now / 1000);
    }

    this.frames++;
    if (now - this.lastTime >= 500) {
      this.fps.set(Math.round((this.frames * 1000) / (now - this.lastTime)));
      this.frames = 0;
      this.lastTime = now;
    }

    if (this.style.enabled() && this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
