import {
  Component,
  OnDestroy,
  effect,
  inject,
  input,
  signal,
  computed,
} from "@angular/core";
import * as THREE from "three";
import { PropAnimationService } from "../terrain-editor/services/prop-animation.service";
import type { PropEditingHandle } from "../terrain-editor/services/prop-animation.service";
import type { PlacedObject } from "../terrain-editor/terrain.types";
import type {
  PropAnimation,
  BoneTrack,
  BoneKeyframe,
} from "../../../../common/models/prop-animation.model";
import { canonicalBone, CANONICAL_TO_MIXAMO } from "../../../../three/bone-names";
import { ValueSliderComponent } from "../value-slider/value-slider.component";
import { ContextMenuComponent } from "../../../shared/context-menu/context-menu.component";
import type { ContextMenuItem } from "../../../shared/context-menu/context-menu.component";
import { Select } from "../select/select.component";
import type { SelectOption } from "../select/select.component";

@Component({
  selector: "app-animation-timeline",
  standalone: true,
  imports: [ValueSliderComponent, ContextMenuComponent, Select],
  templateUrl: "./animation-timeline.component.html",
  styleUrl: "./animation-timeline.component.css",
})
export class AnimationTimelineComponent implements OnDestroy {
  private readonly svc = inject(PropAnimationService);

  placed = input<PlacedObject | null>(null);

  // ── Clip state ───────────────────────────────────────────────────────────────

  readonly animations = signal<PropAnimation[]>([]);
  readonly selectedIndex = signal(0);
  readonly activeAnim = computed<PropAnimation | null>(
    () => this.animations()[this.selectedIndex()] ?? null,
  );
  readonly saveStatus = signal<string | null>(null);

  // ── Playback ─────────────────────────────────────────────────────────────────

  readonly currentTime = signal(0);
  readonly isPlaying = signal(false);
  private rafId: number | null = null;
  private lastFrameTs: number | null = null;

  // ── Timeline display ─────────────────────────────────────────────────────────

  readonly pxPerSec = signal(120); // pixels per second (zoom)

  readonly duration = computed(() => this.activeAnim()?.duration ?? 3);
  readonly rulerWidth = computed(() =>
    Math.max(this.duration() * this.pxPerSec(), 200),
  );
  readonly playheadX = computed(() => this.currentTime() * this.pxPerSec());

  readonly rulerMarks = computed(() => {
    const pps = this.pxPerSec();
    const dur = this.duration();
    const marks: { x: number; label: string }[] = [];
    // Choose step so we don't show too many/few marks
    const step = pps >= 120 ? 0.5 : pps >= 40 ? 1 : 2;
    for (let t = 0; t <= dur + 0.001; t += step) {
      marks.push({
        x: t * pps,
        label: t < 1 ? `${Math.round(t * 1000)}ms` : `${t.toFixed(1)}s`,
      });
    }
    return marks;
  });

  // ── Bone list ────────────────────────────────────────────────────────────────

  readonly bones = computed<THREE.Bone[]>(() => {
    const p = this.placed();
    if (!p?.modelGroup) return [] as THREE.Bone[];
    return this.svc.collectBones(p.modelGroup);
  });
  readonly boneNames = computed(() => {
    const names = this.bones().map((b) => b.name);
    const anim = this.activeAnim();
    if (!anim) return names;
    const keyed = new Set(
      anim.tracks.filter((t) => t.keyframes.length).map((t) => t.bone),
    );
    // Stable sort: bones with keyframes float to the top, original order kept.
    return [...names].sort(
      (a, b) => (keyed.has(b) ? 1 : 0) - (keyed.has(a) ? 1 : 0),
    );
  });
  /** Shared hovered-bone state (mirrors highlight between timeline and 3D view). */
  readonly hoveredBoneName = this.svc.hoveredBoneName;
  /** Name of the currently selected bone (for label highlight). */
  readonly selectedBoneName = computed(
    () => this.svc.selectedBone()?.name ?? null,
  );

  // ── Keyframe selection ───────────────────────────────────────────────────────

  readonly selectedKf = signal<{ bone: string; idx: number } | null>(null);

  // ── Drag state ───────────────────────────────────────────────────────────────

