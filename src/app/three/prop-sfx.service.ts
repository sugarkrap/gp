import { Injectable, inject } from '@angular/core';
import * as THREE from 'three';
import type { SfxAddOptions, SfxPreloadOptions, SfxType } from '../../api/game-api.types';
import { GameSceneService } from './game-scene.service';

type RuntimeSfxParticle = {
   sprite: THREE.Sprite;
   velocity: THREE.Vector3;
   age: number;
   life: number;
   startScale: number;
};

type RuntimeSfxEffect = {
   id: string;
   group: THREE.Group;
   particles: RuntimeSfxParticle[];
   capacity: number;
   activeParticleCount: number;
   loop: boolean;
   durationSec: number;
   spread: number;
   baseSize: number;
   elapsed: number;
};

@Injectable({ providedIn: 'root' })
export class PropSfxService {
   private readonly sceneSvc = inject(GameSceneService);

   private _sfxIdCounter = 0;
   private _splashTexture: THREE.CanvasTexture | null = null;
   private readonly _activeSfx = new Map<string, RuntimeSfxEffect>();
   private readonly _sfxPool: RuntimeSfxEffect[] = [];

   add(options: SfxAddOptions): string {
      const scene = this.sceneSvc.scene;
      if (!scene) {
         throw new Error('[sfx.add] Scene is not ready yet.');
      }

      if (options.type !== 'splash') {
         throw new Error(
            `[sfx.add] Unsupported sfx type '${String(options.type)}'.`,
         );
      }

      const origin = this._toVector3(options.position);
      const loop = options.loop ?? false;
      const burstCount = this._clampInt(options.count ?? 14, 1, 64);
      const durationMs = Math.max(50, options.duration ?? 550);
      const durationSec = durationMs / 1000;
      const effectSize = Math.max(0.05, options.size ?? 0.45);
      const spread = Math.max(0.05, options.spread ?? effectSize);
      const baseSize = Math.max(0.02, effectSize * 0.42);
      const color = options.color ?? '#9fdcff';

      const effect = this._acquireSfxEffect(burstCount);
      effect.id = `sfx-${++this._sfxIdCounter}`;
      effect.group.position.copy(origin);
      effect.activeParticleCount = burstCount;
      scene.add(effect.group);

      for (let i = 0; i < effect.particles.length; i++) {
         const p = effect.particles[i];
         const active = i < burstCount;
         p.sprite.visible = active;
         p.sprite.material.opacity = 0;
         if (active) {
            p.sprite.material.color.set(color);
         }
      }

      effect.group.visible = true;
      effect.group.matrixAutoUpdate = true;

      effect.loop = loop;
      effect.durationSec = durationSec;
      effect.spread = spread;
      effect.baseSize = baseSize;
      effect.elapsed = 0;

      this._respawnSfxBurst(effect);
      this._activeSfx.set(effect.id, effect);
      return effect.id;
   }

   preload(type: SfxType, options: SfxPreloadOptions = {}): void {
      if (type !== 'splash') {
         throw new Error(
            `[sfx.preload] Unsupported sfx type '${String(type)}'.`,
         );
      }

      this._getSplashTexture();

      const targetCount = this._clampInt(options.count ?? 14, 1, 64);
      const targetInstances = this._clampInt(options.instances ?? 1, 1, 32);

      let pooledOfSize = this._sfxPool.filter(
         (e) => e.capacity >= targetCount,
      ).length;
      while (pooledOfSize < targetInstances) {
         this._sfxPool.push(this._createSfxEffect(targetCount));
         pooledOfSize++;
      }
   }

   remove(id: string): boolean {
      const effect = this._activeSfx.get(id);
      if (!effect) return false;
      this._releaseSfx(effect);
      this._activeSfx.delete(id);
      return true;
   }

   update(delta: number): void {
      if (!this._activeSfx.size) return;

      const gravity = -4.2;
      const drag = 0.92;
      const expired: string[] = [];

      for (const [id, effect] of this._activeSfx.entries()) {
         effect.elapsed += delta;

         let anyAlive = false;
         for (let i = 0; i < effect.activeParticleCount; i++) {
            const p = effect.particles[i];
            p.age += delta;
            if (p.age >= p.life) {
               p.sprite.material.opacity = 0;
               continue;
            }
            anyAlive = true;

            p.velocity.y += gravity * delta;
            p.velocity.x *= drag;
            p.velocity.z *= drag;
            p.sprite.position.addScaledVector(p.velocity, delta);

            const t = p.age / p.life;
            const alpha = 1 - t;
            const scale = p.startScale * (0.6 + 0.9 * alpha);
            p.sprite.material.opacity = Math.max(0, alpha * 0.9);
            p.sprite.scale.setScalar(scale);
         }

         if (!anyAlive) {
            if (effect.loop) {
               this._respawnSfxBurst(effect);
            } else {
               expired.push(id);
            }
         }
      }

      for (const id of expired) {
         const effect = this._activeSfx.get(id);
         if (!effect) continue;
         this._releaseSfx(effect);
         this._activeSfx.delete(id);
      }
   }

