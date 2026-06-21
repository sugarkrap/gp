import { Injectable, inject } from '@angular/core';
import * as THREE from 'three';
import type { PropMountOptions } from '../../api/game-api.types';
import { GameEntitiesService, type SpawnEntry } from './game-entities.service';
import { GameSceneService } from './game-scene.service';
import { PropPhysicsService } from './prop-physics.service';

interface _LaggedMount {
   spawnId: string;
   targetObj: THREE.Object3D;
   localPosition: THREE.Vector3;
   localQuaternion: THREE.Quaternion;
   weight: number;
}

interface _MidpointAnchor {
   spawnId: string;
   anchor: THREE.Object3D;
   boneA: THREE.Object3D;
   boneB: THREE.Object3D;
   targetGroup: THREE.Object3D;
}

@Injectable({ providedIn: 'root' })
export class PropMountService {
   private readonly entitiesSvc = inject(GameEntitiesService);
   private readonly sceneSvc = inject(GameSceneService);
   private readonly physicsSvc = inject(PropPhysicsService);

   private _laggedMounts: _LaggedMount[] = [];
   private _midpointAnchors: _MidpointAnchor[] = [];

   private static readonly _midTmpA = new THREE.Vector3();
   private static readonly _midTmpB = new THREE.Vector3();
   private static readonly _lagTmpVec = new THREE.Vector3();
   private static readonly _lagTmpQuat = new THREE.Quaternion();
   private static readonly _lagTmpMat = new THREE.Matrix4();
   private static readonly _lagTmpScale = new THREE.Vector3(1, 1, 1);

