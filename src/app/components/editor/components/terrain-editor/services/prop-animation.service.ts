import { Injectable } from "@angular/core";
import * as THREE from "three";
import type { PropAnimation, BoneKeyframe } from "../../../../../common/models/prop-animation.model";

@Injectable({ providedIn: "root" })
export class PropAnimationService {
  // ── HTTP ────────────────────────────────────────────────────────────────────

  async listAnimations(objectId: string): Promise<PropAnimation[]> {
    const r = await fetch(`/api/prop-animations?objectId=${encodeURIComponent(objectId)}`);
    if (!r.ok) return [];
    const data = await r.json() as { animations: PropAnimation[] };
    return data.animations ?? [];
  }

  async saveAnimation(anim: PropAnimation): Promise<string> {
    const r = await fetch("/api/prop-animations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(anim),
    });
    const data = await r.json() as { ok: boolean; id: string };
    return data.id;
  }

  async deleteAnimation(id: string): Promise<void> {
    await fetch(`/api/prop-animations/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  // ── Bone helpers ─────────────────────────────────────────────────────────────

  collectBones(modelGroup: THREE.Group): THREE.Bone[] {
    const bones: THREE.Bone[] = [];
    modelGroup.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Bone).isBone) bones.push(node as THREE.Bone);
    });
    return bones;
  }

  captureCurrentPose(modelGroup: THREE.Group): Map<string, Omit<BoneKeyframe, "time">> {
    const map = new Map<string, Omit<BoneKeyframe, "time">>();
    modelGroup.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Bone).isBone) {
        const b = node as THREE.Bone;
        map.set(b.name, {
          position: [b.position.x, b.position.y, b.position.z],
          quaternion: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
          scale: [b.scale.x, b.scale.y, b.scale.z],
        });
      }
    });
    return map;
  }

  // ── Tween ───────────────────────────────────────────────────────────────────

  applyPoseAtTime(modelGroup: THREE.Group, anim: PropAnimation, time: number): void {
    const boneMap = new Map<string, THREE.Bone>();
    modelGroup.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Bone).isBone) boneMap.set(node.name, node as THREE.Bone);
    });

    for (const track of anim.tracks) {
      const bone = boneMap.get(track.bone);
      if (!bone || !track.keyframes.length) continue;

      const kfs = [...track.keyframes].sort((a, b) => a.time - b.time);
      if (kfs.length === 1) { this.applyKeyframe(bone, kfs[0]); continue; }

      const first = kfs[0], last = kfs[kfs.length - 1];
      if (time <= first.time) { this.applyKeyframe(bone, first); continue; }
      if (time >= last.time) { this.applyKeyframe(bone, last); continue; }

      let lo = first, hi = last;
      for (let i = 0; i < kfs.length - 1; i++) {
        if (kfs[i].time <= time && kfs[i + 1].time >= time) { lo = kfs[i]; hi = kfs[i + 1]; break; }
      }
      const t = (time - lo.time) / (hi.time - lo.time);
      bone.position.set(
        lo.position[0] + (hi.position[0] - lo.position[0]) * t,
        lo.position[1] + (hi.position[1] - lo.position[1]) * t,
        lo.position[2] + (hi.position[2] - lo.position[2]) * t,
      );
      const q = new THREE.Quaternion(lo.quaternion[0], lo.quaternion[1], lo.quaternion[2], lo.quaternion[3]);
      q.slerp(new THREE.Quaternion(hi.quaternion[0], hi.quaternion[1], hi.quaternion[2], hi.quaternion[3]), t);
      bone.quaternion.copy(q);
      bone.scale.set(
        lo.scale[0] + (hi.scale[0] - lo.scale[0]) * t,
        lo.scale[1] + (hi.scale[1] - lo.scale[1]) * t,
        lo.scale[2] + (hi.scale[2] - lo.scale[2]) * t,
      );
    }
  }

  private applyKeyframe(bone: THREE.Bone, kf: BoneKeyframe): void {
    bone.position.set(kf.position[0], kf.position[1], kf.position[2]);
    bone.quaternion.set(kf.quaternion[0], kf.quaternion[1], kf.quaternion[2], kf.quaternion[3]);
    bone.scale.set(kf.scale[0], kf.scale[1], kf.scale[2]);
  }

  // ── Original-pose save/restore (call on enter/exit animate mode) ─────────────

  private readonly savedPoses = new Map<
    string,
    Map<string, { pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 }>
  >();

  savePose(objectId: string, modelGroup: THREE.Group): void {
    const map = new Map<string, { pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 }>();
    modelGroup.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Bone).isBone) {
        const b = node as THREE.Bone;
        map.set(b.name, { pos: b.position.clone(), quat: b.quaternion.clone(), scale: b.scale.clone() });
      }
    });
    this.savedPoses.set(objectId, map);
  }

  restorePose(objectId: string, modelGroup: THREE.Group): void {
    const map = this.savedPoses.get(objectId);
    if (!map) return;
    modelGroup.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Bone).isBone) {
        const b = node as THREE.Bone;
        const s = map.get(b.name);
        if (s) { b.position.copy(s.pos); b.quaternion.copy(s.quat); b.scale.copy(s.scale); }
      }
    });
    this.savedPoses.delete(objectId);
  }
}
