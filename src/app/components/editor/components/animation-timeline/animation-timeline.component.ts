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
import type { PlacedObject } from "../terrain-editor/terrain.types";
import type { PropAnimation, BoneTrack } from "../../../../common/models/prop-animation.model";

@Component({
  selector: "app-animation-timeline",
  standalone: true,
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
  readonly rulerWidth = computed(() => Math.max(this.duration() * this.pxPerSec(), 200));
  readonly playheadX = computed(() => this.currentTime() * this.pxPerSec());

  readonly rulerMarks = computed(() => {
    const pps = this.pxPerSec();
    const dur = this.duration();
    const marks: { x: number; label: string }[] = [];
    // Choose step so we don't show too many/few marks
    const step = pps >= 120 ? 0.5 : pps >= 40 ? 1 : 2;
    for (let t = 0; t <= dur + 0.001; t += step) {
      marks.push({ x: t * pps, label: t < 1 ? `${Math.round(t * 1000)}ms` : `${t.toFixed(1)}s` });
    }
    return marks;
  });

  // ── Bone list ────────────────────────────────────────────────────────────────

  readonly bones = computed<THREE.Bone[]>(() => {
    const p = this.placed();
    if (!p?.modelGroup) return [] as THREE.Bone[];
    return this.svc.collectBones(p.modelGroup);
  });
  readonly boneNames = computed(() => this.bones().map((b) => b.name));

  // ── Keyframe selection ───────────────────────────────────────────────────────

  readonly selectedKf = signal<{ bone: string; idx: number } | null>(null);

  // ── Drag state ───────────────────────────────────────────────────────────────

  private draggingKf: { bone: string; idx: number; startX: number; startTime: number } | null = null;
  private draggingPlayhead = false;
  private tracksWrapEl: HTMLElement | null = null;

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
        void this.loadAnimations(p.id);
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

    window.addEventListener("mousemove", this.boundMouseMove);
    window.addEventListener("mouseup", this.boundMouseUp);
  }

  ngOnDestroy(): void {
    this.stop();
    window.removeEventListener("mousemove", this.boundMouseMove);
    window.removeEventListener("mouseup", this.boundMouseUp);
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

  async newClip(): Promise<void> {
    const p = this.placed();
    if (!p) return;
    const anim: PropAnimation = {
      id: crypto.randomUUID(),
      name: `Clip ${this.animations().length + 1}`,
      objectId: p.id,
      duration: 3,
      createdAt: new Date().toISOString(),
      tracks: [],
    };
    await this.svc.saveAnimation(anim);
    this.animations.update((list) => [...list, anim]);
    this.selectedIndex.set(this.animations().length - 1);
  }

  async deleteClip(): Promise<void> {
    const anim = this.activeAnim();
    if (!anim) return;
    await this.svc.deleteAnimation(anim.id);
    this.animations.update((list) => list.filter((a) => a.id !== anim.id));
    this.selectedIndex.set(Math.max(0, this.selectedIndex() - 1));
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
    let track = updated.tracks.find((t) => t.bone === boneName);
    if (!track) {
      track = { bone: boneName, keyframes: [] };
      updated.tracks.push(track);
    }
    // Remove any existing keyframe at the same time.
    track.keyframes = track.keyframes.filter((k) => Math.abs(k.time - time) > 0.001);
    track.keyframes.push({ time, ...pose });
    track.keyframes.sort((a, b) => a.time - b.time);
    this.updateAnim(updated);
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
      if (!track) { track = { bone: boneName, keyframes: [] }; updated.tracks.push(track); }
      track.keyframes = track.keyframes.filter((k) => Math.abs(k.time - time) > 0.001);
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
    track.keyframes.splice(sel.idx, 1);
    // Remove empty tracks.
    updated.tracks = updated.tracks.filter((t: BoneTrack) => t.keyframes.length > 0);
    this.selectedKf.set(null);
    this.updateAnim(updated);
  }

  getTrackKeyframes(boneName: string): Array<{ time: number; idx: number }> {
    const track = this.activeAnim()?.tracks.find((t) => t.bone === boneName);
    if (!track) return [];
    return track.keyframes.map((kf, idx) => ({ time: kf.time, idx }));
  }

  hasBoneKeyframes(boneName: string): boolean {
    return (this.activeAnim()?.tracks.findIndex((t) => t.bone === boneName) ?? -1) >= 0;
  }

  isKfSelected(bone: string, idx: number): boolean {
    const sel = this.selectedKf();
    return sel?.bone === bone && sel.idx === idx;
  }

  selectKf(bone: string, idx: number, e: MouseEvent): void {
    e.stopPropagation();
    this.selectedKf.set({ bone, idx });
  }

  onTrackClick(e: MouseEvent, boneName: string, tracksWrap: HTMLElement): void {
    if (!this.activeAnim()) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const scrollLeft = tracksWrap.scrollLeft;
    const x = e.clientX - rect.left + scrollLeft;
    this.currentTime.set(Math.max(0, Math.min(x / this.pxPerSec(), this.duration())));
    this.addKeyframe(boneName);
  }

  // ── Drag: keyframe ───────────────────────────────────────────────────────────

  onKfMouseDown(e: MouseEvent, bone: string, idx: number): void {
    e.preventDefault();
    e.stopPropagation();
    this.selectedKf.set({ bone, idx });
    const kfs = this.activeAnim()?.tracks.find((t) => t.bone === bone)?.keyframes ?? [];
    this.draggingKf = { bone, idx, startX: e.clientX, startTime: kfs[idx]?.time ?? 0 };
  }

  // ── Drag: playhead ───────────────────────────────────────────────────────────

  onPlayheadMouseDown(e: MouseEvent, tracksWrap: HTMLElement): void {
    e.preventDefault();
    this.draggingPlayhead = true;
    this.tracksWrapEl = tracksWrap;
    if (this.isPlaying()) this.pause();
  }

  onRulerClick(e: MouseEvent, tracksWrap: HTMLElement): void {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - rect.left + tracksWrap.scrollLeft;
    this.currentTime.set(Math.max(0, Math.min(x / this.pxPerSec(), this.duration())));
  }

  private onGlobalMouseMove(e: MouseEvent): void {
    if (this.draggingKf) {
      const anim = this.activeAnim();
      if (!anim) return;
      const dx = e.clientX - this.draggingKf.startX;
      const newTime = Math.max(0, Math.min(this.draggingKf.startTime + dx / this.pxPerSec(), this.duration()));
      const updated = structuredClone(anim) as PropAnimation;
      const track = updated.tracks.find((t) => t.bone === this.draggingKf!.bone);
      if (track) {
        const kf = track.keyframes[this.draggingKf.idx];
        kf.time = parseFloat(newTime.toFixed(4));
        track.keyframes.sort((a, b) => a.time - b.time);
        // Track new index of this keyframe after re-sort.
        this.draggingKf.idx = track.keyframes.indexOf(kf);
        this.animations.update((list) => list.map((a) => (a.id === updated.id ? updated : a)));
      }
      return;
    }
    if (this.draggingPlayhead && this.tracksWrapEl) {
      const rect = this.tracksWrapEl.getBoundingClientRect();
      const x = e.clientX - rect.left - LABEL_WIDTH + this.tracksWrapEl.scrollLeft;
      this.currentTime.set(Math.max(0, Math.min(x / this.pxPerSec(), this.duration())));
    }
  }

  private onGlobalMouseUp(): void {
    if (this.draggingKf) {
      void this.saveCurrentAnim();
      this.draggingKf = null;
    }
    this.draggingPlayhead = false;
    this.tracksWrapEl = null;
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
    if (this.rafId != null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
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

  private updateAnim(updated: PropAnimation): void {
    this.animations.update((list) => list.map((a) => (a.id === updated.id ? updated : a)));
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

// Width reserved for bone name labels (must match CSS).
const LABEL_WIDTH = 100;
