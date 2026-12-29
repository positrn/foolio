import { DEFAULT_PREFS, PAGE_LAYOUTS, BADGE_COLORS, BADGE_ICONS, TRASH_RETENTION_MS } from './constants.js';

const DB_NAME = 'folio-db-v1';
const DB_VERSION = 2;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('notes')) {
        const store = db.createObjectStore('notes', { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('blobs')) {
        db.createObjectStore('blobs', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('prefs')) {
        db.createObjectStore('prefs', { keyPath: 'key' });
      }
      // v2 stores: visual notebooks, stickers, hand-drawn tag stamps, custom templates, crash-safe audio chunks
      if (!db.objectStoreNames.contains('notebooks')) {
        db.createObjectStore('notebooks', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('stickers')) {
        db.createObjectStore('stickers', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('tags')) {
        db.createObjectStore('tags', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('customTemplates')) {
        db.createObjectStore('customTemplates', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('audioChunks')) {
        db.createObjectStore('audioChunks', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbPromise = null;
function getDb() {
  if (!dbPromise) dbPromise = openDb();
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function reqWrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function uid(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createBlankPage(layout = 'portrait', template = 'dot', customTemplateId = null) {
  const dims = PAGE_LAYOUTS[layout] || PAGE_LAYOUTS.portrait;
  return {
    id: uid('pg'),
    width: dims.width,
    height: dims.height,
    template,
    customTemplateId,
    pdfBlobId: null,
    pdfPageIndex: null,
    bookmarked: false,
    strokes: [],
    images: [], // { id, blobId, x, y, width, height, rotation, cropPoly? }
  };
}

export function createEmptyNote(overrides = {}) {
  const now = Date.now();
  const layoutMode = overrides.layoutMode || 'portrait';
  const defaultTemplate = overrides.defaultTemplate || 'dot';
  return {
    id: overrides.id || uid('note'),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    badgeIcon: overrides.badgeIcon || BADGE_ICONS[0],
    badgeColor: overrides.badgeColor || BADGE_COLORS[1],
    notebookId: overrides.notebookId || null,
    tagIds: overrides.tagIds || [],
    paperTheme: overrides.paperTheme || 'cream',
    defaultTemplate,
    customTemplateId: overrides.customTemplateId || null,
    layoutMode,
    scrollMode: overrides.scrollMode || 'vertical', // 'vertical' | 'horizontal'
    starred: Boolean(overrides.starred),
    audioBlobId: null,
    audioDuration: 0,
    audioClips: overrides.audioClips || [], // [{ id, blobId, duration, createdAt }]
    portals: overrides.portals || [],
    frames: overrides.frames || [], // [{ id, pageIndex, x, y, w, h, color }]
    connectors: overrides.connectors || [], // [{ id, pageIndex, fromId, toId, color }]
    graphX: overrides.graphX ?? null,
    graphY: overrides.graphY ?? null,
    graphPinned: Boolean(overrides.graphPinned),
    pages: overrides.pages || [createBlankPage(layoutMode, defaultTemplate, overrides.customTemplateId || null)],
    thumbnailDataUrl: overrides.thumbnailDataUrl || null,
  };
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      return await navigator.storage.persist();
    }
  } catch (_) {}
  return false;
}

export async function getStorageEstimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return { usage, quota, ratio: quota > 0 ? Math.min(1, usage / quota) : 0 };
    }
  } catch (_) {}
  return { usage: 0, quota: 0, ratio: 0 };
}

export async function getAllNotes({ includeTrashed = false } = {}) {
  const db = await getDb();
  const tx = db.transaction('notes', 'readonly');
  const all = await reqWrap(tx.objectStore('notes').getAll());
  const filtered = includeTrashed ? all : all.filter((n) => !n.deletedAt);
  return filtered.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getTrashedNotes() {
  const db = await getDb();
  const tx = db.transaction('notes', 'readonly');
  const all = await reqWrap(tx.objectStore('notes').getAll());
  return all.filter((n) => Boolean(n.deletedAt)).sort((a, b) => b.deletedAt - a.deletedAt);
}

export async function getNote(id) {
  const db = await getDb();
  const tx = db.transaction('notes', 'readonly');
  return reqWrap(tx.objectStore('notes').get(id));
}

export async function saveNote(note) {
  const db = await getDb();
  const tx = db.transaction('notes', 'readwrite');
  note.updatedAt = Date.now();
  tx.objectStore('notes').put(note);
  await txDone(tx);
  return note;
}

export async function softDeleteNote(id) {
  const note = await getNote(id);
  if (!note) return;
  note.deletedAt = Date.now();
  await saveNote(note);
}

export async function restoreNote(id) {
  const note = await getNote(id);
  if (!note) return;
  note.deletedAt = null;
  await saveNote(note);
}

export async function deleteNote(id) {
  const db = await getDb();
  const existing = await getNote(id);
  const tx = db.transaction(['notes', 'blobs'], 'readwrite');
  tx.objectStore('notes').delete(id);
  if (existing?.audioBlobId) tx.objectStore('blobs').delete(existing.audioBlobId);
  for (const clip of existing?.audioClips || []) {
    if (clip.blobId) tx.objectStore('blobs').delete(clip.blobId);
  }
  await txDone(tx);
}

export async function purgeExpiredTrash() {
  const trashed = await getTrashedNotes();
  const cutoff = Date.now() - TRASH_RETENTION_MS;
  for (const n of trashed) {
    if (n.deletedAt && n.deletedAt < cutoff) {
      await deleteNote(n.id);
    }
  }
}

export async function saveBlob(id, kind, mimeType, data, meta = {}) {
  const db = await getDb();
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').put({ id, kind, mimeType, data, meta, createdAt: Date.now() });
  await txDone(tx);
  return id;
}

export async function getBlob(id) {
  if (!id) return null;
  const db = await getDb();
  const tx = db.transaction('blobs', 'readonly');
  return reqWrap(tx.objectStore('blobs').get(id));
}

export async function getAllBlobs() {
  const db = await getDb();
  const tx = db.transaction('blobs', 'readonly');
  return reqWrap(tx.objectStore('blobs').getAll());
}

export async function deleteBlob(id) {
  if (!id) return;
  const db = await getDb();
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').delete(id);
  await txDone(tx);
}

// Generic store helpers for notebooks, stickers, tags, customTemplates, audioChunks
async function listStore(name) {
  const db = await getDb();
  const tx = db.transaction(name, 'readonly');
  return reqWrap(tx.objectStore(name).getAll());
}

async function putStore(name, item) {
  const db = await getDb();
  const tx = db.transaction(name, 'readwrite');
  tx.objectStore(name).put(item);
  await txDone(tx);
  return item;
}

async function removeStore(name, id) {
  const db = await getDb();
  const tx = db.transaction(name, 'readwrite');
  tx.objectStore(name).delete(id);
  await txDone(tx);
}

export const getAllNotebooks = () => listStore('notebooks');
export const saveNotebook = (nb) => putStore('notebooks', nb);
export const deleteNotebook = (id) => removeStore('notebooks', id);

export const getAllStickers = () => listStore('stickers');
export const saveSticker = (st) => putStore('stickers', st);
export const deleteSticker = (id) => removeStore('stickers', id);

export const getAllTags = () => listStore('tags');
export const saveTag = (tag) => putStore('tags', tag);
export const deleteTag = (id) => removeStore('tags', id);

export const getAllCustomTemplates = () => listStore('customTemplates');
export const saveCustomTemplate = (tpl) => putStore('customTemplates', tpl);
export const deleteCustomTemplate = (id) => removeStore('customTemplates', id);

export const saveAudioChunk = (sessionId, seq, chunkBlob) =>
  putStore('audioChunks', { id: `${sessionId}_${String(seq).padStart(6, '0')}`, sessionId, seq, data: chunkBlob, createdAt: Date.now() });

export async function getAudioChunks(sessionId) {
  const all = await listStore('audioChunks');
  return all.filter((c) => c.sessionId === sessionId).sort((a, b) => a.seq - b.seq);
}

export async function clearAudioChunks(sessionId) {
  const db = await getDb();
  const all = await getAudioChunks(sessionId);
  if (!all.length) return;
  const tx = db.transaction('audioChunks', 'readwrite');
  for (const c of all) tx.objectStore('audioChunks').delete(c.id);
  await txDone(tx);
}

export async function loadPrefs() {
  const db = await getDb();
  const tx = db.transaction('prefs', 'readonly');
  const rows = await reqWrap(tx.objectStore('prefs').getAll());
  const out = structuredClone(DEFAULT_PREFS);
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function savePref(key, value) {
  const db = await getDb();
  const tx = db.transaction('prefs', 'readwrite');
  tx.objectStore('prefs').put({ key, value });
  await txDone(tx);
}

export async function getVaultExtras() {
  return {
    notebooks: await getAllNotebooks(),
    stickers: await getAllStickers(),
    tags: await getAllTags(),
    customTemplates: await getAllCustomTemplates(),
  };
}

export async function clearAndRestoreVault(notes, blobs, extras = {}) {
  const db = await getDb();
  const stores = ['notes', 'blobs', 'notebooks', 'stickers', 'tags', 'customTemplates'];
  const tx = db.transaction(stores, 'readwrite');
  for (const s of stores) tx.objectStore(s).clear();
  for (const b of blobs) tx.objectStore('blobs').put(b);
  for (const n of notes) tx.objectStore('notes').put(n);
  for (const nb of extras.notebooks || []) tx.objectStore('notebooks').put(nb);
  for (const st of extras.stickers || []) tx.objectStore('stickers').put(st);
  for (const tg of extras.tags || []) tx.objectStore('tags').put(tg);
  for (const ct of extras.customTemplates || []) tx.objectStore('customTemplates').put(ct);
  await txDone(tx);
}

/**
 * Generates an ink-only starter sketch & linked companion note on first launch (zero typed text).
 */
export async function seedInitialNotesIfEmpty() {
  const existing = await getAllNotes({ includeTrashed: true });
  if (existing.length > 0) return existing.filter((n) => !n.deletedAt);

  const secondary = createEmptyNote({
    id: 'note_sketch_ideas',
    badgeIcon: 'bulb',
    badgeColor: '#d97706',
    paperTheme: 'cream',
    defaultTemplate: 'grid',
    pages: [
      {
        id: 'pg_seed_2',
        width: 794,
        height: 1123,
        template: 'grid',
        customTemplateId: null,
        pdfBlobId: null,
        pdfPageIndex: null,
        bookmarked: false,
        images: [],
        strokes: [
          makeDemoStroke(
            [
              [180, 220, 0.5],
              [260, 175, 0.65],
              [350, 210, 0.7],
              [330, 305, 0.65],
              [215, 315, 0.55],
              [180, 220, 0.45],
            ],
            'fountain',
            '#2563eb',
            5.5
          ),
          makeDemoStroke(
            [
              [370, 250, 0.4],
              [480, 250, 0.6],
              [575, 250, 0.55],
            ],
            'pen',
            '#1c1d21',
            4
          ),
          makeDemoStroke(
            [
              [555, 232, 0.5],
              [578, 250, 0.65],
              [555, 268, 0.5],
            ],
            'pen',
            '#1c1d21',
            4
          ),
        ],
      },
    ],
  });

  const primary = createEmptyNote({
    id: 'note_welcome_canvas',
    badgeIcon: 'compass',
    badgeColor: '#2563eb',
    paperTheme: 'cream',
    defaultTemplate: 'dot',
    starred: true,
    portals: [
      {
        id: 'portal_seed_1',
        pageIndex: 0,
        x: 470,
        y: 230,
        targetNoteId: secondary.id,
      },
    ],
    pages: [
      {
        id: 'pg_seed_1',
        width: 794,
        height: 1123,
        template: 'dot',
        customTemplateId: null,
        pdfBlobId: null,
        pdfPageIndex: null,
        bookmarked: true,
        images: [],
        strokes: [
          makeDemoStroke(
            [
              [120, 175, 0.35],
              [175, 132, 0.6],
              [245, 168, 0.72],
              [315, 128, 0.65],
              [395, 162, 0.5],
            ],
            'fountain',
            '#1c1d21',
            6
          ),
          makeDemoStroke(
            [
              [115, 210, 0.4],
              [260, 208, 0.55],
              [410, 205, 0.4],
            ],
            'highlighter',
            '#fde047',
            18
          ),
          makeDemoStroke(
            [
              [340, 285, 0.45],
              [395, 275, 0.6],
              [445, 278, 0.5],
            ],
            'pen',
            '#2563eb',
            4
          ),
          makeDemoStroke(
            [
              [428, 266, 0.5],
              [447, 278, 0.6],
              [430, 292, 0.5],
            ],
            'pen',
            '#2563eb',
            4
          ),
        ],
      },
    ],
  });

  await saveNote(secondary);
  await saveNote(primary);
  return [primary, secondary];
}

function makeDemoStroke(pts, tool, color, size) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  const points = pts.map(([x, y, p], idx) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    return { x, y, p, tx: 0, ty: 0, t: idx * 16 };
  });
  const pad = size * 1.5;
  return {
    id: uid('st'),
    tool,
    color,
    size,
    lineStyle: 'solid',
    points,
    bbox: { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
    audio: null,
  };
}
