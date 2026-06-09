import {
  Component,
  OnDestroy,
  effect,
  inject,
  input,
  signal,
  computed,
  viewChild,
  untracked,
} from "@angular/core";
import * as THREE from "three";
import { PropAnimationService } from "../terrain-editor/services/prop-animation.service";
import type { PropEditingHandle } from "../terrain-editor/services/prop-animation.service";
import { PropMountsService } from "../terrain-editor/services/prop-mounts.service";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import type { PlacedObject } from "../terrain-editor/terrain.types";
import type {
  PropAnimation,
  BoneTrack,
  BoneKeyframe,
  AnimationMarker,
} from "../../../../common/models/prop-animation.model";
import { canonicalBone, CANONICAL_TO_MIXAMO } from "../../../../three/bone-names";
import { ValueSliderComponent } from "../value-slider/value-slider.component";
import { ContextMenuComponent } from "../../../shared/context-menu/context-menu.component";
import type { ContextMenuItem } from "../../../shared/context-menu/context-menu.component";
import { DialogComponent } from "../../../shared/dialog/dialog.component";
import { Select } from "../select/select.component";
import type { SelectOption } from "../select/select.component";
import { BoxSelectComponent } from "../../../shared/box-select/box-select.component";
import type { BoxSelectRect } from "../../../shared/box-select/box-select.component";

/** Track row height in CSS px (must match `.bone-track` in the stylesheet). */
const TRACK_ROW_HEIGHT = 18;
/** Half-width of a keyframe dot's hit area (must match `.kf-dot`). */
const KF_HIT_RADIUS = 5;

@Component({
  selector: "app-animation-timeline",
  standalone: true,
  imports: [ValueSliderComponent, ContextMenuComponent, DialogComponent, Select, BoxSelectComponent],
  templateUrl: "./animation-timeline.component.html",
  styleUrl: "./animation-timeline.component.css",
})
export class AnimationTimelineComponent implements OnDestroy {
  private readonly svc = inject(PropAnimationService);
  private readonly mountsSvc = inject(PropMountsService);
  private readonly assetRegistry = inject(AssetRegistryService);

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
  /** When on, playback wraps from the clip's end back to 0 instead of pausing. */
  readonly loopEnabled = signal(false);
  private rafId: number | null = null;
  private lastFrameTs: number | null = null;

  toggleLoop(): void {
    this.loopEnabled.update((v) => !v);
  }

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

  // ── Mount preview ────────────────────────────────────────────────────────────

