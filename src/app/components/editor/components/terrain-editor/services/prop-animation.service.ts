import { Injectable, signal } from "@angular/core";
import * as THREE from "three";
import type { PropAnimation, BoneKeyframe } from "../../../../../common/models/prop-animation.model";
import type { GizmoMode } from "../terrain.types";
import { propAnimationToClip, ease } from "../../../../../three/prop-clip";
import { canonicalBone } from "../../../../../three/fbx-anim";

/**
 * Bridge the timeline component exposes so the 3D bone gizmo (in the terrain
 * editor) can drive keyframe edits against the same animation/playhead state
 * the timeline owns, without duplicating that state.
 */
export interface PropEditingHandle {
  /** True when a clip is active and ready to receive keyframes. */
  hasClip(): boolean;
  /** Upsert a keyframe for the bone at the current playhead, then persist. */
  commitBoneKeyframe(boneName: string): void;
  /** True when at least one keyframe is selected in the timeline. */
  hasSelection(): boolean;
  /** Delete every currently selected keyframe (single or multi). */
  deleteSelected(): void;
  /** Force-save the active clip (Ctrl+S). */
  save(): void;
}

@Injectable({ providedIn: "root" })
export class PropAnimationService {
  /** Bone currently selected for posing (shared by overlay + gizmo). */
  readonly selectedBone = signal<THREE.Bone | null>(null);
  /** Bone name currently hovered (from the 3D overlay OR a timeline label). */
  readonly hoveredBoneName = signal<string | null>(null);
  /** Transform mode for the bone gizmo (driven by the selector + Tab cycle). */
  readonly boneGizmoMode = signal<GizmoMode>("rotate");

  /** Mount-preview selections driven by the animation timeline dropdowns. */
  readonly previewMountId = signal<string | null>(null);
  readonly previewModelDefId = signal<string | null>(null);
  readonly previewPosition = signal<[number, number, number]>([0, 0, 0]);
  readonly previewEuler = signal<[number, number, number]>([0, 0, 0]);
  readonly previewScale = signal<[number, number, number]>([1, 1, 1]);
  /** When true, _updatePreviewModel uses boneInverses (bind pose) instead of
   *  the current animated bone matrix — matches the in-game mounting formula. */
  readonly previewBindMode = signal(false);

  resetPreviewTransform(): void {
    this.previewPosition.set([0, 0, 0]);
    this.previewEuler.set([0, 0, 0]);
    this.previewScale.set([1, 1, 1]);
  }

  /** Registered by the active timeline component; null when not animating. */
  editing: PropEditingHandle | null = null;
  /** Bumped on clip create/delete so the Scene tab's clip list stays in sync. */
  readonly clipsVersion = signal(0);
  /** Set to a clip id the timeline should reload and select (e.g. after import). */
  readonly focusClipId = signal<string | null>(null);
  // ── Remembered root-yaw per model (so re-imports default to the right facing) ─
  loadRootYaw(defId: string): number {
    try { return Number(localStorage.getItem(`propRootYaw:${defId}`)) || 0; } catch { return 0; }
  }
  saveRootYaw(defId: string, yaw: number): void {
    try { localStorage.setItem(`propRootYaw:${defId}`, String(yaw)); } catch { /* ignore */ }
  }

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
    if (!r.ok) {
      // e.g. 413 — surface a clean error instead of choking on non-JSON HTML.
      throw new Error(`Failed to save clip (HTTP ${r.status})`);
    }
    const data = await r.json() as { ok: boolean; id: string };
    return data.id;
  }

  async deleteAnimation(id: string): Promise<void> {
    await fetch(`/api/prop-animations/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /** Fetch a single saved prop animation by id (null if missing). */
  async getAnimation(id: string): Promise<PropAnimation | null> {
    const r = await fetch(`/api/prop-animations/${encodeURIComponent(id)}`);
    if (!r.ok) return null;
    return (await r.json()) as PropAnimation;
  }

  // ── Clip conversion ──────────────────────────────────────────────────────────

  /**
   * Convert a keyframe-based PropAnimation into a native THREE.AnimationClip so
   * it can play through the standard AnimationMixer (editor preview + in-game).
   */
  toAnimationClip(anim: PropAnimation): THREE.AnimationClip {
    return propAnimationToClip(anim);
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

  // ── Mirror (left/right symmetry) ─────────────────────────────────────────────

  /** When on, editing one side's keyframe mirrors it to the opposite side. */
  readonly mirrorEnabled = signal(false);

  /** Left/right token swaps, most-specific first. */
  private static readonly MIRROR_RULES: ReadonlyArray<readonly [string, string]> = [
    ["_L_", "_R_"],
    ["_Left_", "_Right_"],
    [".L", ".R"],
    ["Left", "Right"],
  ];

  /** Name of the opposite-side bone, or null for centre/unsided bones. */
  mirrorBoneName(name: string): string | null {
    for (const [l, r] of PropAnimationService.MIRROR_RULES) {
      if (name.includes(l)) return name.split(l).join(r);
      if (name.includes(r)) return name.split(r).join(l);
    }
    return null;
  }

  /**
   * Mirror a pose across the model's X=0 (sagittal) plane: negate position X and
   * the quaternion's Y/Z components. This is the standard left/right mirror for
   * symmetric rest poses; the exact components may need adjusting per rig.
   */
  mirrorPose(pose: Omit<BoneKeyframe, "time">): Omit<BoneKeyframe, "time"> {
    const [px, py, pz] = pose.position;
    const [qx, qy, qz, qw] = pose.quaternion;
    return {
      position: [-px, py, pz],
      quaternion: [qx, -qy, -qz, qw],
      scale: [...pose.scale] as [number, number, number],
    };
  }

  /** Apply a pose to a named bone in the live model (for instant 3D feedback). */
  setBonePose(modelGroup: THREE.Group, name: string, pose: Omit<BoneKeyframe, "time">): void {
    modelGroup.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Bone).isBone && node.name === name) {
        this.applyKeyframe(node as THREE.Bone, { time: 0, ...pose });
      }
    });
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
      const t = ease(anim.easing, (time - lo.time) / (hi.time - lo.time));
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

    this.applyRootYaw(boneMap, anim);
  }

  /** Reorient the whole body by rotating the root/hips bone around vertical. */
  private applyRootYaw(boneMap: Map<string, THREE.Bone>, anim: PropAnimation): void {
    if (!anim.rootYaw) return;
    const hipsName = anim.tracks.find((t) => canonicalBone(t.bone) === "hips")?.bone;
    const hips = hipsName ? boneMap.get(hipsName) : undefined;
    if (!hips) return;
    const yaw = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      (anim.rootYaw * Math.PI) / 180,
    );
    hips.quaternion.premultiply(yaw);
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

  /** Re-apply the saved original pose to the model (does NOT clear it). */
  applyRestPose(objectId: string, modelGroup: THREE.Group): void {
    const map = this.savedPoses.get(objectId);
    if (!map) return;
    modelGroup.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Bone).isBone) {
        const b = node as THREE.Bone;
        const s = map.get(b.name);
        if (s) { b.position.copy(s.pos); b.quaternion.copy(s.quat); b.scale.copy(s.scale); }
      }
    });
  }

  restorePose(objectId: string, modelGroup: THREE.Group): void {
    this.applyRestPose(objectId, modelGroup);
    this.savedPoses.delete(objectId);
  }
}
