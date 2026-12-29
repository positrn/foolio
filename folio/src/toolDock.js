import { DEFAULT_FAVORITE_PENS, DEFAULT_TOOL_SETTINGS, HIGHLIGHTER_PALETTE, INK_PALETTE } from './constants.js';
import { iconSvg, setIcon } from './icons.js';

const ERASER_MODES = ['whole', 'slice', 'highlighter'];
const LINE_STYLES = ['solid', 'dashed', 'dotted'];
const DRAW_TOOLS = new Set(['ballpoint', 'pen', 'fountain', 'brush', 'pencil', 'highlighter']);

/**
 * Calm, minimalist PencilKit Tool Dock:
 * Shows only 6 primary tools + 1 active ink color dot (or eraser toggle) + collapse chevron.
 * Extra brushes, stroke widths, dashed/dotted, shape snap/fill, colors, and favorites open in #inkPopover.
 */
export class ToolDock {
  constructor(prefs, callbacks) {
    this.prefs = prefs;
    this.cb = callbacks;
    this.dock = document.getElementById('toolDock');
    this.inkPopover = document.getElementById('inkPopover');
    this.btnInkMenu = document.getElementById('btnInkMenu');
    this.inkDotFill = document.getElementById('inkDotFill');
    this.dragGrip = document.getElementById('btnDockGrip');
    this.swatchContainer = document.getElementById('colorSwatches');
    this.favContainer = document.getElementById('favoritePens');
    this.btnLineStyle = document.getElementById('btnLineStyle');
    this.btnShapeSnap = document.getElementById('btnShapeSnap');
    this.btnShapeFill = document.getElementById('btnShapeFill');
    this.btnEraserMode = document.getElementById('btnEraserMode');
    this.btnAutoReturn = document.getElementById('btnAutoDeselectEraser');
    this.btnCollapse = document.getElementById('btnDockCollapse');
    this.inputCustomColor = document.getElementById('inputCustomColor');

    if (!this.prefs.toolSettings) {
      this.prefs.toolSettings = Object.fromEntries(Object.entries(DEFAULT_TOOL_SETTINGS).map(([k, v]) => [k, { ...v }]));
    }
    for (const k of Object.keys(DEFAULT_TOOL_SETTINGS)) {
      if (!this.prefs.toolSettings[k]) this.prefs.toolSettings[k] = { ...DEFAULT_TOOL_SETTINGS[k] };
    }
    if (!Array.isArray(this.prefs.favoritePens) || this.prefs.favoritePens.length < 4) {
      this.prefs.favoritePens = DEFAULT_FAVORITE_PENS.map((f) => ({ ...f }));
    }
    if (!this.prefs.eraserMode) this.prefs.eraserMode = 'whole';
    if (!this.prefs.lineStyle) this.prefs.lineStyle = 'solid';
    if (!this.prefs.dockEdge) this.prefs.dockEdge = 'bottom';

    this.collapsed = false;
    this.initIcons();
    this.applyDockEdge(this.prefs.dockEdge);
    this.bindEvents();
    this.applyToolMemoryToActive();
    this.syncUI();
  }

  initIcons() {
    setIcon(this.dragGrip, 'grip', 14);
    setIcon(document.getElementById('toolPen'), 'pen', 20);
    setIcon(document.getElementById('toolFountain'), 'fountain', 20);
    setIcon(document.getElementById('toolPencil'), 'pencil', 20);
    setIcon(document.getElementById('toolHighlighter'), 'highlighter', 20);
    setIcon(document.getElementById('toolEraser'), 'eraser', 20);
    setIcon(document.getElementById('toolLasso'), 'lasso', 20);

    // Extra brushes inside #inkPopover
    setIcon(document.getElementById('toolBallpoint'), 'ballpoint', 19);
    setIcon(document.getElementById('toolBrush'), 'brush', 19);
    setIcon(document.getElementById('toolLaser'), 'laser', 19);
    setIcon(document.getElementById('toolFrame'), 'frame', 19);

    setIcon(this.btnShapeSnap, 'shapeSnap', 16);
    setIcon(this.btnShapeFill, 'shapeFill', 16);
    setIcon(this.btnAutoReturn, 'autoReturn', 16);
    setIcon(this.btnCollapse, 'chevronDown', 16);
  }

  applyDockEdge(edge) {
    this.prefs.dockEdge = edge;
    this.dock.classList.remove('edge-bottom', 'edge-top', 'edge-left', 'edge-right');
    this.dock.classList.add(`edge-${edge}`);
  }

  selectTool(tool) {
    if (DRAW_TOOLS.has(tool)) this.prefs.previousDrawTool = tool;
    this.prefs.activeTool = tool;
    this.applyToolMemoryToActive();
    this.syncUI();
    this.cb.onPrefsChanged(this.prefs);
  }

