import { Injectable, signal, inject, Injector } from "@angular/core";
import * as THREE from "three";
import { Subscription } from "rxjs";
import { MapLoaderService } from "../common/services/map-loader.service";
import type { GameScript, GameScriptAPI } from "../../api/game-api.types";
import { UI } from "../../api/game-api.types";
import { FpsController } from "./controller/fps-controller";
import { CubeTalkingScript } from "../../gamescripts/cube-talking";
import { GameBridgeService } from "../../api/game-bridge.service";
import { GameSceneService } from "./game-scene.service";
import { GameWorldService } from "./game-world.service";
import { GameEntitiesService } from "./game-entities.service";
import type { SpawnEntry, EntityEntry } from "./game-entities.service";

export type { SpawnEntry, EntityEntry };

@Injectable({ providedIn: "root" })
export class ThreeService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly worldSvc = inject(GameWorldService);
  private readonly entitiesSvc = inject(GameEntitiesService);
  private readonly mapLoader = inject(MapLoaderService);
  private readonly injector = inject(Injector);
  private readonly bridge = inject(GameBridgeService);

  readonly fps = signal<number | null>(null);
  readonly loadingProgress = signal<number | null>(null);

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

  private readonly _onDocKeyDown = (e: KeyboardEvent): void => {
    if (!this.scriptAPI || this.fpsController?.frozen) return;
    for (const s of this.scripts) s.onKeyPressed?.(e.code, this.scriptAPI);
  };

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.disposeAll();

    await this.sceneSvc.init(canvas);

    this.fpsController = new FpsController(this.sceneSvc.camera, canvas);

    this.fpsRimLight = new THREE.PointLight(0xfff5e0, 0.3, 6, 2);
    this.sceneSvc.scene.add(this.fpsRimLight);

    this.loadingProgress.set(0);
    try {
      const map = await this.mapLoader.load("/maps/test.zip", (pct) =>
        this.loadingProgress.set(pct),
      );
      this.worldSvc.buildFromTiles(map.tiles);
      await this.entitiesSvc.spawnObjects(map.objects);
      this.entitiesSvc.spawnEntities(map.spawners);
    } catch (err) {
      console.warn("[ThreeService] Could not load default map, using fallback ground.", err);
      this.worldSvc.buildFallbackGround();
    } finally {
      this.loadingProgress.set(null);
    }

    document.addEventListener("keydown", this._onDocKeyDown);
    this._inputSub = this.bridge.gameInput$.subscribe((evt) => {
      if (!this.scriptAPI) return;
      for (const s of this.scripts) s.onInputEvent?.(evt.action, this.scriptAPI);
    });
    this.animate();

    void import("../../api/game-api.service").then(({ GameApiService }) => {
      const api = this.injector.get(GameApiService);
      this.scriptAPI = api;
      api.exposeOnWindow();
    });
  }

  getCameraRef(): THREE.PerspectiveCamera {
    return this.sceneSvc.camera;
  }

  getSpawnEntries(): readonly SpawnEntry[] {
    return this.entitiesSvc.spawnEntries;
  }

  getEntityEntries(): readonly EntityEntry[] {
    return this.entitiesSvc.entityEntries;
  }

  freezeController(): void {
    this.fpsController?.freeze();
  }

  unfreezeController(): void {
    this.fpsController?.unfreeze();
  }

  private animate(): void {
    this.rafId = requestAnimationFrame(this.animate.bind(this));

    const now = performance.now();
    const delta = Math.min((now - this.prevFrameTime) / 1000, 0.1);
    this.prevFrameTime = now;

    this.fpsController?.update(
      delta,
      (x, z) => this.worldSvc.getFloorHeight(x, z),
      this.entitiesSvc.staticBounds,
    );

    if (this.fpsController && this.fpsRimLight) {
      this.fpsRimLight.position.copy(this.fpsController.position);
    }

    if (this.fpsController && this.entitiesSvc.entities.length > 0) {
      const playerPos = this.fpsController.position;
      for (const e of this.entitiesSvc.entities) {
        e.update(delta, (x, z) => this.worldSvc.getFloorHeight(x, z), playerPos);
      }
      this.sceneSvc.camera.position.copy(playerPos);
    }

    this.entitiesSvc.updateAnimations(delta);
    this.entitiesSvc.separate(0.7);

    const crouching = this.fpsController?.isCrouching ?? false;
    if (crouching !== this._prevCrouching) {
      this._prevCrouching = crouching;
      this.bridge.emit(UI.CROUCH, crouching);
    }

    this.scriptFrameToggle = !this.scriptFrameToggle;
    if (this.scriptFrameToggle && this.scriptAPI) {
      for (const s of this.scripts) s.update(this.scriptAPI);
    }

    this.frames++;
    if (now - this.lastTime >= 500) {
      this.fps.set(Math.round((this.frames * 1000) / (now - this.lastTime)));
      this.frames = 0;
      this.lastTime = now;
    }

    this.sceneSvc.render(now);
  }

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
    if (this.fpsRimLight) {
      this.sceneSvc.scene?.remove(this.fpsRimLight);
      this.fpsRimLight = null;
    }
    this.worldSvc.disposeTerrain();
    this.entitiesSvc.dispose();
    this.scriptAPI = null;
    this.sceneSvc.dispose();
  }
}
