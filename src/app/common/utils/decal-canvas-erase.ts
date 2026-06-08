/**
 * Apply a radial erase brush at (worldX, worldZ) on a flat decal canvas.
 * Returns brush hit data in canvas pixel space when the erase ran.
 */
export interface DecalBrushHit {
   x: number;
   y: number;
   radius: number;
}

export function eraseDecalOnCanvas(
   context: CanvasRenderingContext2D,
   canvasW: number,
   canvasH: number,
   worldX: number,
   worldZ: number,
   minX: number,
   maxX: number,
   minZ: number,
   maxZ: number,
   worldRadius: number,
   strength: number,
): DecalBrushHit | null {
   const cx = ((worldX - minX) / (maxX - minX)) * canvasW;
   const cy = ((worldZ - minZ) / (maxZ - minZ)) * canvasH;
   const rx = (worldRadius / (maxX - minX)) * canvasW;
   const ry = (worldRadius / (maxZ - minZ)) * canvasH;
   const r = Math.max(rx, ry);

   if (cx + r < 0 || cx - r > canvasW || cy + r < 0 || cy - r > canvasH)
      return null;

   const grad = context.createRadialGradient(cx, cy, 0, cx, cy, r);
   grad.addColorStop(0, `rgba(0,0,0,${strength})`);
   grad.addColorStop(0.6, `rgba(0,0,0,${strength * 0.4})`);
   grad.addColorStop(1, 'rgba(0,0,0,0)');
   context.globalCompositeOperation = 'destination-out';
   context.fillStyle = grad;
   context.beginPath();
   context.arc(cx, cy, r, 0, Math.PI * 2);
   context.fill();
   context.globalCompositeOperation = 'source-over';
   return { x: cx, y: cy, radius: r };
}