   /** Parse the PropMountOptions.rotation formats into a quaternion. */
   static parseRotation(
      r: NonNullable<PropMountOptions['rotation']>,
   ): THREE.Quaternion {
      if (Array.isArray(r)) {
         if (r.length === 3) {
            const deg = Math.PI / 180;
            return new THREE.Quaternion().setFromEuler(
               new THREE.Euler(r[0] * deg, r[1] * deg, r[2] * deg),
            );
         }
         return new THREE.Quaternion(r[0], r[1], r[2], r[3]);
      }
      if ('w' in r) return new THREE.Quaternion(r.x, r.y, r.z, r.w);
      return new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x, r.y, r.z));
   }

   updateMidpointAnchors(): void {
      for (const rec of this._midpointAnchors) this._updateMidpointAnchor(rec);
   }

   updateLaggedMounts(delta: number): void {
      if (!this._laggedMounts.length) return;
      const tmpVec  = PropMountService._lagTmpVec;
      const tmpQuat = PropMountService._lagTmpQuat;
      const tmpMat  = PropMountService._lagTmpMat;
      for (const m of this._laggedMounts) {
         const entry = this.entitiesSvc.spawnEntries.find((e) => e.id === m.spawnId);
         if (!entry) continue;
         m.targetObj.updateWorldMatrix(true, false);
         tmpMat.compose(m.localPosition, m.localQuaternion, PropMountService._lagTmpScale);
         tmpMat.premultiply(m.targetObj.matrixWorld);
         tmpVec.setFromMatrixPosition(tmpMat);
         tmpQuat.setFromRotationMatrix(tmpMat);
         if (m.weight <= 0) {
            entry.group.position.copy(tmpVec);
            entry.group.quaternion.copy(tmpQuat);
         } else {
            const k = (1 - m.weight) / m.weight * 6;
            const t = 1 - Math.exp(-k * delta);
            entry.group.position.lerp(tmpVec, t);
            entry.group.quaternion.slerp(tmpQuat, t);
         }
      }
   }

   dispose(): void {
      this._laggedMounts = [];
      this._midpointAnchors = [];
   }

   /**
    * Mount a spawned prop onto another model or prop.
    */
   propMountTo(
      sourceNameOrId: string,
      targetNameOrId: string,
      options?: PropMountOptions,
   ): void {
      const sourceEntry = this._resolve(sourceNameOrId);
      if (!sourceEntry) {
         console.warn(`[prop.mountTo] Source prop '${sourceNameOrId}' not found.`);
         return;
      }
      const targetEntry = this._resolve(targetNameOrId);
      if (!targetEntry) {
         console.warn(`[prop.mountTo] Target '${targetNameOrId}' not found.`);
         return;
      }

      this._clearLaggedMount(sourceEntry.id);
      this._clearMidpointAnchor(sourceEntry.id);

      const sourceGroup = sourceEntry.group;
      const preMountWorldQuat = sourceGroup.getWorldQuaternion(new THREE.Quaternion());
      const preMountWorldPos = sourceGroup.getWorldPosition(new THREE.Vector3());
      let parentObj: THREE.Object3D = targetEntry.group;
      const basePos = new THREE.Vector3(0, 0, 0);
      const baseQuat = new THREE.Quaternion(0, 0, 0, 1);
      let mountPointUsed = false;
      let midpointUsed = false;

      if (options?.targetBonesMidpoint) {
         const [nameA, nameB] = options.targetBonesMidpoint;
         const boneA =
            this.entitiesSvc.findBone(targetEntry.name, nameA) ??
            targetEntry.group.getObjectByName(nameA);
         const boneB =
            this.entitiesSvc.findBone(targetEntry.name, nameB) ??
            targetEntry.group.getObjectByName(nameB);
         if (boneA && boneB && this.sceneSvc.scene) {
            const anchor = new THREE.Object3D();
            this.sceneSvc.scene.add(anchor);
            const rec: _MidpointAnchor = {
               spawnId: sourceEntry.id,
               anchor,
               boneA,
               boneB,
               targetGroup: targetEntry.group,
            };
            this._midpointAnchors.push(rec);
            this._updateMidpointAnchor(rec);
            parentObj = anchor;
            midpointUsed = true;
         } else {
            console.warn(
               `[prop.mountTo] Midpoint bones '${nameA}'/'${nameB}' not found on '${targetNameOrId}', mounting to model root.`,
            );
         }
      }

      if (!midpointUsed && options?.targetMountPointName) {
         const mount = targetEntry.collisionData?.mounts?.find(
            (m) => m.name === options!.targetMountPointName,
         );
         if (mount) {
            basePos.set(mount.position[0], mount.position[1], mount.position[2]);
            if (mount.quaternion) {
               baseQuat.set(
                  mount.quaternion[0], mount.quaternion[1],
                  mount.quaternion[2], mount.quaternion[3],
               );
            }
            mountPointUsed = true;
            if (mount.boneName && !options?.targetBoneToMount) {
               const bone = targetEntry.group.getObjectByName(mount.boneName);
               if (bone) {
                  parentObj = bone;
               } else {
                  console.warn(
                     `[prop.mountTo] Bone '${mount.boneName}' for mount point '${mount.name}' not found on '${targetNameOrId}', mounting to model root.`,
                  );
               }
            }
         } else {
            console.warn(
               `[prop.mountTo] Mount point '${options.targetMountPointName}' not found on '${targetNameOrId}'.`,
            );
         }
      }

      if (!midpointUsed && options?.targetBoneToMount) {
         const bone =
            this.entitiesSvc.findBone(targetEntry.name, options.targetBoneToMount) ??
            targetEntry.group.getObjectByName(options.targetBoneToMount);
         if (bone) {
            parentObj = bone;
         } else {
            console.warn(
               `[prop.mountTo] Bone '${options.targetBoneToMount}' not found on '${targetNameOrId}', mounting to model root.`,
            );
         }
      }

      void mountPointUsed; // acknowledged; used implicitly through basePos/baseQuat

      const userPosOffset = new THREE.Vector3(0, 0, 0);
      if (options?.position) {
         const p = options.position;
         if (Array.isArray(p)) {
            userPosOffset.set(p[0], p[1], p[2]);
         } else {
            userPosOffset.set(p.x, p.y, p.z);
         }
      }

      if (options?.rotation) {
         baseQuat.multiply(PropMountService.parseRotation(options.rotation));
      }

      const localScale = options?.scale
         ? new THREE.Vector3(...options.scale)
         : sourceGroup.scale.clone();

      if (sourceGroup.parent) {
         sourceGroup.parent.remove(sourceGroup);
      }
      parentObj.add(sourceGroup);

      if (midpointUsed) {
         sourceGroup.position.copy(userPosOffset);
         if (options?.rotation) {
            sourceGroup.quaternion.copy(baseQuat);
         } else {
            sourceGroup.quaternion
               .copy(parentObj.quaternion)
               .invert()
               .multiply(preMountWorldQuat);
         }
      } else if (parentObj !== targetEntry.group) {
         let boneBindInv: THREE.Matrix4 | undefined;
         targetEntry.group.traverse((node: THREE.Object3D) => {
            const sm = node as THREE.SkinnedMesh;
            if (!sm.isSkinnedMesh || !sm.skeleton || boneBindInv !== undefined) return;
            const idx = sm.skeleton.bones.indexOf(parentObj as THREE.Bone);
            if (idx >= 0) boneBindInv = sm.skeleton.boneInverses[idx];
         });

         if (boneBindInv !== undefined) {
            const modelScale = new THREE.Vector3();
            targetEntry.group.getWorldScale(modelScale);
            sourceGroup.position
               .copy(basePos)
               .multiply(modelScale)
               .applyMatrix4(boneBindInv);
            sourceGroup.position.add(userPosOffset);
            const boneBindInvQuat = new THREE.Quaternion().setFromRotationMatrix(boneBindInv);
            sourceGroup.quaternion.copy(boneBindInvQuat).multiply(baseQuat);
         } else {
            targetEntry.group.updateWorldMatrix(true, false);
            const modelWorldQuat = new THREE.Quaternion().setFromRotationMatrix(
               targetEntry.group.matrixWorld,
            );
            const parentWorldQuat = new THREE.Quaternion().setFromRotationMatrix(
               parentObj.matrixWorld,
            );
            const parentWorldInv = new THREE.Matrix4()
               .copy(parentObj.matrixWorld)
               .invert();
            sourceGroup.position
               .copy(basePos)
               .applyMatrix4(targetEntry.group.matrixWorld)
               .applyMatrix4(parentWorldInv);
            sourceGroup.position.add(userPosOffset);
            const worldQuat = modelWorldQuat.clone().multiply(baseQuat);
            sourceGroup.quaternion.copy(
               parentWorldQuat.clone().invert().multiply(worldQuat),
            );
         }
      } else {
         sourceGroup.position.copy(basePos).add(userPosOffset);
         sourceGroup.quaternion.copy(baseQuat);
      }

      sourceGroup.scale.copy(localScale);
      sourceGroup.updateMatrix();
      sourceGroup.updateWorldMatrix(true, false);

      sourceEntry.mountedTo = targetEntry.id;
      this.entitiesSvc.removeStaticBounds(sourceEntry.id);

      if (options?.lag !== undefined) {
         const w = options.lag === true ? 0.7 : (options.lag.weight ?? 0.7);
         const localPos  = sourceGroup.position.clone();
         const localQuat = sourceGroup.quaternion.clone();
         parentObj.remove(sourceGroup);
         this.sceneSvc.scene?.add(sourceGroup);
         sourceGroup.position.copy(preMountWorldPos);
         sourceGroup.quaternion.copy(preMountWorldQuat);
         this._laggedMounts.push({
            spawnId: sourceEntry.id,
            targetObj: parentObj,
            localPosition: localPos,
            localQuaternion: localQuat,
            weight: w,
         });
      }
   }

   propUnmount(sourceNameOrId: string): void {
      const sourceEntry = this._resolve(sourceNameOrId);
      if (!sourceEntry) {
         console.warn(`[prop.unmount] Source prop '${sourceNameOrId}' not found.`);
         return;
      }
      if (!sourceEntry.mountedTo) {
         console.warn(`[prop.unmount] Prop '${sourceNameOrId}' is not mounted.`);
         return;
      }

      const sourceGroup = sourceEntry.group;
      const scene = this.sceneSvc.scene;
      if (!scene) {
         console.warn(`[prop.unmount] No scene available.`);
         return;
      }

      sourceGroup.updateWorldMatrix(true, false);

      const worldPos = new THREE.Vector3();
      const worldQuat = new THREE.Quaternion();
      const worldScl = new THREE.Vector3();
      sourceGroup.matrixWorld.decompose(worldPos, worldQuat, worldScl);

      if (sourceGroup.parent) {
         sourceGroup.parent.remove(sourceGroup);
      }
      scene.add(sourceGroup);

      sourceGroup.position.copy(worldPos);
      sourceGroup.quaternion.copy(worldQuat);
      sourceGroup.scale.copy(worldScl);
      sourceGroup.updateMatrix();
      sourceGroup.updateWorldMatrix(true, false);

      sourceEntry.mountedTo = undefined;
      this.entitiesSvc.updateStaticBounds(sourceEntry.id);

      if (sourceEntry.physics?.position || sourceEntry.physics?.rotation) {
         sourceEntry.physicVelocity?.set(0, 0, 0);
         sourceEntry.physicAngularVelocity?.set(0, 0, 0);
         this.physicsSvc.wake(sourceEntry);
      }

      this._clearLaggedMount(sourceEntry.id);
      this._clearMidpointAnchor(sourceEntry.id);
   }

   propSetMountRotation(
      nameOrId: string,
      rotation: NonNullable<PropMountOptions['rotation']>,
   ): void {
      const entry = this._resolve(nameOrId);
      if (!entry) {
         console.warn(`[prop.setMountRotation] Prop '${nameOrId}' not found.`);
         return;
      }
      if (!entry.mountedTo) {
         console.warn(`[prop.setMountRotation] Prop '${nameOrId}' is not mounted.`);
         return;
      }
      const quat = PropMountService.parseRotation(rotation);
      const lag = this._laggedMounts.find((m) => m.spawnId === entry.id);
      if (lag) {
         lag.localQuaternion.copy(quat);
         return;
      }
      entry.group.quaternion.copy(quat);
      entry.group.updateWorldMatrix(true, false);
   }

   propRotateMount(
      nameOrId: string,
      rotation: NonNullable<PropMountOptions['rotation']>,
   ): void {
      const entry = this._resolve(nameOrId);
      if (!entry) {
         console.warn(`[prop.rotateMount] Prop '${nameOrId}' not found.`);
         return;
      }
      if (!entry.mountedTo) {
         console.warn(`[prop.rotateMount] Prop '${nameOrId}' is not mounted.`);
         return;
      }
      const quat = PropMountService.parseRotation(rotation);
      const lag = this._laggedMounts.find((m) => m.spawnId === entry.id);
      if (lag) {
         lag.localQuaternion.premultiply(quat);
         return;
      }
      entry.group.quaternion.premultiply(quat);
      entry.group.updateWorldMatrix(true, false);
   }

   private _resolve(nameOrId: string): SpawnEntry | undefined {
      return this.entitiesSvc.spawnEntries.find(
         (e) => e.id === nameOrId || e.name === nameOrId,
      );
   }

   private _clearLaggedMount(spawnId: string): void {
      this._laggedMounts = this._laggedMounts.filter((m) => m.spawnId !== spawnId);
   }

   private _clearMidpointAnchor(spawnId: string): void {
      this._midpointAnchors = this._midpointAnchors.filter((m) => {
         if (m.spawnId !== spawnId) return true;
         m.anchor.parent?.remove(m.anchor);
         return false;
      });
   }

   private _updateMidpointAnchor(rec: _MidpointAnchor): void {
      rec.boneA.updateWorldMatrix(true, false);
      rec.boneB.updateWorldMatrix(true, false);
      const a = PropMountService._midTmpA.setFromMatrixPosition(rec.boneA.matrixWorld);
      const b = PropMountService._midTmpB.setFromMatrixPosition(rec.boneB.matrixWorld);
      rec.anchor.position.copy(a).add(b).multiplyScalar(0.5);
      rec.targetGroup.getWorldQuaternion(rec.anchor.quaternion);
      rec.anchor.updateWorldMatrix(false, false);
   }
}