  readonly mountOptions = computed<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: "", label: "— Mount —" }];
    for (const m of this.mountsSvc.mounts()) {
      opts.push({ value: m.id, label: m.name });
    }
    return opts;
  });

  readonly propOptions = computed<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: "", label: "— Prop —" }];
    for (const o of this.assetRegistry.objects()) {
      if (o.modelUrl) opts.push({ value: o.id, label: o.name });
    }
    return opts;
  });

  readonly selectedMountId = this.svc.previewMountId;
  readonly selectedPropDefId = this.svc.previewModelDefId;

  onMountSelect(mountId: string): void {
    this.svc.previewMountId.set(mountId || null);
  }

  onPropSelect(defId: string): void {
    this.svc.previewModelDefId.set(defId || null);
  }

  // ── Keyframe selection ───────────────────────────────────────────────────────

  /** Selection keys are `${bone}|${idx}`; indices match the *sorted* track. */
  readonly selectedKfs = signal<ReadonlySet<string>>(new Set());
  /** Single-selection convenience (null when 0 or >1 selected). */
  readonly singleSelectedKf = computed<{ bone: string; idx: number } | null>(() => {
    const set = this.selectedKfs();
    if (set.size !== 1) return null;
    return this.parseKfKey([...set][0]);
  });
  /** Any selection at all — drives the footer delete button + Del-key gating. */
  readonly hasKfSelection = computed(() => this.selectedKfs().size > 0);

  // ── Drag state ───────────────────────────────────────────────────────────────

  private editingHandle: PropEditingHandle | null = null;
  /**
   * Active multi-drag. `entries` holds direct refs to keyframe objects so they
   * survive per-track re-sorts; `startX` is the mouse x at drag start.
   */
  private dragging: {
    startX: number;
    entries: Array<{
      bone: string;
      track: BoneTrack;
      kf: BoneKeyframe;
      startTime: number;
    }>;
  } | null = null;
  private resizeDrag: {
    startX: number;
    startDuration: number;
    shiftHeld: boolean;
    origKeyframeTimes: Map<string, number[]>;
  } | null = null;
  readonly isResizing = signal(false);

  // Scrub state: clicking/dragging anywhere on the ruler moves the playhead.
  private scrubbing = false;
  private scrubRulerEl: HTMLElement | null = null;
  private scrubTracksWrapEl: HTMLElement | null = null;

  // Box-select host (rendered inside `.bone-tracks`).
  private readonly boxSelect = viewChild<BoxSelectComponent>("boxSelect");

  private readonly boundMouseMove = this.onGlobalMouseMove.bind(this);
  private readonly boundMouseUp = this.onGlobalMouseUp.bind(this);

  constructor() {
    // When selected object changes, load its animations and save original pose.
    effect(() => {
      const p = this.placed();
      this.stop();
      this.currentTime.set(0);
      this.clearKfSelection();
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

    // Load mount points for the current model so the preview dropdowns
    // have options. Clear preview selections whenever the model changes.
    effect(() => {
      const p = this.placed();
      untracked(() => {
        this.svc.previewMountId.set(null);
        this.svc.previewModelDefId.set(null);
      });
      if (p?.defId) void this.mountsSvc.load(p.defId);
    });

    // Multi-selection and Mirror don't compose cleanly (Mirror writes a partner
    // keyframe per edit; with N edits at once that fans out unpredictably). So
    // as soon as the selection grows past one, turn Mirror off — the user can
    // toggle it back on manually when they narrow back down.
    effect(() => {
      if (this.selectedKfs().size > 1 && this.svc.mirrorEnabled()) {
        this.svc.mirrorEnabled.set(false);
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
        const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
        this.animations.set(sorted);
        const idx = sorted.findIndex((a) => a.id === focus);
        this.selectedIndex.set(idx >= 0 ? idx : 0);
        this.svc.focusClipId.set(null);
      });
    });

    window.addEventListener("mousemove", this.boundMouseMove);
    window.addEventListener("mouseup", this.boundMouseUp);

    // Expose a keyframe-editing handle so the 3D bone gizmo can write into the
    // active clip at the current playhead, and so the editor-level Del key can
    // trigger bulk deletion without reaching into our internals. Cleared on
    // destroy.
    this.editingHandle = {
      hasClip: () => this.activeAnim() !== null,
      commitBoneKeyframe: (boneName: string) => this.addKeyframe(boneName),
      hasSelection: () => this.hasKfSelection(),
      deleteSelected: () => this.deleteSelectedKeyframes(),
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
    this.svc.previewMountId.set(null);
    this.svc.previewModelDefId.set(null);
    // Restore original pose when leaving animate mode.
    const p = this.placed();
    if (p?.id && p.modelGroup) this.svc.restorePose(p.id, p.modelGroup);
  }

  // ── Clip management ──────────────────────────────────────────────────────────

  private async loadAnimations(objectId: string): Promise<void> {
    const list = await this.svc.listAnimations(objectId);
    this.animations.set([...list].sort((a, b) => a.name.localeCompare(b.name)));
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
    // Snap the model back to its rest pose before the new (empty) clip becomes
    // active — otherwise the pose-applying effect has nothing to do, and the
    // model is left wearing whatever pose the previously-selected clip last
    // applied to it, which silently becomes the new clip's starting state.
    if (p.id && p.modelGroup) this.svc.applyRestPose(p.id, p.modelGroup);
    this.currentTime.set(0);
    await this.svc.saveAnimation(anim);
    this.animations.update((list) => [...list, anim].sort((a, b) => a.name.localeCompare(b.name)));
    this.selectedIndex.set(this.animations().findIndex((a) => a.id === anim.id));
    this.svc.clipsVersion.update((v) => v + 1); // propagate to the Scene tab
  }

  async duplicateClip(): Promise<void> {
    const src = this.activeAnim();
    const p = this.placed();
    if (!src || !p) return;
    const copy: PropAnimation = {
      ...structuredClone(src),
      id: crypto.randomUUID(),
      name: this.nextDuplicateName(src.name),
      createdAt: new Date().toISOString(),
    };
    await this.svc.saveAnimation(copy);
    this.animations.update((list) => [...list, copy].sort((a, b) => a.name.localeCompare(b.name)));
    this.selectedIndex.set(this.animations().findIndex((a) => a.id === copy.id));
    this.svc.clipsVersion.update((v) => v + 1); // reflect in Scene tab
  }

  /**
   * Append " (N)" to make the name unique, stripping any existing trailing
   * "(N)" first so a duplicate of "Idle (2)" becomes "Idle (3)" rather than
   * "Idle (2) (2)".
   */
  private nextDuplicateName(base: string): string {
    const stripped = base.replace(/\s*\(\d+\)\s*$/, "");
    const taken = new Set(this.animations().map((a) => a.name));
    for (let i = 2; i < 1000; i++) {
      const candidate = `${stripped} (${i})`;
      if (!taken.has(candidate)) return candidate;
    }
    return `${stripped} (copy)`;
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
    this.clearKfSelection();
    const p = this.placed();
    if (p?.id && p.modelGroup) this.svc.applyRestPose(p.id, p.modelGroup);
    this.selectedIndex.set(index);
  }

  // ── Duration ─────────────────────────────────────────────────────────────────

  setDuration(val: number): void {
    const anim = this.activeAnim();
    if (!anim) return;
    const updated = { ...anim, duration: Math.max(0.1, val) };
    this.updateAnim(updated);
  }

  trimDuration(): void {
    const anim = this.activeAnim();
    if (!anim) return;
    let max = 0;
    for (const track of anim.tracks) {
      for (const kf of track.keyframes) {
        if (kf.time > max) max = kf.time;
      }
    }
    if (max > 0) this.setDuration(parseFloat(max.toFixed(4)));
  }

  /**
   * Extend the clip into a seamless ping-pong loop: double the duration and
   * append a time-reversed copy of every keyframe in the new second half
   * (each key at `t` is mirrored to `2·duration − t`). The motion then plays
   * forward across the original span, then backward, returning to the exact
   * start pose — ideal for looping walk/idle cycles.
   *
   * Mirrors in TIME only — bones/poses are untouched (that's "Mirror bones").
   * The original last keyframe becomes the turnaround point (it maps onto
   * itself and is left intact); existing keys at a target time are preserved.
   */
  mirrorKeyframes(): void {
    const anim = this.activeAnim();
    if (!anim) return;
    const newDuration = parseFloat((anim.duration * 2).toFixed(4));
    const updated = structuredClone(anim) as PropAnimation;

    for (const track of updated.tracks) {
      // Snapshot originals so freshly-added mirrors aren't themselves mirrored.
      const originals = [...track.keyframes];
      for (const kf of originals) {
        const mirroredTime = parseFloat((newDuration - kf.time).toFixed(4));
        const exists = track.keyframes.some(
          (k) => Math.abs(k.time - mirroredTime) <= 0.001,
        );
        if (exists) continue;
        const mirror = structuredClone(kf);
        mirror.time = mirroredTime;
        track.keyframes.push(mirror);
      }
      track.keyframes.sort((a, b) => a.time - b.time);
    }
    updated.duration = newDuration;
    this.updateAnim(updated);
  }

  readonly hasKeyframes = computed(() => {
    const anim = this.activeAnim();
    if (!anim) return false;
    return anim.tracks.some((t) => t.keyframes.length > 0);
  });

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

  /**
   * Delete every currently selected keyframe across all tracks. Honours Mirror
   * for the (rare) single-selected case; with multi-selection Mirror is
   * already auto-disabled, so the partner-drop path stays inert there.
   */
  deleteSelectedKeyframes(): void {
    const sel = this.selectedKfs();
    const anim = this.activeAnim();
    if (sel.size === 0 || !anim) return;

    const updated = structuredClone(anim) as PropAnimation;

    // Group selected indices by bone, then splice top-down so earlier splices
    // don't invalidate the later indices in the same track.
    const byBone = new Map<string, number[]>();
    for (const key of sel) {
      const { bone, idx } = this.parseKfKey(key);
      const arr = byBone.get(bone) ?? [];
      arr.push(idx);
      byBone.set(bone, arr);
    }

    const mirror = this.svc.mirrorEnabled() && sel.size === 1;
    for (const [bone, idxs] of byBone) {
      const track = updated.tracks.find((t) => t.bone === bone);
      if (!track) continue;
      idxs.sort((a, b) => b - a);
      for (const i of idxs) {
        const time = track.keyframes[i]?.time;
        track.keyframes.splice(i, 1);
        if (mirror && time != null) {
          const partner = this.svc.mirrorBoneName(bone);
          const pTrack = partner
            ? updated.tracks.find((t) => t.bone === partner)
            : null;
          if (pTrack)
            pTrack.keyframes = pTrack.keyframes.filter(
              (k) => Math.abs(k.time - time) > 0.001,
            );
        }
      }
    }

    updated.tracks = updated.tracks.filter(
      (t: BoneTrack) => t.keyframes.length > 0,
    );
    this.clearKfSelection();
    this.updateAnim(updated);
  }

  /** Back-compat alias for the footer button + context menu. */
  deleteSelectedKeyframe(): void {
    this.deleteSelectedKeyframes();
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
    return this.selectedKfs().has(this.kfKey(bone, idx));
  }

  // ── Selection helpers ────────────────────────────────────────────────────────

  private kfKey(bone: string, idx: number): string {
    return `${bone}|${idx}`;
  }

  private parseKfKey(key: string): { bone: string; idx: number } {
    const i = key.lastIndexOf("|");
    return { bone: key.slice(0, i), idx: +key.slice(i + 1) };
  }

  private selectOnlyKf(bone: string, idx: number): void {
    this.selectedKfs.set(new Set([this.kfKey(bone, idx)]));
  }

  private toggleKfSelection(bone: string, idx: number): void {
    const key = this.kfKey(bone, idx);
    const next = new Set(this.selectedKfs());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.selectedKfs.set(next);
  }

  private clearKfSelection(): void {
    // Unconditional write — reading `selectedKfs()` here would leak it as a
    // dependency of any caller's reactive context (the placed/clip-reset
    // effect, in particular), and every selection change would then re-fire
    // that effect, wiping the loaded clip list.
    this.selectedKfs.set(new Set());
  }

  // ── Keyframe right-click menu ──────────────────────────────────────────────
  readonly kfMenuVisible = signal(false);
  readonly kfMenuX = signal(0);
  readonly kfMenuY = signal(0);

  /**
   * Bone + index of the keyframe that was right-clicked. Drives the dynamic
   * context-menu items (mark vs unmark) and the marker dialog flow.
   */
  private contextMenuKf: { bone: string; idx: number } | null = null;

  readonly kfMenuItems = computed<ContextMenuItem[]>(() => {
    // Re-evaluate whenever the animation data or menu visibility changes so the
    // "mark / unmark" label reflects the current state.
    this.kfMenuVisible();
    const kf = this.contextMenuKf;
    const marked = kf ? this.getMarkerAtKf(kf.bone, kf.idx) !== undefined : false;
    return [
      { label: "Duplicate keyframes", value: "duplicate" },
      marked
        ? { label: "Unmark keyframe", value: "unmark" }
        : { label: "Mark keyframe", value: "mark" },
      { label: "Delete keyframe", value: "delete", danger: true },
    ];
  });

  onKfContextMenu(e: MouseEvent, bone: string, idx: number): void {
    e.preventDefault();
    e.stopPropagation();
    // Right-click on an un-selected keyframe selects only it (so the menu's
    // "Delete" acts on that one); on a selected keyframe, keep the existing
    // selection (so right-click → Delete on multi-selection bulk-deletes).
    if (!this.isKfSelected(bone, idx)) this.selectOnlyKf(bone, idx);
    this.contextMenuKf = { bone, idx };
    this.kfMenuX.set(e.clientX);
    this.kfMenuY.set(e.clientY);
    this.kfMenuVisible.set(true);
  }

  onKfMenuSelect(value: string): void {
    if (value === "duplicate") this.duplicateSelectedKeyframes();
    if (value === "delete") this.deleteSelectedKeyframes();
    if (value === "mark") this.beginMarkKeyframe();
    if (value === "unmark") this.unmarkKeyframe();
  }

  // ── Marker dialog ──────────────────────────────────────────────────────────

  /** Controls visibility of the "name this marker" dialog. */
  readonly markerDialogVisible = signal(false);
  /** Current value of the marker-name text input. */
  readonly markerDialogName = signal("Marker");

  /** Open the naming dialog for the last right-clicked keyframe. */
  private beginMarkKeyframe(): void {
    if (!this.contextMenuKf) return;
    // Pre-fill with "Marker" or the existing marker's name if one already exists
    // at this time (e.g. re-marking to rename).
    const existing = this.getMarkerAtKf(
      this.contextMenuKf.bone,
      this.contextMenuKf.idx,
    );
    this.markerDialogName.set(existing?.name ?? "Marker");
    this.markerDialogVisible.set(true);
  }

  /** Confirm the marker name from the dialog and write the marker to the clip. */
  confirmMarkKeyframe(): void {
    const kf = this.contextMenuKf;
    const anim = this.activeAnim();
    if (!kf || !anim) {
      this.markerDialogVisible.set(false);
      return;
    }
    const track = anim.tracks.find((t) => t.bone === kf.bone);
    const keyframe = track?.keyframes[kf.idx];
    if (!keyframe) {
      this.markerDialogVisible.set(false);
      return;
    }
    const name = this.markerDialogName().trim() || "Marker";
    const time = parseFloat(keyframe.time.toFixed(4));
    const updated = structuredClone(anim) as PropAnimation;
    updated.markers = [
      ...(updated.markers ?? []).filter(
        (m) => Math.abs(m.time - time) > 0.001,
      ),
      { time, name },
    ].sort((a, b) => a.time - b.time);
    this.markerDialogVisible.set(false);
    this.updateAnim(updated);
  }

  /** Remove the marker (if any) at the right-clicked keyframe's time. */
  private unmarkKeyframe(): void {
    const kf = this.contextMenuKf;
    const anim = this.activeAnim();
    if (!kf || !anim) return;
    const track = anim.tracks.find((t) => t.bone === kf.bone);
    const keyframe = track?.keyframes[kf.idx];
    if (!keyframe) return;
    const time = parseFloat(keyframe.time.toFixed(4));
    const updated = structuredClone(anim) as PropAnimation;
    updated.markers = (updated.markers ?? []).filter(
      (m) => Math.abs(m.time - time) > 0.001,
    );
    this.updateAnim(updated);
  }

  // ── Marker helpers ─────────────────────────────────────────────────────────

  /**
   * Return the marker for the keyframe at `bone[idx]`, or `undefined` if none.
   * A keyframe is considered "marked" when a clip-level marker exists within
   * 1 ms of its time.
   */
  getMarkerAtKf(bone: string, idx: number): AnimationMarker | undefined {
    const anim = this.activeAnim();
    if (!anim?.markers?.length) return undefined;
    const track = anim.tracks.find((t) => t.bone === bone);
    const kf = track?.keyframes[idx];
    if (!kf) return undefined;
    return anim.markers.find((m) => Math.abs(m.time - kf.time) < 0.001);
  }

  /** Whether a keyframe dot should be rendered in the "marked" (yellow) style. */
  isKfMarked(bone: string, idx: number): boolean {
    return this.getMarkerAtKf(bone, idx) !== undefined;
  }

  duplicateSelectedKeyframes(): void {
    const sel = this.selectedKfs();
    const anim = this.activeAnim();
    if (sel.size === 0 || !anim) return;

    const updated = structuredClone(anim) as PropAnimation;

    // Collect originals first so mid-loop insertions don't shift indices.
    const toInsert: Array<{ bone: string; time: number; pose: Omit<BoneKeyframe, "time"> }> = [];
    for (const key of sel) {
      const { bone, idx } = this.parseKfKey(key);
      const track = updated.tracks.find((t) => t.bone === bone);
      const kf = track?.keyframes[idx];
      if (!kf) continue;
      const { time, ...pose } = kf;
      toInsert.push({ bone, time: time + 0.3, pose });
    }

    for (const { bone, time, pose } of toInsert) {
      this.upsertKeyframe(updated, bone, pose, time);
    }

    this.updateAnim(updated);

    // Select the newly created keyframes.
    const finalAnim = this.activeAnim();
    if (!finalAnim) return;
    const newSel = new Set<string>();
    for (const { bone, time } of toInsert) {
      const track = finalAnim.tracks.find((t) => t.bone === bone);
      if (!track) continue;
      const newIdx = track.keyframes.findIndex(
        (k) => Math.abs(k.time - time) < 0.001,
      );
      if (newIdx >= 0) newSel.add(this.kfKey(bone, newIdx));
    }
    this.selectedKfs.set(newSel);
  }

  // ── Mouse interaction: track area (empty space + box-select + click-to-key) ──

  /**
   * Mousedown anywhere on `.bone-tracks` that isn't a keyframe dot. We always
   * hand off to the box-select component; whether it ends up as a marquee
   * drag or a bare click is decided by `onBoxSelectionEnd` from the rect's
   * `dragged` flag.
   */
  onTracksAreaMouseDown(e: MouseEvent, tracksContainer: HTMLElement): void {
    if (e.button !== 0) return; // right/middle: leave to native + contextmenu
    if (!this.activeAnim()) return;
    // Keyframe-dot mousedown already stopPropagation'd, so reaching here means
    // empty space. Hand off to the marquee.
    e.preventDefault();
    this.boxSelect()?.begin(e, tracksContainer);
  }

  /**
   * Box-select finished. If the user actually dragged, we compute which dots
   * fall inside the rectangle; otherwise we treat it as a click on empty space
   * (add keyframe at click point + select only it, matching the old
   * click-to-key affordance — Shift+click clears instead).
   */
  onBoxSelectionEnd(rect: BoxSelectRect): void {
    if (rect.dragged) {
      const hits = this.collectKfsInRect(rect);
      if (rect.shift) {
        const merged = new Set(this.selectedKfs());
        for (const k of hits) merged.add(k);
        this.selectedKfs.set(merged);
      } else {
        this.selectedKfs.set(hits);
      }
      return;
    }

    // Click on empty space.
    const rowIdx = Math.floor(rect.top / TRACK_ROW_HEIGHT);
    const boneName = this.boneNames()[rowIdx];
    if (!boneName) {
      // Below the last track row → just clear.
      this.clearKfSelection();
      return;
    }
    if (rect.shift) {
      // Shift on empty space: leave the existing selection alone, don't add.
      return;
    }
    const time = Math.max(
      0,
      Math.min(rect.left / this.pxPerSec(), this.duration()),
    );
    this.currentTime.set(time);
    this.addKeyframe(boneName);
    this.selectNewestKfAt(boneName, time);
  }

  /** Find which keyframes lie within the marquee (in `.bone-tracks` coords). */
  private collectKfsInRect(rect: BoxSelectRect): Set<string> {
    const out = new Set<string>();
    const anim = this.activeAnim();
    if (!anim) return out;
    const names = this.boneNames();
    const pps = this.pxPerSec();
    const firstRow = Math.max(0, Math.floor(rect.top / TRACK_ROW_HEIGHT));
    const lastRow = Math.min(
      names.length - 1,
      Math.floor((rect.bottom - 0.001) / TRACK_ROW_HEIGHT),
    );
    if (firstRow > lastRow) return out;
    for (let r = firstRow; r <= lastRow; r++) {
      const bone = names[r];
      const track = anim.tracks.find((t) => t.bone === bone);
      if (!track) continue;
      for (let i = 0; i < track.keyframes.length; i++) {
        const x = track.keyframes[i].time * pps;
        if (x + KF_HIT_RADIUS >= rect.left && x - KF_HIT_RADIUS <= rect.right) {
          out.add(this.kfKey(bone, i));
        }
      }
    }
    return out;
  }

  /** Locate the kf for `bone` at (approximately) `time` and select it alone. */
  private selectNewestKfAt(bone: string, time: number): void {
    const track = this.activeAnim()?.tracks.find((t) => t.bone === bone);
    if (!track) return;
    const t = parseFloat(time.toFixed(4));
    const idx = track.keyframes.findIndex((k) => Math.abs(k.time - t) < 0.001);
    if (idx >= 0) this.selectOnlyKf(bone, idx);
  }

  // ── Drag: keyframe ───────────────────────────────────────────────────────────

  /**
   * Mousedown on a kf dot. Resolves selection (plain = select-only,
   * shift = toggle), then — unless shift forbids dragging — begins a drag
   * that moves every currently selected keyframe in lock-step.
   */
  onKfMouseDown(e: MouseEvent, bone: string, idx: number): void {
    e.preventDefault();
    e.stopPropagation();
    if (e.button !== 0) return;

    if (e.shiftKey) {
      // Shift+click toggles membership without starting a drag — otherwise the
      // user can't deselect a single dot without accidentally moving it.
      this.toggleKfSelection(bone, idx);
      return;
    }

    if (!this.isKfSelected(bone, idx)) this.selectOnlyKf(bone, idx);
    this.beginDragForSelection(e.clientX);
  }

  private beginDragForSelection(startX: number): void {
    const anim = this.activeAnim();
    if (!anim) return;
    const entries: NonNullable<typeof this.dragging>["entries"] = [];
    for (const key of this.selectedKfs()) {
      const { bone, idx } = this.parseKfKey(key);
      const track = anim.tracks.find((t) => t.bone === bone);
      const kf = track?.keyframes[idx];
      if (!track || !kf) continue;
      entries.push({ bone, track, kf, startTime: kf.time });
    }
    if (entries.length === 0) return;
    this.dragging = { startX, entries };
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

  onResizeHandleMouseDown(e: MouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    if (e.button !== 0) return;
    const anim = this.activeAnim();
    if (!anim) return;
    const origKeyframeTimes = new Map<string, number[]>();
    for (const track of anim.tracks) {
      origKeyframeTimes.set(track.bone, track.keyframes.map((kf) => kf.time));
    }
    this.resizeDrag = {
      startX: e.clientX,
      startDuration: anim.duration,
      shiftHeld: e.shiftKey,
      origKeyframeTimes,
    };
    this.isResizing.set(true);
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
    if (this.dragging) {
      const anim = this.activeAnim();
      if (!anim) return;
      const dxSec = (e.clientX - this.dragging.startX) / this.pxPerSec();
      const dur = this.duration();

      // Clamp dx so no entry pushes past [0, duration]. Without this, dots at
      // the edge would pile up and lose their relative spacing.
      let lo = -Infinity;
      let hi = Infinity;
      for (const ent of this.dragging.entries) {
        lo = Math.max(lo, -ent.startTime);
        hi = Math.min(hi, dur - ent.startTime);
      }
      const dx = Math.max(lo, Math.min(dxSec, hi));

      const mirrorOne =
        this.dragging.entries.length === 1 && this.svc.mirrorEnabled();
      const oldTimes = mirrorOne
        ? this.dragging.entries.map((e) => e.kf.time)
        : null;

      const dirtyTracks = new Set<BoneTrack>();
      for (const ent of this.dragging.entries) {
        ent.kf.time = parseFloat((ent.startTime + dx).toFixed(4));
        dirtyTracks.add(ent.track);
      }
      for (const t of dirtyTracks) t.keyframes.sort((a, b) => a.time - b.time);

      // Mirror only applies in the rare single-drag case (multi-selection
      // auto-disables Mirror — see constructor effect).
      if (mirrorOne && oldTimes) {
        const ent = this.dragging.entries[0];
        const partner = this.svc.mirrorBoneName(ent.bone);
        const pTrack = partner
          ? anim.tracks.find((t) => t.bone === partner)
          : null;
        const pkf = pTrack?.keyframes.find(
          (k) => Math.abs(k.time - oldTimes[0]) < 0.001,
        );
        if (pTrack && pkf) {
          pkf.time = ent.kf.time;
          pTrack.keyframes.sort((a, b) => a.time - b.time);
        }
      }

      // Trigger downstream computeds (tracks/keyframes are mutated in place).
      this.animations.update((list) => [...list]);

      // Indices may have shifted under re-sort; rebuild the selection set so
      // `.selected` stays on the right dots throughout the drag.
      const next = new Set<string>();
      for (const ent of this.dragging.entries) {
        const idx = ent.track.keyframes.indexOf(ent.kf);
        if (idx >= 0) next.add(this.kfKey(ent.bone, idx));
      }
      this.selectedKfs.set(next);
      return;
    }
    if (this.resizeDrag) {
      const { startX, startDuration, shiftHeld, origKeyframeTimes } = this.resizeDrag;
      const anim = this.activeAnim();
      if (!anim) return;
      const dx = (e.clientX - startX) / this.pxPerSec();
      const newDuration = Math.max(0.1, startDuration + dx);
      anim.duration = newDuration;
      if (shiftHeld && startDuration > 0) {
        const scale = newDuration / startDuration;
        for (const track of anim.tracks) {
          const origTimes = origKeyframeTimes.get(track.bone);
          if (origTimes) {
            track.keyframes.forEach((kf, i) => {
              if (origTimes[i] !== undefined) {
                kf.time = parseFloat((origTimes[i] * scale).toFixed(4));
              }
            });
          }
        }
      }
      this.animations.update((list) => [...list]);
      return;
    }
  }

  private onGlobalMouseUp(): void {
    if (this.dragging) {
      void this.saveCurrentAnim();
      this.dragging = null;
    }
    if (this.resizeDrag) {
      void this.saveCurrentAnim();
      this.resizeDrag = null;
      this.isResizing.set(false);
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
      const dur = this.duration();
      if (next >= dur) {
        if (this.loopEnabled()) {
          // Modulo (not just reset to 0) so a slow frame doesn't drop time.
          this.currentTime.set(dur > 0 ? next % dur : 0);
        } else {
          this.currentTime.set(dur);
          this.isPlaying.set(false);
          return;
        }
      } else {
        this.currentTime.set(next);
      }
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
      list.map((a) => (a.id === updated.id ? updated : a))
          .sort((a, b) => a.name.localeCompare(b.name)),
    );
    const idx = this.animations().findIndex((a) => a.id === updated.id);
    if (idx >= 0 && idx !== this.selectedIndex()) this.selectedIndex.set(idx);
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
