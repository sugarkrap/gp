import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { ThreeService } from "../../../app/three/three.service";
import type {
  CameraAPI,
  ProceduralCameraOptions,
  CameraTweenOptions,
  SettingValue,
} from "../../game-api.types";
import type { MountConfig } from "../../../app/three/controller/fps-controller";

@Injectable({ providedIn: "root" })
export class CameraService {
  private readonly three = inject(ThreeService);

  private readonly _proceduralCameras = new Map<string, MountConfig>();

  readonly api: CameraAPI = {
    create: (_name: string): void => {
      // No-op in preload and at runtime; cameras are wired by attachModel/attachBone.
    },

    attachModel: (
      name: string,
      modelName: string,
      options?: ProceduralCameraOptions,
    ): void => {
      const group =
        this.three.findBone(modelName, modelName) ??
        (() => {
          const entries = this.three.getSpawnEntries();
          return entries.find((e) => e.name === modelName)?.group ?? null;
        })();
      if (!group) {
        throw new Error(
          `[camera.attachModel] Model '${modelName}' not found in the scene.`,
        );
      }
      this._proceduralCameras.set(name, this._buildMountConfig(group, options, false));
    },

    attachBone: (
      name: string,
      bonePath: string,
      options?: ProceduralCameraOptions,
    ): void => {
      const slash = bonePath.indexOf("/");
      if (slash < 0) {
        throw new Error(
          `[camera.attachBone] bonePath must be 'ModelName/BoneName', got: '${bonePath}'`,
        );
      }
      const modelName = bonePath.slice(0, slash);
      const boneName  = bonePath.slice(slash + 1);
      const bone      = this.three.findBone(modelName, boneName);
      if (!bone) {
        const entries    = this.three.getSpawnEntries();
        const modelExists = entries.some((e) => e.name === modelName);
        if (!modelExists) {
          throw new Error(
            `[camera.attachBone] Model '${modelName}' not found in the scene.`,
          );
        }
        throw new Error(
          `[camera.attachBone] Bone '${boneName}' not found in '${modelName}'.`,
        );
      }
      const modelRoot =
        this.three.findBone(modelName, modelName) ??
        (() => {
          const entries = this.three.getSpawnEntries();
          return entries.find((e) => e.name === modelName)?.group ?? null;
        })();
      if (!modelRoot) {
        throw new Error(
          `[camera.attachBone] Model root '${modelName}' not found in the scene.`,
        );
      }
      this._proceduralCameras.set(name, this._buildMountConfig(modelRoot, options, true, bone));
    },

    destroy: (name: string): void => {
      const config = this._proceduralCameras.get(name);
      if (!config) return;
      if (this.three.isActiveMountConfig(config)) {
        this.three.dismountCamera();
      }
      this._proceduralCameras.delete(name);
    },
  };

  /** Route the `camera` setting key: mount, teleport, or dismount. */
  apply(value: string | null, tweenPos: boolean, tweenRot: boolean): void {
    if (!value) {
      this.three.dismountCamera();
      return;
    }

    const procConfig = this._proceduralCameras.get(value);
    if (procConfig) {
      this.three.mountCameraFromConfig(procConfig, tweenPos, tweenRot);
      return;
    }

    const slash = value.indexOf("/");
    if (slash < 0) {
      if (!this.three.teleportToSceneCamera(value, tweenPos, tweenRot)) {
        throw new Error(
          `[set] Camera '${value}' not found as a procedural camera or scene camera.`,
        );
      }
      return;
    }

    const modelName = value.slice(0, slash);
    const camName   = value.slice(slash + 1);
    if (!this.three.mountCamera(modelName, camName, tweenPos, tweenRot)) {
      const knownModel = this.three.getSpawnEntries().some((e) => e.name === modelName);
      if (!knownModel) {
        throw new Error(`[set] Model '${modelName}' not found in the scene.`);
      }
      throw new Error(
        `[set] Camera mount '${camName}' not found on model '${modelName}'. Use the Prop Camera tool to add mounts.`,
      );
    }
  }

  /** Route the `camera.fov` setting key. */
  applyFov(value: SettingValue, tweenPosOrRot: boolean, duration: number): void {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`[set] 'camera.fov' expects a number, got: ${value}`);
    }
    if (value < 1 || value > 179) {
      throw new Error(`[set] 'camera.fov' must be between 1 and 179, got: ${value}`);
    }
    this.three.setFov(value, tweenPosOrRot ? duration : 0);
  }

  resolveTween(
    rawOptions?: { tween?: CameraTweenOptions | boolean } | boolean,
  ): { tweenPos: boolean; tweenRot: boolean; duration: number } {
    if (rawOptions === true) return { tweenPos: true, tweenRot: true, duration: 500 };
    if (rawOptions && typeof rawOptions === "object") {
      const t = rawOptions.tween;
      if (t === true) return { tweenPos: true, tweenRot: true, duration: 500 };
      if (t && typeof t === "object") {
        return {
          tweenPos: t.position ?? false,
          tweenRot: t.rotation ?? false,
          duration: t.duration ?? 500,
        };
      }
    }
    return { tweenPos: false, tweenRot: false, duration: 500 };
  }

  private _buildMountConfig(
    root: THREE.Object3D,
    options: ProceduralCameraOptions | undefined,
    readonly: boolean,
    mountNode?: THREE.Object3D,
  ): MountConfig {
    const pos = options?.position ?? [0, 0, 0];
    let localQ: [number, number, number, number];
    if (options?.quaternion) {
      localQ = options.quaternion;
    } else {
      const rot = options?.rotation ?? [0, 0, 0];
      const euler = new THREE.Euler(
        THREE.MathUtils.degToRad(rot[0]),
        THREE.MathUtils.degToRad(rot[1]),
        THREE.MathUtils.degToRad(rot[2]),
        "XYZ",
      );
      const q = new THREE.Quaternion().setFromEuler(euler);
      localQ = [q.x, q.y, q.z, q.w];
    }
    return { localPosition: pos, localQuaternion: localQ, modelRoot: root, mountNode, readonly };
  }
}
