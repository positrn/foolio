import { PAPER_THEMES } from './constants.js';
import {
  autoStraightenHighlighter,
  computeStrokeBBox,
  detectAndSnapShape,
  detectScribbleErase,
  drawLaserTrail,
  drawPageConnectors,
  drawPageFrames,
  drawPageImages,
  drawPageStrokesLayered,
  drawStroke,
  hitTestLasso,
  hitTestStroke,
  hitTestStrokeSegment,
  OneEuroFilter2D,
  rotatePoints,
  sampleEllipse,
  sampleLine,
  scalePointsXY,
  snapAngle15,
  snapToNearbyEndpoints,
  splitStrokeByEraser,
} from './inkEngine.js';
import { drawPaperTemplate } from './templates.js';
import { getBlob, uid } from './db.js';
import { iconSvg } from './icons.js';

const PAGE_GAP = 28;
const MAX_HISTORY = 40;
const MAX_PAGE_CACHE = 14;

/**
 * High-performance Apple Pencil Canvas Workspace implementing:
 * - Offscreen per-page bitmap cache + incremental active-stroke prefix cache
 * - Predictive stylus ink + One-Euro smoothing + Ruler straightedge edge locking
 * - Rich shape snapping + post-snap live vertex drag + translucent shape fill
 * - Fading Laser Pointer + Visual Frames & Connectors + Image layers + Lasso crop/rotate/clipboard
 * - 4-way expandable canvas + corner Minimap Radar + Vertical/Horizontal page layout
 */
export class CanvasWorkspace {
  constructor(callbacks) {
    this.cb = callbacks;
    this.workspaceEl = document.getElementById('workspace');
    this.staticCanvas = document.getElementById('staticCanvas');
    this.activeCanvas = document.getElementById('activeCanvas');
    this.portalLayer = document.getElementById('portalLayer');
    this.lassoOverlay = document.getElementById('lassoOverlay');
    this.lassoBox = document.getElementById('lassoBox');
    this.lassoActions = document.getElementById('lassoActions');
    this.lassoScaleHandle = document.getElementById('lassoScaleHandle');
    this.lassoRotateHandle = document.getElementById('lassoRotateHandle');
    this.minimapWrap = document.getElementById('minimapWrap');
    this.minimapCanvas = document.getElementById('minimapCanvas');

    this.staticCtx = this.staticCanvas.getContext('2d');
    this.activeCtx = this.activeCanvas.getContext('2d');

    // Incremental active-stroke prefix buffer (#4)
    this.activePrefixCanvas = document.createElement('canvas');
    this.activePrefixCtx = this.activePrefixCanvas.getContext('2d');
    this.activePrefixCount = 0;

    this.note = null;
    this.notesLookup = new Map();
    this.prefs = null;
    this.pdfRenderer = null;
    this.pdfLineSnappingFn = null;
    this.ruler = null;
    this.customTemplateCache = new Map(); // templateId -> HTMLImageElement
    this.imageCache = new Map(); // blobId -> HTMLImageElement

    // Camera in CSS pixels
    this.zoom = 1;
    this.panX = 0;
    this.panY = 78;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    this.pageBitmapCache = new Map();
    this.undoStacks = new Map();
    this.redoStacks = new Map();

    // Active drawing state
    this.activePointers = new Map();
    this.isDrawing = false;
    this.activeStroke = null;
    this.predictedPoints = [];
    this.strokeFilter = null;
    this.activePageIndex = 0;
    this.rulerLockEdge = null;
    this.shapeSnapTimer = null;
    this.shapeSnapped = false;
    this.snapMeta = null;
    this.frameDraft = null;
    this.lastEraserPt = null;
    this.eraserSnapshotTaken = false;

    // Laser pointer state (#30)
    this.laserTrail = [];
    this.laserLoopRunning = false;

    // Cross-note clipboard (#26)
    this.clipboardStrokes = [];

    // Touch pan/pinch & stylus-wins palm arbitration
    this.gestureMode = null;
    this.pinchStartDist = 0;
    this.pinchStartZoom = 1;
    this.pinchWorldCenter = { x: 0, y: 0 };
    this.lastPanScreen = { x: 0, y: 0 };
    this.panBeforeTouch = null;
    this.tapStartTime = 0;
    this.tapMaxFingers = 0;
    this.tapMoved = false;
    this.spacePressed = false;

    // Hover & active eraser cursor
    this.hoverPoint = null;
    this.activeEraserCursor = null;

    // Lasso state
    this.lassoPoly = null;
    this.selectedItems = [];
    this.selectionBBox = null;

    // Audio playback sync state
    this.audioTime = null;
    this.audioTapSeekMode = false;

    // Render scheduling
    this.staticDirty = true;
    this.activeDirty = true;
    this.rafPending = false;
    this.saveDebounce = null;

    this.setupResize();
    this.bindPointerEvents();
    this.bindLassoControls();
  }

  setupResize() {
    const updateSize = () => {
      const rect = this.workspaceEl.getBoundingClientRect();
      this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      for (const c of [this.staticCanvas, this.activeCanvas, this.activePrefixCanvas]) {
        c.width = Math.max(1, Math.floor(rect.width * this.dpr));
        c.height = Math.max(1, Math.floor(rect.height * this.dpr));
        if (c !== this.activePrefixCanvas) {
          c.style.width = `${rect.width}px`;
          c.style.height = `${rect.height}px`;
        }
      }
      this.activePrefixCount = 0;
      this.requestStaticRedraw();
      this.requestActiveRedraw();
    };
    this.resizeObserver = new ResizeObserver(updateSize);
    this.resizeObserver.observe(this.workspaceEl);
    updateSize();
  }

  setDependencies({ prefs, pdfRenderer, pdfLineSnappingFn, notes, ruler }) {
    this.prefs = prefs;
    if (pdfRenderer) this.pdfRenderer = pdfRenderer;
    if (pdfLineSnappingFn) this.pdfLineSnappingFn = pdfLineSnappingFn;
    if (ruler) this.ruler = ruler;
    if (notes) this.updateNotesLookup(notes);
  }

  setCustomTemplates(templates) {
    this.customTemplateCache.clear();
    for (const tpl of templates || []) {
      if (tpl.dataUrl) {
        const img = new Image();
        img.onload = () => {
          this.invalidatePageCache();
          this.requestStaticRedraw();
        };
        img.src = tpl.dataUrl;
        this.customTemplateCache.set(tpl.id, img);
      }
    }
  }

  getCustomTemplateImg(templateId) {
    if (!templateId) return null;
    return this.customTemplateCache.get(templateId) || null;
  }

  ensureImageLoaded(blobId) {
    if (!blobId) return;
    if (this.imageCache.has(blobId)) return;
    this.imageCache.set(blobId, null); // Sentinel to avoid duplicate loads
    getBlob(blobId).then((rec) => {
      if (!rec?.data) return;
      const blob = rec.data instanceof Blob ? rec.data : new Blob([rec.data], { type: rec.mimeType || 'image/png' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        this.imageCache.set(blobId, img);
        this.invalidatePageCache();
        this.requestStaticRedraw();
      };
      img.src = url;
    }).catch(() => {});
  }

  updateNotesLookup(notes) {
    this.notesLookup.clear();
    for (const n of notes) this.notesLookup.set(n.id, n);
    this.renderPortals();
  }

  invalidatePageCache(pageId = null) {
    if (pageId) this.pageBitmapCache.delete(pageId);
    else this.pageBitmapCache.clear();
  }

  loadNote(note, fit = true) {
    this.clearSelection();
    this.invalidatePageCache();
    this.note = note;
    if (!this.undoStacks.has(note.id)) this.undoStacks.set(note.id, []);
    if (!this.redoStacks.has(note.id)) this.redoStacks.set(note.id, []);
    for (const pg of note.pages || []) {
      for (const img of pg.images || []) this.ensureImageLoaded(img.blobId);
    }
    if (fit) this.fitToWidth();
    this.renderPortals();
    this.requestStaticRedraw();
    this.requestActiveRedraw();
    this.updateUndoButtons();
    this.updateMinimap();
  }

  fitToWidth() {
    if (!this.note?.pages?.length) return;
    const rect = this.workspaceEl.getBoundingClientRect();
    const pageW = this.note.pages[0].width;
    const margin = rect.width > 900 ? 96 : 28;
    const targetZoom = Math.max(0.4, Math.min(1.35, (rect.width - margin) / pageW));
    this.zoom = targetZoom;
    this.panX = (rect.width - pageW * this.zoom) * 0.5;
    this.panY = 74;
    this.cb.onZoomChanged(this.zoom);
    this.requestStaticRedraw();
    this.renderPortals();
    this.updateMinimap();
  }

  fitAllInk() {
    if (!this.note?.pages?.length) return;
    const rects = this.getPageRects();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of rects) {
      for (const s of r.page.strokes || []) {
        const b = s.bbox || computeStrokeBBox(s.points, s.size);
        minX = Math.min(minX, b.minX + r.x);
        minY = Math.min(minY, b.minY + r.y);
        maxX = Math.max(maxX, b.maxX + r.x);
        maxY = Math.max(maxY, b.maxY + r.y);
      }
    }
    if (!isFinite(minX)) {
      this.fitToWidth();
      return;
    }
    const rect = this.workspaceEl.getBoundingClientRect();
    const pad = 70;
    const spanW = Math.max(200, maxX - minX + pad * 2);
    const spanH = Math.max(200, maxY - minY + pad * 2);
    this.zoom = Math.max(0.32, Math.min(2.2, Math.min(rect.width / spanW, (rect.height - 140) / spanH)));
    this.panX = rect.width * 0.5 - ((minX + maxX) * 0.5) * this.zoom;
    this.panY = rect.height * 0.5 - ((minY + maxY) * 0.5) * this.zoom;
    this.cb.onZoomChanged(this.zoom);
    this.requestStaticRedraw();
    this.renderPortals();
    this.updateMinimap();
  }

