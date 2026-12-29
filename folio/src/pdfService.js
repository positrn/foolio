import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { getBlob, saveBlob, uid } from './db.js';
import { drawPaperTemplate } from './templates.js';
import { adaptStrokeColor, drawPageStrokesLayered, getStrokeRibbonSvgPath } from './inkEngine.js';
import { PAPER_THEMES } from './constants.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const pdfDocCache = new Map();
const pageBitmapCache = new Map();
const textLinesCache = new Map();
const pendingRenders = new Map();
const MAX_CACHE_ENTRIES = 24;

async function getPdfDocument(blobId) {
  if (pdfDocCache.has(blobId)) return pdfDocCache.get(blobId);
  const promise = (async () => {
    const record = await getBlob(blobId);
    if (!record || !record.data) throw new Error('PDF blob missing');
    const bytes = record.data instanceof ArrayBuffer ? new Uint8Array(record.data.slice(0)) : new Uint8Array(await record.data.arrayBuffer());
    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    return loadingTask.promise;
  })();
  pdfDocCache.set(blobId, promise);
  return promise;
}

function touchCache(key, canvas) {
  if (pageBitmapCache.has(key)) pageBitmapCache.delete(key);
  pageBitmapCache.set(key, canvas);
  if (pageBitmapCache.size > MAX_CACHE_ENTRIES) {
    pageBitmapCache.delete(pageBitmapCache.keys().next().value);
  }
}

export async function importPdfFile(file) {
  const buffer = await file.arrayBuffer();
  const blobId = uid('pdf');
  await saveBlob(blobId, 'pdf', 'application/pdf', buffer, { size: buffer.byteLength });

  const doc = await getPdfDocument(blobId);
  const pages = [];
  const targetWidth = 794;

  for (let i = 1; i <= doc.numPages; i++) {
    const pdfPage = await doc.getPage(i);
    const vp = pdfPage.getViewport({ scale: 1 });
    const height = Math.round((vp.height / vp.width) * targetWidth);
    pages.push({
      id: uid('pg'),
      width: targetWidth,
      height,
      template: 'blank',
      customTemplateId: null,
      pdfBlobId: blobId,
      pdfPageIndex: i,
      bookmarked: false,
      images: [],
      strokes: [],
    });
  }

  return pages;
}

export function renderPdfPageCached(blobId, pageIndex, width, height, targetScale, onReady) {
  const bucket = targetScale > 1.75 ? 2.2 : targetScale > 1.15 ? 1.5 : 1.0;
  const key = `${blobId}:${pageIndex}:${bucket}`;

  if (pageBitmapCache.has(key)) {
    const c = pageBitmapCache.get(key);
    touchCache(key, c);
    return c;
  }

  let fallback = null;
  for (const [k, v] of pageBitmapCache.entries()) {
    if (k.startsWith(`${blobId}:${pageIndex}:`)) {
      fallback = v;
      break;
    }
  }

  if (!pendingRenders.has(key)) {
    const task = (async () => {
      try {
        const doc = await getPdfDocument(blobId);
        const page = await doc.getPage(pageIndex);
        const baseVp = page.getViewport({ scale: 1 });
        const scale = (width * bucket) / baseVp.width;
        const vp = page.getViewport({ scale });

        const off = document.createElement('canvas');
        off.width = Math.max(1, Math.floor(vp.width));
        off.height = Math.max(1, Math.floor(vp.height));
        const ctx = off.getContext('2d');
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        touchCache(key, off);
        if (onReady) onReady();
      } catch (err) {
        console.error('PDF page render error:', err);
      } finally {
        pendingRenders.delete(key);
      }
    })();
    pendingRenders.set(key, task);
  }

  return fallback;
}

export async function renderPdfPageImmediate(blobId, pageIndex, targetWidth = 220) {
  const doc = await getPdfDocument(blobId);
  const page = await doc.getPage(pageIndex);
  const baseVp = page.getViewport({ scale: 1 });
  const scale = targetWidth / baseVp.width;
  const vp = page.getViewport({ scale });
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.floor(vp.width));
  off.height = Math.max(1, Math.floor(vp.height));
  const ctx = off.getContext('2d');
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return off;
}

/**
 * Silently reads PDF line Y bands so highlighter strokes snap magnetically to lines (#43).
 * Zero typed text is exposed in the UI.
 */
export async function getPdfTextLines(blobId, pageIndex, width, height) {
  const key = `${blobId}:${pageIndex}:${width}`;
  if (textLinesCache.has(key)) return textLinesCache.get(key);
  try {
    const doc = await getPdfDocument(blobId);
    const page = await doc.getPage(pageIndex);
    const baseVp = page.getViewport({ scale: 1 });
    const scale = width / baseVp.width;
    const vp = page.getViewport({ scale });
    const content = await page.getTextContent();
    const lines = [];
    for (const item of content.items || []) {
      const h = Math.max(8, Math.abs((item.height || 10) * scale));
      const yPdf = item.transform?.[5] || 0;
      const cy = vp.height - yPdf * scale - h * 0.35;
      if (cy < 0 || cy > height) continue;
      if (!lines.some((ln) => Math.abs(ln.cy - cy) < h * 0.55)) {
        lines.push({ cy, h });
      }
    }
    textLinesCache.set(key, lines);
    return lines;
  } catch (_) {
    return [];
  }
}

/**
 * Parses PDF outline hierarchy into page destination numbers for visual navigation (#44).
 */
