import { PAPER_THEMES } from './constants.js';
import { drawPaperTemplate } from './templates.js';

let graphitePattern = null;
let pencilScratchCanvas = null;

function getGraphitePattern(ctx) {
  if (graphitePattern) return graphitePattern;
  const tile = document.createElement('canvas');
  tile.width = 48;
  tile.height = 48;
  const tctx = tile.getContext('2d');
  const img = tctx.createImageData(48, 48);
  const d = img.data;
  let seed = 1337;
  for (let i = 0; i < d.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const v = seed / 2147483647;
    const alpha = v > 0.32 ? Math.floor((v - 0.32) * 230) : 30;
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = alpha;
  }
  tctx.putImageData(img, 0, 0);
  graphitePattern = ctx.createPattern(tile, 'repeat');
  return graphitePattern;
}

function getScratchCanvas(minW, minH) {
  if (!pencilScratchCanvas) {
    pencilScratchCanvas = document.createElement('canvas');
  }
  const w = Math.max(64, Math.ceil(minW));
  const h = Math.max(64, Math.ceil(minH));
  if (pencilScratchCanvas.width < w || pencilScratchCanvas.height < h) {
    pencilScratchCanvas.width = Math.max(pencilScratchCanvas.width || 256, w);
    pencilScratchCanvas.height = Math.max(pencilScratchCanvas.height || 256, h);
  }
  return pencilScratchCanvas;
}

/**
 * Velocity-adaptive One-Euro 2D stabilizer for smooth low-latency handwriting.
 */
export class OneEuroFilter2D {
  constructor(minCutoff = 1.9, beta = 0.042, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.prevT = null;
    this.xPrev = 0;
    this.yPrev = 0;
    this.dxPrev = 0;
    this.dyPrev = 0;
  }

  alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(x, y, tMs) {
    if (this.prevT === null) {
      this.prevT = tMs;
      this.xPrev = x;
      this.yPrev = y;
      return { x, y };
    }
    const dt = Math.max(0.002, Math.min(0.1, (tMs - this.prevT) / 1000));
    this.prevT = tMs;

    const dx = (x - this.xPrev) / dt;
    const dy = (y - this.yPrev) / dt;
    const aD = this.alpha(this.dCutoff, dt);
    const edx = aD * dx + (1 - aD) * this.dxPrev;
    const edy = aD * dy + (1 - aD) * this.dyPrev;
    this.dxPrev = edx;
    this.dyPrev = edy;

    const speed = Math.hypot(edx, edy);
    const cutoff = this.minCutoff + this.beta * speed;
    const a = this.alpha(cutoff, dt);
    const fx = a * x + (1 - a) * this.xPrev;
    const fy = a * y + (1 - a) * this.yPrev;
    this.xPrev = fx;
    this.yPrev = fy;
    return { x: fx, y: fy };
  }
}

export function computeStrokeBBox(points, size = 4) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const pad = Math.max(10, size * 2.2);
  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
  };
}

/**
 * Natural effective radius across ballpoint, pen, fountain, brush, pencil, and highlighter.
 */
function effectiveRadius(stroke, pt, prev, next, taperFactor = 1) {
  const base = Math.max(0.75, stroke.size * 0.5);
  const rawP = typeof pt.p === 'number' && pt.p > 0 ? pt.p : 0.5;
  const p = Math.pow(Math.max(0.08, Math.min(1, rawP)), 0.85);

  let velFactor = 1;
  if (prev && next) {
    const dist = Math.hypot(next.x - prev.x, next.y - prev.y);
    const dt = Math.max(4, (next.t || 0) - (prev.t || 0) || 16);
    const speed = dist / dt;
    velFactor = Math.max(0.68, Math.min(1.16, 1.1 - speed * 0.13));
  }

  if (stroke.tool === 'highlighter') {
    return Math.max(7, stroke.size * 1.45);
  }

  if (stroke.tool === 'ballpoint') {
    // Low pressure variance for crisp uniform everyday handwriting
    const press = 0.88 + p * 0.24;
    return base * press;
  }

  if (stroke.tool === 'brush') {
    // Dramatic pressure-driven tapered felt/brush tip
    const press = 0.28 + Math.pow(p, 1.15) * 1.95;
    return base * press * (0.78 + 0.22 * velFactor) * taperFactor;
  }

  if (stroke.tool === 'fountain') {
    const dx = (next ? next.x : pt.x) - (prev ? prev.x : pt.x);
    const dy = (next ? next.y : pt.y) - (prev ? prev.y : pt.y);
    const strokeAngle = Math.atan2(dy, dx);
    const twistBias = typeof pt.tw === 'number' && pt.tw !== 0 ? (pt.tw * Math.PI) / 180 : 0;
    const tiltBias = ((pt.tx || 0) * Math.PI) / 180 * 0.28;
    const nibAngle = 0.61 + tiltBias + twistBias;
    const dirFactor = 0.36 + 0.94 * Math.abs(Math.sin(strokeAngle - nibAngle));
    const press = 0.4 + p * 0.98;
    return base * dirFactor * press * (0.86 + 0.14 * velFactor) * taperFactor;
  }

  if (stroke.tool === 'pencil') {
    const tiltMag =
      typeof pt.alt === 'number' && pt.alt > 0 && pt.alt < Math.PI * 0.48
        ? ((Math.PI * 0.5 - pt.alt) * 180) / Math.PI
        : Math.hypot(pt.tx || 0, pt.ty || 0);
    const tiltSpread = 1 + Math.min(1.35, tiltMag / 42);
    const press = 0.48 + p * 0.85;
    return base * press * tiltSpread;
  }

  // 'pen' (fineliner)
  const press = 0.6 + p * 0.7;
  return base * press * (0.88 + 0.12 * velFactor) * taperFactor;
}