  jumpToPage(index) {
    const rects = this.getPageRects();
    const target = rects[Math.max(0, Math.min(rects.length - 1, index))];
    if (!target) return;
    const rect = this.workspaceEl.getBoundingClientRect();
    this.panX = (rect.width - target.width * this.zoom) * 0.5 - target.x * this.zoom;
    this.panY = 74 - target.y * this.zoom;
    this.requestStaticRedraw();
    this.renderPortals();
    this.updateCurrentPageCounter();
    this.updateMinimap();
  }

  setZoom(newZoom, anchorScreenX, anchorScreenY) {
    const rect = this.workspaceEl.getBoundingClientRect();
    const ax = anchorScreenX ?? rect.width * 0.5;
    const ay = anchorScreenY ?? rect.height * 0.5;
    const worldX = (ax - this.panX) / this.zoom;
    const worldY = (ay - this.panY) / this.zoom;
    this.zoom = Math.max(0.32, Math.min(4.2, newZoom));
    this.panX = ax - worldX * this.zoom;
    this.panY = ay - worldY * this.zoom;
    this.cb.onZoomChanged(this.zoom);
    this.requestStaticRedraw();
    this.requestActiveRedraw();
    this.renderPortals();
    this.updateLassoOverlayPosition();
    this.updateMinimap();
  }

  /**
   * Computes world rectangles for pages in either continuous vertical or horizontal flip layout (#33).
   */
  getPageRects() {
    if (!this.note) return [];
    const rects = [];
    const isHoriz = this.note.scrollMode === 'horizontal';
    let offset = 0;
    for (let i = 0; i < this.note.pages.length; i++) {
      const p = this.note.pages[i];
      if (isHoriz) {
        rects.push({ index: i, page: p, x: offset, y: 0, width: p.width, height: p.height });
        offset += p.width + PAGE_GAP;
      } else {
        rects.push({ index: i, page: p, x: 0, y: offset, width: p.width, height: p.height });
        offset += p.height + PAGE_GAP;
      }
    }
    return rects;
  }

  screenToWorld(sx, sy) {
    return { x: (sx - this.panX) / this.zoom, y: (sy - this.panY) / this.zoom };
  }

  findPageAtWorld(wx, wy) {
    const rects = this.getPageRects();
    const isHoriz = this.note?.scrollMode === 'horizontal';
    for (const r of rects) {
      if (isHoriz ? wx >= r.x && wx <= r.x + r.width : wy >= r.y && wy <= r.y + r.height) {
        return r;
      }
    }
    let best = rects[0];
    let bestDist = Infinity;
    for (const r of rects) {
      const d = isHoriz ? Math.abs(wx - (r.x + r.width * 0.5)) : Math.abs(wy - (r.y + r.height * 0.5));
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    return best;
  }

  pushHistorySnapshot() {
    if (!this.note) return;
    const stack = this.undoStacks.get(this.note.id) || [];
    const snapshot = structuredClone({
      pages: this.note.pages,
      portals: this.note.portals,
      frames: this.note.frames || [],
      connectors: this.note.connectors || [],
      paperTheme: this.note.paperTheme,
      defaultTemplate: this.note.defaultTemplate,
    });
    stack.push(snapshot);
    if (stack.length > MAX_HISTORY) stack.shift();
    this.undoStacks.set(this.note.id, stack);
    this.redoStacks.set(this.note.id, []);
    this.updateUndoButtons();
  }

  undo() {
    if (!this.note) return false;
    const undoStack = this.undoStacks.get(this.note.id) || [];
    if (undoStack.length === 0) return false;
    const redoStack = this.redoStacks.get(this.note.id) || [];
    redoStack.push(
      structuredClone({
        pages: this.note.pages,
        portals: this.note.portals,
        frames: this.note.frames || [],
        connectors: this.note.connectors || [],
        paperTheme: this.note.paperTheme,
        defaultTemplate: this.note.defaultTemplate,
      })
    );
    const prev = undoStack.pop();
    this.note.pages = prev.pages;
    this.note.portals = prev.portals;
    this.note.frames = prev.frames || [];
    this.note.connectors = prev.connectors || [];
    this.note.paperTheme = prev.paperTheme;
    this.note.defaultTemplate = prev.defaultTemplate;
    this.clearSelection();
    this.invalidatePageCache();
    this.requestStaticRedraw();
    this.renderPortals();
    this.updateUndoButtons();
    this.updateMinimap();
    this.scheduleSave();
    return true;
  }

  redo() {
    if (!this.note) return false;
    const redoStack = this.redoStacks.get(this.note.id) || [];
    if (redoStack.length === 0) return false;
    const undoStack = this.undoStacks.get(this.note.id) || [];
    undoStack.push(
      structuredClone({
        pages: this.note.pages,
        portals: this.note.portals,
        frames: this.note.frames || [],
        connectors: this.note.connectors || [],
        paperTheme: this.note.paperTheme,
        defaultTemplate: this.note.defaultTemplate,
      })
    );
    const next = redoStack.pop();
    this.note.pages = next.pages;
    this.note.portals = next.portals;
    this.note.frames = next.frames || [];
    this.note.connectors = next.connectors || [];
    this.note.paperTheme = next.paperTheme;
    this.note.defaultTemplate = next.defaultTemplate;
    this.clearSelection();
    this.invalidatePageCache();
    this.requestStaticRedraw();
    this.renderPortals();
    this.updateUndoButtons();
    this.updateMinimap();
    this.scheduleSave();
    return true;
  }

  updateUndoButtons() {
    if (!this.note) return;
    const canUndo = (this.undoStacks.get(this.note.id)?.length || 0) > 0;
    const canRedo = (this.redoStacks.get(this.note.id)?.length || 0) > 0;
    this.cb.onHistoryChanged(canUndo, canRedo);
  }

  scheduleSave() {
    clearTimeout(this.saveDebounce);
    this.saveDebounce = setTimeout(() => {
      if (this.note) this.cb.onNoteMutated(this.note);
    }, 280);
  }

  commitExternalStroke(pageIndex, stroke) {
    if (!this.note?.pages?.[pageIndex]) return;
    this.pushHistorySnapshot();
    stroke.bbox = computeStrokeBBox(stroke.points, stroke.size);
    this.note.pages[pageIndex].strokes.push(stroke);
    this.invalidatePageCache(this.note.pages[pageIndex].id);
    this.requestStaticRedraw();
    this.updateMinimap();
    this.scheduleSave();
  }

  insertImageOnCurrentPage(blobId, naturalW, naturalH) {
    const pageIdx = this.getCurrentPageIndex();
    const page = this.note?.pages?.[pageIdx];
    if (!page) return;
    this.pushHistorySnapshot();
    const maxW = Math.min(420, page.width * 0.6);
    const scale = maxW / Math.max(1, naturalW);
    const w = Math.max(80, naturalW * scale);
    const h = Math.max(60, naturalH * scale);
    if (!page.images) page.images = [];
    page.images.push({
      id: uid('img'),
      blobId,
      x: (page.width - w) * 0.5,
      y: 120,
      width: w,
      height: h,
      rotation: 0,
      cropPoly: null,
    });
    this.ensureImageLoaded(blobId);
    this.invalidatePageCache(page.id);
    this.requestStaticRedraw();
    this.scheduleSave();
  }

  stampStickerOnCurrentPage(sticker) {
    const center = this.getVisibleCenterWorld();
    const page = this.note?.pages?.[center.pageIndex];
    if (!page) return;
    this.pushHistorySnapshot();
    const cloned = (sticker.strokes || []).map((s) => {
      const c = structuredClone(s);
      c.id = uid('st');
      c.points = c.points.map((pt) => ({ ...pt, x: pt.x + center.x, y: pt.y + center.y }));
      c.bbox = computeStrokeBBox(c.points, c.size);
      return c;
    });
    page.strokes.push(...cloned);
    this.invalidatePageCache(page.id);
    this.requestStaticRedraw();
    this.updateMinimap();
    this.scheduleSave();
  }

  pasteClipboardStrokes() {
    if (!this.clipboardStrokes.length || !this.note) return false;
    const center = this.getVisibleCenterWorld();
    const page = this.note.pages[center.pageIndex];
    if (!page) return false;
    this.pushHistorySnapshot();
    const newItems = [];
    for (const s of this.clipboardStrokes) {
      const c = structuredClone(s);
      c.id = uid('st');
      c.points = c.points.map((pt) => ({ ...pt, x: pt.x + center.x, y: pt.y + center.y }));
      c.bbox = computeStrokeBBox(c.points, c.size);
      page.strokes.push(c);
      newItems.push({ pageIndex: center.pageIndex, pageRect: this.getPageRects()[center.pageIndex], stroke: c });
    }
    this.invalidatePageCache(page.id);
    this.selectedItems = newItems;
    this.recomputeSelectionBBox();
    this.lassoOverlay.classList.remove('hidden');
    this.updateLassoOverlayPosition();
    this.requestStaticRedraw();
    this.scheduleSave();
    return true;
  }

  connectLastTwoFrames() {
    if (!this.note?.frames || this.note.frames.length < 2) return false;
    const a = this.note.frames[this.note.frames.length - 2];
    const b = this.note.frames[this.note.frames.length - 1];
    if (a.pageIndex !== b.pageIndex) return false;
    this.pushHistorySnapshot();
    if (!this.note.connectors) this.note.connectors = [];
    this.note.connectors.push({
      id: uid('conn'),
      pageIndex: a.pageIndex,
      fromId: a.id,
      toId: b.id,
      color: this.prefs.activeColor || '#2563eb',
    });
    this.invalidatePageCache(this.note.pages[a.pageIndex]?.id);
    this.requestStaticRedraw();
    this.scheduleSave();
    return true;
  }

  bindPointerEvents() {
    const target = this.staticCanvas;

    target.addEventListener('auxclick', (e) => {
      // Hardware stylus side button cycle favorite pens (#21)
      if (e.button === 1 || e.button === 2) {
        this.cb.onCycleFavoritePen?.();
      }
    });

    target.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
      e.preventDefault();

      if (this.cb.dismissOpenPopoverIfAny?.()) return;

      if (e.pointerType === 'pen' && !this.prefs.pencilOnly) {
        this.cb.onAutoPencilDetected();
      }

      if (e.pointerType === 'pen' && (this.gestureMode === 'pan' || this.gestureMode === 'pinch')) {
        if (this.panBeforeTouch && performance.now() - this.panBeforeTouch.startTime < 220) {
          this.panX = this.panBeforeTouch.panX;
          this.panY = this.panBeforeTouch.panY;
          this.requestStaticRedraw();
          this.renderPortals();
        }
        for (const [pid, ptr] of this.activePointers.entries()) {
          if (ptr.type === 'touch') this.activePointers.delete(pid);
        }
        this.gestureMode = null;
        this.panBeforeTouch = null;
      }

      const rect = target.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      this.activePointers.set(e.pointerId, {
        id: e.pointerId,
        type: e.pointerType,
        sx,
        sy,
        startSx: sx,
        startSy: sy,
      });

      try { target.setPointerCapture(e.pointerId); } catch (_) {}

      const touchPointers = [...this.activePointers.values()].filter((p) => p.type === 'touch');
      if (touchPointers.length >= 2) {
        this.cancelActiveStroke();
        this.gestureMode = 'pinch';
        this.tapMaxFingers = Math.max(this.tapMaxFingers, touchPointers.length);
        if (touchPointers.length === 2) {
          this.tapStartTime = performance.now();
          this.tapMoved = false;
          const [a, b] = touchPointers;
          this.pinchStartDist = Math.hypot(b.sx - a.sx, b.sy - a.sy);
          this.pinchStartZoom = this.zoom;
          const midX = (a.sx + b.sx) * 0.5;
          const midY = (a.sy + b.sy) * 0.5;
          this.pinchWorldCenter = this.screenToWorld(midX, midY);
          this.lastPanScreen = { x: midX, y: midY };
        }
        return;
      }

      if (this.spacePressed || e.button === 1) {
        this.gestureMode = 'pan';
        this.lastPanScreen = { x: sx, y: sy };
        return;
      }

      if (e.pointerType === 'touch' && this.prefs.pencilOnly) {
        this.gestureMode = 'pan';
        this.lastPanScreen = { x: sx, y: sy };
        this.panBeforeTouch = { panX: this.panX, panY: this.panY, startTime: performance.now() };
        this.tapMaxFingers = 1;
        this.tapStartTime = performance.now();
        this.tapMoved = false;
        return;
      }

      if (this.audioTapSeekMode && this.note?.audioBlobId) {
        const world = this.screenToWorld(sx, sy);
        const pageRect = this.findPageAtWorld(world.x, world.y);
        if (pageRect) {
          const lx = world.x - pageRect.x;
          const ly = world.y - pageRect.y;
          for (let i = pageRect.page.strokes.length - 1; i >= 0; i--) {
            const st = pageRect.page.strokes[i];
            if (st.audio && hitTestStroke(st, lx, ly, 16)) {
              this.cb.onAudioSeekRequested(st.audio.tStart);
              return;
            }
          }
        }
      }

      if (this.selectedItems.length > 0) this.clearSelection();
      this.startToolAction(e, sx, sy);
    });

