import { BADGE_COLORS } from './constants.js';
import { iconSvg, setIcon } from './icons.js';

/**
 * Calm, airy GoodNotes / Apple Notes-inspired Home Library start page (zero typed text).
 * Shown immediately on launch so users always have a clear starting point.
 */
export class HomeView {
  constructor(callbacks) {
    this.cb = callbacks;
    this.root = document.getElementById('homeView');
    this.grid = document.getElementById('homeGrid');
    this.badgeStrip = document.getElementById('homeBadgeStrip');
    this.notebookStrip = document.getElementById('homeNotebookStrip');
    this.storageFill = document.getElementById('homeStorageFill');

    this.filter = 'all';
    this.badgeColorFilter = null;
    this.notebookFilter = null;
    this.tagFilter = null;
    this.isOpen = true;

    this.initIcons();
    this.bindEvents();
  }

  initIcons() {
    setIcon(document.getElementById('homeFilterAll'), 'grid', 17);
    setIcon(document.getElementById('homeFilterStarred'), 'star', 17);
    setIcon(document.getElementById('homeFilterPdf'), 'pdf', 17);
    setIcon(document.getElementById('homeFilterAudio'), 'mic', 17);
    setIcon(document.getElementById('homeFilterLinked'), 'portal', 17);
    setIcon(document.getElementById('homeFilterTrash'), 'trash', 17);

    setIcon(document.getElementById('homeBtnGraph'), 'graph', 18);
    setIcon(document.getElementById('homeBtnPdf'), 'pdf', 18);
    setIcon(document.getElementById('homeBtnNew'), 'plus', 19);

    setIcon(document.getElementById('homeBtnVaultExport'), 'download', 17);
    setIcon(document.getElementById('homeBtnVaultImport'), 'upload', 17);
    const syncBtn = document.getElementById('homeBtnFolderSync');
    if (syncBtn) {
      setIcon(syncBtn, 'folderSync', 17);
      if (!window.showDirectoryPicker) syncBtn.classList.add('hidden');
    }
    setIcon(document.getElementById('homeBtnTheme'), 'sunMoon', 17);
    this.renderBadgeFilters();
  }

  renderBadgeFilters() {
    if (!this.badgeStrip) return;
    this.badgeStrip.innerHTML = '';
    for (const color of BADGE_COLORS) {
      const btn = document.createElement('button');
      btn.className = 'badge-filter-dot' + (this.badgeColorFilter === color ? ' active' : '');
      btn.style.background = color;
      btn.setAttribute('aria-label', 'Filter color');
      btn.addEventListener('click', () => {
        this.badgeColorFilter = this.badgeColorFilter === color ? null : color;
        this.renderBadgeFilters();
        this.cb.onRequestRefresh();
      });
      this.badgeStrip.appendChild(btn);
    }
  }

  renderNotebookAndTagStrip(notebooks = [], tags = []) {
    if (!this.notebookStrip) return;
    this.notebookStrip.innerHTML = '';

    const addNb = document.createElement('button');
    addNb.className = 'mini-strip-btn';
    addNb.title = 'New Notebook';
    addNb.innerHTML = `${iconSvg('notebook', 13)}${iconSvg('plus', 11)}`;
    addNb.addEventListener('click', () => this.cb.onCreateNotebook());
    this.notebookStrip.appendChild(addNb);

    for (const nb of notebooks) {
      const chip = document.createElement('button');
      chip.className = 'mini-strip-btn' + (this.notebookFilter === nb.id ? ' active' : '');
      chip.style.borderColor = nb.color;
      chip.style.color = nb.color;
      chip.innerHTML = iconSvg(nb.icon || 'book', 14);
      chip.addEventListener('click', () => {
        this.notebookFilter = this.notebookFilter === nb.id ? null : nb.id;
        this.cb.onRequestRefresh();
      });
      this.notebookStrip.appendChild(chip);
    }

    for (const tg of tags) {
      const chip = document.createElement('button');
      chip.className = 'mini-strip-btn tag-chip' + (this.tagFilter === tg.id ? ' active' : '');
      if (tg.dataUrl) {
        const img = document.createElement('img');
        img.src = tg.dataUrl;
        img.alt = '';
        chip.appendChild(img);
      } else {
        chip.innerHTML = iconSvg('tagStamp', 13);
      }
      chip.addEventListener('click', () => {
        this.tagFilter = this.tagFilter === tg.id ? null : tg.id;
        this.cb.onRequestRefresh();
      });
      this.notebookStrip.appendChild(chip);
    }
  }