export function adaptStrokeColor(color, isDarkPaper) {
  if (!color) return isDarkPaper ? '#f6f7f9' : '#1c1d21';
  const low = color.toLowerCase();
  if (isDarkPaper && (low === '#1c1d21' || low === '#000000' || low === '#18191d')) {
    return '#f6f7f9';
  }
  if (!isDarkPaper && (low === '#f6f7f9' || low === '#ffffff')) {
    return '#1c1d21';
  }
  return color;
}

/**
 * Draw committed page frames (visual grouping containers) beneath images and ink.
 */
export function drawPageFrames(ctx, frames, isDarkPaper = false) {
  if (!frames?.length) return;
  for (const f of frames) {
    ctx.save();
    ctx.fillStyle = f.color || (isDarkPaper ? 'rgba(96,165,250,0.08)' : 'rgba(37,99,235,0.05)');
    ctx.strokeStyle = f.borderColor || (isDarkPaper ? 'rgba(96,165,250,0.38)' : 'rgba(37,99,235,0.28)');
    ctx.lineWidth = 1.6;
    ctx.setLineDash([7, 5]);
    roundRectPath(ctx, f.x, f.y, f.w, f.h, 16);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Draw smart curved connectors between frames/portals on the same page.
 */
export function drawPageConnectors(ctx, connectors, frames, portals, pageIndex, isDarkPaper = false) {
  if (!connectors?.length) return;
  const centerOf = (id) => {
    const f = (frames || []).find((it) => it.id === id && it.pageIndex === pageIndex);
    if (f) return { x: f.x + f.w * 0.5, y: f.y + f.h * 0.5, w: f.w, h: f.h };
    const p = (portals || []).find((it) => it.id === id && it.pageIndex === pageIndex);
    if (p) return { x: p.x + 56, y: p.y + 72, w: 112, h: 144 };
    return null;
  };

  for (const c of connectors) {
    if (c.pageIndex !== pageIndex) continue;
    const a = centerOf(c.fromId);
    const b = centerOf(c.toId);
    if (!a || !b) continue;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5 - 28;
    const color = adaptStrokeColor(c.color || '#2563eb', isDarkPaper);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(mx, my, b.x, b.y);
    ctx.stroke();
    const ang = Math.atan2(b.y - my, b.x - mx);
    const tx = b.x - Math.cos(ang) * 14;
    const ty = b.y - Math.sin(ang) * 14;
    ctx.beginPath();
    ctx.moveTo(tx + Math.cos(ang) * 8, ty + Math.sin(ang) * 8);
    ctx.lineTo(tx + Math.cos(ang + 2.4) * 7, ty + Math.sin(ang + 2.4) * 7);
    ctx.lineTo(tx + Math.cos(ang - 2.4) * 7, ty + Math.sin(ang - 2.4) * 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

/**
 * Draw pasted/imported visual image layers with optional freehand polygon crop mask.
 */
export function drawPageImages(ctx, images, imageCache) {
  if (!images?.length) return;
  for (const imgDef of images) {
    const img = imageCache.get(imgDef.blobId);
    if (!img || !img.complete || img.naturalWidth === 0) continue;
    ctx.save();
    const cx = imgDef.x + imgDef.width * 0.5;
    const cy = imgDef.y + imgDef.height * 0.5;
    ctx.translate(cx, cy);
    if (imgDef.rotation) ctx.rotate(imgDef.rotation);
    if (imgDef.cropPoly?.length >= 3) {
      ctx.beginPath();
      ctx.moveTo(imgDef.cropPoly[0].x - cx, imgDef.cropPoly[0].y - cy);
      for (let i = 1; i < imgDef.cropPoly.length; i++) {
        ctx.lineTo(imgDef.cropPoly[i].x - cx, imgDef.cropPoly[i].y - cy);
      }
      ctx.closePath();
      ctx.clip();
    }
    ctx.drawImage(img, -imgDef.width * 0.5, -imgDef.height * 0.5, imgDef.width, imgDef.height);
    ctx.restore();
  }
}

/**
 * Draws committed strokes in behind-ink layered order (highlighters beneath opaque ink)
 * with optional progressive point-by-point audio replay animation (#46).
 */
export function drawPageStrokesLayered(ctx, strokes, options = {}) {
  const { isDarkPaper = false, audioTime = null } = options;
  for (const pass of ['highlighter', 'ink']) {
    for (const stroke of strokes) {
      const isHL = stroke.tool === 'highlighter';
      if ((pass === 'highlighter') !== isHL) continue;
      let dimAlpha = 1;
      let highlightGlow = false;
      let progress = 1;
      if (audioTime !== null && stroke.audio) {
        const dur = Math.max(0.05, (stroke.audio.tEnd || stroke.audio.tStart) - stroke.audio.tStart);
        if (audioTime < stroke.audio.tStart) {
          dimAlpha = 0.22;
        } else if (audioTime <= (stroke.audio.tEnd || stroke.audio.tStart) + 0.45) {
          highlightGlow = true;
          progress = Math.max(0.05, Math.min(1, (audioTime - stroke.audio.tStart) / dur));
        }
      }
      drawStroke(ctx, stroke, { isDarkPaper, dimAlpha, highlightGlow, progress });
    }
  }
}

/**
 * Draw fading non-destructive Laser Pointer trail (#30).
 */
export function drawLaserTrail(ctx, trail, nowMs) {
  if (!trail || trail.length < 2) return;
  const maxAge = 1450;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1];
    const b = trail[i];
    const age = nowMs - b.t;
    if (age > maxAge) continue;
    const life = 1 - age / maxAge;
    ctx.strokeStyle = `rgba(239, 68, 68, ${(life * 0.9).toFixed(3)})`;
    ctx.shadowColor = 'rgba(239, 68, 68, 0.75)';
    ctx.shadowBlur = 12 * life;
    ctx.lineWidth = Math.max(1.5, 6 * life);
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();
  }
  const head = trail[trail.length - 1];
  if (nowMs - head.t < 240) {
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(head.sx, head.sy, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Draw a single stroke cleanly onto a Canvas2D context.
 */
export function drawStroke(ctx, stroke, options = {}) {
  const rawPts = stroke.points;
  if (!rawPts || rawPts.length === 0) return;

  const { isDarkPaper = false, highlightGlow = false, dimAlpha = 1, progress = 1 } = options;
  const pts =
    progress < 0.999 && rawPts.length > 2
      ? rawPts.slice(0, Math.max(2, Math.ceil(rawPts.length * progress)))
      : rawPts;

  const strokeColor = stroke.tool === 'highlighter' ? stroke.color : adaptStrokeColor(stroke.color, isDarkPaper);

  ctx.save();

  // Translucent fill for closed snapped shapes (#24)
  if (stroke.closed && stroke.fillColor && pts.length >= 3 && progress >= 0.99) {
    ctx.save();
    ctx.fillStyle = stroke.fillColor;
    ctx.globalAlpha = 0.14 * dimAlpha;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  if (stroke.tool === 'highlighter') {
    ctx.globalCompositeOperation = isDarkPaper ? 'screen' : 'multiply';
    ctx.globalAlpha = 0.34 * dimAlpha;
    ctx.strokeStyle = strokeColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(14, stroke.size * 2.8);
    applyLineStyle(ctx, stroke.lineStyle, stroke.size * 2.2);
    traceSmoothPath(ctx, pts);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (highlightGlow) {
    ctx.save();
    ctx.strokeStyle = '#3b82f6';
    ctx.globalAlpha = 0.36;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = stroke.size + 10;
    traceSmoothPath(ctx, pts);
    ctx.stroke();
    ctx.restore();
  }

  // Dashed / Dotted stroke styles (#11)
  if (stroke.lineStyle === 'dashed' || stroke.lineStyle === 'dotted') {
    ctx.globalAlpha = stroke.tool === 'pencil' ? 0.72 * dimAlpha : dimAlpha;
    ctx.strokeStyle = strokeColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1.5, stroke.size);
    applyLineStyle(ctx, stroke.lineStyle, stroke.size);
    traceSmoothPath(ctx, pts);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (stroke.tool === 'pencil') {
    drawPencilStroke(ctx, { ...stroke, points: pts }, strokeColor, isDarkPaper, dimAlpha);
    ctx.restore();
    return;
  }

  ctx.globalAlpha = dimAlpha;
  ctx.fillStyle = strokeColor;

  if (pts.length === 1) {
    const r = effectiveRadius(stroke, pts[0], null, null, 0.85);
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (pts.length === 2) {
    const r = effectiveRadius(stroke, pts[0], null, pts[1], 0.9);
    ctx.strokeStyle = strokeColor;
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 2;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  drawUnifiedRibbonStroke(ctx, { ...stroke, points: pts });
  ctx.restore();
}

function applyLineStyle(ctx, style, size) {
  if (style === 'dashed') {
    ctx.setLineDash([Math.max(8, size * 2.6), Math.max(5, size * 1.8)]);
  } else if (style === 'dotted') {
    ctx.setLineDash([0.5, Math.max(6, size * 2.1)]);
  } else {
    ctx.setLineDash([]);
  }
}

function drawPencilStroke(ctx, stroke, strokeColor, isDarkPaper, dimAlpha) {
  const pts = stroke.points;
  if (pts.length === 1) {
    const r = effectiveRadius(stroke, pts[0], null, null);
    ctx.fillStyle = strokeColor;
    ctx.globalAlpha = 0.72 * dimAlpha;
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const bbox = computeStrokeBBox(pts, stroke.size);
  const pad = 16;
  const ox = Math.floor(bbox.minX - pad);
  const oy = Math.floor(bbox.minY - pad);
  const bw = Math.ceil(bbox.maxX - bbox.minX + pad * 2);
  const bh = Math.ceil(bbox.maxY - bbox.minY + pad * 2);

  if (bw <= 0 || bh <= 0 || bw > 2600 || bh > 2600) {
    ctx.strokeStyle = strokeColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.65 * dimAlpha;
    ctx.lineWidth = stroke.size * 1.15;
    traceSmoothPath(ctx, pts);
    ctx.stroke();
    return;
  }

  const scratch = getScratchCanvas(bw, bh);
  const sctx = scratch.getContext('2d');
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.clearRect(0, 0, bw, bh);
  sctx.save();
  sctx.translate(-ox, -oy);
  sctx.strokeStyle = strokeColor;
  sctx.lineCap = 'round';
  sctx.lineJoin = 'round';

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const r = (effectiveRadius(stroke, a, pts[i - 2], b) + effectiveRadius(stroke, b, a, pts[i + 1])) * 0.5;
    sctx.lineWidth = r * 2;
    sctx.globalAlpha = Math.min(0.88, 0.28 + (b.p || 0.5) * 0.56);
    sctx.beginPath();
    sctx.moveTo(a.x, a.y);
    sctx.lineTo(b.x, b.y);
    sctx.stroke();
  }

  const pat = getGraphitePattern(sctx);
  if (pat) {
    sctx.globalCompositeOperation = 'destination-out';
    sctx.globalAlpha = isDarkPaper ? 0.14 : 0.2;
    sctx.strokeStyle = pat;
    sctx.lineWidth = stroke.size * 2.2;
    traceSmoothPath(sctx, pts);
    sctx.stroke();
  }
  sctx.restore();

  ctx.globalAlpha = dimAlpha;
  ctx.drawImage(scratch, 0, 0, bw, bh, ox, oy, bw, bh);
}

function buildRibbonContour(stroke) {
  const sampled = resampleSmoothPoints(stroke.points);
  const n = sampled.length;
  if (n < 2) return null;

  const cumLen = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    cumLen[i] = cumLen[i - 1] + Math.hypot(sampled[i].x - sampled[i - 1].x, sampled[i].y - sampled[i - 1].y);
  }
  const totalLen = cumLen[n - 1];
  const taperSpan = stroke.tool === 'brush' ? Math.min(26, totalLen * 0.3) : Math.min(12, totalLen * 0.25);

  const left = new Array(n);
  const right = new Array(n);
  let lastNx = 0;
  let lastNy = 1;

  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? sampled[i - 1] : null;
    const next = i < n - 1 ? sampled[i + 1] : null;
    const p = sampled[i];

    let taper = 1;
    if (taperSpan > 1 && stroke.tool !== 'ballpoint') {
      const floor = stroke.tool === 'brush' ? 0.35 : 0.65;
      if (cumLen[i] < taperSpan) taper = floor + (1 - floor) * (cumLen[i] / taperSpan);
      else if (totalLen - cumLen[i] < taperSpan) taper = floor + (1 - floor) * ((totalLen - cumLen[i]) / taperSpan);
    }

    const r = effectiveRadius(stroke, p, prev, next, taper);
    const dx = (next ? next.x : p.x) - (prev ? prev.x : p.x);
    const dy = (next ? next.y : p.y) - (prev ? prev.y : p.y);
    const len = Math.hypot(dx, dy);
    let nx = lastNx;
    let ny = lastNy;
    if (len > 0.001) {
      nx = -dy / len;
      ny = dx / len;
      lastNx = nx;
      lastNy = ny;
    }

    left[i] = { x: p.x + nx * r, y: p.y + ny * r, r };
    right[i] = { x: p.x - nx * r, y: p.y - ny * r, r };
  }
  return { sampled, left, right };
}

function drawUnifiedRibbonStroke(ctx, stroke) {
  const contour = buildRibbonContour(stroke);
  if (!contour) return;
  const { sampled, left, right } = contour;
  const n = sampled.length;

  ctx.beginPath();
  ctx.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < n; i++) ctx.lineTo(left[i].x, left[i].y);

  const endPt = sampled[n - 1];
  const endPrev = sampled[n - 2];
  const endAng = Math.atan2(endPt.y - endPrev.y, endPt.x - endPrev.x);
  ctx.arc(endPt.x, endPt.y, left[n - 1].r, endAng + Math.PI * 0.5, endAng - Math.PI * 0.5, true);

  for (let i = n - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);

  const startPt = sampled[0];
  const startNext = sampled[1];
  const startAng = Math.atan2(startNext.y - startPt.y, startNext.x - startPt.x);
  ctx.arc(startPt.x, startPt.y, left[0].r, startAng - Math.PI * 0.5, startAng + Math.PI * 0.5, true);

  ctx.closePath();
  ctx.fill();
}

/**
 * Generates an SVG path string for true vector PDF export via pdf-lib drawSvgPath (#47).
 */
export function getStrokeRibbonSvgPath(stroke) {
  if (!stroke.points || stroke.points.length < 3 || stroke.lineStyle === 'dashed' || stroke.lineStyle === 'dotted') {
    const pts = stroke.points || [];
    if (!pts.length) return '';
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) d += ` L ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)}`;
    return d;
  }
  const contour = buildRibbonContour(stroke);
  if (!contour) return '';
  const { left, right } = contour;
  let d = `M ${left[0].x.toFixed(1)} ${left[0].y.toFixed(1)}`;
  for (let i = 1; i < left.length; i++) d += ` L ${left[i].x.toFixed(1)} ${left[i].y.toFixed(1)}`;
  for (let i = right.length - 1; i >= 0; i--) d += ` L ${right[i].x.toFixed(1)} ${right[i].y.toFixed(1)}`;
  return `${d} Z`;
}

function resampleSmoothPoints(pts) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const mid1x = (p0.x + p1.x) * 0.5;
    const mid1y = (p0.y + p1.y) * 0.5;
    const mid2x = (p1.x + p2.x) * 0.5;
    const mid2y = (p1.y + p2.y) * 0.5;
    const segLen = Math.hypot(mid2x - mid1x, mid2y - mid1y);
    const steps = Math.max(1, Math.min(8, Math.ceil(segLen / 5)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const inv = 1 - t;
      out.push({
        x: inv * inv * mid1x + 2 * inv * t * p1.x + t * t * mid2x,
        y: inv * inv * mid1y + 2 * inv * t * p1.y + t * t * mid2y,
        p: (p0.p + p1.p * 2 + p2.p) * 0.25,
        tx: p1.tx || 0,
        ty: p1.ty || 0,
        tw: p1.tw || 0,
        alt: p1.alt || 0,
        t: p1.t || 0,
      });
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

export function traceSmoothPath(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) {
    ctx.lineTo(pts[0].x + 0.1, pts[0].y + 0.1);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

/**
 * Gently auto-straighten horizontal highlighter sweeps (#10).
 */
export function autoStraightenHighlighter(points) {
  if (!points || points.length < 4) return null;
  const start = points[0];
  const end = points[points.length - 1];
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 42) return null;
  let pathLen = 0;
  let maxDev = 0;
  for (let i = 0; i < points.length; i++) {
    if (i > 0) pathLen += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    maxDev = Math.max(maxDev, pointToSegDist(points[i].x, points[i].y, start.x, start.y, end.x, end.y));
  }
  if (pathLen / dist < 1.32 && maxDev < 18) {
    const flatY = Math.abs(dy) < 14 ? (start.y + end.y) * 0.5 : null;
    const y0 = flatY !== null ? flatY : start.y;
    const y1 = flatY !== null ? flatY : end.y;
    return sampleLine(start.x, y0, end.x, y1, 0.5);
  }
  return null;
}

/**
 * Snap angle to 15-degree increments when within tolerance (#25).
 */
export function snapAngle15(x0, y0, x1, y1, tolDeg = 4.5) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 12) return { x: x1, y: y1 };
  const ang = Math.atan2(dy, dx);
  const step = Math.PI / 12; // 15°
  const nearest = Math.round(ang / step) * step;
  const diffDeg = Math.abs(((ang - nearest) * 180) / Math.PI);
  if (diffDeg <= tolDeg) {
    return { x: x0 + Math.cos(nearest) * len, y: y0 + Math.sin(nearest) * len };
  }
  return { x: x1, y: y1 };
}

/**
 * Magnetically snap point onto nearby stroke endpoints (#25).
 */
export function snapToNearbyEndpoints(x, y, strokes, radius = 18) {
  let best = null;
  let bestDist = radius;
  for (const s of strokes || []) {
    if (!s.points?.length) continue;
    for (const ep of [s.points[0], s.points[s.points.length - 1]]) {
      const d = Math.hypot(ep.x - x, ep.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = { x: ep.x, y: ep.y };
      }
    }
  }
  return best || { x, y };
}

/**
 * Hold-to-Snap geometric recognizer (Line, Arrow, Circle/Ellipse, Triangle, Rect/Rotated Rect, Diamond, Pentagon).
 * Returns { shapeType, points, closed, meta } or null.
 */
export function detectAndSnapShape(points, existingStrokes = []) {
  if (!points || points.length < 6) return null;

  let pathLen = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
    if (i > 0) pathLen += Math.hypot(pt.x - points[i - 1].x, pt.y - points[i - 1].y);
  }
  if (pathLen < 28) return null;

  const start = points[0];
  const end = points[points.length - 1];
  const endDist = Math.hypot(end.x - start.x, end.y - start.y);
  const avgP = points.reduce((acc, pt) => acc + (pt.p || 0.5), 0) / points.length;

  // 1. Straight line (with magnetic endpoint snap + 15° angle lock)
  if (endDist > 24 && pathLen / endDist < 1.13) {
    let maxDev = 0;
    for (const pt of points) {
      maxDev = Math.max(maxDev, pointToSegDist(pt.x, pt.y, start.x, start.y, end.x, end.y));
    }
    if (maxDev < Math.max(12, endDist * 0.08)) {
      const sPt = snapToNearbyEndpoints(start.x, start.y, existingStrokes, 16);
      const eMag = snapToNearbyEndpoints(end.x, end.y, existingStrokes, 16);
      const ePt = eMag.x !== end.x || eMag.y !== end.y ? eMag : snapAngle15(sPt.x, sPt.y, end.x, end.y);
      return {
        shapeType: 'line',
        closed: false,
        points: sampleLine(sPt.x, sPt.y, ePt.x, ePt.y, avgP),
        meta: { x0: sPt.x, y0: sPt.y, x1: ePt.x, y1: ePt.y },
      };
    }
  }

  // 2. Simple Arrow detection (shaft followed by small return chevron at end)
  const cornersTight = countCorners(points, Math.max(10, pathLen * 0.04));
  if (cornersTight.length === 3 && pathLen > 50) {
    const [a, tip, c] = cornersTight;
    const shaftLen = Math.hypot(tip.x - a.x, tip.y - a.y);
    const headLen = Math.hypot(c.x - tip.x, c.y - tip.y);
    if (shaftLen > 36 && headLen > 10 && headLen < shaftLen * 0.45) {
      const ang = Math.atan2(tip.y - a.y, tip.x - a.x);
      const wing = Math.max(14, Math.min(28, shaftLen * 0.16));
      const w1 = { x: tip.x - Math.cos(ang - 0.5) * wing, y: tip.y - Math.sin(ang - 0.5) * wing };
      const w2 = { x: tip.x - Math.cos(ang + 0.5) * wing, y: tip.y - Math.sin(ang + 0.5) * wing };
      return {
        shapeType: 'arrow',
        closed: false,
        points: samplePolygon([a, tip, w1, tip, w2], avgP),
        meta: { x0: a.x, y0: a.y, x1: tip.x, y1: tip.y },
      };
    }
  }

  // 3. Closed shapes (Circle, Ellipse, Triangle, Rect, Diamond, Pentagon)
  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (endDist < Math.max(48, diag * 0.36) && diag > 36) {
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const rx = Math.max(8, (maxX - minX) * 0.5);
    const ry = Math.max(8, (maxY - minY) * 0.5);

    let ellipseErr = 0;
    let rectErr = 0;
    let diamondErr = 0;
    for (const pt of points) {
      const nx = (pt.x - cx) / rx;
      const ny = (pt.y - cy) / ry;
      const scaleAvg = (rx + ry) * 0.5;
      ellipseErr += Math.abs(Math.hypot(nx, ny) - 1) * scaleAvg;
      diamondErr += Math.abs(Math.abs(nx) + Math.abs(ny) - 1) * scaleAvg;
      rectErr += Math.min(Math.abs(pt.x - minX), Math.abs(pt.x - maxX), Math.abs(pt.y - minY), Math.abs(pt.y - maxY));
    }
    ellipseErr /= points.length;
    diamondErr /= points.length;
    rectErr /= points.length;

    const corners = countCorners(points, diag * 0.08);
    if (diamondErr < ellipseErr * 0.75 && diamondErr < rectErr * 0.75 && diamondErr < diag * 0.09) {
      const verts = [
        { x: cx, y: minY },
        { x: maxX, y: cy },
        { x: cx, y: maxY },
        { x: minX, y: cy },
        { x: cx, y: minY },
      ];
      return { shapeType: 'diamond', closed: true, points: samplePolygon(verts, avgP), meta: { cx, cy, rx, ry } };
    }

    if (ellipseErr < rectErr * 0.9 && ellipseErr < diag * 0.12) {
      const ratio = Math.min(rx, ry) / Math.max(rx, ry);
      const useRx = ratio > 0.84 ? (rx + ry) * 0.5 : rx;
      const useRy = ratio > 0.84 ? (rx + ry) * 0.5 : ry;
      return {
        shapeType: ratio > 0.84 ? 'circle' : 'ellipse',
        closed: true,
        points: sampleEllipse(cx, cy, useRx, useRy, avgP),
        meta: { cx, cy, rx: useRx, ry: useRy },
      };
    }

    if (corners.length === 3) {
      return {
        shapeType: 'triangle',
        closed: true,
        points: samplePolygon([...corners, corners[0]], avgP),
        meta: { cx, cy, corners },
      };
    }

    if (corners.length === 4) {
      // Distinguish diamond vs rectangle (including rotated rects)
      const isDiamond =
        Math.abs(corners[0].x - cx) < rx * 0.35 ||
        Math.abs(corners[1].y - cy) < ry * 0.35;
      if (isDiamond && rectErr > diag * 0.075) {
        const verts = [
          { x: cx, y: minY },
          { x: maxX, y: cy },
          { x: cx, y: maxY },
          { x: minX, y: cy },
          { x: cx, y: minY },
        ];
        return { shapeType: 'diamond', closed: true, points: samplePolygon(verts, avgP), meta: { cx, cy, rx, ry } };
      }
      // Rotated rectangle if corners don't sit near axis-aligned bounds
      if (rectErr > diag * 0.09) {
        return {
          shapeType: 'rect',
          closed: true,
          points: samplePolygon([...corners, corners[0]], avgP),
          meta: { cx, cy, corners },
        };
      }
    }

    if (corners.length === 5) {
      return {
        shapeType: 'pentagon',
        closed: true,
        points: samplePolygon([...corners, corners[0]], avgP),
        meta: { cx, cy, corners },
      };
    }

    if (rectErr < diag * 0.14) {
      return {
        shapeType: 'rect',
        closed: true,
        points: samplePolygon(
          [
            { x: minX, y: minY },
            { x: maxX, y: minY },
            { x: maxX, y: maxY },
            { x: minX, y: maxY },
            { x: minX, y: minY },
          ],
          avgP
        ),
        meta: { minX, minY, maxX, maxY, cx, cy },
      };
    }
  }

  return null;
}

export function detectScribbleErase(points) {
  if (!points || points.length < 10) return false;
  const duration = (points[points.length - 1].t || 0) - (points[0].t || 0);
  if (duration > 1050) return false;

  let pathLen = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
    if (i > 0) pathLen += Math.hypot(pt.x - points[i - 1].x, pt.y - points[i - 1].y);
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag < 18 || diag > 210 || pathLen < 75 || pathLen / diag < 2.8) return false;

  const chords = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const last = chords[chords.length - 1];
    if (Math.hypot(points[i].x - last.x, points[i].y - last.y) >= 6) {
      chords.push(points[i]);
    }
  }
  if (chords.length < 6) return false;

  let reversals = 0;
  for (let i = 2; i < chords.length; i++) {
    const ax = chords[i - 1].x - chords[i - 2].x;
    const ay = chords[i - 1].y - chords[i - 2].y;
    const bx = chords[i].x - chords[i - 1].x;
    const by = chords[i].y - chords[i - 1].y;
    const al = Math.hypot(ax, ay);
    const bl = Math.hypot(bx, by);
    if (al > 1 && bl > 1 && (ax * bx + ay * by) / (al * bl) < -0.25) reversals++;
  }
  return reversals >= 4;
}

export function rotatePoints(points, cx, cy, angleRad) {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return points.map((pt) => {
    const dx = pt.x - cx;
    const dy = pt.y - cy;
    return { ...pt, x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  });
}

export function scalePointsXY(points, cx, cy, sx, sy) {
  return points.map((pt) => ({
    ...pt,
    x: cx + (pt.x - cx) * sx,
    y: cy + (pt.y - cy) * sy,
  }));
}

function countCorners(points, epsilon) {
  const simplified = rdpSimplify(points, epsilon);
  if (simplified.length > 2) {
    const first = simplified[0];
    const last = simplified[simplified.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) < epsilon * 2) {
      simplified.pop();
    }
  }
  return simplified;
}

function rdpSimplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  let maxDist = 0;
  let index = 0;
  const end = pts.length - 1;
  for (let i = 1; i < end; i++) {
    const d = pointToSegDist(pts[i].x, pts[i].y, pts[0].x, pts[0].y, pts[end].x, pts[end].y);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > eps) {
    const left = rdpSimplify(pts.slice(0, index + 1), eps);
    const right = rdpSimplify(pts.slice(index), eps);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[end]];
}

export function sampleLine(x0, y0, x1, y1, p = 0.5) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(8, Math.ceil(len / 8));
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, p, tx: 0, ty: 0, t: i * 8 });
  }
  return out;
}