  cycleFavoritePen(step = 1) {
    const favs = this.prefs.favoritePens;
    if (!favs.length) return;
    const activeCol = this.prefs.activeTool === 'highlighter' ? this.prefs.highlighterColor : this.prefs.activeColor;
    const curIdx = favs.findIndex((f) => f.tool === this.prefs.activeTool && f.color.toLowerCase() === activeCol.toLowerCase());
    this.applyFavorite((curIdx + step + favs.length) % favs.length);
  }

  applyFavorite(idx) {
    const f = this.prefs.favoritePens[idx];
    if (!f) return;
    this.prefs.activeTool = f.tool;
    this.prefs.previousDrawTool = f.tool;
    this.prefs.strokeSize = f.size;
    this.prefs.lineStyle = f.lineStyle || 'solid';
    if (f.tool === 'highlighter') this.prefs.highlighterColor = f.color;
    else this.prefs.activeColor = f.color;
    this.persistCurrentIntoToolMemory();
    this.syncUI();
    this.cb.onPrefsChanged(this.prefs);
  }

  saveCurrentToFavorite(idx) {
    const tool = DRAW_TOOLS.has(this.prefs.activeTool) ? this.prefs.activeTool : (this.prefs.previousDrawTool || 'pen');
    this.prefs.favoritePens[idx] = {
      tool,
      color: tool === 'highlighter' ? this.prefs.highlighterColor : this.prefs.activeColor,
      size: this.prefs.strokeSize,
      lineStyle: this.prefs.lineStyle || 'solid',
    };
    this.renderFavorites();
    this.cb.onPrefsChanged(this.prefs);
    this.cb.onFlashToast?.('check');
  }

  applyToolMemoryToActive() {
    const tool = this.prefs.activeTool;
    const mem = this.prefs.toolSettings?.[tool];
    if (!mem) return;
    this.prefs.strokeSize = mem.size;
    if (tool === 'highlighter') this.prefs.highlighterColor = mem.color;
    else this.prefs.activeColor = mem.color;
  }

  persistCurrentIntoToolMemory() {
    const tool = this.prefs.activeTool;
    if (!this.prefs.toolSettings[tool]) return;
    this.prefs.toolSettings[tool].size = this.prefs.strokeSize;
    this.prefs.toolSettings[tool].color =
      tool === 'highlighter' ? this.prefs.highlighterColor : this.prefs.activeColor;
  }

