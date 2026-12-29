import { PAPER_THEMES } from './constants.js';
import { clearAndRestoreVault, getAllBlobs, getAllNotes, getVaultExtras } from './db.js';
import { drawPageFrames, drawPageStrokesLayered, strokeToSvgElement } from './inkEngine.js';
import { exportNoteAsAnnotatedPdf, renderPdfPageImmediate } from './pdfService.js';
import { drawPaperTemplate, templateToSvgMarkup } from './templates.js';

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function exportNotePng(note, { transparent = false } = {}) {
  const scale = 2;
  const gap = 24;
  const maxW = Math.max(...note.pages.map((p) => p.width));
  const totalH = note.pages.reduce((sum, p, i) => sum + p.height + (i > 0 ? gap : 0), 0);

  const canvas = document.createElement('canvas');
  canvas.width = maxW * scale;
  canvas.height = totalH * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  const isDark = Boolean(PAPER_THEMES[note.paperTheme]?.isDark);
  let y = 0;
  for (const page of note.pages) {
    ctx.save();
    ctx.translate(0, y);
    if (!transparent) {
      drawPaperTemplate(ctx, page.template, note.paperTheme, page.width, page.height);
    }
    if (!transparent && page.pdfBlobId) {
      const pdfCanvas = await renderPdfPageImmediate(page.pdfBlobId, page.pdfPageIndex, page.width * scale);
      ctx.drawImage(pdfCanvas, 0, 0, page.width, page.height);
    }
    drawPageFrames(ctx, (note.frames || []).filter((f) => f.pageIndex === note.pages.indexOf(page)), isDark);
    drawPageStrokesLayered(ctx, page.strokes, { isDarkPaper: isDark });
    ctx.restore();
    y += page.height + gap;
  }

  canvas.toBlob((blob) => {
    if (blob) triggerDownload(blob, `${note.id}${transparent ? '-ink' : ''}.png`);
  }, 'image/png');
}

export function exportNoteSvg(note) {
  const gap = 24;
  const maxW = Math.max(...note.pages.map((p) => p.width));
  const totalH = note.pages.reduce((sum, p, i) => sum + p.height + (i > 0 ? gap : 0), 0);

  const isDark = Boolean(PAPER_THEMES[note.paperTheme]?.isDark);
  let y = 0;
  const groups = [];
  for (const page of note.pages) {
    const bg = templateToSvgMarkup(page.template, note.paperTheme, page.width, page.height);
    const paths = page.strokes.map((s) => strokeToSvgElement(s, isDark)).join('');
    groups.push(`<g transform="translate(0,${y})">${bg}${paths}</g>`);
    y += page.height + gap;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${maxW} ${totalH}" width="${maxW}" height="${totalH}">${groups.join('')}</svg>`;
  triggerDownload(new Blob([svg], { type: 'image/svg+xml' }), `${note.id}.svg`);
}

export async function exportNotePdf(note, options = {}) {
  const blob = await exportNoteAsAnnotatedPdf(note, options);
  triggerDownload(blob, `${note.id}.pdf`);
}

/**
 * Exports note strokes as an open Obsidian Excalidraw (.excalidraw) JSON scene (#48).
 */
export function exportNoteExcalidraw(note) {
  const elements = [];
  let yOffset = 0;
  for (const page of note.pages) {
    for (const s of page.strokes || []) {
      if (!s.points?.length) continue;
      const p0 = s.points[0];
      const pts = s.points.map((pt) => [pt.x - p0.x, pt.y - p0.y]);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      elements.push({
        id: s.id,
        type: 'freedraw',
        x: p0.x,
        y: p0.y + yOffset,
        width: Math.max(1, Math.max(...xs) - Math.min(...xs)),
        height: Math.max(1, Math.max(...ys) - Math.min(...ys)),
        angle: 0,
        strokeColor: s.color,
        backgroundColor: s.fillColor || 'transparent',
        fillStyle: 'solid',
        strokeWidth: s.size,
        strokeStyle: s.lineStyle || 'solid',
        roughness: 0,
        opacity: s.tool === 'highlighter' ? 35 : 100,
        points: pts,
        pressures: s.points.map((pt) => pt.p || 0.5),
        simulatePressure: false,
      });
    }
    yOffset += page.height + 28;
  }

  const scene = {
    type: 'excalidraw',
    version: 2,
    source: 'folio',
    elements,
    appState: { viewBackgroundColor: PAPER_THEMES[note.paperTheme]?.bg || '#ffffff' },
    files: {},
  };
  triggerDownload(new Blob([JSON.stringify(scene, null, 2)], { type: 'application/json' }), `${note.id}.excalidraw`);
}

async function buildVaultJson() {
  const notes = await getAllNotes({ includeTrashed: true });
  const blobs = await getAllBlobs();
  const extras = await getVaultExtras();
  const serializedBlobs = await Promise.all(
    blobs.map(async (b) => {
      const buf = b.data instanceof ArrayBuffer ? b.data : await b.data.arrayBuffer();
      return {
        id: b.id,
        kind: b.kind,
        mimeType: b.mimeType,
        meta: b.meta || {},
        createdAt: b.createdAt || Date.now(),
        base64: arrayBufferToBase64(buf),
      };
    })
  );
  return JSON.stringify({
    format: 'folio-open-vault',
    version: 2,
    exportedAt: new Date().toISOString(),
    notes,
    blobs: serializedBlobs,
    extras,
  });
}

export async function exportOpenVault() {
  const json = await buildVaultJson();
  triggerDownload(new Blob([json], { type: 'application/json' }), `folio-vault-${new Date().toISOString().slice(0, 10)}.folio.json`);
}

/**
 * Folder-level backup sync via File System Access API where supported (#49).
 */
export async function syncVaultToLocalFolder() {
  if (!window.showDirectoryPicker) return false;
  const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
  const fileHandle = await dir.getFileHandle('folio-vault-latest.folio.json', { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(await buildVaultJson());
  await writable.close();
  return true;
}

export async function importOpenVault(file) {
  const text = await file.text();
  const parsed = JSON.parse(text);
  if (parsed?.format !== 'folio-open-vault' || !Array.isArray(parsed.notes)) {
    throw new Error('Invalid vault format');
  }
  const blobs = (parsed.blobs || []).map((b) => {
    const buf = base64ToArrayBuffer(b.base64);
    const data = b.kind === 'audio' ? new Blob([buf], { type: b.mimeType || 'audio/webm' }) : buf;
    return {
      id: b.id,
      kind: b.kind,
      mimeType: b.mimeType,
      meta: b.meta || {},
      createdAt: b.createdAt || Date.now(),
      data,
    };
  });
  await clearAndRestoreVault(parsed.notes, blobs, parsed.extras || {});
  return parsed.notes.filter((n) => !n.deletedAt);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

function base64ToArrayBuffer(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
