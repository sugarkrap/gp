import { Injectable, signal } from "@angular/core";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const SIZE = 128;

@Injectable({ providedIn: "root" })
export class ModelPreviewService {
  /** Emits a new Map each time a preview is ready — read in templates to trigger re-render. */
  readonly previews = signal<ReadonlyMap<string, string>>(new Map());

  private readonly cache = new Map<string, string>();
  private readonly pending = new Set<string>();
  /** Keys rendered this session that haven't been flushed to the server yet. */
  private readonly dirty = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadPersistedCache();
  }

  /** Request a preview for the given modelUrl. No-op if already cached or in progress. */
  request(modelUrl: string): void {
    if (this.cache.has(modelUrl) || this.pending.has(modelUrl)) return;
    this.pending.add(modelUrl);
    this.render(modelUrl).then((dataUrl) => {
      this.pending.delete(modelUrl);
      if (dataUrl) {
        this.cache.set(modelUrl, dataUrl);
        this.previews.set(new Map(this.cache));
        this.markDirty(modelUrl);
      }
    });
  }

  /** Key used for procedural (non-model) object previews. */
  primitiveKey(type: string, color: string): string {
    return `prim:${type}:${color}`;
  }

  /** Request a preview for a procedural primitive (cube, sphere, light, particle). */
  requestPrimitive(type: string, color: string): void {
    const key = this.primitiveKey(type, color);
    if (this.cache.has(key) || this.pending.has(key)) return;
    this.pending.add(key);
    const dataUrl = this.renderPrimitive(type, color);
    this.pending.delete(key);
    if (dataUrl) {
      this.cache.set(key, dataUrl);
      this.previews.set(new Map(this.cache));
      this.markDirty(key);
    }
  }

  get(key: string): string | null {
    return this.cache.get(key) ?? null;
  }

  // ── Persistence ─────────────────────────────────────────────────────────────

  private loadPersistedCache(): void {
    fetch("/api/thumbnails")
      .then((r) => r.json())
      .then((db: Record<string, string>) => {
        let added = 0;
        for (const [key, dataUrl] of Object.entries(db)) {
          if (typeof dataUrl === "string" && !this.cache.has(key)) {
            this.cache.set(key, dataUrl);
            added++;
          }
        }
        if (added > 0) this.previews.set(new Map(this.cache));
      })
      .catch(() => {
        /* server not running (Electron static build) — silently ignore */
      });
  }

  private markDirty(key: string): void {
    this.dirty.add(key);
    if (this.flushTimer !== null) return;
    // Batch writes: flush 3 seconds after the last new thumbnail.
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushDirty();
    }, 3000);
  }

  private flushDirty(): void {
    if (this.dirty.size === 0) return;
    const payload: Record<string, string> = {};
    for (const key of this.dirty) {
      const v = this.cache.get(key);
      if (v) payload[key] = v;
    }
    this.dirty.clear();
    fetch("/api/thumbnails", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {
      /* not critical */
    });
  }

  // ── Render helpers ───────────────────────────────────────────────────────────

  private renderPrimitive(type: string, colorHex: string): string | null {
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    renderer.setSize(SIZE, SIZE);
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const sun = new THREE.DirectionalLight(0xffffff, 1.3);
    sun.position.set(1.5, 2, 1.2);
    scene.add(sun);

    const color = new THREE.Color(colorHex);

    try {
      let obj: THREE.Object3D;
      switch (type) {
        case "cube":
          obj = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color, roughness: 0.5 }),
          );
          break;
        case "sphere":
          obj = new THREE.Mesh(
            new THREE.SphereGeometry(0.6, 24, 16),
            new THREE.MeshStandardMaterial({ color, roughness: 0.5 }),
          );
          break;
        case "light-point": {
          obj = new THREE.Mesh(
            new THREE.SphereGeometry(0.45, 24, 16),
            new THREE.MeshStandardMaterial({
              color,
              emissive: color,
              emissiveIntensity: 0.8,
              roughness: 0.3,
            }),
          );
          break;
        }
        case "light-directional": {
          const g = new THREE.Group();
          g.add(
            new THREE.Mesh(
              new THREE.SphereGeometry(0.4, 24, 16),
              new THREE.MeshStandardMaterial({
                color,
                emissive: color,
                emissiveIntensity: 0.9,
                roughness: 0.3,
              }),
            ),
          );
          // simple rays
          for (let i = 0; i < 6; i++) {
            const ray = new THREE.Mesh(
              new THREE.BoxGeometry(0.06, 0.06, 0.35),
              new THREE.MeshBasicMaterial({ color }),
            );
            const a = (i / 6) * Math.PI * 2;
            ray.position.set(Math.cos(a) * 0.7, Math.sin(a) * 0.7, 0);
            ray.lookAt(0, 0, 0);
            g.add(ray);
          }
          obj = g;
          break;
        }
        case "particle-basic": {
          const COUNT = 120;
          const positions = new Float32Array(COUNT * 3);
          for (let i = 0; i < COUNT; i++) {
            positions[i * 3] = (Math.random() - 0.5) * 1.2;
            positions[i * 3 + 1] = (Math.random() - 0.5) * 1.2;
            positions[i * 3 + 2] = (Math.random() - 0.5) * 1.2;
          }
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
          obj = new THREE.Points(
            geo,
            new THREE.PointsMaterial({ color, size: 0.12 }),
          );
          break;
        }
        default:
          obj = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color, roughness: 0.5 }),
          );
      }

      scene.add(obj);
      camera.position.set(1.4, 1.1, 1.6);
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    } finally {
      renderer.dispose();
    }
  }

  private async render(modelUrl: string): Promise<string | null> {
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    renderer.setSize(SIZE, SIZE);
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.001, 10000);

    scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1.5, 2, 1.2);
    scene.add(sun);

    try {
      const encodedUrl = modelUrl
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const gltf = await new GLTFLoader().loadAsync(encodedUrl);
      const model = gltf.scene;
      scene.add(model);

      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3()).length();

      model.position.sub(center);

      const dist = size * 0.85;
      camera.position.set(dist, dist * 0.6, dist);
      camera.lookAt(0, 0, 0);
      camera.near = size * 0.001;
      camera.far = size * 10;
      camera.updateProjectionMatrix();

      renderer.render(scene, camera);
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    } finally {
      renderer.dispose();
    }
  }
}