export function sampleEllipse(cx, cy, rx, ry, p = 0.5) {
  const steps = 64;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, p, tx: 0, ty: 0, t: i * 6 });
  }
  return out;
}

function samplePolygon(vertices, p = 0.5) {
  const out = [];
  for (let v = 0; v < vertices.length - 1; v++) {
    const seg = sampleLine(vertices[v].x, vertices[v].y, vertices[v + 1].x, vertices[v + 1].y, p);
    if (v > 0) seg.shift();
    out.push(...seg);
  }
  return out;
}

export function pointToSegDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segToSegDist(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    pointToSegDist(ax, ay, cx, cy, dx, dy),
    pointToSegDist(bx, by, cx, cy, dx, dy),
    pointToSegDist(cx, cy, ax, ay, bx, by),
    pointToSegDist(dx, dy, ax, ay, bx, by)
  );
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) => (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  return (
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy)
  );
}

export function hitTestStroke(stroke, x, y, radius) {
  return hitTestStrokeSegment(stroke, x, y, x, y, radius);
}

export function hitTestStrokeSegment(stroke, x0, y0, x1, y1, radius) {
  const b = stroke.bbox || computeStrokeBBox(stroke.points, stroke.size);
  const r = radius + (stroke.tool === 'highlighter' ? stroke.size * 1.4 : stroke.size * 0.6);
  const minX = Math.min(x0, x1) - r;
  const maxX = Math.max(x0, x1) + r;
  const minY = Math.min(y0, y1) - r;
  const maxY = Math.max(y0, y1) + r;
  if (maxX < b.minX || minX > b.maxX || maxY < b.minY || minY > b.maxY) return false;

  const pts = stroke.points;
  if (pts.length === 1) {
    return pointToSegDist(pts[0].x, pts[0].y, x0, y0, x1, y1) <= r;
  }
  for (let i = 1; i < pts.length; i++) {
    if (segToSegDist(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, x0, y0, x1, y1) <= r) return true;
  }
  return false;
}