  bindEvents() {
    let dragging = false;
    this.dragGrip?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      this.dragGrip.setPointerCapture?.(e.pointerId);
    });
    this.dragGrip?.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      const dists = [
        ['bottom', window.innerHeight - e.clientY],
        ['top', e.clientY],
        ['left', e.clientX],
        ['right', window.innerWidth - e.clientX],
      ].sort((a, b) => a[1] - b[1]);
      this.applyDockEdge(dists[0][0]);
      this.cb.onPrefsChanged(this.prefs);
    });

    // Primary dock + extra brush popover tools share same click handler
    document.querySelectorAll('#dockTools .tool-btn, #extraBrushes .tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.collapsed) {
          this.collapsed = false;
          this.dock.classList.remove('collapsed');
          setIcon(this.btnCollapse, 'chevronDown', 16);
        }
        this.selectTool(btn.dataset.tool);
        if (btn.closest('#extraBrushes')) {
          this.inkPopover?.classList.add('hidden');
        }
      });
    });

    // Toggle #inkPopover from the compact color dot button
    this.btnInkMenu?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = this.inkPopover.classList.contains('hidden');
      this.cb.onBeforeOpenPopover?.();
      if (willOpen) {
        this.syncUI();
        this.inkPopover.classList.remove('hidden');
      }
    });

    this.btnLineStyle?.addEventListener('click', () => {
      const idx = LINE_STYLES.indexOf(this.prefs.lineStyle || 'solid');
      this.prefs.lineStyle = LINE_STYLES[(idx + 1) % LINE_STYLES.length];
      this.syncUI();
      this.cb.onPrefsChanged(this.prefs);
    });

    this.btnShapeSnap.addEventListener('click', () => {
      this.prefs.shapeSnap = !this.prefs.shapeSnap;
      this.syncUI();
      this.cb.onPrefsChanged(this.prefs);
    });

    this.btnShapeFill?.addEventListener('click', () => {
      this.prefs.shapeFill = !this.prefs.shapeFill;
      this.syncUI();
      this.cb.onPrefsChanged(this.prefs);
    });

    this.btnEraserMode.addEventListener('click', () => {
      const idx = ERASER_MODES.indexOf(this.prefs.eraserMode || 'whole');
      this.prefs.eraserMode = ERASER_MODES[(idx + 1) % ERASER_MODES.length];
      this.syncUI();
      this.cb.onPrefsChanged(this.prefs);
    });

    this.btnAutoReturn.addEventListener('click', () => {
      this.prefs.autoDeselectEraser = !this.prefs.autoDeselectEraser;
      this.syncUI();
      this.cb.onPrefsChanged(this.prefs);
    });

    document.querySelectorAll('#widthPresets .width-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        this.prefs.strokeSize = parseFloat(dot.dataset.size);
        this.persistCurrentIntoToolMemory();
        this.syncUI();
        this.cb.onPrefsChanged(this.prefs);
      });
    });

    this.inputCustomColor.addEventListener('input', (e) => {
      const hex = e.target.value;
      if (this.prefs.activeTool === 'highlighter') this.prefs.highlighterColor = hex;
      else this.prefs.activeColor = hex;
      this.persistCurrentIntoToolMemory();
      this.syncUI();
      this.cb.onPrefsChanged(this.prefs);
    });

    this.btnCollapse.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.inkPopover?.classList.add('hidden');
      this.dock.classList.toggle('collapsed', this.collapsed);
      setIcon(this.btnCollapse, this.collapsed ? 'chevronUp' : 'chevronDown', 16);
    });
  }

  renderFavorites() {
    if (!this.favContainer) return;
    this.favContainer.innerHTML = '';
    this.prefs.favoritePens.forEach((fav, idx) => {
      const btn = document.createElement('button');
      const curCol = fav.tool === 'highlighter' ? this.prefs.highlighterColor : this.prefs.activeColor;
      const isMatch = fav.tool === this.prefs.activeTool && fav.color.toLowerCase() === curCol.toLowerCase() && Math.abs(fav.size - this.prefs.strokeSize) < 0.3;
      btn.className = 'fav-pen-btn' + (isMatch ? ' active' : '');
      btn.style.setProperty('--fav-color', fav.color);
      btn.innerHTML = iconSvg(fav.tool, 14);
      btn.title = 'Tap to use • Hold / Right-click to save';

      let holdTimer = null;
      btn.addEventListener('pointerdown', () => {
        holdTimer = setTimeout(() => { holdTimer = null; this.saveCurrentToFavorite(idx); }, 550);
      });
      btn.addEventListener('pointerup', () => {
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; this.applyFavorite(idx); }
      });
      btn.addEventListener('pointerleave', () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } });
      btn.addEventListener('contextmenu', (e) => { e.preventDefault(); this.saveCurrentToFavorite(idx); });
      this.favContainer.appendChild(btn);
    });
  }

  renderSwatches() {
    const isHL = this.prefs.activeTool === 'highlighter';
    const palette = isHL ? HIGHLIGHTER_PALETTE : INK_PALETTE;
    const current = isHL ? this.prefs.highlighterColor : this.prefs.activeColor;

    this.swatchContainer.innerHTML = '';
    for (const color of palette) {
      const dot = document.createElement('button');
      dot.className = 'color-dot' + (current.toLowerCase() === color.toLowerCase() ? ' active' : '');
      dot.style.background = color;
      dot.setAttribute('aria-label', color);
      dot.addEventListener('click', () => {
        if (isHL) this.prefs.highlighterColor = color;
        else this.prefs.activeColor = color;
        this.persistCurrentIntoToolMemory();
        this.syncUI();
        this.cb.onPrefsChanged(this.prefs);
      });
      this.swatchContainer.appendChild(dot);
    }
    this.inputCustomColor.value = current;
  }

  syncUI() {
    const tool = this.prefs.activeTool;
    const isEraser = tool === 'eraser';
    const isDraw = DRAW_TOOLS.has(tool);
    const activeColor = tool === 'highlighter' ? this.prefs.highlighterColor : this.prefs.activeColor;

    document.querySelectorAll('#dockTools .tool-btn, #extraBrushes .tool-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    });

    if (this.inkDotFill) {
      this.inkDotFill.style.background = activeColor;
    }
    this.btnInkMenu?.classList.toggle('hidden', isEraser);
    this.btnEraserMode.classList.toggle('hidden', !isEraser);
    this.btnAutoReturn.classList.toggle('hidden', !isEraser);

    const eMode = this.prefs.eraserMode || 'whole';
    const eIcon = eMode === 'slice' ? 'eraserSlice' : eMode === 'highlighter' ? 'eraserHighlighter' : 'eraserWhole';
    setIcon(this.btnEraserMode, eIcon, 16);
    this.btnEraserMode.classList.toggle('active', eMode !== 'whole');
    this.btnAutoReturn.classList.toggle('active', Boolean(this.prefs.autoDeselectEraser));

    if (this.btnLineStyle) {
      const ls = this.prefs.lineStyle || 'solid';
      setIcon(this.btnLineStyle, ls === 'dashed' ? 'lineDashed' : ls === 'dotted' ? 'lineDotted' : 'lineSolid', 16);
      this.btnLineStyle.classList.toggle('active', ls !== 'solid');
    }

    this.btnShapeSnap.classList.toggle('active', this.prefs.shapeSnap);
    if (this.btnShapeFill) this.btnShapeFill.classList.toggle('active', Boolean(this.prefs.shapeFill));

    document.querySelectorAll('#widthPresets .width-dot').forEach((dot) => {
      dot.classList.toggle('active', Math.abs(parseFloat(dot.dataset.size) - this.prefs.strokeSize) < 0.2);
    });

    if (isDraw || tool === 'frame' || tool === 'lasso') {
      this.renderSwatches();
    }
    this.renderFavorites();
  }
}
