import { Injectable, inject } from '@angular/core';
import * as THREE from 'three';
import { GameEntitiesService, type SpawnEntry } from './game-entities.service';
import { GameWorldService } from './game-world.service';
import type { FpsController } from './controller/fps-controller';

@Injectable({ providedIn: 'root' })
export class PropPhysicsService {
   private readonly entitiesSvc = inject(GameEntitiesService);
   private readonly worldSvc = inject(GameWorldService);

   private static readonly _physTmpAxis = new THREE.Vector3();
   private static readonly _physTmpQuat = new THREE.Quaternion();
   private static readonly _physTmpLocal = new THREE.Vector3();
   private static readonly _physTmpPush = new THREE.Vector3();
   private static readonly _physTmpLever = new THREE.Vector3();
   private static readonly _physTmpCorners = new Float64Array(24);
   private static readonly _physTmpExtents = { minY: 0, maxY: 0, radius: 0 };

   wake(entry: SpawnEntry): void {
      entry.physicsAsleep = false;
      entry.physicsSleepTimer = 0;
   }

   applyImpulse(nameOrId: string, impulse: { x?: number; y?: number; z?: number }): void {
      const entry = this.entitiesSvc.spawnEntries.find(
         (e) => e.id === nameOrId || e.name === nameOrId,
      );
      if (!entry) { console.warn(`[physics.applyImpulse] Prop '${nameOrId}' not found.`); return; }
      if (!entry.physics) entry.physics = { position: true, weight: 0.5 };
      if (!entry.physics.position) entry.physics.position = true;
      if (!entry.physicVelocity) entry.physicVelocity = new THREE.Vector3();
      this.wake(entry);
      entry.physicVelocity.x += impulse.x ?? 0;
      entry.physicVelocity.y += impulse.y ?? 0;
      entry.physicVelocity.z += impulse.z ?? 0;
   }