export function splitStrokeByEraser(stroke, x0, y0, x1, y1, radius) {
  const r = radius + stroke.size * 0.45;
  if (!hitTestStrokeSegment(stroke, x0, y0, x1, y1, radius)) return [stroke];

  const pts = stroke.points;
  const dense = [];
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      const a = pts[i - 1];
      const b = pts[i];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen > 3 && segToSegDist(a.x, a.y, b.x, b.y, x0, y0, x1, y1) <= r + 4) {
        const steps = Math.min(36, Math.ceil(segLen / 2.2));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          dense.push({
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            p: (a.p || 0.5) * (1 - t) + (b.p || 0.5) * t,
            tx: a.tx || 0,
            ty: a.ty || 0,
            t: a.t || 0,
          });
        }
      }
    }
    dense.push(pts[i]);
  }

  const segments = [];
  let current = [];
  for (let i = 0; i < dense.length; i++) {
    const inside = pointToSegDist(dense[i].x, dense[i].y, x0, y0, x1, y1) <= r;
    if (!inside) {
      current.push(dense[i]);
    } else if (current.length >= 2) {
      segments.push(current);
      current = [];
    } else {
      current = [];
    }
  }
  if (current.length >= 2) segments.push(current);

  return segments.map((segPts, idx) => ({
    ...stroke,
    closed: false,
    id: idx === 0 ? stroke.id : `${stroke.id}_s${idx}_${Math.random().toString(36).slice(2, 5)}`,
    points: segPts,
    bbox: computeStrokeBBox(segPts, stroke.size),
  }));
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function hitTestLasso(stroke, lassoPoly) {
  if (!lassoPoly || lassoPoly.length < 3 || !stroke.points?.length) return false;
  let hits = 0;
  const pts = stroke.points;
  const step = Math.max(1, Math.floor(pts.length / 24));
  let total = 0;
  for (let i = 0; i < pts.length; i += step) {
    total++;
    if (pointInPolygon(pts[i].x, pts[i].y, lassoPoly)) hits++;
  }
  return hits / Math.max(1, total) >= 0.4;
}

