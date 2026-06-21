import { GameScript, GameScriptAPI, PreloadAPI } from '../api/game-api.types';
import { DIRT_PATTERNS } from './definitions/dirt-registry';

const DIRT_THRESHOLD = 24;
const DIRT_MIN_PERCENTAGE = 0.02;
const DIRT_MIN_ALPHA_COVERAGE = 0.015;
const CLEAN_STRENGTH = 0.8;
const CLEAN_SIZE = 1.5;
const CLEAN_DISTANCE_LIMIT = 3;
const SPLASH_MIN_INTERVAL_MS = 90;
const SPLASH_PARTICLE_COUNT = 14;
const SPLASH_PREWARM_INSTANCES = 6;
const OVERLAY_DECAL_NAME = '_dirt_overlay';
const OVERLAY_COLOR = 'rgba(255, 255, 255, 0.85)';
const OVERLAY_DURATION_MS = 1000;

type ShadowContext = {
   context: CanvasRenderingContext2D;
   baselineAlpha: number;
};

class Dirt implements GameScript {
   public disabled = true;

   private readonly shadowByLiveContext = new WeakMap<
      CanvasRenderingContext2D,
      ShadowContext
   >();
   private readonly shadowContexts: ShadowContext[] = [];
   private _lastSplashAt = 0;
   private _overlayRafId: number | null = null;
   private readonly _dirtImages: HTMLImageElement[] = [];

   preload(game: PreloadAPI): void {
      game.sfx.preload('splash', {
         count: SPLASH_PARTICLE_COUNT,
         instances: SPLASH_PREWARM_INSTANCES,
      });
   }

   update(_game: GameScriptAPI): void {}

   private totalAlpha(context: CanvasRenderingContext2D): number {
      const { width, height } = context.canvas;
      if (width === 0 || height === 0) return 0;
      const { data } = context.getImageData(0, 0, width, height);
      let total = 0;
      for (let i = 3; i < data.length; i += 4) total += data[i];
      return total;
   }

   private areaHasVisiblePixels(
      context: CanvasRenderingContext2D,
      centerX: number,
      centerY: number,
      radius: number,
      threshold: number = DIRT_THRESHOLD,
      minPercentage: number = DIRT_MIN_PERCENTAGE,
      minAlphaCoverage: number = DIRT_MIN_ALPHA_COVERAGE,
   ): boolean {
      const { width, height } = context.canvas;
      if (width === 0 || height === 0) return false;

      const x0 = Math.max(0, Math.floor(centerX - radius));
      const y0 = Math.max(0, Math.floor(centerY - radius));
      const x1 = Math.min(width, Math.ceil(centerX + radius));
      const y1 = Math.min(height, Math.ceil(centerY + radius));
      const sampleW = x1 - x0;
      const sampleH = y1 - y0;
      if (sampleW <= 0 || sampleH <= 0) return false;

      const { data } = context.getImageData(x0, y0, sampleW, sampleH);
      let visiblePixelCount = 0;
      let sampledPixelCount = 0;
      let alphaSum = 0;
      const radiusSq = radius * radius;

      for (let py = 0; py < sampleH; py++) {
         for (let px = 0; px < sampleW; px++) {
            const worldX = x0 + px;
            const worldY = y0 + py;
            const dx = worldX - centerX;
            const dy = worldY - centerY;
            if (dx * dx + dy * dy > radiusSq) continue;

            sampledPixelCount++;
            const alphaIndex = (py * sampleW + px) * 4 + 3;
            const alpha = data[alphaIndex];
            alphaSum += alpha;
            if (alpha > threshold) visiblePixelCount++;
         }
      }

      if (sampledPixelCount === 0) return false;
      const visibleRatio = visiblePixelCount / sampledPixelCount;
      const alphaCoverage = alphaSum / (sampledPixelCount * 255);
      return visibleRatio > minPercentage || alphaCoverage > minAlphaCoverage;
   }

   onLoad(game: GameScriptAPI): void {
      game.register('clean', () => this.clean(game));
      game.register('smear', (...args: unknown[]) => {
         const pos = args[0] as { x: number; z: number } | undefined;
         this.smear(game, pos);
      });

      for (const url of DIRT_PATTERNS) {
         const img = new Image();
         img.src = url;
         this._dirtImages.push(img);
      }

      const entries = game.decalMap.get('context');
      for (const entry of entries) {
         if (entry.layer !== 'Layer 2') continue;
         const sourceCanvas = entry.context.canvas;
         const canvas = document.createElement('canvas');
         canvas.width = sourceCanvas.width;
         canvas.height = sourceCanvas.height;
         const context = canvas.getContext('2d');
         if (!context) continue;
         context.drawImage(sourceCanvas, 0, 0);
         const shadowEntry: ShadowContext = {
            context,
            baselineAlpha: this.totalAlpha(context),
         };
         this.shadowByLiveContext.set(entry.context, shadowEntry);
         this.shadowContexts.push(shadowEntry);
      }

      const layer2Positions = game.decalMap.get('Layer 2', 'position');
      if (layer2Positions.length > 0) {
         const { x, y, z } = layer2Positions[0];
         game.decalMap.create(OVERLAY_DECAL_NAME, {
            position: [x, y + 0.001, z],
            linkedLayer: 'Layer 2',
            tint: OVERLAY_COLOR,
         });
         game.decalMap.set(OVERLAY_DECAL_NAME, 'opacity', 0);
      }

      game.onEvent('dirt:displayOverlay', () => {
         if (this._overlayRafId !== null)
            cancelAnimationFrame(this._overlayRafId);
         const start = performance.now();
         const tick = (now: number): void => {
            const t = Math.min((now - start) / OVERLAY_DURATION_MS, 1);
            game.decalMap.set(
               OVERLAY_DECAL_NAME,
               'opacity',
               Math.sin(Math.PI * t),
            );
            if (t < 1) {
               this._overlayRafId = requestAnimationFrame(tick);
            } else {
               this._overlayRafId = null;
            }
         };
         this._overlayRafId = requestAnimationFrame(tick);
      });

      game.onEvent<{
         transform: {
            position: { x: number; y: number; z: number };
            rotation: { x: number; y: number; z: number; w: number };
         };
      }>('server:playerClean', ({ transform }) => {
         this.clean(game, transform.position, transform.rotation);
      });
   }