   update(delta: number, fps: FpsController | null): void {
      for (const entry of this.entitiesSvc.spawnEntries) {
         if (!entry.physics?.position && !entry.physics?.rotation) continue;
         if (entry.mountedTo) continue;

         const group = entry.group;
         const pos = group.position;

         // ── Sleep mode: skip simulation while at rest ─────────────────────
         if (entry.physicsAsleep) {
            const sp = entry.physicsSleepPos;
            const moved = !sp
               || Math.abs(pos.x - sp.x) > 1e-4
               || Math.abs(pos.y - sp.y) > 1e-4
               || Math.abs(pos.z - sp.z) > 1e-4;
            if (!moved) continue;
            this.wake(entry);
         }

         if (!entry.physicVelocity) entry.physicVelocity = new THREE.Vector3();
         if (!entry.physicAngularVelocity) entry.physicAngularVelocity = new THREE.Vector3();
         const vel = entry.physicVelocity;
         const angVel = entry.physicAngularVelocity;

         // ── Position: gravity ────────────────────────────────────────────
         if (entry.physics.position) {
            vel.y -= 15 * delta;
            pos.x += vel.x * delta;
            pos.y += vel.y * delta;
            pos.z += vel.z * delta;
         }

         // ── Rotation: integrate angular velocity into quaternion ──────────
         if (entry.physics.rotation) {
            const speed = angVel.length();
            if (speed > 0.001) {
               PropPhysicsService._physTmpAxis.copy(angVel).divideScalar(speed);
               PropPhysicsService._physTmpQuat.setFromAxisAngle(PropPhysicsService._physTmpAxis, speed * delta);
               group.quaternion.premultiply(PropPhysicsService._physTmpQuat);
            }
         }

         // ── Floor collision (centre + rotated bbox) ──────────────────────
         const lowestOffset = this._lowestCornerOffset(entry);
         const floorH = this.worldSvc.getFloorHeight(pos.x, pos.z);
         const lowestY  = pos.y + lowestOffset;
         const onGround  = lowestY <= floorH + 0.05;

         if (lowestY < floorH) {
            pos.y += floorH - lowestY;
            if (vel.y < 0) {
               const impact = Math.abs(vel.y) > 0.5;
               vel.y = impact ? -vel.y * 0.3 : 0;
               vel.x *= 0.85;
               vel.z *= 0.85;
               if (impact) angVel.multiplyScalar(0.6);
            }
         }

         // ── Static obstacle collision (sphere vs OBB / capsule / ramp) ─────
         if (entry.localBbox) {
            const bbox = entry.localBbox;
            const sc   = entry.group.scale;
            const propR = Math.max(
               Math.max(Math.abs(bbox.max.x), Math.abs(bbox.min.x)) * Math.abs(sc.x),
               Math.max(Math.abs(bbox.max.y), Math.abs(bbox.min.y)) * Math.abs(sc.y),
               Math.max(Math.abs(bbox.max.z), Math.abs(bbox.min.z)) * Math.abs(sc.z),
            );
            const local = PropPhysicsService._physTmpLocal;
            const push  = PropPhysicsService._physTmpPush;

            for (const obs of this.entitiesSvc.staticBounds) {
               if (obs.kind === 'ramp') {
                  const surfY = obs.surfaceWorldYAt(pos.x, pos.z);
                  if (surfY === -Infinity) continue;
                  const bottomY = pos.y + bbox.min.y * Math.abs(sc.y);
                  if (bottomY < surfY) {
                     pos.y += surfY - bottomY;
                     if (vel.y < 0) {
                        const impact = Math.abs(vel.y) > 0.5;
                        vel.y = impact ? -vel.y * 0.3 : 0;
                        vel.x *= 0.85; vel.z *= 0.85;
                        if (impact) angVel.multiplyScalar(0.6);
                     }
                  }
                  continue;
               }

               if (obs.kind === 'capsule') {
                  const p0 = obs.p0, p1 = obs.p1;
                  const abx = p1.x - p0.x, aby = p1.y - p0.y, abz = p1.z - p0.z;
                  const abLenSq = abx*abx + aby*aby + abz*abz;
                  const t = abLenSq > 1e-12
                     ? Math.max(0, Math.min(1, ((pos.x-p0.x)*abx + (pos.y-p0.y)*aby + (pos.z-p0.z)*abz) / abLenSq))
                     : 0;
                  const cx = p0.x + t*abx, cy = p0.y + t*aby, cz = p0.z + t*abz;
                  const dx = pos.x - cx, dy = pos.y - cy, dz = pos.z - cz;
                  const dist = Math.sqrt(dx*dx + dy*dy + dz*dz);
                  const minD = obs.radius + propR;
                  if (dist >= minD || dist < 1e-8) continue;
                  const pen = minD - dist;
                  const nx = dx/dist, ny = dy/dist, nz = dz/dist;
                  pos.x += nx*pen; pos.y += ny*pen; pos.z += nz*pen;
                  const vAlong = vel.x*nx + vel.y*ny + vel.z*nz;
                  if (vAlong < 0) {
                     const r = Math.abs(vel.y) > 0.5 ? 0.4 : 0.1;
                     vel.x -= nx*vAlong*(1+r); vel.y -= ny*vAlong*(1+r); vel.z -= nz*vAlong*(1+r);
                     vel.multiplyScalar(0.9);
                     angVel.multiplyScalar(0.7);
                  }
                  continue;
               }

               // OBB: sphere vs oriented box.
               const obb = obs;
               const hx = obb.halfExtents.x, hy = obb.halfExtents.y, hz = obb.halfExtents.z;
               const dx0 = pos.x - obb.center.x, dy0 = pos.y - obb.center.y, dz0 = pos.z - obb.center.z;
               if (Math.abs(dx0) > hx+propR+0.1 || Math.abs(dy0) > hy+propR+0.1 || Math.abs(dz0) > hz+propR+0.1) continue;

               obb.worldToLocal(pos, local);
               const clx = Math.max(-hx, Math.min(hx, local.x));
               const cly = Math.max(-hy, Math.min(hy, local.y));
               const clz = Math.max(-hz, Math.min(hz, local.z));
               const ddx = local.x - clx, ddy = local.y - cly, ddz = local.z - clz;
               const dist2 = ddx*ddx + ddy*ddy + ddz*ddz;

               let nlx: number, nly: number, nlz: number, pen: number;
               if (dist2 < 1e-16) {
                  const dNX = hx - Math.abs(local.x);
                  const dNY = hy - Math.abs(local.y);
                  const dNZ = hz - Math.abs(local.z);
                  if (dNX <= dNY && dNX <= dNZ) { nlx = local.x >= 0 ? 1 : -1; nly = 0; nlz = 0; pen = dNX + propR; }
                  else if (dNY <= dNZ)           { nlx = 0; nly = local.y >= 0 ? 1 : -1; nlz = 0; pen = dNY + propR; }
                  else                           { nlx = 0; nly = 0; nlz = local.z >= 0 ? 1 : -1; pen = dNZ + propR; }
               } else {
                  const dist = Math.sqrt(dist2);
                  if (dist >= propR) continue;
                  pen = propR - dist;
                  nlx = ddx/dist; nly = ddy/dist; nlz = ddz/dist;
               }

               obb.localDirToWorld(push.set(nlx, nly, nlz), push);
               pos.addScaledVector(push, pen);
               const vAlong = vel.dot(push);
               if (vAlong < 0) {
                  const r = Math.abs(vel.y) > 0.5 ? 0.4 : 0.1;
                  vel.addScaledVector(push, -vAlong * (1 + r));
                  vel.multiplyScalar(0.9);
                  angVel.multiplyScalar(0.7);
               }
            }
         }

         // ── Rotation: angular acceleration from slope / airborne tumble ───
         if (entry.physics.rotation) {
            if (onGround) {
               const eps = 0.25;
               const h0 = this.worldSvc.getFloorHeight(pos.x, pos.z);
               const hX = this.worldSvc.getFloorHeight(pos.x + eps, pos.z);
               const hZ = this.worldSvc.getFloorHeight(pos.x, pos.z + eps);
               const slopeX = (hX - h0) / eps;
               const slopeZ = (hZ - h0) / eps;

               if (slopeX * slopeX + slopeZ * slopeZ > 0.04) {
                  const rollAccel = 10;
                  angVel.x += -slopeZ * rollAccel * delta;
                  angVel.z +=  slopeX * rollAccel * delta;
               }

               if (entry.localBbox) {
                  const bbox = entry.localBbox;
                  const sc = entry.group.scale;
                  const halfR = Math.max(
                     (bbox.max.x - bbox.min.x) * Math.abs(sc.x),
                     (bbox.max.y - bbox.min.y) * Math.abs(sc.y),
                     (bbox.max.z - bbox.min.z) * Math.abs(sc.z),
                  ) / 2;

                  const hspeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
                  if (hspeed > 0.3) {
                     const invR = 1 / Math.max(0.1, halfR);
                     const blend = Math.min(1, 6 * delta);
                     angVel.x += ( vel.z * invR - angVel.x) * blend;
                     angVel.z += (-vel.x * invR - angVel.z) * blend;
                  }

                  const lever = this._tipLeverArm(entry, PropPhysicsService._physTmpLever);
                  if (lever) {
                     const tipAccel = 15 * 0.5 / Math.max(0.05, halfR * halfR);
                     angVel.x += lever.z * tipAccel * delta;
                     angVel.z -= lever.x * tipAccel * delta;

                     const work = lever.z * angVel.x - lever.x * angVel.z;
                     if (work < 0) angVel.multiplyScalar(Math.max(0, 1 - 8 * delta));
                  }
               }
               angVel.multiplyScalar(Math.max(0, 1 - 1.5 * delta));
            } else {
               const hspeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
               if (hspeed > 0.1) {
                  const scale = 3 * delta / hspeed;
                  angVel.x +=  vel.z * scale;
                  angVel.z += -vel.x * scale;
               }
               angVel.multiplyScalar(Math.max(0, 1 - 0.3 * delta));
            }
         }

         // ── Fall asleep once settled ──────────────────────────────────────
         const restingLin = vel.lengthSq() < 0.01;
         const restingAng = angVel.lengthSq() < 0.0225;
         if (onGround && restingLin && restingAng) {
            entry.physicsSleepTimer = (entry.physicsSleepTimer ?? 0) + delta;
            if (entry.physicsSleepTimer >= 0.5) {
               entry.physicsAsleep = true;
               vel.set(0, 0, 0);
               angVel.set(0, 0, 0);
               (entry.physicsSleepPos ??= new THREE.Vector3()).copy(pos);
            }
         } else {
            entry.physicsSleepTimer = 0;
         }

         if (entry.collisionEnabled !== false && !entry.physics?.position) {
            this.entitiesSvc.updateStaticBounds(entry.id);
         }
      }

      // ── Prop-to-prop collision ────────────────────────────────────────────
      const physProps = this.entitiesSvc.spawnEntries.filter(
         (e) => (e.physics?.position || e.physics?.rotation) && !e.mountedTo,
      );

      for (let i = 0; i < physProps.length; i++) {
         for (let j = i + 1; j < physProps.length; j++) {
            const a = physProps[i];
            const b = physProps[j];
            if (a.physicsAsleep && b.physicsAsleep) continue;

            const posA = a.group.position;
            const posB = b.group.position;

            const extA = this._worldExtents(a);
            const radA = extA ? extA.radius : 0.5;
            const extB = this._worldExtents(b);
            const radB = extB ? extB.radius : 0.5;

            const dx = posB.x - posA.x;
            const dz = posB.z - posA.z;
            const dist2 = dx * dx + dz * dz;
            const minDist = radA + radB;
            if (dist2 >= minDist * minDist || dist2 < 1e-6) continue;

            if (a.physicsAsleep) this.wake(a);
            if (b.physicsAsleep) this.wake(b);

            const dist = Math.sqrt(dist2);
            const nx = dx / dist;
            const nz = dz / dist;

            const massA = Math.max(0.01, a.physics?.weight ?? 0.5);
            const massB = Math.max(0.01, b.physics?.weight ?? 0.5);
            const invTotal = 1 / (massA + massB);

            const overlap = minDist - dist;
            const shareA = massB * invTotal;
            const shareB = massA * invTotal;
            if (a.physics?.position) { posA.x -= nx * overlap * shareA; posA.z -= nz * overlap * shareA; }
            if (b.physics?.position) { posB.x += nx * overlap * shareB; posB.z += nz * overlap * shareB; }

            const velA = a.physicVelocity;
            const velB = b.physicVelocity;
            if (velA && velB) {
               const relVn = (velA.x - velB.x) * nx + (velA.z - velB.z) * nz;
               if (relVn < 0) {
                  const restitution = 0.3;
                  const j = -(1 + restitution) * relVn * invTotal;
                  if (a.physics?.position) { velA.x += j * massB * nx; velA.z += j * massB * nz; }
                  if (b.physics?.position) { velB.x -= j * massA * nx; velB.z -= j * massA * nz; }
               }
            }
         }
      }

      // ── Player → prop impulse ────────────────────────────────────────────
      if (fps) {
         const playerPos = fps.bodyPosition;
         const playerVel = (fps as unknown as { velocity: THREE.Vector3 }).velocity;
         const PLAYER_R = 0.3;
         const playerFeetY = fps.isMounted ? playerPos.y : playerPos.y - fps.eyeHeight;
         const playerHeadY = fps.isMounted ? playerPos.y + fps.eyeHeight : playerPos.y;

         for (const entry of physProps) {
            const hasPosPhys = !!entry.physics?.position;
            const hasRotPhys = !!(entry.physics?.rotation && entry.physicAngularVelocity);
            if (!hasPosPhys && !hasRotPhys) continue;

            const propPos = entry.group.position;
            const ext = this._worldExtents(entry);
            const propMinY = propPos.y + (ext ? ext.minY : -0.5);
            const propMaxY = propPos.y + (ext ? ext.maxY :  0.5);
            const propR = ext ? ext.radius : 0.5;

            const dx = propPos.x - playerPos.x;
            const dz = propPos.z - playerPos.z;
            const dist2 = dx * dx + dz * dz;
            const minDist = PLAYER_R + propR;

            if (propMinY >= playerHeadY || propMaxY <= playerFeetY) continue;
            if (dist2 >= minDist * minDist || dist2 < 1e-6) continue;

            if (entry.physicsAsleep) this.wake(entry);

            const dist = Math.sqrt(dist2);
            const nx = dx / dist;
            const nz = dz / dist;

            const playerMass = fps.weight;
            const propMass = Math.max(0.01, entry.physics?.weight ?? 0.5);
            const totalMass = playerMass + propMass;
            const propShare = playerMass / totalMass;
            const playerShare = propMass / totalMass;

            if (hasPosPhys) {
               const overlap = minDist - dist;
               propPos.x += nx * overlap * propShare;
               propPos.z += nz * overlap * propShare;
               playerPos.x -= nx * overlap * playerShare;
               playerPos.z -= nz * overlap * playerShare;
            }

            const relVn = playerVel.x * nx + playerVel.z * nz;
            if (relVn > 0) {
               const restitution = 0.4;
               const impulseMag = (1 + restitution) * relVn * playerMass / totalMass;

               if (hasPosPhys) {
                  playerVel.x -= relVn * nx * playerShare;
                  playerVel.z -= relVn * nz * playerShare;

                  const propVel = entry.physicVelocity!;
                  propVel.x += impulseMag * nx;
                  propVel.z += impulseMag * nz;
               }

               if (hasRotPhys) {
                  const angVel = entry.physicAngularVelocity!;
                  angVel.x +=  nz * impulseMag * 0.5;
                  angVel.z += -nx * impulseMag * 0.5;
                  const playerCenterY = playerFeetY + fps.eyeHeight * 0.5;
                  const propCenterY = (propMinY + propMaxY) / 2;
                  const yOffset = playerCenterY - propCenterY;
                  const tipScale = 1.5 / Math.max(0.1, propR);
                  angVel.x += yOffset * nz * impulseMag * tipScale;
                  angVel.z -= yOffset * nx * impulseMag * tipScale;
               }
            }
         }
      }
   }