  private editingHandle: PropEditingHandle | null = null;
  private draggingKf: {
    bone: string;
    idx: number;
    startX: number;
    startTime: number;
  } | null = null;
  // Set after a keyframe drag so the trailing track click is ignored.
  private suppressTrackClick = false;
  // Scrub state: clicking/dragging anywhere on the ruler moves the playhead.
  private scrubbing = false;
  private scrubRulerEl: HTMLElement | null = null;
  private scrubTracksWrapEl: HTMLElement | null = null;

  private readonly boundMouseMove = this.onGlobalMouseMove.bind(this);
  private readonly boundMouseUp = this.onGlobalMouseUp.bind(this);

  constructor() {
    // When selected object changes, load its animations and save original pose.
    effect(() => {
      const p = this.placed();
      this.stop();
      this.currentTime.set(0);
      this.selectedKf.set(null);
      this.animations.set([]);
      this.selectedIndex.set(0);
      if (p?.id && p.modelGroup) {
        this.svc.savePose(p.id, p.modelGroup);
        // Clips are keyed by the stable model definition id (defId), not the
        // volatile instance id, so they reload after refresh and are shared
        // across instances of the same model.
        void this.loadAnimations(p.defId);
      }
    });

    // Apply tween whenever time changes.
    effect(() => {
      const t = this.currentTime();
      const anim = this.activeAnim();
      const p = this.placed();
      if (anim && p?.modelGroup) {
        this.svc.applyPoseAtTime(p.modelGroup, anim, t);
      }
    });

    // After an external import (FBX), reload the clip list and select the new one.
    effect(() => {
      this.svc.clipsVersion();
      const focus = this.svc.focusClipId();
      if (!focus) return;
      const p = this.placed();
      if (!p?.defId) return;
      void this.svc.listAnimations(p.defId).then((list) => {
        this.animations.set(list);
        const idx = list.findIndex((a) => a.id === focus);
        this.selectedIndex.set(idx >= 0 ? idx : 0);
        this.svc.focusClipId.set(null);
      });
    });

    window.addEventListener("mousemove", this.boundMouseMove);
    window.addEventListener("mouseup", this.boundMouseUp);

    // Expose a keyframe-editing handle so the 3D bone gizmo can write into the
    // active clip at the current playhead. Cleared on destroy.
    this.editingHandle = {
      hasClip: () => this.activeAnim() !== null,
      commitBoneKeyframe: (boneName: string) => this.addKeyframe(boneName),
      save: () => void this.saveCurrentAnim(),
    };
    this.svc.editing = this.editingHandle;
  }

  ngOnDestroy(): void {
    this.stop();
    window.removeEventListener("mousemove", this.boundMouseMove);
    window.removeEventListener("mouseup", this.boundMouseUp);
    // Only clear if it's still ours — a newer timeline may have replaced it.
    if (this.svc.editing === this.editingHandle) this.svc.editing = null;
    this.svc.selectedBone.set(null);
    // Restore original pose when leaving animate mode.
    const p = this.placed();
    if (p?.id && p.modelGroup) this.svc.restorePose(p.id, p.modelGroup);
  }

  // ── Clip management ──────────────────────────────────────────────────────────

  private async loadAnimations(objectId: string): Promise<void> {
    const list = await this.svc.listAnimations(objectId);
    this.animations.set(list);
    this.selectedIndex.set(0);
  }

  // ── Clip combobox (app-select) ───────────────────────────────────────────────
  readonly clipOptions = computed<SelectOption[]>(() =>
    this.animations().map((a, i) => ({ value: String(i), label: a.name })),
  );
  readonly selectedClipValue = computed(() =>
    this.activeAnim() ? String(this.selectedIndex()) : null,
  );

  onClipPick(value: string): void {
    this.selectClip(+value);
  }

  // ── Tween / easing ────────────────────────────────────────────────────────────
  readonly easingOptions: SelectOption[] = [
    { value: "linear", label: "Linear" },
    { value: "easeIn", label: "Ease In" },
    { value: "easeOut", label: "Ease Out" },
    { value: "bezier", label: "Bezier" },
  ];
  readonly selectedEasing = computed(() => this.activeAnim()?.easing ?? "linear");

