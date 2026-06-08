import { GameScript, GameScriptAPI } from '../api/game-api.types';

const DIRT_THRESHOLD = 128;
const DIRT_MIN_PERCENTAGE = 0.1;
const CLEAN_STRENGTH = 0.8;
const CLEAN_SIZE = 0.5;
const CLEAN_DISTANCE_LIMIT = 3;

type ShadowContext = {
   context: CanvasRenderingContext2D;
   baselineAlpha: number;
};

class Dirt implements GameScript {
   private readonly shadowByLiveContext = new WeakMap<
      CanvasRenderingContext2D,
      ShadowContext
   >();
   private readonly shadowContexts: ShadowContext[] = [];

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
            if (data[alphaIndex] > threshold) visiblePixelCount++;
         }
      }

      if (sampledPixelCount === 0) return false;
      return visiblePixelCount / sampledPixelCount > minPercentage;
   }

   onLoad(game: GameScriptAPI): void {
      game.register('clean', () => this.clean(game));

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

      game.onEvent('dirt:displayOverlay', () => {
         const controller = game.get('fps.controller');
         game.decalMap.overlay('Layer 2', 'rgba(255, 255, 255, 0.85)', {
            position: controller.get('body.position'),
            distance: 5,
            duration: 1000,
         });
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

   private clean(game: GameScriptAPI): boolean {
      const controller = game.get('fps.controller');
      const hits = game.decalMap.apply(
         'Layer 2',
         {
            position: controller.get('position'),
            quaternion: controller.get('quaternion'),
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

      this.logTotalDirtLeftPercentage();
      return hadDirt;
   }
}

export default Dirt;