    target.addEventListener('pointermove', (e) => {
      const rect = target.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (!this.activePointers.has(e.pointerId)) {
        if (e.pointerType === 'pen') {
          this.hoverPoint = { sx, sy };
          this.requestActiveRedraw();
        }
        return;
      }

      this.hoverPoint = null;
      const ptr = this.activePointers.get(e.pointerId);
      ptr.sx = sx;
      ptr.sy = sy;
      if (Math.hypot(sx - ptr.startSx, sy - ptr.startSy) > 10) this.tapMoved = true;

      if (this.gestureMode === 'pinch') {
        const touchPointers = [...this.activePointers.values()].filter((p) => p.type === 'touch');
        if (touchPointers.length >= 2) {
          const [a, b] = touchPointers;
          const dist = Math.hypot(b.sx - a.sx, b.sy - a.sy);
          const midX = (a.sx + b.sx) * 0.5;
          const midY = (a.sy + b.sy) * 0.5;
          if (this.pinchStartDist > 10) {
            this.zoom = Math.max(0.32, Math.min(4.2, this.pinchStartZoom * (dist / this.pinchStartDist)));
            this.panX = midX - this.pinchWorldCenter.x * this.zoom;
            this.panY = midY - this.pinchWorldCenter.y * this.zoom;
            this.cb.onZoomChanged(this.zoom);
            this.requestStaticRedraw();
            this.requestActiveRedraw();
            this.renderPortals();
            this.updateLassoOverlayPosition();
            this.updateMinimap();
          }
        }
        return;
      }

      if (this.gestureMode === 'pan') {
        const dx = sx - this.lastPanScreen.x;
        const dy = sy - this.lastPanScreen.y;
        this.lastPanScreen = { x: sx, y: sy };
        this.panX += dx;
        this.panY += dy;
        this.requestStaticRedraw();
        this.requestActiveRedraw();
        this.renderPortals();
        this.updateLassoOverlayPosition();
        this.updateCurrentPageCounter();
        this.updateMinimap();
        return;
      }

      if (this.isDrawing) {
        const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        for (const ce of events) {
          const cx = ce.clientX - rect.left;
          const cy = ce.clientY - rect.top;
          this.continueToolAction(ce, cx, cy);
        }

        if (this.gestureMode === 'draw' && !this.shapeSnapped && !this.rulerLockEdge && e.getPredictedEvents) {
          const preds = e.getPredictedEvents();
          const pageRect = this.getPageRects()[this.activePageIndex];
          if (pageRect && preds?.length) {
            this.predictedPoints = preds.map((pe) => {
              const pw = this.screenToWorld(pe.clientX - rect.left, pe.clientY - rect.top);
              return {
                x: pw.x - pageRect.x,
                y: pw.y - pageRect.y,
                p: pe.pressure > 0 ? pe.pressure : 0.5,
                tx: pe.tiltX || 0,
                ty: pe.tiltY || 0,
                tw: pe.twist || 0,
                alt: pe.altitudeAngle || 0,
                t: Math.round(pe.timeStamp || performance.now()),
              };
            });
            this.requestActiveRedraw();
          } else {
            this.predictedPoints = [];
          }
        }
      }
    });

    const endPointer = (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.delete(e.pointerId);

      if (this.activePointers.size === 0 && !this.tapMoved && performance.now() - this.tapStartTime < 280) {
        if (this.tapMaxFingers === 2) {
          this.undo();
          this.cb.onFlashToast('undo');
        } else if (this.tapMaxFingers >= 3) {
          this.redo();
          this.cb.onFlashToast('redo');
        }
      }

      if (this.activePointers.size === 0) {
        if (this.isDrawing) this.finishToolAction();
        this.gestureMode = null;
        this.panBeforeTouch = null;
        this.tapMaxFingers = 0;
        this.tapMoved = false;
      }
    };

    target.addEventListener('pointerup', endPointer);
    target.addEventListener('pointercancel', endPointer);
    target.addEventListener('pointerleave', () => {
      if (this.hoverPoint) {
        this.hoverPoint = null;
        this.requestActiveRedraw();
      }
    });