  setEasing(value: string): void {
    const anim = this.activeAnim();
    if (!anim) return;
    const updated = { ...structuredClone(anim), easing: value as PropAnimation["easing"] } as PropAnimation;
    this.updateAnim(updated);
    // Re-apply at the current time so the curve change is visible immediately.
    const p = this.placed();
    if (p?.modelGroup) this.svc.applyPoseAtTime(p.modelGroup, updated, this.currentTime());
  }

  // ── Facing (root yaw) ─────────────────────────────────────────────────────────
  readonly facingOptions: SelectOption[] = [
    { value: "0", label: "0°" },
    { value: "90", label: "90°" },
    { value: "180", label: "180°" },
    { value: "270", label: "270°" },
  ];
  readonly selectedFacing = computed(() => String(this.activeAnim()?.rootYaw ?? 0));

  setFacing(value: string): void {
    const anim = this.activeAnim();
    if (!anim) return;
    const deg = +value;
    const updated = { ...structuredClone(anim), rootYaw: deg } as PropAnimation;
    this.updateAnim(updated);
    const p = this.placed();
    if (p?.modelGroup) this.svc.applyPoseAtTime(p.modelGroup, updated, this.currentTime());
    // Remember for this model so future imports default to the same facing.
    if (p?.defId) this.svc.saveRootYaw(p.defId, deg);
  }