   private applyEraseOnShadow(
      context: CanvasRenderingContext2D,
      x: number,
      y: number,
      radius: number,
      strength: number,
   ): void {
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, `rgba(0,0,0,${strength})`);
      gradient.addColorStop(0.6, `rgba(0,0,0,${strength * 0.4})`);
      gradient.addColorStop(1, 'rgba(0,0,0,0)');
      context.globalCompositeOperation = 'destination-out';
      context.fillStyle = gradient;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
      context.globalCompositeOperation = 'source-over';
   }

   private logTotalDirtLeftPercentage(): void {
      let current = 0;
      let baseline = 0;
      for (const entry of this.shadowContexts) {
         current += this.totalAlpha(entry.context);
         baseline += entry.baselineAlpha;
      }
      const percentage = baseline > 0 ? (current / baseline) * 100 : 0;
      console.log(`[dirt] total dirt left: ${percentage.toFixed(2)}%`);
   }

   private smear(
      game: GameScriptAPI,
      position?: { x: number; z: number },
   ): void {
      const ready = this._dirtImages.filter(
         (img) => img.complete && img.naturalWidth > 0,
      );
      if (ready.length === 0) return;

      const img = ready[Math.floor(Math.random() * ready.length)];

      let paintX: number;
      let paintZ: number;

      if (position) {
         paintX = position.x;
         paintZ = position.z;
      } else {
         const controller = game.get('fps.controller');
         const [, hitPosition] = game.decalMap.apply(
            'Layer 2',
            {
               position: controller.get('position'),
               quaternion: controller.get('quaternion'),
            },
            {
               strength: 0,
               size: CLEAN_SIZE,
               distanceLimit: CLEAN_DISTANCE_LIMIT,
            },
         );
         if (!hitPosition) return;
         paintX = hitPosition.x;
         paintZ = hitPosition.z;
      }

      const radius = 0.5 + Math.random() * 0.5;
      const rotation = Math.random() * Math.PI * 2;

      const results = game.decalMap.paint('Layer 2', img, {
         position: { x: paintX, z: paintZ },
         radius,
         rotation,
      });

      if (results.length === 0) return;

      for (const result of results) {
         const shadow = this.shadowByLiveContext.get(result.context);
         if (!shadow) continue;
         const ctx = shadow.context;
         ctx.save();
         ctx.translate(result.x, result.y);
         ctx.rotate(rotation);
         const size = result.radius * 2;
         ctx.drawImage(img, -size / 2, -size / 2, size, size);
         ctx.restore();
         const newTotal = this.totalAlpha(ctx);
         if (newTotal > shadow.baselineAlpha) {
            shadow.baselineAlpha = newTotal;
         }
      }

      this.logTotalDirtLeftPercentage();
   }

   private clean(
      game: GameScriptAPI,
      positionOverride?: { x: number; y: number; z: number },
      quaternionOverride?: { x: number; y: number; z: number; w: number },
   ): boolean {
      const controller = game.get('fps.controller');
      const position = positionOverride ?? controller.get('position');
      const quaternion = quaternionOverride ?? controller.get('quaternion');
      const [hits, hitPosition] = game.decalMap.apply(
         'Layer 2',
         {
            position: position,
            quaternion: quaternion,
         },
         {
            strength: CLEAN_STRENGTH,
            size: CLEAN_SIZE,
            distanceLimit: CLEAN_DISTANCE_LIMIT,
         },
      );

      const hadDirt = hits.some((hit) => {
         const shadow = this.shadowByLiveContext.get(hit.context);
         if (!shadow) return false;
         return this.areaHasVisiblePixels(
            shadow.context,
            hit.x,
            hit.y,
            hit.radius,
         );
      });

      for (const hit of hits) {
         const shadow = this.shadowByLiveContext.get(hit.context);
         if (!shadow) continue;
         this.applyEraseOnShadow(
            shadow.context,
            hit.x,
            hit.y,
            hit.radius,
            CLEAN_STRENGTH,
         );
      }

      if (hadDirt && hitPosition) {
         const now = performance.now();
         if (now - this._lastSplashAt >= SPLASH_MIN_INTERVAL_MS) {
            this._lastSplashAt = now;
            game.sfx.add({
               type: 'splash',
               position: [hitPosition.x, hitPosition.y, hitPosition.z],
               size: CLEAN_SIZE,
               count: SPLASH_PARTICLE_COUNT,
               loop: false,
            });
         }
      }

      this.logTotalDirtLeftPercentage();
      return hadDirt;
   }
}

export default Dirt;