  bindEvents() {
    document.getElementById('homeBtnNew').addEventListener('click', () => this.cb.onNewNote(this.notebookFilter));
    document.getElementById('homeBtnPdf').addEventListener('click', () => this.cb.onImportPdf());
    document.getElementById('homeBtnGraph').addEventListener('click', () => this.cb.onOpenGraph());

    document.getElementById('homeBtnVaultExport').addEventListener('click', () => this.cb.onExportVault());
    document.getElementById('homeBtnVaultImport').addEventListener('click', () => this.cb.onImportVault());
    document.getElementById('homeBtnFolderSync')?.addEventListener('click', () => this.cb.onFolderSync?.());
    document.getElementById('homeBtnTheme').addEventListener('click', () => this.cb.onToggleTheme());

    document.querySelectorAll('#homeFilters .filter-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#homeFilters .filter-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        this.filter = chip.dataset.filter;
        this.cb.onRequestRefresh();
      });
    });
  }

  show() {
    this.isOpen = true;
    this.root.classList.remove('hidden');
    document.getElementById('app').classList.add('home-active');
    this.cb.onRequestRefresh();
  }

  hide() {
    this.isOpen = false;
    this.root.classList.add('hidden');
    document.getElementById('app').classList.remove('home-active');
  }

  updateStorageMeter(ratio) {
    if (this.storageFill) {
      this.storageFill.style.width = `${Math.max(4, Math.round((ratio || 0) * 100))}%`;
    }
  }

  render(notes, activeNoteId, trashedNotes = [], notebooks = [], tags = []) {
    if (!this.isOpen || !this.grid) return;
    this.renderNotebookAndTagStrip(notebooks, tags);

    const isTrash = this.filter === 'trash';
    const source = isTrash ? trashedNotes : notes;

    const filtered = source.filter((n) => {
      if (this.badgeColorFilter && n.badgeColor !== this.badgeColorFilter) return false;
      if (!isTrash && this.notebookFilter && n.notebookId !== this.notebookFilter) return false;
      if (!isTrash && this.tagFilter && !(n.tagIds || []).includes(this.tagFilter)) return false;
      if (this.filter === 'starred') return n.starred;
      if (this.filter === 'pdf') return n.pages.some((p) => p.pdfBlobId);
      if (this.filter === 'audio') return Boolean(n.audioBlobId || n.audioClips?.length);
      if (this.filter === 'linked') {
        const hasOut = n.portals && n.portals.length > 0;
        const hasIn = notes.some((other) => other.id !== n.id && other.portals?.some((pt) => pt.targetNoteId === n.id));
        return hasOut || hasIn;
      }
      return true;
    });

    this.grid.innerHTML = '';

    // Clear, unmistakable starter tiles when not in Trash
    if (!isTrash && this.filter === 'all' && !this.badgeColorFilter && !this.tagFilter) {
      const newCard = document.createElement('button');
      newCard.className = 'home-card home-starter-card primary';
      newCard.setAttribute('aria-label', 'New Note');
      newCard.innerHTML = `<span class="starter-icon">${iconSvg('plus', 32)}</span>`;
      newCard.addEventListener('click', () => this.cb.onNewNote(this.notebookFilter));
      this.grid.appendChild(newCard);

      const pdfCard = document.createElement('button');
      pdfCard.className = 'home-card home-starter-card';
      pdfCard.setAttribute('aria-label', 'Import PDF');
      pdfCard.innerHTML = `<span class="starter-icon">${iconSvg('pdf', 28)}</span>`;
      pdfCard.addEventListener('click', () => this.cb.onImportPdf());
      this.grid.appendChild(pdfCard);
    }

    for (const note of filtered) {
      const card = document.createElement('div');
      card.className = 'home-card note-card' + (!isTrash && note.id === activeNoteId ? ' active' : '');

      if (note.thumbnailDataUrl) {
        const img = document.createElement('img');
        img.className = 'note-card-thumb';
        img.src = note.thumbnailDataUrl;
        img.alt = '';
        card.appendChild(img);
      }

      const top = document.createElement('div');
      top.className = 'note-card-top';

      const badge = document.createElement('span');
      badge.className = 'note-card-badge';
      badge.style.background = note.badgeColor || '#2563eb';
      badge.innerHTML = iconSvg(note.badgeIcon || 'file', 14);
      top.appendChild(badge);

      const flags = document.createElement('div');
      flags.className = 'note-card-flags';
      if (note.starred && !isTrash) {
        const f = document.createElement('span');
        f.className = 'note-flag starred';
        f.innerHTML = iconSvg('star', 12, true);
        flags.appendChild(f);
      }
      if (note.pages.some((p) => p.pdfBlobId)) {
        const f = document.createElement('span');
        f.className = 'note-flag';
        f.innerHTML = iconSvg('pdf', 12);
        flags.appendChild(f);
      }
      if (note.audioBlobId || note.audioClips?.length) {
        const f = document.createElement('span');
        f.className = 'note-flag';
        f.innerHTML = iconSvg('mic', 12);
        flags.appendChild(f);
      }
      top.appendChild(flags);
      card.appendChild(top);

      const bottom = document.createElement('div');
      bottom.className = 'note-card-bottom';

      const pagesPill = document.createElement('span');
      pagesPill.className = 'note-page-dots';
      pagesPill.textContent = `${note.pages.length}`;
      bottom.appendChild(pagesPill);

      if (isTrash) {
        const btns = document.createElement('div');
        btns.style.display = 'flex';
        btns.style.gap = '4px';
        const resBtn = document.createElement('button');
        resBtn.className = 'note-card-delete';
        resBtn.style.opacity = '1';
        resBtn.innerHTML = iconSvg('trashRestore', 13);
        resBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cb.onRestoreNote(note.id);
        });
        const permBtn = document.createElement('button');
        permBtn.className = 'note-card-delete';
        permBtn.style.opacity = '1';
        permBtn.innerHTML = iconSvg('trash', 13);
        permBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cb.onPermanentDeleteNote(note.id);
        });
        btns.appendChild(resBtn);
        btns.appendChild(permBtn);
        bottom.appendChild(btns);
      } else if (notes.length > 1) {
        const delBtn = document.createElement('button');
        delBtn.className = 'note-card-delete';
        delBtn.setAttribute('aria-label', 'Move to Trash');
        delBtn.innerHTML = iconSvg('trash', 13);
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cb.onDeleteNote(note.id);
        });
        bottom.appendChild(delBtn);
      }

      card.appendChild(bottom);

      if (!isTrash) {
        card.addEventListener('click', () => this.cb.onSelectNote(note.id));
      }

      this.grid.appendChild(card);
    }
  }
}