   dispose(): void {
      for (const effect of this._activeSfx.values()) {
         this._releaseSfx(effect);
      }
      this._activeSfx.clear();

      while (this._sfxPool.length) {
         const pooled = this._sfxPool.pop();
         if (!pooled) continue;
         this._destroySfxEffect(pooled);
      }

      if (this._splashTexture) {
         this._splashTexture.dispose();
         this._splashTexture = null;
      }
   }

   private _acquireSfxEffect(particleCount: number): RuntimeSfxEffect {
      for (let i = 0; i < this._sfxPool.length; i++) {
         const candidate = this._sfxPool[i];
         if (candidate.capacity >= particleCount) {
            this._sfxPool.splice(i, 1);
            return candidate;
         }
      }
      return this._createSfxEffect(particleCount);
   }

   private _createSfxEffect(capacity: number): RuntimeSfxEffect {
      const group = new THREE.Group();
      const particles: RuntimeSfxParticle[] = [];
      const texture = this._getSplashTexture();

      for (let i = 0; i < capacity; i++) {
         const material = new THREE.SpriteMaterial({
            map: texture,
            color: new THREE.Color('#9fdcff'),
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            opacity: 0,
         });
         const sprite = new THREE.Sprite(material);
         sprite.visible = false;
         group.add(sprite);
         particles.push({
            sprite,
            velocity: new THREE.Vector3(),
            age: 0,
            life: 0,
            startScale: 0,
         });
      }

      return {
         id: '',
         group,
         particles,
         capacity,
         activeParticleCount: 0,
         loop: false,
         durationSec: 0.55,
         spread: 0.45,
         baseSize: 0.2,
         elapsed: 0,
      };
   }

   private _respawnSfxBurst(effect: RuntimeSfxEffect): void {
      effect.elapsed = 0;
      for (let i = 0; i < effect.activeParticleCount; i++) {
         const p = effect.particles[i];
         p.sprite.visible = true;
         const angle = Math.random() * Math.PI * 2;
         const radial = Math.random() * effect.spread;
         const vx = Math.cos(angle) * radial * 1.2;
         const vz = Math.sin(angle) * radial * 1.2;
         const vy = 0.75 + Math.random() * 1.35;
         p.velocity.set(vx, vy, vz);
         p.age = 0;
         p.life = effect.durationSec * (0.6 + Math.random() * 0.5);
         p.startScale = effect.baseSize * (0.65 + Math.random() * 0.9);
         p.sprite.position.set(0, 0, 0);
         p.sprite.scale.setScalar(p.startScale);
         p.sprite.material.opacity = 0.85;
      }

      for (let i = effect.activeParticleCount; i < effect.particles.length; i++) {
         const p = effect.particles[i];
         p.sprite.visible = false;
         p.sprite.material.opacity = 0;
      }
   }

   private _releaseSfx(effect: RuntimeSfxEffect): void {
      effect.group.removeFromParent();
      effect.group.visible = false;
      effect.id = '';
      effect.activeParticleCount = 0;
      for (const p of effect.particles) {
         p.sprite.visible = false;
         p.sprite.material.opacity = 0;
         p.sprite.position.set(0, 0, 0);
      }

      if (this._sfxPool.length < 32) {
         this._sfxPool.push(effect);
      } else {
         this._destroySfxEffect(effect);
      }
   }

   private _destroySfxEffect(effect: RuntimeSfxEffect): void {
      effect.group.removeFromParent();
      for (const p of effect.particles) {
         p.sprite.material.dispose();
      }
      effect.particles.length = 0;
   }

   private _getSplashTexture(): THREE.CanvasTexture {
      if (this._splashTexture) return this._splashTexture;

      const size = 64;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
         const fallback = new THREE.CanvasTexture(canvas);
         fallback.needsUpdate = true;
         this._splashTexture = fallback;
         return fallback;
      }

      const r = size * 0.5;
      const gradient = ctx.createRadialGradient(r, r, 0, r, r, r);
      gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
      gradient.addColorStop(0.45, 'rgba(185,225,255,0.65)');
      gradient.addColorStop(1, 'rgba(185,225,255,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(r, r, r, 0, Math.PI * 2);
      ctx.fill();

      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      this._splashTexture = tex;
      return tex;
   }

   private _toVector3(
      position: [number, number, number] | { x: number; y: number; z: number },
   ): THREE.Vector3 {
      if (Array.isArray(position)) {
         const [x = 0, y = 0, z = 0] = position;
         return new THREE.Vector3(x, y, z);
      }
      return new THREE.Vector3(position.x, position.y, position.z);
   }

   private _clampInt(value: number, min: number, max: number): number {
      return Math.max(min, Math.min(max, Math.round(value)));
   }
}
