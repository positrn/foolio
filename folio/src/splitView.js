import { PAPER_THEMES } from './constants.js';
import { setIcon } from './icons.js';
import { drawPageFrames, drawPageStrokesLayered } from './inkEngine.js';
import { renderPdfPageImmediate } from './pdfService.js';
import { drawPaperTemplate } from './templates.js';

/**
 * Side-by-side Split View reference pane for viewing another note or PDF page while sketching (#34).
 */
export class SplitView {
  constructor(callbacks) {
    this.cb = callbacks;
    this.pane = document.getElementById('splitPane');
    this.canvas = document.getElementById('splitCanvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.pageLabel = document.getElementById('splitPageCounter');
    this.isOpen = false;
    this.note = null;
    this.pageIndex = 0;

    if (this.pane) {
      setIcon(document.getElementById('btnSplitPrev'), 'back', 16);
      setIcon(document.getElementById('btnSplitNext'), 'forward', 16);
      setIcon(document.getElementById('btnSplitClose'), 'close', 16);
      this.bindEvents();
    }
  }

  bindEvents() {
    document.getElementById('btnSplitClose').addEventListener('click', () => this.close());
    document.getElementById('btnSplitPrev').addEventListener('click', () => {
      if (!this.note || this.pageIndex <= 0) return;
      this.pageIndex--;
      this.render();
    });
    document.getElementById('btnSplitNext').addEventListener('click', () => {
      if (!this.note || this.pageIndex >= this.note.pages.length - 1) return;
      this.pageIndex++;
      this.render();
    });
  }

  toggle(notes, activeNoteId) {
    if (this.isOpen) {
      this.close();
      return;
    }
    const target = notes.find((n) => n.id !== activeNoteId) || notes[0];
    if (!target) return;
    this.open(target);
  }

  open(note) {
    this.note = note;
    this.pageIndex = 0;
    this.isOpen = true;
    document.getElementById('app').classList.add('split-active');
    this.pane.classList.remove('hidden');
    this.render();
  }

  close() {
    this.isOpen = false;
    document.getElementById('app').classList.remove('split-active');
    this.pane.classList.add('hidden');
  }

  async render() {
    if (!this.isOpen || !this.note || !this.canvas || !this.ctx) return;
    const page = this.note.pages[this.pageIndex];
    if (!page) return;
    this.pageLabel.textContent = `${this.pageIndex + 1}/${this.note.pages.length}`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const wrapW = Math.max(240, this.pane.clientWidth - 24);
    const scale = wrapW / page.width;
    this.canvas.width = Math.floor(wrapW * dpr);
    this.canvas.height = Math.floor(page.height * scale * dpr);
    this.canvas.style.width = `${wrapW}px`;
    this.canvas.style.height = `${Math.floor(page.height * scale)}px`;

    const ctx = this.ctx;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    const theme = PAPER_THEMES[this.note.paperTheme] || PAPER_THEMES.white;
    drawPaperTemplate(ctx, page.template, this.note.paperTheme, page.width, page.height);
    if (page.pdfBlobId) {
      try {
        const pdfC = await renderPdfPageImmediate(page.pdfBlobId, page.pdfPageIndex, Math.floor(wrapW * dpr));
        ctx.drawImage(pdfC, 0, 0, page.width, page.height);
      } catch (_) {}
    }
    drawPageFrames(ctx, (this.note.frames || []).filter((f) => f.pageIndex === this.pageIndex), theme.isDark);
    drawPageStrokesLayered(ctx, page.strokes || [], { isDarkPaper: theme.isDark });
  }
}