export function renderNoteThumbnail(note, pdfPageCanvas = null, customTemplateImg = null) {
  const page = note.pages?.[0];
  if (!page) return null;
  const thumbW = 220;
  const thumbH = Math.round((page.height / page.width) * thumbW);
  const canvas = document.createElement('canvas');
  canvas.width = thumbW;
  canvas.height = thumbH;
  const ctx = canvas.getContext('2d');
  const scale = thumbW / page.width;

  ctx.save();
  ctx.scale(scale, scale);
  drawPaperTemplate(ctx, page.template, note.paperTheme, page.width, page.height, customTemplateImg);
  if (pdfPageCanvas) {
    ctx.drawImage(pdfPageCanvas, 0, 0, page.width, page.height);
  }
  const isDark = Boolean(PAPER_THEMES[note.paperTheme]?.isDark);
  drawPageFrames(ctx, (note.frames || []).filter((f) => f.pageIndex === 0), isDark);
  drawPageStrokesLayered(ctx, page.strokes || [], { isDarkPaper: isDark });
  ctx.restore();

  return canvas.toDataURL('image/png');
}

export function strokeToSvgElement(stroke, isDarkPaper = false) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return '';
  const strokeColor = stroke.tool === 'highlighter' ? stroke.color : adaptStrokeColor(stroke.color, isDarkPaper);
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  if (pts.length === 1) {
    return `<circle cx="${pts[0].x.toFixed(1)}" cy="${pts[0].y.toFixed(1)}" r="${(stroke.size * 0.5).toFixed(1)}" fill="${strokeColor}"/>`;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = ((pts[i].x + pts[i + 1].x) * 0.5).toFixed(1);
    const my = ((pts[i].y + pts[i + 1].y) * 0.5).toFixed(1);
    d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${mx} ${my}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;

  const isHL = stroke.tool === 'highlighter';
  const width = isHL ? Math.max(14, stroke.size * 2.8) : stroke.size;
  const opacity = isHL ? 0.34 : stroke.tool === 'pencil' ? 0.72 : 1;
  const dash =
    stroke.lineStyle === 'dashed'
      ? ` stroke-dasharray="${Math.max(8, stroke.size * 2.6).toFixed(1)} ${Math.max(5, stroke.size * 1.8).toFixed(1)}"`
      : stroke.lineStyle === 'dotted'
        ? ` stroke-dasharray="0.5 ${Math.max(6, stroke.size * 2.1).toFixed(1)}"`
        : '';
  const fill = stroke.closed && stroke.fillColor ? `${stroke.fillColor}" fill-opacity="0.14` : 'none';
  return `<path d="${d}" fill="${fill}" stroke="${strokeColor}" stroke-width="${width.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${opacity}"${dash}/>`;
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