  /** Rename the active clip (from the editable combobox). */
  renameClip(name: string): void {
    const anim = this.activeAnim();
    if (!anim) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === anim.name) return;
    const updated = { ...structuredClone(anim), name: trimmed } as PropAnimation;
    this.updateAnim(updated);
    this.svc.clipsVersion.update((v) => v + 1); // reflect the new name in the Scene tab
  }

  async newClip(): Promise<void> {
    const p = this.placed();
    if (!p) return;
    const anim: PropAnimation = {
      id: crypto.randomUUID(),
      name: `Clip ${this.animations().length + 1}`,
      // Keyed by model definition id so the clip is reusable and survives refresh.
      objectId: p.defId,
      duration: 3,
      createdAt: new Date().toISOString(),
      tracks: [],
    };
    await this.svc.saveAnimation(anim);
    this.animations.update((list) => [...list, anim]);
    this.selectedIndex.set(this.animations().length - 1);
    this.svc.clipsVersion.update((v) => v + 1); // propagate to the Scene tab
  }

  async deleteClip(): Promise<void> {
    const anim = this.activeAnim();
    const p = this.placed();
    if (!anim) return;
    await this.svc.deleteAnimation(anim.id);
    this.animations.update((list) => list.filter((a) => a.id !== anim.id));
    this.selectedIndex.set(Math.max(0, this.selectedIndex() - 1));
    this.svc.clipsVersion.update((v) => v + 1); // propagate to the Scene tab
    // Return the model to its original pose now the clip is gone.
    if (p?.id && p.modelGroup) this.svc.applyRestPose(p.id, p.modelGroup);
  }

  selectClip(index: number): void {
    this.stop();
    this.currentTime.set(0);
    this.selectedIndex.set(index);
  }

  // ── Duration ─────────────────────────────────────────────────────────────────

  setDuration(val: number): void {
    const anim = this.activeAnim();
    if (!anim) return;
    const updated = { ...anim, duration: Math.max(0.1, val) };
    this.updateAnim(updated);
  }

  // ── Keyframes ────────────────────────────────────────────────────────────────

  /** Add a keyframe for a specific bone at the current playhead time. */
  addKeyframe(boneName: string): void {
    const anim = this.activeAnim();
    const p = this.placed();
    if (!anim || !p?.modelGroup) return;

    const poseMap = this.svc.captureCurrentPose(p.modelGroup);
    const pose = poseMap.get(boneName);
    if (!pose) return;

    const time = parseFloat(this.currentTime().toFixed(4));
    const updated = structuredClone(anim) as PropAnimation;
    this.upsertKeyframe(updated, boneName, pose, time);

    // Mirror: write the opposite-side bone with mirrored coordinates and reflect
    // it on the live model so both sides update together.
    if (this.svc.mirrorEnabled()) {
      const partner = this.svc.mirrorBoneName(boneName);
      if (partner && poseMap.has(partner)) {
        const mirrored = this.svc.mirrorPose(pose);
        this.upsertKeyframe(updated, partner, mirrored, time);
        this.svc.setBonePose(p.modelGroup, partner, mirrored);
      }
    }
    this.updateAnim(updated);
  }

  /** Insert/replace a keyframe for one bone at a time (mutates `anim`). */
  private upsertKeyframe(
    anim: PropAnimation,
    boneName: string,
    pose: Omit<BoneKeyframe, "time">,
    time: number,
  ): void {
    let track = anim.tracks.find((t) => t.bone === boneName);
    if (!track) {
      track = { bone: boneName, keyframes: [] };
      anim.tracks.push(track);
    }
    track.keyframes = track.keyframes.filter(
      (k) => Math.abs(k.time - time) > 0.001,
    );
    track.keyframes.push({ time, ...pose });
    track.keyframes.sort((a, b) => a.time - b.time);
  }

  /** Mirror toggle state (shared so 3D edits respect it). */
  readonly mirrorEnabled = this.svc.mirrorEnabled;
  toggleMirror(): void {
    this.svc.mirrorEnabled.set(!this.svc.mirrorEnabled());
  }

  /** Add keyframes for ALL bones at the current playhead time. */
  keyAll(): void {
    const anim = this.activeAnim();
    const p = this.placed();
    if (!anim || !p?.modelGroup) return;

    const time = parseFloat(this.currentTime().toFixed(4));
    const poseMap = this.svc.captureCurrentPose(p.modelGroup);
    const updated = structuredClone(anim) as PropAnimation;

    for (const [boneName, pose] of poseMap) {
      let track = updated.tracks.find((t) => t.bone === boneName);
      if (!track) {
        track = { bone: boneName, keyframes: [] };
        updated.tracks.push(track);
      }
      track.keyframes = track.keyframes.filter(
        (k) => Math.abs(k.time - time) > 0.001,
      );
      track.keyframes.push({ time, ...pose });
      track.keyframes.sort((a, b) => a.time - b.time);
    }
    this.updateAnim(updated);
  }

  deleteSelectedKeyframe(): void {
    const sel = this.selectedKf();
    const anim = this.activeAnim();
    if (!sel || !anim) return;
    const updated = structuredClone(anim) as PropAnimation;
    const track = updated.tracks.find((t) => t.bone === sel.bone);
    if (!track) return;
    const time = track.keyframes[sel.idx]?.time;
    track.keyframes.splice(sel.idx, 1);

    // Mirror: drop the matching keyframe on the opposite side too.
    if (this.svc.mirrorEnabled() && time != null) {
      const partner = this.svc.mirrorBoneName(sel.bone);
      const pTrack = partner
        ? updated.tracks.find((t) => t.bone === partner)
        : null;
      if (pTrack)
        pTrack.keyframes = pTrack.keyframes.filter(
          (k) => Math.abs(k.time - time) > 0.001,
        );
    }

    // Remove empty tracks.
    updated.tracks = updated.tracks.filter(
      (t: BoneTrack) => t.keyframes.length > 0,
    );
    this.selectedKf.set(null);
    this.updateAnim(updated);
  }

  /** Hover a bone label → highlight that joint in the 3D prop view. */
  hoverBone(name: string | null): void {
    this.svc.hoveredBoneName.set(name);
  }

  /** Click a bone label → select it so the rotate gizmo appears in 3D. */
  selectBone(name: string): void {
    if (!this.activeAnim()) return; // a clip must exist before posing
    const bone = this.bones().find((b) => b.name === name) ?? null;
    this.svc.selectedBone.set(bone);
  }

  getTrackKeyframes(boneName: string): Array<{ time: number; idx: number }> {
    const track = this.activeAnim()?.tracks.find((t) => t.bone === boneName);
    if (!track) return [];
    return track.keyframes.map((kf, idx) => ({ time: kf.time, idx }));
  }

  hasBoneKeyframes(boneName: string): boolean {
    return (
      (this.activeAnim()?.tracks.findIndex((t) => t.bone === boneName) ?? -1) >=
      0
    );
  }

  isKfSelected(bone: string, idx: number): boolean {
    const sel = this.selectedKf();
    return sel?.bone === bone && sel.idx === idx;
  }

  selectKf(bone: string, idx: number, e: MouseEvent): void {
    e.stopPropagation();
    this.selectedKf.set({ bone, idx });
  }

  // ── Keyframe right-click menu ──────────────────────────────────────────────
  readonly kfMenuVisible = signal(false);
  readonly kfMenuX = signal(0);
  readonly kfMenuY = signal(0);
  readonly kfMenuItems: ContextMenuItem[] = [
    { label: "Delete keyframe", value: "delete", danger: true },
  ];

  onKfContextMenu(e: MouseEvent, bone: string, idx: number): void {
    e.preventDefault();
    e.stopPropagation();
    this.selectedKf.set({ bone, idx });
    this.kfMenuX.set(e.clientX);
    this.kfMenuY.set(e.clientY);
    this.kfMenuVisible.set(true);
  }

  onKfMenuSelect(value: string): void {
    if (value === "delete") this.deleteSelectedKeyframe();
  }

  onTrackClick(e: MouseEvent, boneName: string, tracksWrap: HTMLElement): void {
    if (!this.activeAnim()) return;
    // A keyframe drag that ends over the track row fires a stray click here —
    // ignore it so we don't create a spurious keyframe at the drop point.
    if (this.suppressTrackClick) {
      this.suppressTrackClick = false;
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const scrollLeft = tracksWrap.scrollLeft;
    const x = e.clientX - rect.left + scrollLeft;
    this.currentTime.set(
      Math.max(0, Math.min(x / this.pxPerSec(), this.duration())),
    );
    this.addKeyframe(boneName);
  }

  // ── Drag: keyframe ───────────────────────────────────────────────────────────

  onKfMouseDown(e: MouseEvent, bone: string, idx: number): void {
    e.preventDefault();
    e.stopPropagation();
    this.selectedKf.set({ bone, idx });
    const kfs =
      this.activeAnim()?.tracks.find((t) => t.bone === bone)?.keyframes ?? [];
    this.draggingKf = {
      bone,
      idx,
      startX: e.clientX,
      startTime: kfs[idx]?.time ?? 0,
    };
  }

  // ── Drag: playhead ───────────────────────────────────────────────────────────

  /** Mousedown anywhere on the ruler begins a scrub (click + drag to seek). */
  onRulerMouseDown(e: MouseEvent, tracksWrap: HTMLElement): void {
    this.scrubbing = true;
    this.scrubRulerEl = e.currentTarget as HTMLElement;
    this.scrubTracksWrapEl = tracksWrap;
    if (this.isPlaying()) this.pause();
    this.scrubTo(e);
  }

  private scrubTo(e: MouseEvent): void {
    if (!this.scrubRulerEl || !this.scrubTracksWrapEl) return;
    const rect = this.scrubRulerEl.getBoundingClientRect();
    const x = e.clientX - rect.left + this.scrubTracksWrapEl.scrollLeft;
    this.currentTime.set(
      Math.max(0, Math.min(x / this.pxPerSec(), this.duration())),
    );
  }

  private onGlobalMouseMove(e: MouseEvent): void {
    if (this.scrubbing) {
      this.scrubTo(e);
      return;
    }
    if (this.draggingKf) {
      const anim = this.activeAnim();
      if (!anim) return;
      const dx = e.clientX - this.draggingKf.startX;
      const newTime = Math.max(
        0,
        Math.min(
          this.draggingKf.startTime + dx / this.pxPerSec(),
          this.duration(),
        ),
      );
      const updated = structuredClone(anim) as PropAnimation;
      const track = updated.tracks.find(
        (t) => t.bone === this.draggingKf!.bone,
      );
      if (track) {
        const kf = track.keyframes[this.draggingKf.idx];
        const oldTime = kf.time;
        kf.time = parseFloat(newTime.toFixed(4));
        track.keyframes.sort((a, b) => a.time - b.time);
        // Track new index of this keyframe after re-sort.
        this.draggingKf.idx = track.keyframes.indexOf(kf);

        // Mirror: drag the matching keyframe on the opposite side in lock-step.
        if (this.svc.mirrorEnabled()) {
          const partner = this.svc.mirrorBoneName(this.draggingKf.bone);
          const pTrack = partner
            ? updated.tracks.find((t) => t.bone === partner)
            : null;
          const pkf = pTrack?.keyframes.find(
            (k) => Math.abs(k.time - oldTime) < 0.001,
          );
          if (pTrack && pkf) {
            pkf.time = kf.time;
            pTrack.keyframes.sort((a, b) => a.time - b.time);
          }
        }
        this.animations.update((list) =>
          list.map((a) => (a.id === updated.id ? updated : a)),
        );
      }
      return;
    }
  }

  private onGlobalMouseUp(): void {
    if (this.draggingKf) {
      void this.saveCurrentAnim();
      this.draggingKf = null;
      // Block the click event the browser fires right after this mouseup.
      this.suppressTrackClick = true;
      setTimeout(() => (this.suppressTrackClick = false));
    }
    this.scrubbing = false;
    this.scrubRulerEl = null;
    this.scrubTracksWrapEl = null;
  }

  // ── Playback ─────────────────────────────────────────────────────────────────

  togglePlay(): void {
    this.isPlaying() ? this.pause() : this.play();
  }

  play(): void {
    if (!this.activeAnim()) return;
    if (this.currentTime() >= this.duration()) this.currentTime.set(0);
    this.isPlaying.set(true);
    this.lastFrameTs = null;
    const loop = (ts: number) => {
      if (!this.isPlaying()) return;
      const dt = this.lastFrameTs != null ? (ts - this.lastFrameTs) / 1000 : 0;
      this.lastFrameTs = ts;
      const next = this.currentTime() + dt;
      if (next >= this.duration()) {
        this.currentTime.set(this.duration());
        this.isPlaying.set(false);
        return;
      }
      this.currentTime.set(next);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  pause(): void {
    this.isPlaying.set(false);
    if (this.rafId != null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  stop(): void {
    this.pause();
    this.currentTime.set(0);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  timeToX(time: number): number {
    return time * this.pxPerSec();
  }

  formatTime(t: number): string {
    return `${t.toFixed(2)}s`;
  }

  shortBoneName(name: string): string {
    // Strip common rig prefixes for readability.
    return name.replace(/^(mixamorig:|Armature_|rig_|DEF_|org_)/i, "");
  }

  // ── Mixamo FBX export ────────────────────────────────────────────────────────

  readonly exporting = signal(false);

  /** Build a { rigBoneName → mixamorig:Name } map from the loaded bone list. */
  private buildMixamoBoneMap(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const bone of this.bones()) {
      const key = canonicalBone(bone.name);
      if (key && CANONICAL_TO_MIXAMO[key]) out[bone.name] = CANONICAL_TO_MIXAMO[key];
    }
    return out;
  }

  async exportMixamoFbx(): Promise<void> {
    const anim = this.activeAnim();
    const p = this.placed();
    if (!anim || !p?.modelGroup) return;

    this.exporting.set(true);
    try {
      const boneMap = this.buildMixamoBoneMap();
      // The server resolves the model path from animation.objectId → objects.json.
      const r = await fetch("/api/tools/export-mixamo-fbx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ animId: anim.id, boneMap }),
      });

      if (!r.ok) {
        const err = await r.json().catch(() => ({ error: r.statusText })) as { error: string };
        this.saveStatus.set(`Export failed: ${err.error}`);
        return;
      }

      // Download the FBX blob.
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${anim.name.replace(/[^a-z0-9_-]/gi, "_")}.fbx`;
      a.click();
      URL.revokeObjectURL(url);
      this.saveStatus.set("FBX downloaded");
      setTimeout(() => this.saveStatus.set(null), 2000);
    } catch (e) {
      this.saveStatus.set(`Export error: ${String(e)}`);
    } finally {
      this.exporting.set(false);
    }
  }

  private updateAnim(updated: PropAnimation): void {
    this.animations.update((list) =>
      list.map((a) => (a.id === updated.id ? updated : a)),
    );
    void this.saveCurrentAnim(updated);
  }

  private async saveCurrentAnim(anim?: PropAnimation): Promise<void> {
    const a = anim ?? this.activeAnim();
    if (!a) return;
    try {
      await this.svc.saveAnimation(a);
      this.saveStatus.set("Saved");
      setTimeout(() => this.saveStatus.set(null), 1500);
    } catch {
      this.saveStatus.set("Save failed");
    }
  }
}
