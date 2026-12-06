/**
 * Keyline halo for the Orb: paints the constellation into an offscreen layer, builds a dark silhouette
 * of every stroke, dot and glyph, stamps it one device pixel around the original, then draws the layer
 * on top. Lines and nodes stay crisp on white or busy wallpapers without a dark disc behind the whole Orb.
 * Cost per frame: two clears, one source-in fill and six drawImage calls on canvases the size of the Orb.
 */
let layer: HTMLCanvasElement | null = null
let silhouette: HTMLCanvasElement | null = null

/** Clear module-level offscreen keyline buffers (used by tests when mocking canvas contexts). */
export function clearOrbKeylineCache(): void {
  layer = null
  silhouette = null
}

/** Stamp offsets (device px) for the halo ring around every painted pixel. */
export function orbKeylineOffsets(dpr: number): Array<[number, number]> {
  const o = Math.max(1, Math.round(dpr * 1.1))
  return [[o, 0], [-o, 0], [0, o], [0, -o]]
}

function sized(canvas: HTMLCanvasElement | null, w: number, h: number): HTMLCanvasElement {
  const c = canvas ?? document.createElement('canvas')
  if (c.width !== w) c.width = w
  if (c.height !== h) c.height = h
  return c
}

export function drawWithOrbKeyline(
  ctx: CanvasRenderingContext2D,
  size: { width: number; height: number },
  dpr: number,
  origin: { x: number; y: number },
  paint: (g: CanvasRenderingContext2D) => void,
  strength = 0.5,
): void {
  const w = Math.round(size.width * dpr)
  const h = Math.round(size.height * dpr)
  layer = sized(layer, w, h)
  silhouette = sized(silhouette, w, h)
  const g = layer.getContext('2d')
  const s = silhouette.getContext('2d')
  if (!g || !s) { paint(ctx); return }

  g.setTransform(1, 0, 0, 1, 0, 0)
  g.globalCompositeOperation = 'source-over'
  g.globalAlpha = 1
  g.clearRect(0, 0, w, h)
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.translate(origin.x, origin.y)
  g.globalAlpha = ctx.globalAlpha
  g.save()
  try {
    paint(g)
  } finally {
    g.restore()
  }

  s.setTransform(1, 0, 0, 1, 0, 0)
  s.globalCompositeOperation = 'source-over'
  s.globalAlpha = 1
  s.clearRect(0, 0, w, h)
  s.drawImage(layer, 0, 0)
  s.globalCompositeOperation = 'source-in'
  s.fillStyle = 'rgb(6,10,18)'
  s.fillRect(0, 0, w, h)
  s.globalCompositeOperation = 'source-over'

  const o = Math.max(1, Math.round(dpr * 1.1))
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = strength
  ctx.drawImage(silhouette, o, 0)
  ctx.drawImage(silhouette, -o, 0)
  ctx.drawImage(silhouette, 0, o)
  ctx.drawImage(silhouette, 0, -o)
  ctx.globalAlpha = 1
  ctx.drawImage(layer, 0, 0)
  ctx.restore()
}