    target.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = target.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (e.ctrlKey || e.metaKey) {
          this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.008), sx, sy);
        } else {
          this.panX -= e.deltaX;
          this.panY -= e.deltaY;
          this.requestStaticRedraw();
          this.requestActiveRedraw();
          this.renderPortals();
          this.updateLassoOverlayPosition();
          this.updateCurrentPageCounter();
          this.updateMinimap();
        }
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') this.spacePressed = true;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        if (this.clipboardStrokes.length > 0) this.pasteClipboardStrokes();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spacePressed = false;
    });
  }

  startToolAction(e, sx, sy) {
    if (!this.note) return;

    let tool = this.prefs.activeTool;
    if (e.pointerType === 'pen' && e.buttons === 32) tool = 'eraser';

    // Fading Laser Pointer (#30)
    if (tool === 'laser') {
      this.isDrawing = true;
      this.gestureMode = 'laser';
      this.laserTrail.push({ sx, sy, t: performance.now() });
      this.startLaserLoop();
      return;
    }

    const world = this.screenToWorld(sx, sy);
    const pageRect = this.findPageAtWorld(world.x, world.y);
    if (!pageRect) return;

    this.isDrawing = true;
    this.activePageIndex = pageRect.index;
    const lx = world.x - pageRect.x;
    const ly = world.y - pageRect.y;

    if (tool === 'frame') {
      this.gestureMode = 'frame';
      this.frameDraft = { pageIndex: pageRect.index, x0: lx, y0: ly, x1: lx, y1: ly };
      this.requestActiveRedraw();
      return;
    }

    if (tool === 'eraser') {
      this.eraserSnapshotTaken = false;
      this.lastEraserPt = { pageIndex: pageRect.index, x: lx, y: ly };
      this.activeEraserCursor = { sx, sy };
      this.eraseSegment(pageRect, lx, ly, lx, ly);
      this.gestureMode = 'erase';
      this.requestActiveRedraw();
      return;
    }

    if (tool === 'lasso') {
      this.gestureMode = 'lasso';
      this.lassoPoly = [{ x: world.x, y: world.y }];
      this.requestActiveRedraw();
      return;
    }

    // Check straightedge Ruler edge snap (#22)
    this.rulerLockEdge = null;
    let useSx = sx;
    let useSy = sy;
    if (this.ruler?.visible) {
      const snapped = this.ruler.projectIfNear(sx, sy, 22);
      if (snapped) {
        this.rulerLockEdge = snapped.edge;
        useSx = snapped.sx;
        useSy = snapped.sy;
      }
    }
    const useWorld = this.screenToWorld(useSx, useSy);
    const ulx = useWorld.x - pageRect.x;
    const uly = useWorld.y - pageRect.y;

    this.gestureMode = 'draw';
    this.shapeSnapped = false;
    this.snapMeta = null;
    this.predictedPoints = [];
    this.activePrefixCount = 0;
    this.activePrefixCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.activePrefixCtx.clearRect(0, 0, this.activePrefixCanvas.width, this.activePrefixCanvas.height);
    clearTimeout(this.shapeSnapTimer);

    const tMs = Math.round(e.timeStamp || performance.now());
    this.strokeFilter = new OneEuroFilter2D(1.9, 0.042, 1.0);
    const smoothed = this.rulerLockEdge ? { x: ulx, y: uly } : this.strokeFilter.filter(ulx, uly, tMs);

    const audioInfo = this.cb.getRecordingStamp ? this.cb.getRecordingStamp() : null;
    const color = tool === 'highlighter' ? this.prefs.highlighterColor : this.prefs.activeColor;
    this.activeStroke = {
      id: uid('st'),
      tool,
      color,
      size: this.prefs.strokeSize,
      lineStyle: this.prefs.lineStyle || 'solid',
      closed: false,
      fillColor: null,
      points: [
        {
          x: smoothed.x,
          y: smoothed.y,
          p: e.pressure > 0 ? e.pressure : 0.5,
          tx: e.tiltX || 0,
          ty: e.tiltY || 0,
          tw: e.twist || 0,
          alt: e.altitudeAngle || 0,
          t: tMs,
        },
      ],
      bbox: null,
      audio: audioInfo ? { tStart: audioInfo.t, tEnd: audioInfo.t } : null,
    };

    this.scheduleShapeSnapCheck();
    this.requestActiveRedraw();
  }

  continueToolAction(e, sx, sy) {
    if (this.gestureMode === 'laser') {
      this.laserTrail.push({ sx, sy, t: performance.now() });
      this.startLaserLoop();
      return;
    }

    const world = this.screenToWorld(sx, sy);

    if (this.gestureMode === 'frame' && this.frameDraft) {
      const pageRect = this.getPageRects()[this.frameDraft.pageIndex];
      if (pageRect) {
        this.frameDraft.x1 = world.x - pageRect.x;
        this.frameDraft.y1 = world.y - pageRect.y;
        this.requestActiveRedraw();
      }
      return;
    }

    if (this.gestureMode === 'erase') {
      this.activeEraserCursor = { sx, sy };
      const pageRect = this.findPageAtWorld(world.x, world.y);
      if (pageRect) {
        const lx = world.x - pageRect.x;
        const ly = world.y - pageRect.y;
        const prev = this.lastEraserPt?.pageIndex === pageRect.index ? this.lastEraserPt : { x: lx, y: ly };
        this.eraseSegment(pageRect, prev.x, prev.y, lx, ly);
        this.lastEraserPt = { pageIndex: pageRect.index, x: lx, y: ly };
      }
      this.requestActiveRedraw();
      return;
    }

    if (this.gestureMode === 'lasso') {
      const last = this.lassoPoly[this.lassoPoly.length - 1];
      if (!last || Math.hypot(world.x - last.x, world.y - last.y) >= 4) {
        this.lassoPoly.push({ x: world.x, y: world.y });
        this.requestActiveRedraw();
      }
      return;
    }

    if (this.gestureMode === 'draw' && this.activeStroke) {
      const rects = this.getPageRects();
      const pageRect = rects[this.activePageIndex];
      if (!pageRect) return;

      // Live post-snap stretching for lines & circles (#23b)
      if (this.shapeSnapped && this.snapMeta) {
        const lx = world.x - pageRect.x;
        const ly = world.y - pageRect.y;
        if (this.snapMeta.shapeType === 'line') {
          const { x0, y0 } = this.snapMeta.meta;
          const mag = snapToNearbyEndpoints(lx, ly, pageRect.page.strokes, 16);
          const ep = mag.x !== lx || mag.y !== ly ? mag : snapAngle15(x0, y0, lx, ly);
          this.activeStroke.points = sampleLine(x0, y0, ep.x, ep.y, 0.5);
          this.requestActiveRedraw();
        } else if (this.snapMeta.shapeType === 'circle' || this.snapMeta.shapeType === 'ellipse') {
          const { cx, cy } = this.snapMeta.meta;
          const r = Math.max(12, Math.hypot(lx - cx, ly - cy));
          this.activeStroke.points = sampleEllipse(cx, cy, r, r, 0.5);
          this.requestActiveRedraw();
        }
        return;
      }

      let targetSx = sx;
      let targetSy = sy;
      if (this.rulerLockEdge && this.ruler?.visible) {
        const locked = this.ruler.lockPointToEdge(sx, sy, this.rulerLockEdge);
        targetSx = locked.sx;
        targetSy = locked.sy;
      }
      const wTarget = this.screenToWorld(targetSx, targetSy);
      const rawX = wTarget.x - pageRect.x;
      const rawY = wTarget.y - pageRect.y;
      const tMs = Math.round(e.timeStamp || performance.now());
      const smoothed = this.rulerLockEdge ? { x: rawX, y: rawY } : this.strokeFilter.filter(rawX, rawY, tMs);

      const pts = this.activeStroke.points;
      const last = pts[pts.length - 1];
      const dist = Math.hypot(smoothed.x - last.x, smoothed.y - last.y);
      if (dist < 1.1) return;

      pts.push({
        x: smoothed.x,
        y: smoothed.y,
        p: e.pressure > 0 ? e.pressure : 0.5,
        tx: e.tiltX || 0,
        ty: e.tiltY || 0,
        tw: e.twist || 0,
        alt: e.altitudeAngle || 0,
        t: tMs,
      });

      if (dist > 3.5 && !this.rulerLockEdge) {
        clearTimeout(this.shapeSnapTimer);
        this.scheduleShapeSnapCheck();
      }

      if (this.activeStroke.audio && this.cb.getRecordingStamp) {
        const stamp = this.cb.getRecordingStamp();
        if (stamp) this.activeStroke.audio.tEnd = stamp.t;
      }

      // 4-way expandable canvas auto-growth (#29)
      if (this.note.layoutMode === 'expandable') {
        const page = pageRect.page;
        if (smoothed.y > page.height - 140) {
          page.height += 480;
          this.invalidatePageCache(page.id);
          this.requestStaticRedraw();
        }
        if (smoothed.x > page.width - 120) {
          page.width += 360;
          this.invalidatePageCache(page.id);
          this.requestStaticRedraw();
        }
        if (smoothed.y < 120) {
          this.shiftPageContent(page, pageRect.index, 0, 360);
        }
        if (smoothed.x < 120) {
          this.shiftPageContent(page, pageRect.index, 320, 0);
        }
      }

      this.requestActiveRedraw();
    }
  }

  /**
   * Expands an expandable page upward or leftward while shifting coordinates & camera seamlessly (#29).
   */
  shiftPageContent(page, pageIndex, dx, dy) {
    page.width += dx;
    page.height += dy;
    for (const s of page.strokes || []) {
      s.points = s.points.map((pt) => ({ ...pt, x: pt.x + dx, y: pt.y + dy }));
      s.bbox = computeStrokeBBox(s.points, s.size);
    }
    for (const img of page.images || []) {
      img.x += dx;
      img.y += dy;
    }
    for (const f of this.note.frames || []) {
      if (f.pageIndex === pageIndex) { f.x += dx; f.y += dy; }
    }
    for (const p of this.note.portals || []) {
      if (p.pageIndex === pageIndex) { p.x += dx; p.y += dy; }
    }
    if (this.activeStroke) {
      this.activeStroke.points = this.activeStroke.points.map((pt) => ({ ...pt, x: pt.x + dx, y: pt.y + dy }));
      this.activePrefixCount = 0;
    }
    this.panX -= dx * this.zoom;
    this.panY -= dy * this.zoom;
    this.invalidatePageCache(page.id);
    this.requestStaticRedraw();
    this.renderPortals();
  }

  scheduleShapeSnapCheck() {
    if (!this.prefs.shapeSnap || this.rulerLockEdge) return;
    if (!this.activeStroke || this.activeStroke.tool === 'pencil') return;
    clearTimeout(this.shapeSnapTimer);
    this.shapeSnapTimer = setTimeout(() => {
      if (!this.isDrawing || !this.activeStroke || this.shapeSnapped) return;
      const page = this.note?.pages?.[this.activePageIndex];
      const snapped = detectAndSnapShape(this.activeStroke.points, page?.strokes || []);
      if (snapped) {
        this.activeStroke.points = snapped.points;
        this.activeStroke.closed = snapped.closed;
        if (snapped.closed && this.prefs.shapeFill && this.activeStroke.tool !== 'highlighter') {
          this.activeStroke.fillColor = this.activeStroke.color;
        }
        this.predictedPoints = [];
        this.shapeSnapped = true;
        this.snapMeta = snapped;
        this.activePrefixCount = 0;
        this.requestActiveRedraw();
        this.cb.onFlashToast('shapeSnap');
      }
    }, 360);
  }

  async finishToolAction() {
    clearTimeout(this.shapeSnapTimer);
    this.isDrawing = false;
    this.predictedPoints = [];
    this.activeEraserCursor = null;
    this.lastEraserPt = null;
    this.rulerLockEdge = null;
    this.activePrefixCount = 0;

    if (this.gestureMode === 'laser') {
      return;
    }

    if (this.gestureMode === 'frame' && this.frameDraft) {
      const fd = this.frameDraft;
      this.frameDraft = null;
      const x = Math.min(fd.x0, fd.x1);
      const y = Math.min(fd.y0, fd.y1);
      const w = Math.abs(fd.x1 - fd.x0);
      const h = Math.abs(fd.y1 - fd.y0);
      if (w >= 40 && h >= 40) {
        this.pushHistorySnapshot();
        if (!this.note.frames) this.note.frames = [];
        this.note.frames.push({
          id: uid('frm'),
          pageIndex: fd.pageIndex,
          x,
          y,
          w,
          h,
          borderColor: this.prefs.activeColor || '#2563eb',
          color: `${this.prefs.activeColor || '#2563eb'}14`,
        });
        this.invalidatePageCache(this.note.pages[fd.pageIndex]?.id);
        this.requestStaticRedraw();
        this.scheduleSave();
      }
      this.requestActiveRedraw();
      return;
    }

    if (this.gestureMode === 'erase') {
      this.requestActiveRedraw();
      this.scheduleSave();
      if (this.prefs.autoDeselectEraser) this.cb.onAutoReturnFromEraser?.();
      return;
    }

    if (this.gestureMode === 'lasso') {
      this.finalizeLassoSelection();
      this.lassoPoly = null;
      this.requestActiveRedraw();
      return;
    }

    if (this.gestureMode === 'draw' && this.activeStroke) {
      const page = this.note.pages[this.activePageIndex];
      const stroke = this.activeStroke;
      this.activeStroke = null;
      if (!page) return;

      // Scribble-to-erase gesture check
      if (!this.shapeSnapped && stroke.tool !== 'highlighter' && page.strokes.length > 0 && detectScribbleErase(stroke.points)) {
        if (this.tryEraseByScribble(page, stroke.points)) {
          this.invalidatePageCache(page.id);
          this.requestStaticRedraw();
          this.requestActiveRedraw();
          this.scheduleSave();
          this.cb.onFlashToast('eraser');
          return;
        }
      }

      // Highlighter auto-straighten + magnetic PDF line snapping (#10, #43)
      if (!this.shapeSnapped && stroke.tool === 'highlighter') {
        const straight = autoStraightenHighlighter(stroke.points);
        if (straight) stroke.points = straight;
        if (page.pdfBlobId && this.pdfLineSnappingFn) {
          try {
            const lines = await this.pdfLineSnappingFn(page.pdfBlobId, page.pdfPageIndex, page.width, page.height);
            if (lines?.length && stroke.points.length >= 2) {
              const p0 = stroke.points[0];
              const p1 = stroke.points[stroke.points.length - 1];
              const midY = (p0.y + p1.y) * 0.5;
              const best = lines.find((ln) => Math.abs(ln.cy - midY) < Math.max(14, ln.h * 0.8));
              if (best) {
                stroke.points = sampleLine(p0.x, best.cy, p1.x, best.cy, 0.5);
                stroke.size = Math.max(5.5, best.h / 2.8);
              }
            }
          } catch (_) {}
        }
      }

      // Cross-page overflow guard (#28): keep points bounded vertically or split onto next page
      this.pushHistorySnapshot();
      const spilled = [];
      const kept = [];
      for (const pt of stroke.points) {
        if (pt.y > page.height + PAGE_GAP * 0.5 && this.note.pages[this.activePageIndex + 1]) {
          spilled.push({ ...pt, y: pt.y - (page.height + PAGE_GAP) });
        } else {
          kept.push(pt);
        }
      }
      if (kept.length > 0) {
        stroke.points = kept;
        stroke.bbox = computeStrokeBBox(stroke.points, stroke.size);
        page.strokes.push(stroke);
        this.invalidatePageCache(page.id);
      }
      if (spilled.length >= 2) {
        const nextPage = this.note.pages[this.activePageIndex + 1];
        const nextStroke = {
          ...structuredClone(stroke),
          id: uid('st'),
          points: spilled,
          bbox: computeStrokeBBox(spilled, stroke.size),
        };
        nextPage.strokes.push(nextStroke);
        this.invalidatePageCache(nextPage.id);
      }

      this.requestStaticRedraw();
      this.requestActiveRedraw();
      this.updateMinimap();
      this.scheduleSave();
    }
  }

  tryEraseByScribble(page, scribblePts) {
    const hits = new Set();
    for (let i = 1; i < scribblePts.length; i += 2) {
      const a = scribblePts[i - 1];
      const b = scribblePts[i];
      for (const s of page.strokes) {
        if (hitTestStrokeSegment(s, a.x, a.y, b.x, b.y, 12)) hits.add(s.id);
      }
    }
    if (hits.size === 0) return false;
    this.pushHistorySnapshot();
    page.strokes = page.strokes.filter((s) => !hits.has(s.id));
    return true;
  }

  cancelActiveStroke() {
    clearTimeout(this.shapeSnapTimer);
    this.isDrawing = false;
    this.activeStroke = null;
    this.predictedPoints = [];
    this.activeEraserCursor = null;
    this.lastEraserPt = null;
    this.frameDraft = null;
    this.lassoPoly = null;
    this.activePrefixCount = 0;
    this.requestActiveRedraw();
  }

  eraseSegment(pageRect, x0, y0, x1, y1) {
    const page = pageRect.page;
    const radius = Math.max(8, this.prefs.strokeSize * 2.2) / Math.max(0.6, Math.min(1.6, this.zoom));
    const mode = this.prefs.eraserMode || 'whole';
    let changed = false;

    if (mode === 'whole' || mode === 'highlighter') {
      const matches = (s) => (mode === 'highlighter' ? s.tool === 'highlighter' : true) && hitTestStrokeSegment(s, x0, y0, x1, y1, radius);
      if (page.strokes.some(matches)) {
        if (!this.eraserSnapshotTaken) {
          this.pushHistorySnapshot();
          this.eraserSnapshotTaken = true;
        }
        page.strokes = page.strokes.filter((s) => !matches(s));
        changed = true;
      }
    } else {
      const next = [];
      for (const s of page.strokes) {
        const fragments = splitStrokeByEraser(s, x0, y0, x1, y1, radius);
        if (fragments.length !== 1 || fragments[0] !== s) changed = true;
        next.push(...fragments);
      }
      if (changed) {
        if (!this.eraserSnapshotTaken) {
          this.pushHistorySnapshot();
          this.eraserSnapshotTaken = true;
        }
        page.strokes = next;
      }
    }

    if (changed) {
      this.invalidatePageCache(page.id);
      this.requestStaticRedraw();
      this.updateMinimap();
    }
  }

  finalizeLassoSelection() {
    if (!this.lassoPoly || this.lassoPoly.length < 3 || !this.note) return;
    const rects = this.getPageRects();
    const selected = [];
    for (const r of rects) {
      const localPoly = this.lassoPoly.map((pt) => ({ x: pt.x - r.x, y: pt.y - r.y }));
      r.page.strokes.forEach((stroke) => {
        if (hitTestLasso(stroke, localPoly)) {
          selected.push({ pageIndex: r.index, pageRect: r, stroke });
        }
      });
    }

    // Freehand Lasso Image Crop check if no strokes selected (#36)
    if (selected.length === 0) {
      for (const r of rects) {
        const localPoly = this.lassoPoly.map((pt) => ({ x: pt.x - r.x, y: pt.y - r.y }));
        const imgHit = (r.page.images || []).find((im) =>
          localPoly.some((p) => p.x >= im.x && p.x <= im.x + im.width && p.y >= im.y && p.y <= im.y + im.height)
        );
        if (imgHit) {
          this.pushHistorySnapshot();
          imgHit.cropPoly = localPoly;
          this.invalidatePageCache(r.page.id);
          this.requestStaticRedraw();
          this.scheduleSave();
          this.cb.onFlashToast('crop');
          return;
        }
      }
      this.clearSelection();
      return;
    }

    this.selectedItems = selected;
    this.recomputeSelectionBBox();
    this.lassoOverlay.classList.remove('hidden');
    this.updateLassoOverlayPosition();
  }

  recomputeSelectionBBox() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const item of this.selectedItems) {
      const b = item.stroke.bbox || computeStrokeBBox(item.stroke.points, item.stroke.size);
      minX = Math.min(minX, b.minX + item.pageRect.x);
      minY = Math.min(minY, b.minY + item.pageRect.y);
      maxX = Math.max(maxX, b.maxX + item.pageRect.x);
      maxY = Math.max(maxY, b.maxY + item.pageRect.y);
    }
    this.selectionBBox = { minX, minY, maxX, maxY };
  }

  updateLassoOverlayPosition() {
    if (!this.selectionBBox || this.selectedItems.length === 0) {
      this.lassoOverlay.classList.add('hidden');
      return;
    }
    const b = this.selectionBBox;
    const left = b.minX * this.zoom + this.panX;
    const top = b.minY * this.zoom + this.panY;
    const width = Math.max(24, (b.maxX - b.minX) * this.zoom);
    const height = Math.max(24, (b.maxY - b.minY) * this.zoom);

    this.lassoBox.style.left = `${left}px`;
    this.lassoBox.style.top = `${top}px`;
    this.lassoBox.style.width = `${width}px`;
    this.lassoBox.style.height = `${height}px`;

    this.lassoActions.style.left = `${Math.max(12, left + width * 0.5 - 148)}px`;
    this.lassoActions.style.top = `${Math.max(70, top - 56)}px`;
  }

  clearSelection() {
    this.selectedItems = [];
    this.selectionBBox = null;
    this.lassoOverlay.classList.add('hidden');
  }

  bindLassoControls() {
    let dragMode = null;
    let startScreen = null;
    let snapshotDone = false;
    let origCenters = null;

    const onDown = (mode, e) => {
      e.stopPropagation();
      e.preventDefault();
      dragMode = mode;
      startScreen = { x: e.clientX, y: e.clientY };
      snapshotDone = false;
      origCenters = {
        bbox: { ...this.selectionBBox },
        strokes: this.selectedItems.map((it) => ({
          item: it,
          points: structuredClone(it.stroke.points),
          size: it.stroke.size,
        })),
      };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    };

    const onMove = (e) => {
      if (!dragMode || !startScreen) return;
      if (!snapshotDone) {
        this.pushHistorySnapshot();
        snapshotDone = true;
      }
      const dxWorld = (e.clientX - startScreen.x) / this.zoom;
      const dyWorld = (e.clientY - startScreen.y) / this.zoom;
      const b = origCenters.bbox;
      const cx = (b.minX + b.maxX) * 0.5;
      const cy = (b.minY + b.maxY) * 0.5;

      if (dragMode === 'move') {
        for (const entry of origCenters.strokes) {
          entry.item.stroke.points = entry.points.map((pt) => ({ ...pt, x: pt.x + dxWorld, y: pt.y + dyWorld }));
          entry.item.stroke.bbox = computeStrokeBBox(entry.item.stroke.points, entry.item.stroke.size);
          this.invalidatePageCache(entry.item.pageRect.page.id);
        }
      } else if (dragMode === 'scale') {
        const origW = Math.max(20, b.maxX - b.minX);
        const origH = Math.max(20, b.maxY - b.minY);
        const sx = Math.max(0.25, Math.min(4, (origW + dxWorld * 2) / origW));
        const sy = Math.max(0.25, Math.min(4, (origH + dyWorld * 2) / origH));
        for (const entry of origCenters.strokes) {
          const ox = entry.item.pageRect.x;
          const oy = entry.item.pageRect.y;
          entry.item.stroke.points = scalePointsXY(entry.points, cx - ox, cy - oy, sx, sy);
          entry.item.stroke.size = Math.max(1, entry.size * ((sx + sy) * 0.5));
          entry.item.stroke.bbox = computeStrokeBBox(entry.item.stroke.points, entry.item.stroke.size);
          this.invalidatePageCache(entry.item.pageRect.page.id);
        }
      } else if (dragMode === 'rotate') {
        const scx = cx * this.zoom + this.panX;
        const scy = cy * this.zoom + this.panY;
        const a0 = Math.atan2(startScreen.y - scy, startScreen.x - scx);
        const a1 = Math.atan2(e.clientY - scy, e.clientX - scx);
        const ang = a1 - a0;
        for (const entry of origCenters.strokes) {
          const ox = entry.item.pageRect.x;
          const oy = entry.item.pageRect.y;
          entry.item.stroke.points = rotatePoints(entry.points, cx - ox, cy - oy, ang);
          entry.item.stroke.bbox = computeStrokeBBox(entry.item.stroke.points, entry.item.stroke.size);
          this.invalidatePageCache(entry.item.pageRect.page.id);
        }
      }
      this.recomputeSelectionBBox();
      this.updateLassoOverlayPosition();
      this.requestStaticRedraw();
    };

    const onUp = () => {
      if (dragMode && snapshotDone) {
        this.updateMinimap();
        this.scheduleSave();
      }
      dragMode = null;
      startScreen = null;
    };

    this.lassoBox.addEventListener('pointerdown', (e) => onDown('move', e));
    this.lassoBox.addEventListener('pointermove', onMove);
    this.lassoBox.addEventListener('pointerup', onUp);

    this.lassoScaleHandle.addEventListener('pointerdown', (e) => onDown('scale', e));
    this.lassoScaleHandle.addEventListener('pointermove', onMove);
    this.lassoScaleHandle.addEventListener('pointerup', onUp);

    this.lassoRotateHandle?.addEventListener('pointerdown', (e) => onDown('rotate', e));
    this.lassoRotateHandle?.addEventListener('pointermove', onMove);
    this.lassoRotateHandle?.addEventListener('pointerup', onUp);

    document.getElementById('btnLassoDelete').addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      this.pushHistorySnapshot();
      const ids = new Set(this.selectedItems.map((i) => i.stroke.id));
      for (const page of this.note.pages) {
        page.strokes = page.strokes.filter((s) => !ids.has(s.id));
        this.invalidatePageCache(page.id);
      }
      this.clearSelection();
      this.requestStaticRedraw();
      this.scheduleSave();
    });

    document.getElementById('btnLassoRecolor').addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      this.pushHistorySnapshot();
      for (const item of this.selectedItems) {
        item.stroke.color = item.stroke.tool === 'highlighter' ? this.prefs.highlighterColor : this.prefs.activeColor;
        this.invalidatePageCache(item.pageRect.page.id);
      }
      this.requestStaticRedraw();
      this.scheduleSave();
    });

    document.getElementById('btnLassoThinner')?.addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      this.pushHistorySnapshot();
      for (const item of this.selectedItems) {
        item.stroke.size = Math.max(1, item.stroke.size * 0.8);
        this.invalidatePageCache(item.pageRect.page.id);
      }
      this.requestStaticRedraw();
      this.scheduleSave();
    });

    document.getElementById('btnLassoThicker')?.addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      this.pushHistorySnapshot();
      for (const item of this.selectedItems) {
        item.stroke.size = Math.min(28, item.stroke.size * 1.25);
        this.invalidatePageCache(item.pageRect.page.id);
      }
      this.requestStaticRedraw();
      this.scheduleSave();
    });

    document.getElementById('btnLassoCopy')?.addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      const b = this.selectionBBox;
      this.clipboardStrokes = this.selectedItems.map((item) => {
        const clone = structuredClone(item.stroke);
        clone.points = clone.points.map((pt) => ({
          ...pt,
          x: pt.x + item.pageRect.x - b.minX,
          y: pt.y + item.pageRect.y - b.minY,
        }));
        return clone;
      });
      this.cb.onFlashToast('copy');
    });

    document.getElementById('btnLassoSticker')?.addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      const b = this.selectionBBox;
      const normalized = this.selectedItems.map((item) => {
        const clone = structuredClone(item.stroke);
        clone.points = clone.points.map((pt) => ({
          ...pt,
          x: pt.x + item.pageRect.x - b.minX,
          y: pt.y + item.pageRect.y - b.minY,
        }));
        clone.bbox = computeStrokeBBox(clone.points, clone.size);
        return clone;
      });
      this.cb.onSaveSticker?.({
        strokes: normalized,
        width: b.maxX - b.minX,
        height: b.maxY - b.minY,
      });
      this.clearSelection();
    });

    document.getElementById('btnLassoDuplicate').addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      this.pushHistorySnapshot();
      const newSelection = [];
      for (const item of this.selectedItems) {
        const clone = structuredClone(item.stroke);
        clone.id = uid('st');
        clone.points = clone.points.map((pt) => ({ ...pt, x: pt.x + 28, y: pt.y + 28 }));
        clone.bbox = computeStrokeBBox(clone.points, clone.size);
        this.note.pages[item.pageIndex].strokes.push(clone);
        this.invalidatePageCache(item.pageRect.page.id);
        newSelection.push({ pageIndex: item.pageIndex, pageRect: item.pageRect, stroke: clone });
      }
      this.selectedItems = newSelection;
      this.recomputeSelectionBBox();
      this.updateLassoOverlayPosition();
      this.requestStaticRedraw();
      this.scheduleSave();
    });

    document.getElementById('btnLassoToNote').addEventListener('click', () => {
      if (!this.selectedItems.length) return;
      const b = this.selectionBBox;
      const firstPageRect = this.selectedItems[0].pageRect;
      const strokesCopy = this.selectedItems.map((item) => {
        const clone = structuredClone(item.stroke);
        clone.id = uid('st');
        clone.points = clone.points.map((pt) => ({
          ...pt,
          x: pt.x + item.pageRect.x - b.minX + 72,
          y: pt.y + item.pageRect.y - b.minY + 90,
        }));
        clone.bbox = computeStrokeBBox(clone.points, clone.size);
        return clone;
      });
      this.cb.onExtractStrokesToLinkedNote({
        strokes: strokesCopy,
        portalPageIndex: firstPageRect.index,
        portalX: Math.max(24, b.minX - firstPageRect.x),
        portalY: Math.max(24, b.minY - firstPageRect.y),
      });
      this.clearSelection();
    });
  }

  renderPortals() {
    this.portalLayer.innerHTML = '';
    if (!this.note?.portals?.length) return;
    const rects = this.getPageRects();

    for (const portal of this.note.portals) {
      const target = this.notesLookup.get(portal.targetNoteId);
      if (!target) continue;
      const pageRect = rects[portal.pageIndex] || rects[0];
      if (!pageRect) continue;

      const card = document.createElement('div');
      card.className = 'portal-card';
      const sx = (pageRect.x + portal.x) * this.zoom + this.panX;
      const sy = (pageRect.y + portal.y) * this.zoom + this.panY;
      card.style.transform = `translate3d(${sx}px, ${sy}px, 0) scale(${Math.max(0.55, Math.min(1.25, this.zoom))})`;

      if (target.thumbnailDataUrl) {
        const img = document.createElement('img');
        img.src = target.thumbnailDataUrl;
        img.alt = '';
        card.appendChild(img);
      }

      const badge = document.createElement('span');
      badge.className = 'portal-badge';
      badge.style.background = target.badgeColor || '#2563eb';
      badge.innerHTML = iconSvg(target.badgeIcon || 'file', 13);
      card.appendChild(badge);

      const unlink = document.createElement('button');
      unlink.className = 'portal-unlink-btn';
      unlink.innerHTML = iconSvg('close', 12);
      unlink.addEventListener('click', (e) => {
        e.stopPropagation();
        this.pushHistorySnapshot();
        this.note.portals = this.note.portals.filter((p) => p.id !== portal.id);
        this.renderPortals();
        this.scheduleSave();
      });
      card.appendChild(unlink);

      let downPos = null;
      let origPortal = null;
      let moved = false;

      card.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.portal-unlink-btn')) return;
        e.stopPropagation();
        downPos = { x: e.clientX, y: e.clientY };
        origPortal = { x: portal.x, y: portal.y };
        moved = false;
        card.setPointerCapture?.(e.pointerId);
      });

      card.addEventListener('pointermove', (e) => {
        if (!downPos) return;
        const dx = e.clientX - downPos.x;
        const dy = e.clientY - downPos.y;
        if (Math.hypot(dx, dy) > 8) moved = true;
        if (moved) {
          portal.x = Math.max(12, Math.min(pageRect.width - 120, origPortal.x + dx / this.zoom));
          portal.y = Math.max(12, Math.min(pageRect.height - 150, origPortal.y + dy / this.zoom));
          const nsx = (pageRect.x + portal.x) * this.zoom + this.panX;
          const nsy = (pageRect.y + portal.y) * this.zoom + this.panY;
          card.style.transform = `translate3d(${nsx}px, ${nsy}px, 0) scale(${Math.max(0.55, Math.min(1.25, this.zoom))})`;
        }
      });

      card.addEventListener('pointerup', () => {
        if (!downPos) return;
        downPos = null;
        if (moved) this.scheduleSave();
        else this.cb.onNavigateToNote(portal.targetNoteId);
      });

      this.portalLayer.appendChild(card);
    }
  }

  updateMinimap() {
    if (!this.minimapWrap || !this.minimapCanvas) return;
    const show = this.note?.layoutMode === 'expandable';
    this.minimapWrap.classList.toggle('hidden', !show);
    if (!show || !this.note?.pages?.[0]) return;

    const p = this.note.pages[0];
    const mw = 110;
    const mh = Math.round((p.height / p.width) * mw);
    this.minimapCanvas.width = mw;
    this.minimapCanvas.height = Math.max(70, Math.min(130, mh));
    const ctx = this.minimapCanvas.getContext('2d');
    const scX = mw / p.width;
    const scY = this.minimapCanvas.height / p.height;

    const theme = PAPER_THEMES[this.note.paperTheme] || PAPER_THEMES.white;
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, mw, this.minimapCanvas.height);

    ctx.strokeStyle = theme.isDark ? '#e2e8f0' : '#334155';
    ctx.lineWidth = 1;
    for (const s of p.strokes || []) {
      if (s.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(s.points[0].x * scX, s.points[0].y * scY);
      const last = s.points[s.points.length - 1];
      ctx.lineTo(last.x * scX, last.y * scY);
      ctx.stroke();
    }

    // Viewport rectangle
    const rect = this.workspaceEl.getBoundingClientRect();
    const vx = (-this.panX / this.zoom) * scX;
    const vy = (-this.panY / this.zoom) * scY;
    const vw = (rect.width / this.zoom) * scX;
    const vh = (rect.height / this.zoom) * scY;
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(vx, vy, vw, vh);
  }

  getCurrentPageIndex() {
    if (!this.note?.pages?.length) return 0;
    const rect = this.workspaceEl.getBoundingClientRect();
    const center = this.screenToWorld(rect.width * 0.5, rect.height * 0.45);
    const activeRect = this.findPageAtWorld(center.x, center.y);
    return activeRect ? activeRect.index : 0;
  }

  updateCurrentPageCounter() {
    if (!this.note?.pages?.length) return;
    this.cb.onPageCounterChanged(this.getCurrentPageIndex() + 1, this.note.pages.length);
  }

  getVisibleCenterWorld() {
    const rect = this.workspaceEl.getBoundingClientRect();
    const w = this.screenToWorld(rect.width * 0.5, rect.height * 0.45);
    const pr = this.findPageAtWorld(w.x, w.y) || { index: 0, x: 0, y: 0, width: 794, height: 1123 };
    return {
      pageIndex: pr.index,
      x: Math.max(40, Math.min(pr.width - 140, w.x - pr.x - 56)),
      y: Math.max(40, Math.min(pr.height - 170, w.y - pr.y - 72)),
    };
  }

  setAudioPlaybackState(timeSec, tapSeekMode) {
    this.audioTime = timeSec;
    this.audioTapSeekMode = tapSeekMode;
    this.requestStaticRedraw();
    this.requestActiveRedraw();
  }

  startLaserLoop() {
    if (this.laserLoopRunning) return;
    this.laserLoopRunning = true;
    const tick = () => {
      const now = performance.now();
      this.laserTrail = this.laserTrail.filter((pt) => now - pt.t < 1500);
      this.renderActive();
      if (this.laserTrail.length > 0) {
        requestAnimationFrame(tick);
      } else {
        this.laserLoopRunning = false;
      }
    };
    requestAnimationFrame(tick);
  }

  requestStaticRedraw() {
    this.staticDirty = true;
    this.scheduleFrame();
  }

  requestActiveRedraw() {
    this.activeDirty = true;
    this.scheduleFrame();
  }

  scheduleFrame() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      if (this.staticDirty) {
        this.staticDirty = false;
        this.renderStatic();
      }
      if (this.activeDirty) {
        this.activeDirty = false;
        this.renderActive();
      }
    });
  }

  getOrRenderPageBitmap(r, theme, pdfCanvas, scaleBucket) {
    const key = r.page.id;
    const cached = this.pageBitmapCache.get(key);
    if (
      cached &&
      cached.scaleBucket === scaleBucket &&
      cached.paperTheme === this.note.paperTheme &&
      cached.template === r.page.template &&
      cached.customTemplateId === r.page.customTemplateId &&
      cached.width === r.width &&
      cached.height === r.height &&
      cached.pdfCanvas === pdfCanvas
    ) {
      this.pageBitmapCache.delete(key);
      this.pageBitmapCache.set(key, cached);
      return cached.canvas;
    }

    const off = cached?.canvas || document.createElement('canvas');
    off.width = Math.max(1, Math.floor(r.width * scaleBucket));
    off.height = Math.max(1, Math.floor(r.height * scaleBucket));
    const pctx = off.getContext('2d');
    pctx.setTransform(scaleBucket, 0, 0, scaleBucket, 0, 0);

    const customImg = this.getCustomTemplateImg(r.page.customTemplateId || this.note.customTemplateId);
    drawPaperTemplate(pctx, r.page.template, this.note.paperTheme, r.width, r.height, customImg);
    if (pdfCanvas) pctx.drawImage(pdfCanvas, 0, 0, r.width, r.height);
    drawPageFrames(pctx, (this.note.frames || []).filter((f) => f.pageIndex === r.index), theme.isDark);
    drawPageImages(pctx, r.page.images || [], this.imageCache);
    drawPageConnectors(pctx, this.note.connectors || [], this.note.frames || [], this.note.portals || [], r.index, theme.isDark);
    drawPageStrokesLayered(pctx, r.page.strokes, { isDarkPaper: theme.isDark });

    this.pageBitmapCache.delete(key);
    this.pageBitmapCache.set(key, {
      canvas: off,
      scaleBucket,
      paperTheme: this.note.paperTheme,
      template: r.page.template,
      customTemplateId: r.page.customTemplateId,
      width: r.width,
      height: r.height,
      pdfCanvas,
    });
    if (this.pageBitmapCache.size > MAX_PAGE_CACHE) {
      this.pageBitmapCache.delete(this.pageBitmapCache.keys().next().value);
    }
    return off;
  }

  renderStatic() {
    const ctx = this.staticCtx;
    const w = this.staticCanvas.width;
    const h = this.staticCanvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!this.note) return;

    const viewW = w / this.dpr;
    const viewH = h / this.dpr;
    const theme = PAPER_THEMES[this.note.paperTheme] || PAPER_THEMES.white;
    const rects = this.getPageRects();
    const rawScale = this.zoom * this.dpr;
    const scaleBucket = rawScale > 1.85 ? 2.2 : rawScale > 1.2 ? 1.5 : 1.0;

    ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.panX * this.dpr, this.panY * this.dpr);

    for (const r of rects) {
      const sLeft = r.x * this.zoom + this.panX;
      const sRight = (r.x + r.width) * this.zoom + this.panX;
      const sTop = r.y * this.zoom + this.panY;
      const sBottom = (r.y + r.height) * this.zoom + this.panY;
      if (sBottom < -120 || sTop > viewH + 120 || sRight < -120 || sLeft > viewW + 120) continue;

      ctx.save();
      ctx.shadowColor = theme.shadow;
      ctx.shadowBlur = 22;
      ctx.shadowOffsetY = 6;
      ctx.fillStyle = theme.bg;
      ctx.fillRect(r.x, r.y, r.width, r.height);
      ctx.restore();

      const pdfCanvas =
        r.page.pdfBlobId && this.pdfRenderer
          ? this.pdfRenderer(r.page.pdfBlobId, r.page.pdfPageIndex, r.width, r.height, rawScale, () => {
              this.invalidatePageCache(r.page.id);
              this.requestStaticRedraw();
            })
          : null;

      ctx.save();
      ctx.translate(r.x, r.y);
      ctx.beginPath();
      ctx.rect(0, 0, r.width, r.height);
      ctx.clip();

      if (this.audioTime === null) {
        const pageBitmap = this.getOrRenderPageBitmap(r, theme, pdfCanvas, scaleBucket);
        ctx.drawImage(pageBitmap, 0, 0, r.width, r.height);
      } else {
        const customImg = this.getCustomTemplateImg(r.page.customTemplateId || this.note.customTemplateId);
        drawPaperTemplate(ctx, r.page.template, this.note.paperTheme, r.width, r.height, customImg);
        if (pdfCanvas) ctx.drawImage(pdfCanvas, 0, 0, r.width, r.height);
        drawPageFrames(ctx, (this.note.frames || []).filter((f) => f.pageIndex === r.index), theme.isDark);
        drawPageImages(ctx, r.page.images || [], this.imageCache);
        drawPageStrokesLayered(ctx, r.page.strokes, { isDarkPaper: theme.isDark, audioTime: this.audioTime });
      }

      ctx.restore();
    }

    this.updateCurrentPageCounter();
  }

  renderActive() {
    const ctx = this.activeCtx;
    const w = this.activeCanvas.width;
    const h = this.activeCanvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!this.note) return;
    const theme = PAPER_THEMES[this.note.paperTheme] || PAPER_THEMES.white;

    // Live stabilized stroke with incremental prefix buffer for very long strokes (#4)
    if (this.activeStroke) {
      const pageRect = this.getPageRects()[this.activePageIndex];
      if (pageRect) {
        const pts = this.activeStroke.points;
        const canBuffer =
          !this.shapeSnapped &&
          this.activeStroke.tool !== 'highlighter' &&
          this.activeStroke.tool !== 'pencil' &&
          (this.activeStroke.lineStyle || 'solid') === 'solid' &&
          pts.length > 48;

        ctx.save();
        ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.panX * this.dpr, this.panY * this.dpr);
        ctx.translate(pageRect.x, pageRect.y);

        if (canBuffer) {
          const settleCount = pts.length - 12;
          if (settleCount - this.activePrefixCount >= 16) {
            const pctx = this.activePrefixCtx;
            pctx.setTransform(1, 0, 0, 1, 0, 0);
            pctx.clearRect(0, 0, this.activePrefixCanvas.width, this.activePrefixCanvas.height);
            pctx.save();
            pctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.panX * this.dpr, this.panY * this.dpr);
            pctx.translate(pageRect.x, pageRect.y);
            drawStroke(pctx, { ...this.activeStroke, points: pts.slice(0, settleCount) }, { isDarkPaper: theme.isDark });
            pctx.restore();
            this.activePrefixCount = settleCount;
          }
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(this.activePrefixCanvas, 0, 0);
          ctx.restore();
          const tail = pts.slice(Math.max(0, this.activePrefixCount - 3)).concat(this.predictedPoints);
          drawStroke(ctx, { ...this.activeStroke, points: tail }, { isDarkPaper: theme.isDark });
        } else {
          const preview = this.predictedPoints.length > 0 ? { ...this.activeStroke, points: pts.concat(this.predictedPoints) } : this.activeStroke;
          drawStroke(ctx, preview, { isDarkPaper: theme.isDark });
        }
        ctx.restore();
      }
    }

    // Draft Frame preview (#31)
    if (this.frameDraft) {
      const pr = this.getPageRects()[this.frameDraft.pageIndex];
      if (pr) {
        const x = Math.min(this.frameDraft.x0, this.frameDraft.x1);
        const y = Math.min(this.frameDraft.y0, this.frameDraft.y1);
        const fw = Math.abs(this.frameDraft.x1 - this.frameDraft.x0);
        const fh = Math.abs(this.frameDraft.y1 - this.frameDraft.y0);
        ctx.save();
        ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.panX * this.dpr, this.panY * this.dpr);
        ctx.translate(pr.x, pr.y);
        ctx.fillStyle = `${this.prefs.activeColor || '#2563eb'}18`;
        ctx.strokeStyle = this.prefs.activeColor || '#2563eb';
        ctx.lineWidth = 2 / this.zoom;
        ctx.setLineDash([7 / this.zoom, 5 / this.zoom]);
        ctx.fillRect(x, y, fw, fh);
        ctx.strokeRect(x, y, fw, fh);
        ctx.restore();
      }
    }

    // Lasso polygon
    if (this.lassoPoly && this.lassoPoly.length > 1) {
      ctx.save();
      ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.panX * this.dpr, this.panY * this.dpr);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2 / this.zoom;
      ctx.setLineDash([6 / this.zoom, 5 / this.zoom]);
      ctx.beginPath();
      ctx.moveTo(this.lassoPoly[0].x, this.lassoPoly[0].y);
      for (let i = 1; i < this.lassoPoly.length; i++) ctx.lineTo(this.lassoPoly[i].x, this.lassoPoly[i].y);
      ctx.stroke();
      ctx.restore();
    }

    // Fading Laser Pointer trail (#30)
    if (this.laserTrail.length > 0) {
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      drawLaserTrail(ctx, this.laserTrail, performance.now());
      ctx.restore();
    }

    // Hover nib ring OR active dragging eraser ring
    const cursorPt = this.activeEraserCursor || this.hoverPoint;
    if (cursorPt && this.prefs) {
      const isEraser = Boolean(this.activeEraserCursor) || this.prefs.activeTool === 'eraser';
      const isHL = !isEraser && this.prefs.activeTool === 'highlighter';
      const radiusCss = isEraser
        ? Math.max(8, this.prefs.strokeSize * 2.2)
        : isHL
          ? Math.max(7, this.prefs.strokeSize * 1.45) * this.zoom
          : Math.max(2.5, this.prefs.strokeSize * 0.5 * this.zoom);
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.beginPath();
      ctx.arc(cursorPt.sx, cursorPt.sy, radiusCss, 0, Math.PI * 2);
      ctx.strokeStyle = isEraser ? 'rgba(220,38,38,0.85)' : isHL ? this.prefs.highlighterColor : this.prefs.activeColor;
      ctx.lineWidth = isEraser ? 1.8 : 1.4;
      ctx.stroke();
      ctx.restore();
    }
  }
}