   /**
    * Returns the Y offset from the group origin to its lowest corner after
    * applying the current rotation and scale.
    */
   private _lowestCornerOffset(entry: SpawnEntry): number {
      const bbox = entry.localBbox;
      if (!bbox) return 0;

      const { x: qx, y: qy, z: qz, w: qw } = entry.group.quaternion;
      const { x: sx, y: sy, z: sz } = entry.group.scale;

      const r10 = 2 * (qx * qy + qw * qz);
      const r11 = 1 - 2 * (qx * qx + qz * qz);
      const r12 = 2 * (qy * qz - qw * qx);

      let minY = Infinity;
      for (let i = 0; i < 8; i++) {
         const cx = (i & 1 ? bbox.max.x : bbox.min.x) * sx;
         const cy = (i & 2 ? bbox.max.y : bbox.min.y) * sy;
         const cz = (i & 4 ? bbox.max.z : bbox.min.z) * sz;
         const ry = r10 * cx + r11 * cy + r12 * cz;
         if (ry < minY) minY = ry;
      }
      return minY;
   }

   /**
    * Horizontal lever arm from the support footprint to the centre of mass.
    */
   private _tipLeverArm(entry: SpawnEntry, out: THREE.Vector3): THREE.Vector3 | null {
      const corners = this._rotatedCorners(entry);
      if (!corners) return null;

      let minY = Infinity;
      for (let i = 0; i < 8; i++) {
         if (corners[i * 3 + 1] < minY) minY = corners[i * 3 + 1];
      }

      let sumX = 0, sumZ = 0, n = 0, comX = 0, comZ = 0;
      for (let i = 0; i < 8; i++) {
         comX += corners[i * 3] / 8;
         comZ += corners[i * 3 + 2] / 8;
         if (corners[i * 3 + 1] <= minY + 0.04) {
            sumX += corners[i * 3];
            sumZ += corners[i * 3 + 2];
            n++;
         }
      }
      if (!n) return null;

      return out.set(comX - sumX / n, 0, comZ - sumZ / n);
   }

