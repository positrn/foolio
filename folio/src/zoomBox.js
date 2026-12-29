import { setIcon } from './icons.js';
import { drawPageStrokesLayered, drawStroke } from './inkEngine.js';
import { drawPaperTemplate } from './templates.js';
import { PAPER_THEMES } from './constants.js';

/**
 * Auto-advancing Zoom Box writing loupe (GoodNotes / Notability style, #27).
 * Write large inside the bottom magnified strip while strokes commit cleanly onto the real page.
 */
export class ZoomBox {
  constructor(callbacks) {
    this.cb = callbacks;
    this.panel = document.getElementById('zoomBoxPanel');
    this.canvas = document.getElementById('zoomBoxCanvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    this.visible = false;
    this.pageIndex = 0;
    this.boxX = 72;
    this.boxY = 120;
    this.boxW = 300;
    this.boxH = 105;

    this.isDrawing = false;
    this.liveStroke = null;

    if (this.panel) {
      setIcon(document.getElementById('btnZoomBoxAdvance'), 'arrowRight', 16);
      setIcon(document.getElementById('btnZoomBoxReturn'), 'cornerReturn', 16);
      setIcon(document.getElementById('btnZoomBoxClose'), 'close', 16);
      this.bindEvents();
    }
  }

  bindEvents() {
    document.getElementById('btnZoomBoxClose').addEventListener('click', () => this.hide());
    document.getElementById('btnZoomBoxAdvance').addEventListener('click', () => {
      const note = this.cb.getNote();
      const page = note?.pages?.[this.pageIndex];
      if (!page) return;
      this.boxX += this.boxW * 0.68;
      if (this.boxX + this.boxW > page.width - 20) {
        this.boxX = 72;
        this.boxY = Math.min(page.height - this.boxH - 20, this.boxY + this.boxH * 0.85);
      }
      this.render();
    });
    document.getElementById('btnZoomBoxReturn').addEventListener('click', () => {
      const note = this.cb.getNote();
      const page = note?.pages?.[this.pageIndex];
      if (!page) return;
      this.boxX = 72;
      this.boxY = Math.min(page.height - this.boxH - 20, this.boxY + this.boxH * 0.85);
      this.render();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const note = this.cb.getNote();
      const prefs = this.cb.getPrefs();
      if (!note || !prefs) return;
      const pt = this.clientToPage(e);
      this.isDrawing = true;
      this.canvas.setPointerCapture?.(e.pointerId);
      const tool = prefs.activeTool === 'eraser' || prefs.activeTool === 'lasso' || prefs.activeTool === 'laser' || prefs.activeTool === 'frame'
        ? (prefs.previousDrawTool || 'pen')
        : prefs.activeTool;
      this.liveStroke = {
        id: `st_zb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        tool,
        color: tool === 'highlighter' ? prefs.highlighterColor : prefs.activeColor,
        size: prefs.strokeSize,
        lineStyle: prefs.lineStyle || 'solid',
        points: [{ x: pt.x, y: pt.y, p: e.pressure > 0 ? e.pressure : 0.5, tx: e.tiltX || 0, ty: e.tiltY || 0, t: Math.round(e.timeStamp || performance.now()) }],
        bbox: null,
        audio: null,
      };
      this.render();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.isDrawing || !this.liveStroke) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ce of events) {
        const pt = this.clientToPage(ce);
        this.liveStroke.points.push({ x: pt.x, y: pt.y, p: ce.pressure > 0 ? ce.pressure : 0.5, tx: ce.tiltX || 0, ty: ce.tiltY || 0, t: Math.round(ce.timeStamp || performance.now()) });
      }
      this.render();
    });

    const end = () => {
      if (!this.isDrawing || !this.liveStroke) return;
      this.isDrawing = false;
      const committed = this.liveStroke;
      this.liveStroke = null;
      this.cb.onCommitStroke(this.pageIndex, committed);
      this.render();
    };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
  }

  clientToPage(e) {
    const rect = this.canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    return {
      x: this.boxX + nx * this.boxW,
      y: this.boxY + ny * this.boxH,
    };
  }

  toggle() {
    if (this.visible) this.hide();
    else this.show();
    return this.visible;
  }

  show() {
    this.visible = true;
    this.pageIndex = this.cb.getCurrentPageIndex();
    this.panel.classList.remove('hidden');
    this.render();
  }

  hide() {
    this.visible = false;
    this.panel.classList.add('hidden');
  }

  render() {
    if (!this.visible || !this.canvas || !this.ctx) return;
    const note = this.cb.getNote();
    const page = note?.pages?.[this.pageIndex];
    if (!page) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    const scaleX = w / this.boxW;
    const scaleY = h / this.boxH;
    const scale = Math.min(scaleX, scaleY);
    this.boxH = h / Math.max(0.01, scale);

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-this.boxX, -this.boxY);

    const theme = PAPER_THEMES[note.paperTheme] || PAPER_THEMES.white;
    drawPaperTemplate(ctx, page.template, note.paperTheme, page.width, page.height);
    drawPageStrokesLayered(ctx, page.strokes || [], { isDarkPaper: theme.isDark });
    if (this.liveStroke) {
      drawStroke(ctx, this.liveStroke, { isDarkPaper: theme.isDark });
    }
    ctx.restore();
  }
}