export async function getPdfOutline(blobId) {
  try {
    const doc = await getPdfDocument(blobId);
    const raw = await doc.getOutline();
    if (!raw || !raw.length) return [];
    const results = [];
    const walk = async (items, depth) => {
      for (const it of items) {
        try {
          let dest = it.dest;
          if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (Array.isArray(dest) && dest[0]) {
            const idx = await doc.getPageIndex(dest[0]);
            results.push({ pageNumber: idx + 1, depth });
          }
        } catch (_) {}
        if (it.items?.length) await walk(it.items, depth + 1);
      }
    };
    await walk(raw, 0);
    return results;
  } catch (_) {
    return [];
  }
}

function hexToRgb01(hex) {
  const { rgb } = window.PDFLib;
  const clean = (hex || '#1c1d21').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/**
 * Exports annotated PDF using true vector paths for ink/highlighter strokes (#47),
 * falling back to 2x PNG overlay only for textured graphite pencil strokes.
 */
export async function exportNoteAsAnnotatedPdf(note, { singlePageIndex = null } = {}) {
  const { PDFDocument } = window.PDFLib;
  const outPdf = await PDFDocument.create();
  const sourcePdfCache = new Map();
  const isDark = Boolean(PAPER_THEMES[note.paperTheme]?.isDark);
  const pagesToExport = singlePageIndex !== null ? [note.pages[singlePageIndex]].filter(Boolean) : note.pages;

  for (const page of pagesToExport) {
    let pdfPage;
    if (page.pdfBlobId) {
      let srcDoc = sourcePdfCache.get(page.pdfBlobId);
      if (!srcDoc) {
        const rec = await getBlob(page.pdfBlobId);
        if (rec?.data) {
          srcDoc = await PDFDocument.load(rec.data);
          sourcePdfCache.set(page.pdfBlobId, srcDoc);
        }
      }
      if (srcDoc) {
        const [copied] = await outPdf.copyPages(srcDoc, [page.pdfPageIndex - 1]);
        pdfPage = outPdf.addPage(copied);
      }
    }

    if (!pdfPage) {
      const ptW = page.width * 0.75;
      const ptH = page.height * 0.75;
      pdfPage = outPdf.addPage([ptW, ptH]);

      const bgCanvas = document.createElement('canvas');
      const scale = 2;
      bgCanvas.width = page.width * scale;
      bgCanvas.height = page.height * scale;
      const bctx = bgCanvas.getContext('2d');
      bctx.scale(scale, scale);
      drawPaperTemplate(bctx, page.template, note.paperTheme, page.width, page.height);
      const bgPng = await outPdf.embedPng(await canvasToUint8Array(bgCanvas));
      pdfPage.drawImage(bgPng, { x: 0, y: 0, width: ptW, height: ptH });
    }

    if (!page.strokes?.length) continue;
    const { width: ptW, height: ptH } = pdfPage.getSize();
    const sx = ptW / page.width;
    const sy = ptH / page.height;

    const pencilStrokes = page.strokes.filter((s) => s.tool === 'pencil');
    const vectorStrokes = page.strokes.filter((s) => s.tool !== 'pencil');

    // True vector SVG paths for highlighter (first pass) then opaque ink
    for (const pass of ['highlighter', 'ink']) {
      for (const s of vectorStrokes) {
        if ((pass === 'highlighter') !== (s.tool === 'highlighter')) continue;
        const pathD = getStrokeRibbonSvgPath(s);
        if (!pathD) continue;
        const colorHex = s.tool === 'highlighter' ? s.color : adaptStrokeColor(s.color, isDark);
        const col = hexToRgb01(colorHex);
        try {
          if (s.tool === 'highlighter' || s.lineStyle === 'dashed' || s.lineStyle === 'dotted' || s.points.length < 3) {
            pdfPage.drawSvgPath(pathD, {
              x: 0,
              y: ptH,
              scale: sx,
              borderColor: col,
              borderWidth: Math.max(1, s.tool === 'highlighter' ? s.size * 2.6 * sx : s.size * sx),
              borderOpacity: s.tool === 'highlighter' ? 0.34 : 1,
            });
          } else {
            pdfPage.drawSvgPath(pathD, {
              x: 0,
              y: ptH,
              scale: sx,
              color: col,
              opacity: 1,
              borderWidth: 0,
            });
          }
        } catch (_) {
          // Graceful fallback handled if malformed path
        }
      }
    }

    // Textured pencil strokes rasterized onto crisp 2x transparent overlay
    if (pencilStrokes.length > 0) {
      const inkCanvas = document.createElement('canvas');
      const scale = 2;
      inkCanvas.width = page.width * scale;
      inkCanvas.height = page.height * scale;
      const ictx = inkCanvas.getContext('2d');
      ictx.scale(scale, scale);
      drawPageStrokesLayered(ictx, pencilStrokes, { isDarkPaper: isDark });
      const inkPng = await outPdf.embedPng(await canvasToUint8Array(inkCanvas));
      pdfPage.drawImage(inkPng, { x: 0, y: 0, width: ptW, height: ptH });
    }
  }

  const bytes = await outPdf.save();
  return new Blob([bytes], { type: 'application/pdf' });
}

function canvasToUint8Array(canvas) {
  return new Promise((resolve) => {
    canvas.toBlob(async (blob) => {
      const buf = await blob.arrayBuffer();
      resolve(new Uint8Array(buf));
    }, 'image/png');
  });
}