   /**
    * Rotates the scaled local-bbox corners into world space into the shared
    * scratch buffer. Returns null when the entry has no local bbox.
    */
   private _rotatedCorners(entry: SpawnEntry): Float64Array | null {
      const bbox = entry.localBbox;
      if (!bbox) return null;

      const { x: qx, y: qy, z: qz, w: qw } = entry.group.quaternion;
      const { x: sx, y: sy, z: sz } = entry.group.scale;

      const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qw * qz), r02 = 2 * (qx * qz + qw * qy);
      const r10 = 2 * (qx * qy + qw * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qw * qx);
      const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = 1 - 2 * (qx * qx + qy * qy);

      const corners = PropPhysicsService._physTmpCorners;
      for (let i = 0; i < 8; i++) {
         const cx = (i & 1 ? bbox.max.x : bbox.min.x) * sx;
         const cy = (i & 2 ? bbox.max.y : bbox.min.y) * sy;
         const cz = (i & 4 ? bbox.max.z : bbox.min.z) * sz;
         corners[i * 3]     = r00 * cx + r01 * cy + r02 * cz;
         corners[i * 3 + 1] = r10 * cx + r11 * cy + r12 * cz;
         corners[i * 3 + 2] = r20 * cx + r21 * cy + r22 * cz;
      }
      return corners;
   }

   /**
    * World-space collision extents of a prop derived from its rotated bbox corners.
    * Result is written into a shared scratch object — copy values before the next call.
    */
   private _worldExtents(entry: SpawnEntry): { minY: number; maxY: number; radius: number } | null {
      const corners = this._rotatedCorners(entry);
      if (!corners) return null;

      let minY = Infinity, maxY = -Infinity, r2 = 0;
      for (let i = 0; i < 8; i++) {
         const x = corners[i * 3], y = corners[i * 3 + 1], z = corners[i * 3 + 2];
         if (y < minY) minY = y;
         if (y > maxY) maxY = y;
         const d2 = x * x + z * z;
         if (d2 > r2) r2 = d2;
      }

      const out = PropPhysicsService._physTmpExtents;
      out.minY = minY;
      out.maxY = maxY;
      out.radius = Math.sqrt(r2);
      return out;
   }
}
