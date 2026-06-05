/**
 * Apply a radial erase brush at (worldX, worldZ) on a flat decal canvas.
 * Returns true if the point fell within the canvas bounds and the erase ran.
 */
export function eraseDecalOnCanvas(
  ctx: CanvasRenderingContext2D,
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
): boolean {
  const cx = ((worldX - minX) / (maxX - minX)) * canvasW;
  const cy = ((worldZ - minZ) / (maxZ - minZ)) * canvasH;
  const rx = (worldRadius / (maxX - minX)) * canvasW;
  const ry = (worldRadius / (maxZ - minZ)) * canvasH;
  const r = Math.max(rx, ry);

  if (cx + r < 0 || cx - r > canvasW || cy + r < 0 || cy - r > canvasH) return false;

  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, `rgba(0,0,0,${strength})`);
  grad.addColorStop(0.6, `rgba(0,0,0,${strength * 0.4})`);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  return true;
}
