import { PAPER_THEMES } from './constants.js';
import { iconSvg, setIcon } from './icons.js';
import { drawPageStrokesLayered } from './inkEngine.js';
import { getPdfOutline, renderPdfPageImmediate } from './pdfService.js';
import { drawPaperTemplate } from './templates.js';

/**
 * Visual Page Grid & Drag-to-Reorder Navigator + PDF Outline Drawer (#32, #44).
 */
export class PageGridModal {
  constructor(callbacks) {
    this.cb = callbacks;
    this.modal = document.getElementById('pageGridModal');
    this.grid = document.getElementById('pageGridContainer');
    this.outlineWrap = document.getElementById('pageOutlineContainer');
    this.tabPages = document.getElementById('btnTabPages');
    this.tabOutline = document.getElementById('btnTabOutline');

    this.isOpen = false;
    this.mode = 'pages';
    this.dragSrcIndex = null;

    if (this.modal) {
      setIcon(document.getElementById('btnPageGridClose'), 'close', 18);
      setIcon(document.getElementById('btnPageGridAdd'), 'addPage', 18);
      setIcon(this.tabPages, 'grid', 17);
      setIcon(this.tabOutline, 'outline', 17);
      this.bindEvents();
    }
  }

  bindEvents() {
    document.getElementById('btnPageGridClose').addEventListener('click', () => this.close());
    document.getElementById('btnPageGridAdd').addEventListener('click', async () => {
      await this.cb.onAddPage();
      this.render();
    });
    this.tabPages.addEventListener('click', () => {
      this.mode = 'pages';
      this.tabPages.classList.add('active');
      this.tabOutline.classList.remove('active');
      this.grid.classList.remove('hidden');
      this.outlineWrap.classList.add('hidden');
      this.render();
    });
    this.tabOutline.addEventListener('click', () => {
      this.mode = 'outline';
      this.tabOutline.classList.add('active');
      this.tabPages.classList.remove('active');
      this.outlineWrap.classList.remove('hidden');
      this.grid.classList.add('hidden');
      this.renderOutline();
    });
  }

  open(note, currentPageIndex) {
    this.note = note;
    this.currentPageIndex = currentPageIndex;
    this.isOpen = true;
    this.mode = 'pages';
    this.tabPages.classList.add('active');
    this.tabOutline.classList.remove('active');
    this.grid.classList.remove('hidden');
    this.outlineWrap.classList.add('hidden');
    this.modal.classList.remove('hidden');
    this.render();
  }

  close() {
    this.isOpen = false;
    this.modal.classList.add('hidden');
  }

  async render() {
    if (!this.isOpen || !this.note) return;
    this.grid.innerHTML = '';
    const isDark = Boolean(PAPER_THEMES[this.note.paperTheme]?.isDark);

    for (let i = 0; i < this.note.pages.length; i++) {
      const page = this.note.pages[i];
      const card = document.createElement('div');
      card.className = 'page-tile' + (i === this.currentPageIndex ? ' active' : '');
      card.draggable = true;

      const thumb = document.createElement('canvas');
      const tw = 160;
      const th = Math.round((page.height / page.width) * tw);
      thumb.width = tw;
      thumb.height = th;
      const ctx = thumb.getContext('2d');
      ctx.scale(tw / page.width, tw / page.width);
      drawPaperTemplate(ctx, page.template, this.note.paperTheme, page.width, page.height);
      drawPageStrokesLayered(ctx, page.strokes || [], { isDarkPaper: isDark });
      card.appendChild(thumb);

      if (page.pdfBlobId) {
        renderPdfPageImmediate(page.pdfBlobId, page.pdfPageIndex, tw).then((pdfC) => {
          const pctx = thumb.getContext('2d');
          pctx.setTransform(tw / page.width, 0, 0, tw / page.width, 0, 0);
          drawPaperTemplate(pctx, page.template, this.note.paperTheme, page.width, page.height);
          pctx.drawImage(pdfC, 0, 0, page.width, page.height);
          drawPageStrokesLayered(pctx, page.strokes || [], { isDarkPaper: isDark });
        }).catch(() => {});
      }

      const num = document.createElement('span');
      num.className = 'page-tile-num';
      num.textContent = `${i + 1}`;
      card.appendChild(num);

      const tools = document.createElement('div');
      tools.className = 'page-tile-actions';

      const bm = document.createElement('button');
      bm.className = 'note-flag' + (page.bookmarked ? ' starred' : '');
      bm.innerHTML = iconSvg('bookmark', 12, Boolean(page.bookmarked));
      bm.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cb.onToggleBookmark(i);
        this.render();
      });
      tools.appendChild(bm);

      const dup = document.createElement('button');
      dup.className = 'note-flag';
      dup.innerHTML = iconSvg('copy', 12);
      dup.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cb.onDuplicatePage(i);
        this.render();
      });
      tools.appendChild(dup);

      if (this.note.pages.length > 1) {
        const del = document.createElement('button');
        del.className = 'note-flag';
        del.innerHTML = iconSvg('trash', 12);
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cb.onDeletePage(i);
          this.render();
        });
        tools.appendChild(del);
      }
      card.appendChild(tools);

      // Jump on tap
      card.addEventListener('click', () => {
        this.cb.onJumpToPage(i);
        this.close();
      });

      // Drag-to-reorder pages
      card.addEventListener('dragstart', () => {
        this.dragSrcIndex = i;
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
      card.addEventListener('dragover', (e) => e.preventDefault());
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        if (this.dragSrcIndex !== null && this.dragSrcIndex !== i) {
          this.cb.onReorderPages(this.dragSrcIndex, i);
          this.dragSrcIndex = null;
          this.render();
        }
      });

      this.grid.appendChild(card);
    }
  }

  async renderOutline() {
    this.outlineWrap.innerHTML = '';
    const pdfPage = this.note?.pages?.find((p) => p.pdfBlobId);
    if (!pdfPage) return;
    const outline = await getPdfOutline(pdfPage.pdfBlobId);
    for (const item of outline) {
      const idx = this.note.pages.findIndex(
        (p) => p.pdfBlobId === pdfPage.pdfBlobId && p.pdfPageIndex === item.pageNumber
      );
      if (idx < 0) continue;
      const tile = document.createElement('button');
      tile.className = 'outline-item';
      tile.style.marginLeft = `${Math.min(3, item.depth) * 14}px`;
      tile.innerHTML = `<span class="outline-dot"></span><span class="outline-page-num">${idx + 1}</span>`;
      tile.addEventListener('click', () => {
        this.cb.onJumpToPage(idx);
        this.close();
      });
      this.outlineWrap.appendChild(tile);
    }
  }
}
