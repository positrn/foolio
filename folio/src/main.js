import {
  BADGE_COLORS,
  BADGE_ICONS,
  PAGE_LAYOUTS,
  PAPER_TEMPLATES,
  PAPER_THEMES,
} from './constants.js';
import {
  createBlankPage,
  createEmptyNote,
  deleteSticker,
  getAllCustomTemplates,
  getAllNotebooks,
  getAllNotes,
  getAllStickers,
  getAllTags,
  getStorageEstimate,
  getTrashedNotes,
  loadPrefs,
  purgeExpiredTrash,
  requestPersistentStorage,
  restoreNote,
  saveBlob,
  saveCustomTemplate,
  saveNotebook,
  saveNote,
  savePref,
  saveSticker,
  saveTag,
  seedInitialNotesIfEmpty,
  softDeleteNote,
  deleteNote as permanentDeleteNote,
  uid,
} from './db.js';
import { iconSvg, setIcon } from './icons.js';
import { renderNoteThumbnail } from './inkEngine.js';
import { getPdfTextLines, importPdfFile, renderPdfPageCached, renderPdfPageImmediate } from './pdfService.js';
import { templateSvgPreview } from './templates.js';
import { AudioService } from './audioService.js';
import { CanvasWorkspace } from './canvasWorkspace.js';
import { GraphView } from './graphView.js';
import { HomeView } from './homeView.js';
import { PageGridModal } from './pageGridModal.js';
import { RulerTool } from './rulerTool.js';
import { SplitView } from './splitView.js';
import { StickersDrawer } from './stickersDrawer.js';
import { ToolDock } from './toolDock.js';
import { ZoomBox } from './zoomBox.js';
import {
  exportNoteExcalidraw,
  exportNotePdf,
  exportNotePng,
  exportNoteSvg,
  exportOpenVault,
  importOpenVault,
  syncVaultToLocalFolder,
} from './exportService.js';

let notes = [];
let trashedNotes = [];
let notebooks = [];
let stickers = [];
let tags = [];
let customTemplates = [];
let activeNote = null;
let prefs = null;
let templateScopeAll = true;

const navHistory = [];
let navIndex = -1;

let workspace, toolDock, homeView, audioService, graphView, ruler, zoomBox, pageGrid, stickersDrawer, splitView;
let toastTimer = null;

async function boot() {
  await requestPersistentStorage();
  await purgeExpiredTrash();
  prefs = await loadPrefs();
  applyUiTheme(prefs.uiTheme);

  notes = await seedInitialNotesIfEmpty();
  trashedNotes = await getTrashedNotes();
  notebooks = await getAllNotebooks();
  stickers = await getAllStickers();
  tags = await getAllTags();
  customTemplates = await getAllCustomTemplates();

  initIcons();
  initTagStampPad();

  ruler = new RulerTool();

  workspace = new CanvasWorkspace({
    onNoteMutated: handleNoteMutated,
    onHistoryChanged: (canUndo, canRedo) => {
      document.getElementById('btnUndo').disabled = !canUndo;
      document.getElementById('btnRedo').disabled = !canRedo;
    },
    onZoomChanged: (z) => {
      document.getElementById('btnZoomReset').textContent = `${Math.round(z * 100)}%`;
    },
    onPageCounterChanged: (cur, total) => {
      document.getElementById('pageCounter').textContent = `${cur}/${total}`;
    },
    onAutoPencilDetected: () => {
      if (!prefs.pencilOnly) {
        prefs.pencilOnly = true;
        savePref('pencilOnly', true);
        syncPencilOnlyButton();
        flashToast('stylusActive');
      }
    },
    onFlashToast: (iconName) => flashToast(iconName),
    onNavigateToNote: (targetId) => openNoteById(targetId, true),
    onExtractStrokesToLinkedNote: handleExtractStrokesToLinkedNote,
    getRecordingStamp: () => audioService.getRecordingStamp(),
    onAudioSeekRequested: (sec) => audioService.seekTo(sec),
    dismissOpenPopoverIfAny: () => closeAllPopovers(),
    onAutoReturnFromEraser: () => {
      const target = prefs.previousDrawTool && prefs.previousDrawTool !== 'eraser' ? prefs.previousDrawTool : 'pen';
      toolDock.selectTool(target);
    },
    onCycleFavoritePen: () => toolDock.cycleFavoritePen(1),
    onSaveSticker: async (payload) => {
      await saveSticker({ id: uid('stk'), ...payload, createdAt: Date.now() });
      stickers = await getAllStickers();
      flashToast('sticker');
    },
  });

  toolDock = new ToolDock(prefs, {
    onPrefsChanged: (next) => {
      savePref('activeTool', next.activeTool);
      savePref('previousDrawTool', next.previousDrawTool);
      savePref('activeColor', next.activeColor);
      savePref('highlighterColor', next.highlighterColor);
      savePref('strokeSize', next.strokeSize);
      savePref('lineStyle', next.lineStyle);
      savePref('shapeFill', next.shapeFill);
      savePref('eraserMode', next.eraserMode);
      savePref('autoDeselectEraser', next.autoDeselectEraser);
      savePref('shapeSnap', next.shapeSnap);
      savePref('toolSettings', next.toolSettings);
      savePref('favoritePens', next.favoritePens);
      savePref('dockEdge', next.dockEdge);
      workspace.requestActiveRedraw();
    },
    onBeforeOpenPopover: () => closeAllPopovers(),
    onFlashToast: (ic) => flashToast(ic),
  });

  zoomBox = new ZoomBox({
    getNote: () => activeNote,
    getPrefs: () => prefs,
    getCurrentPageIndex: () => workspace.getCurrentPageIndex(),
    onCommitStroke: (pageIdx, stroke) => workspace.commitExternalStroke(pageIdx, stroke),
  });

  pageGrid = new PageGridModal({
    onJumpToPage: (idx) => workspace.jumpToPage(idx),
    onAddPage: async () => {
      if (!activeNote) return;
      workspace.pushHistorySnapshot();
      activeNote.pages.push(createBlankPage(activeNote.layoutMode, activeNote.defaultTemplate, activeNote.customTemplateId));
      workspace.requestStaticRedraw();
      workspace.scheduleSave();
    },
    onDuplicatePage: (idx) => {
      if (!activeNote?.pages?.[idx]) return;
      workspace.pushHistorySnapshot();
      const clone = structuredClone(activeNote.pages[idx]);
      clone.id = uid('pg');
      clone.strokes = clone.strokes.map((s) => ({ ...s, id: uid('st') }));
      activeNote.pages.splice(idx + 1, 0, clone);
      workspace.requestStaticRedraw();
      workspace.scheduleSave();
    },
    onDeletePage: (idx) => {
      if (!activeNote || activeNote.pages.length <= 1) return;
      workspace.pushHistorySnapshot();
      activeNote.pages.splice(idx, 1);
      activeNote.portals = (activeNote.portals || [])
        .filter((pt) => pt.pageIndex !== idx)
        .map((pt) => (pt.pageIndex > idx ? { ...pt, pageIndex: pt.pageIndex - 1 } : pt));
      workspace.requestStaticRedraw();
      workspace.renderPortals();
      workspace.scheduleSave();
    },
    onReorderPages: (fromIdx, toIdx) => {
      if (!activeNote) return;
      workspace.pushHistorySnapshot();
      const [moved] = activeNote.pages.splice(fromIdx, 1);
      activeNote.pages.splice(toIdx, 0, moved);
      workspace.invalidatePageCache();
      workspace.requestStaticRedraw();
      workspace.scheduleSave();
    },
    onToggleBookmark: (idx) => {
      if (!activeNote?.pages?.[idx]) return;
      activeNote.pages[idx].bookmarked = !activeNote.pages[idx].bookmarked;
      workspace.scheduleSave();
    },
  });

  stickersDrawer = new StickersDrawer({
    onStampSticker: (st) => {
      workspace.stampStickerOnCurrentPage(st);
      flashToast('sticker');
    },
    onDeleteSticker: async (id) => {
      await deleteSticker(id);
      stickers = await getAllStickers();
      stickersDrawer.render(stickers);
    },
  });

  splitView = new SplitView({});

  homeView = new HomeView({
    onRequestRefresh: async () => {
      homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
      const est = await getStorageEstimate();
      homeView.updateStorageMeter(est.ratio);
    },
    onSelectNote: (id) => openNoteById(id, true),
    onNewNote: (nbId) => createAndOpenNewNote(nbId),
    onImportPdf: () => document.getElementById('filePdfInput').click(),
    onOpenGraph: () => graphView.open(notes, activeNote?.id),
    onCreateNotebook: async () => {
      const color = BADGE_COLORS[notebooks.length % BADGE_COLORS.length];
      const icon = BADGE_ICONS[(notebooks.length + 1) % BADGE_ICONS.length];
      const nb = { id: uid('nb'), color, icon, createdAt: Date.now() };
      await saveNotebook(nb);
      notebooks = await getAllNotebooks();
      homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
      flashToast('notebook');
    },
    onDeleteNote: async (id) => {
      await softDeleteNote(id);
      notes = await getAllNotes();
      trashedNotes = await getTrashedNotes();
      workspace.updateNotesLookup(notes);
      homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
      flashToast('trash');
    },
    onRestoreNote: async (id) => {
      await restoreNote(id);
      notes = await getAllNotes();
      trashedNotes = await getTrashedNotes();
      workspace.updateNotesLookup(notes);
      homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
      flashToast('trashRestore');
    },
    onPermanentDeleteNote: async (id) => {
      await permanentDeleteNote(id);
      trashedNotes = await getTrashedNotes();
      homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
    },
    onExportVault: async () => {
      await exportOpenVault();
      flashToast('download');
    },
    onImportVault: () => document.getElementById('fileVaultInput').click(),
    onFolderSync: async () => {
      try {
        const ok = await syncVaultToLocalFolder();
        flashToast(ok ? 'check' : 'close');
      } catch (_) {
        flashToast('close');
      }
    },
    onToggleTheme: () => {
      const order = ['system', 'light', 'dark'];
      const next = order[(order.indexOf(prefs.uiTheme) + 1) % order.length];
      prefs.uiTheme = next;
      savePref('uiTheme', next);
      applyUiTheme(next);
      flashToast('sunMoon');
    },
  });

  audioService = new AudioService({
    onPlaybackUpdate: (t, tapSeek) => workspace.setAudioPlaybackState(t, tapSeek),
    onNoteAudioChanged: async (note) => {
      await saveNote(note);
      homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
    },
    onErrorToast: () => flashToast('close'),
  });

  graphView = new GraphView({
    onSelectNote: (id) => openNoteById(id, true),
    onCreatePortalLink: async (sourceId, targetId) => {
      const src = notes.find((n) => n.id === sourceId);
      if (!src) return;
      src.portals = src.portals || [];
      src.portals.push({ id: uid('pt'), pageIndex: 0, x: 420, y: 180 + src.portals.length * 40, targetNoteId: targetId });
      await saveNote(src);
      if (activeNote?.id === src.id) workspace.renderPortals();
      flashToast('portal');
    },
    onPersistGraphLayout: async (updatedNotes) => {
      for (const n of updatedNotes) await saveNote(n);
    },
  });

  workspace.setDependencies({
    prefs,
    pdfRenderer: renderPdfPageCached,
    pdfLineSnappingFn: getPdfTextLines,
    notes,
    ruler,
  });
  workspace.setCustomTemplates(customTemplates);

  for (const n of notes) {
    if (!n.thumbnailDataUrl) await refreshThumbnail(n);
  }

  bindTopBarAndPopovers();
  bindClipboardImagePaste();
  syncPencilOnlyButton();

  // Always start calmly on the visual Home Library screen!
  activeNote = notes.find((n) => n.id === prefs.lastNoteId) || notes[0];
  homeView.show();

  registerServiceWorker();
}

function initIcons() {
  // Editor minimal top bar
  setIcon(document.getElementById('btnHome'), 'home', 19);
  setIcon(document.getElementById('btnUndo'), 'undo', 19);
  setIcon(document.getElementById('btnRedo'), 'redo', 19);
  setIcon(document.getElementById('btnInsertMenu'), 'plus', 19);
  setIcon(document.getElementById('btnPageSettings'), 'more', 19);
  setIcon(document.getElementById('btnFocusExit'), 'focusExit', 18);

  // Insert popover tiles
  setIcon(document.getElementById('btnAddPage'), 'addPage', 20);
  setIcon(document.getElementById('btnInsertImage'), 'imageAdd', 20);
  setIcon(document.getElementById('btnImportPdf'), 'pdf', 20);
  document.getElementById('btnAppendPdf').innerHTML = `${iconSvg('pdf', 18)}<span class="tile-sub">+</span>`;
  setIcon(document.getElementById('btnStickersToggle'), 'sticker', 20);
  setIcon(document.getElementById('btnPortalLink'), 'portal', 20);
  setIcon(document.getElementById('btnBacklinks'), 'backlinks', 20);
  setIcon(document.getElementById('btnConnectFrames'), 'connector', 20);
  setIcon(document.getElementById('btnGraphView'), 'graph', 20);

  // More menu tools & zoom rows
  setIcon(document.getElementById('btnStarNote'), 'star', 17);
  setIcon(document.getElementById('btnRulerToggle'), 'ruler', 17);
  setIcon(document.getElementById('btnZoomBoxToggle'), 'zoomBox', 17);
  setIcon(document.getElementById('btnSplitView'), 'splitView', 17);
  setIcon(document.getElementById('btnFocusMode'), 'focus', 17);
  setIcon(document.getElementById('btnRecentTabs'), 'tabs', 17);
  setIcon(document.getElementById('btnNavBack'), 'back', 16);
  setIcon(document.getElementById('btnNavForward'), 'forward', 16);
  setIcon(document.getElementById('btnZoomOut'), 'zoomOut', 16);
  setIcon(document.getElementById('btnZoomIn'), 'zoomIn', 16);
  setIcon(document.getElementById('btnFitAll'), 'fitAll', 16);

  // Page settings sections
  setIcon(document.getElementById('lblPaper'), 'palette', 15);
  setIcon(document.getElementById('lblTemplate'), 'grid', 15);
  setIcon(document.getElementById('btnImportCustomTpl'), 'imageAdd', 15);
  setIcon(document.getElementById('lblLayout'), 'portrait', 15);
  setIcon(document.getElementById('lblBadge'), 'star', 15);
  setIcon(document.getElementById('lblTags'), 'tagStamp', 15);
  setIcon(document.getElementById('btnSaveTagStamp'), 'check', 15);

  document.getElementById('btnExportPdf').innerHTML = `${iconSvg('pdf', 14)}<span>PDF</span>`;
  document.getElementById('btnExportSinglePdf').innerHTML = `${iconSvg('file', 14)}<span>1P</span>`;
  document.getElementById('btnExportExcalidraw').innerHTML = `${iconSvg('layers', 14)}<span>EX</span>`;
  document.getElementById('btnExportSvg').innerHTML = `${iconSvg('svgExport', 14)}<span>SVG</span>`;
  document.getElementById('btnExportPng').innerHTML = `${iconSvg('imageExport', 14)}<span>PNG</span>`;
  document.getElementById('btnExportPngAlpha').innerHTML = `${iconSvg('imageExport', 14)}<span>α</span>`;
  setIcon(document.getElementById('btnDeleteCurrentPage'), 'trash', 15);

  setIcon(document.getElementById('btnNewLinkedNote'), 'plus', 18);
  setIcon(document.getElementById('btnOpenGraphFromPop'), 'graph', 18);

  setIcon(document.getElementById('btnLassoThinner'), 'minus', 15);
  setIcon(document.getElementById('btnLassoThicker'), 'plus', 15);
  setIcon(document.getElementById('btnLassoCopy'), 'copy', 15);
  setIcon(document.getElementById('btnLassoSticker'), 'sticker', 15);
  setIcon(document.getElementById('btnLassoToNote'), 'extractNote', 15);
  setIcon(document.getElementById('btnLassoDuplicate'), 'tabs', 15);
  setIcon(document.getElementById('btnLassoRecolor'), 'palette', 15);
  setIcon(document.getElementById('btnLassoDelete'), 'trash', 15);
}

let tagPadDirty = false;
function initTagStampPad() {
  const pad = document.getElementById('tagStampPad');
  if (!pad) return;
  const ctx = pad.getContext('2d');
  let drawing = false;
  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    drawing = true;
    tagPadDirty = true;
    const r = pad.getBoundingClientRect();
    ctx.strokeStyle = prefs?.activeColor || '#2563eb';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(e.clientX - r.left, e.clientY - r.top);
    pad.setPointerCapture?.(e.pointerId);
  });
  pad.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const r = pad.getBoundingClientRect();
    ctx.lineTo(e.clientX - r.left, e.clientY - r.top);
    ctx.stroke();
  });
  const end = () => { drawing = false; };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);

  document.getElementById('btnSaveTagStamp').addEventListener('click', async () => {
    if (!tagPadDirty || !activeNote) return;
    const dataUrl = pad.toDataURL('image/png');
    const tag = { id: uid('tag'), dataUrl, createdAt: Date.now() };
    await saveTag(tag);
    tags = await getAllTags();
    activeNote.tagIds = activeNote.tagIds || [];
    activeNote.tagIds.push(tag.id);
    await saveNote(activeNote);
    ctx.clearRect(0, 0, pad.width, pad.height);
    tagPadDirty = false;
    renderPagePopover();
    flashToast('tagStamp');
  });
}

async function openNoteById(id, recordNav = true) {
  const found = notes.find((n) => n.id === id) || notes[0];
  if (!found) return;

  activeNote = found;
  prefs.lastNoteId = found.id;
  savePref('lastNoteId', found.id);

  const rec = (prefs.recentNoteIds || []).filter((nid) => nid !== found.id && notes.some((n) => n.id === nid));
  rec.unshift(found.id);
  prefs.recentNoteIds = rec.slice(0, 5);
  savePref('recentNoteIds', prefs.recentNoteIds);

  if (recordNav && navHistory[navIndex] !== found.id) {
    navHistory.splice(navIndex + 1);
    navHistory.push(found.id);
    navIndex = navHistory.length - 1;
  }
  updateNavArrows();
  syncStarButton();

  homeView.hide();
  workspace.loadNote(activeNote, true);
  await audioService.loadNote(activeNote);
  renderRecentStrip();
  closeAllPopovers();
}

function renderRecentStrip() {
  const strip = document.getElementById('recentStrip');
  if (!strip) return;
  if (!prefs.showRecentStrip || homeView.isOpen) {
    strip.classList.add('hidden');
    return;
  }
  strip.innerHTML = '';
  for (const id of prefs.recentNoteIds || []) {
    const n = notes.find((x) => x.id === id);
    if (!n) continue;
    const btn = document.createElement('button');
    btn.className = 'recent-tab' + (activeNote?.id === n.id ? ' active' : '');
    if (n.thumbnailDataUrl) {
      const img = document.createElement('img');
      img.src = n.thumbnailDataUrl;
      img.alt = '';
      btn.appendChild(img);
    }
    btn.addEventListener('click', () => openNoteById(n.id, true));
    strip.appendChild(btn);
  }
  strip.classList.remove('hidden');
}

function updateNavArrows() {
  document.getElementById('btnNavBack').disabled = navIndex <= 0;
  document.getElementById('btnNavForward').disabled = navIndex >= navHistory.length - 1;
}

function syncPencilOnlyButton() {
  const btn = document.getElementById('btnPencilOnly');
  btn.classList.toggle('active', prefs.pencilOnly);
  setIcon(btn, prefs.pencilOnly ? 'pencilOnly' : 'stylusActive', 17);
}

function syncStarButton() {
  const btn = document.getElementById('btnStarNote');
  const starred = Boolean(activeNote?.starred);
  btn.classList.toggle('active', starred);
  setIcon(btn, 'star', 17, starred);
}

async function handleNoteMutated(note) {
  await refreshThumbnail(note);
  notes = await getAllNotes();
  workspace.updateNotesLookup(notes);
  if (homeView.isOpen) homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
  renderRecentStrip();
}

async function refreshThumbnail(note) {
  const p0 = note.pages?.[0];
  let pdfCanvas = null;
  if (p0?.pdfBlobId) {
    try { pdfCanvas = await renderPdfPageImmediate(p0.pdfBlobId, p0.pdfPageIndex, 220); } catch (_) {}
  }
  const tplImg = workspace?.getCustomTemplateImg(p0?.customTemplateId || note.customTemplateId) || null;
  note.thumbnailDataUrl = renderNoteThumbnail(note, pdfCanvas, tplImg);
  await saveNote(note);
}

async function createAndOpenNewNote(notebookId = null) {
  const created = createEmptyNote({
    paperTheme: activeNote?.paperTheme || 'cream',
    defaultTemplate: activeNote?.defaultTemplate || 'dot',
    layoutMode: activeNote?.layoutMode || 'portrait',
    notebookId,
  });
  await refreshThumbnail(created);
  notes = await getAllNotes();
  workspace.updateNotesLookup(notes);
  await openNoteById(created.id, true);
  flashToast('plus');
}

async function handleExtractStrokesToLinkedNote({ strokes, portalPageIndex, portalX, portalY }) {
  const child = createEmptyNote({
    paperTheme: activeNote.paperTheme,
    defaultTemplate: activeNote.defaultTemplate,
    badgeColor: activeNote.badgeColor,
    badgeIcon: activeNote.badgeIcon,
  });
  child.pages[0].strokes = strokes;
  await refreshThumbnail(child);
  workspace.pushHistorySnapshot();
  activeNote.portals.push({ id: uid('pt'), pageIndex: portalPageIndex, x: portalX, y: portalY, targetNoteId: child.id });
  await refreshThumbnail(activeNote);
  notes = await getAllNotes();
  workspace.updateNotesLookup(notes);
  workspace.renderPortals();
  flashToast('portal');
}

function bindClipboardImagePaste() {
  window.addEventListener('paste', async (e) => {
    const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'));
    if (!item || !activeNote || homeView.isOpen) return;
    const file = item.getAsFile();
    if (file) await handleImportImageFile(file);
  });
}

async function handleImportImageFile(file) {
  const blobId = uid('imgb');
  const dataUrl = await fileToDataUrl(file);
  const img = await loadImage(dataUrl);
  await saveBlob(blobId, 'image', file.type || 'image/png', await file.arrayBuffer(), { w: img.naturalWidth, h: img.naturalHeight });
  workspace.insertImageOnCurrentPage(blobId, img.naturalWidth, img.naturalHeight);
  flashToast('imageAdd');
}

function bindTopBarAndPopovers() {
  // Home button saves thumbnail & returns cleanly to the calm Library Start Page
  document.getElementById('btnHome').addEventListener('click', async () => {
    closeAllPopovers();
    if (audioService.isRecording) await audioService.stopRecording();
    audioService.pause();
    splitView.close();
    if (activeNote) await refreshThumbnail(activeNote);
    notes = await getAllNotes();
    trashedNotes = await getTrashedNotes();
    homeView.show();
  });

  document.getElementById('btnUndo').addEventListener('click', () => workspace.undo());
  document.getElementById('btnRedo').addEventListener('click', () => workspace.redo());

  document.getElementById('pageCounter').addEventListener('click', () => {
    if (!activeNote) return;
    closeAllPopovers();
    pageGrid.open(activeNote, workspace.getCurrentPageIndex());
  });

  // Insert (+) menu
  const insertPopover = document.getElementById('insertPopover');
  document.getElementById('btnInsertMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = insertPopover.classList.contains('hidden');
    closeAllPopovers();
    if (opening) insertPopover.classList.remove('hidden');
  });

  document.getElementById('btnAddPage').addEventListener('click', () => {
    if (!activeNote) return;
    workspace.pushHistorySnapshot();
    activeNote.pages.push(createBlankPage(activeNote.layoutMode, activeNote.defaultTemplate, activeNote.customTemplateId));
    workspace.requestStaticRedraw();
    workspace.scheduleSave();
    closeAllPopovers();
    flashToast('addPage');
  });
  document.getElementById('btnInsertImage').addEventListener('click', () => { closeAllPopovers(); document.getElementById('fileImageInput').click(); });
  document.getElementById('btnImportPdf').addEventListener('click', () => { closeAllPopovers(); document.getElementById('filePdfInput').click(); });
  document.getElementById('btnAppendPdf').addEventListener('click', () => { closeAllPopovers(); document.getElementById('fileAppendPdfInput').click(); });
  document.getElementById('btnStickersToggle').addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllPopovers();
    stickersDrawer.toggle(stickers);
  });
  document.getElementById('btnConnectFrames').addEventListener('click', () => {
    closeAllPopovers();
    if (workspace.connectLastTwoFrames()) flashToast('connector');
  });
  document.getElementById('btnGraphView').addEventListener('click', () => { closeAllPopovers(); graphView.open(notes, activeNote?.id); });

  // Links / Backlinks popovers
  const linksPopover = document.getElementById('linksPopover');
  document.getElementById('btnPortalLink').addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllPopovers();
    linksPopover.dataset.mode = 'outgoing';
    renderLinksPopover('outgoing');
    linksPopover.classList.remove('hidden');
  });
  document.getElementById('btnBacklinks').addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllPopovers();
    linksPopover.dataset.mode = 'incoming';
    renderLinksPopover('incoming');
    linksPopover.classList.remove('hidden');
  });
  document.getElementById('btnNewLinkedNote').addEventListener('click', async () => {
    if (!activeNote) return;
    const child = createEmptyNote({ paperTheme: activeNote.paperTheme, defaultTemplate: activeNote.defaultTemplate, badgeColor: activeNote.badgeColor, badgeIcon: activeNote.badgeIcon });
    await refreshThumbnail(child);
    const pos = workspace.getVisibleCenterWorld();
    workspace.pushHistorySnapshot();
    activeNote.portals.push({ id: uid('pt'), pageIndex: pos.pageIndex, x: pos.x, y: pos.y, targetNoteId: child.id });
    await refreshThumbnail(activeNote);
    notes = await getAllNotes();
    workspace.updateNotesLookup(notes);
    workspace.renderPortals();
    closeAllPopovers();
    await openNoteById(child.id, true);
  });
  document.getElementById('btnOpenGraphFromPop').addEventListener('click', () => { closeAllPopovers(); graphView.open(notes, activeNote?.id); });

  // More (•••) menu
  const pagePopover = document.getElementById('pagePopover');
  document.getElementById('btnPageSettings').addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = pagePopover.classList.contains('hidden');
    closeAllPopovers();
    if (opening) { renderPagePopover(); pagePopover.classList.remove('hidden'); }
  });

  document.getElementById('btnStarNote').addEventListener('click', async () => {
    if (!activeNote) return;
    activeNote.starred = !activeNote.starred;
    syncStarButton();
    await saveNote(activeNote);
    notes = await getAllNotes();
  });
  document.getElementById('btnPencilOnly').addEventListener('click', () => {
    prefs.pencilOnly = !prefs.pencilOnly;
    savePref('pencilOnly', prefs.pencilOnly);
    syncPencilOnlyButton();
    flashToast(prefs.pencilOnly ? 'pencilOnly' : 'stylusActive');
  });
  document.getElementById('btnRulerToggle').addEventListener('click', (e) => {
    e.currentTarget.classList.toggle('active', ruler.toggle());
  });
  document.getElementById('btnZoomBoxToggle').addEventListener('click', (e) => {
    e.currentTarget.classList.toggle('active', zoomBox.toggle());
  });
  document.getElementById('btnSplitView').addEventListener('click', (e) => {
    splitView.toggle(notes, activeNote?.id);
    e.currentTarget.classList.toggle('active', splitView.isOpen);
  });
  document.getElementById('btnRecentTabs').addEventListener('click', (e) => {
    prefs.showRecentStrip = !prefs.showRecentStrip;
    e.currentTarget.classList.toggle('active', prefs.showRecentStrip);
    savePref('showRecentStrip', prefs.showRecentStrip);
    renderRecentStrip();
  });

  // Focus Mode
  const appEl = document.getElementById('app');
  const exitFocus = document.getElementById('btnFocusExit');
  document.getElementById('btnFocusMode').addEventListener('click', () => {
    closeAllPopovers();
    appEl.classList.add('focus-mode');
    exitFocus.classList.remove('hidden');
  });
  exitFocus.addEventListener('click', () => {
    appEl.classList.remove('focus-mode');
    exitFocus.classList.add('hidden');
  });

  document.getElementById('btnNavBack').addEventListener('click', () => {
    if (navIndex > 0) { navIndex--; openNoteById(navHistory[navIndex], false); }
  });
  document.getElementById('btnNavForward').addEventListener('click', () => {
    if (navIndex < navHistory.length - 1) { navIndex++; openNoteById(navHistory[navIndex], false); }
  });

  document.getElementById('btnZoomIn').addEventListener('click', () => workspace.setZoom(workspace.zoom * 1.2));
  document.getElementById('btnZoomOut').addEventListener('click', () => workspace.setZoom(workspace.zoom / 1.2));
  document.getElementById('btnZoomReset').addEventListener('click', () => workspace.fitToWidth());
  document.getElementById('btnFitAll').addEventListener('click', () => workspace.fitAllInk());

  document.getElementById('btnTplScope').addEventListener('click', (e) => {
    templateScopeAll = !templateScopeAll;
    e.currentTarget.textContent = templateScopeAll ? 'ALL' : '1P';
  });
  document.getElementById('btnImportCustomTpl').addEventListener('click', () => document.getElementById('fileTemplateInput').click());
  document.getElementById('btnScrollMode').addEventListener('click', () => {
    if (!activeNote) return;
    activeNote.scrollMode = activeNote.scrollMode === 'horizontal' ? 'vertical' : 'horizontal';
    renderPagePopover();
    workspace.fitToWidth();
    workspace.scheduleSave();
  });

  // File pickers
  document.getElementById('filePdfInput').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    for (const file of files) {
      try {
        const pdfPages = await importPdfFile(file);
        if (pdfPages.length > 0) {
          const note = createEmptyNote({ badgeIcon: 'book', badgeColor: '#dc2626', paperTheme: 'white', defaultTemplate: 'blank', pages: pdfPages });
          await refreshThumbnail(note);
          notes = await getAllNotes();
          workspace.updateNotesLookup(notes);
          await openNoteById(note.id, true);
          flashToast('pdf');
        }
      } catch (_) { flashToast('close'); }
    }
  });

  document.getElementById('fileAppendPdfInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeNote) return;
    try {
      const pdfPages = await importPdfFile(file);
      workspace.pushHistorySnapshot();
      const idx = workspace.getCurrentPageIndex();
      activeNote.pages.splice(idx + 1, 0, ...pdfPages);
      workspace.invalidatePageCache();
      workspace.requestStaticRedraw();
      workspace.scheduleSave();
      closeAllPopovers();
      flashToast('pdf');
    } catch (_) { flashToast('close'); }
  });

  document.getElementById('fileImageInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await handleImportImageFile(file);
  });

  document.getElementById('fileTemplateInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeNote) return;
    const dataUrl = await fileToDataUrl(file);
    const tpl = { id: uid('tpl'), dataUrl, createdAt: Date.now() };
    await saveCustomTemplate(tpl);
    customTemplates = await getAllCustomTemplates();
    workspace.setCustomTemplates(customTemplates);
    if (templateScopeAll) {
      activeNote.customTemplateId = tpl.id;
      for (const pg of activeNote.pages) { if (!pg.pdfBlobId) pg.customTemplateId = tpl.id; }
    } else {
      const pg = activeNote.pages[workspace.getCurrentPageIndex()];
      if (pg) pg.customTemplateId = tpl.id;
    }
    workspace.invalidatePageCache();
    workspace.requestStaticRedraw();
    workspace.scheduleSave();
    flashToast('check');
  });

  document.getElementById('fileVaultInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      notes = await importOpenVault(file);
      if (!notes.length) notes = await seedInitialNotesIfEmpty();
      notebooks = await getAllNotebooks();
      stickers = await getAllStickers();
      tags = await getAllTags();
      customTemplates = await getAllCustomTemplates();
      workspace.setCustomTemplates(customTemplates);
      workspace.updateNotesLookup(notes);
      homeView.render(notes, activeNote?.id, trashedNotes, notebooks, tags);
      flashToast('check');
    } catch (_) { flashToast('close'); }
  });

  document.addEventListener('pointerdown', (e) => {
    if (
      !e.target.closest('.popover-panel') &&
      !e.target.closest('#btnPageSettings') &&
      !e.target.closest('#btnInsertMenu') &&
      !e.target.closest('#btnInkMenu')
    ) {
      closeAllPopovers();
    }
  });

  // Exports inside ••• menu
  document.getElementById('btnExportPdf').addEventListener('click', async () => { if (activeNote) { await exportNotePdf(activeNote); closeAllPopovers(); flashToast('download'); } });
  document.getElementById('btnExportSinglePdf').addEventListener('click', async () => { if (activeNote) { await exportNotePdf(activeNote, { singlePageIndex: workspace.getCurrentPageIndex() }); closeAllPopovers(); flashToast('download'); } });
  document.getElementById('btnExportExcalidraw').addEventListener('click', () => { if (activeNote) { exportNoteExcalidraw(activeNote); closeAllPopovers(); flashToast('download'); } });
  document.getElementById('btnExportSvg').addEventListener('click', () => { if (activeNote) { exportNoteSvg(activeNote); closeAllPopovers(); flashToast('download'); } });
  document.getElementById('btnExportPng').addEventListener('click', async () => { if (activeNote) { await exportNotePng(activeNote); closeAllPopovers(); flashToast('download'); } });
  document.getElementById('btnExportPngAlpha').addEventListener('click', async () => { if (activeNote) { await exportNotePng(activeNote, { transparent: true }); closeAllPopovers(); flashToast('download'); } });
  document.getElementById('btnDeleteCurrentPage').addEventListener('click', () => {
    if (!activeNote || activeNote.pages.length <= 1) return;
    workspace.pushHistorySnapshot();
    const idx = workspace.getCurrentPageIndex();
    activeNote.pages.splice(idx, 1);
    activeNote.portals = (activeNote.portals || []).filter((pt) => pt.pageIndex !== idx).map((pt) => (pt.pageIndex > idx ? { ...pt, pageIndex: pt.pageIndex - 1 } : pt));
    workspace.requestStaticRedraw();
    workspace.renderPortals();
    workspace.scheduleSave();
    closeAllPopovers();
  });
}

function renderPagePopover() {
  if (!activeNote) return;

  setIcon(document.getElementById('btnScrollMode'), activeNote.scrollMode === 'horizontal' ? 'flipH' : 'scrollV', 15);

  const themeWrap = document.getElementById('paperThemeSwatches');
  themeWrap.innerHTML = '';
  for (const theme of Object.values(PAPER_THEMES)) {
    const btn = document.createElement('button');
    btn.className = 'paper-swatch' + (activeNote.paperTheme === theme.id ? ' active' : '');
    btn.style.background = theme.bg;
    btn.addEventListener('click', () => {
      workspace.pushHistorySnapshot();
      activeNote.paperTheme = theme.id;
      if (theme.isDark && prefs.activeColor === '#1c1d21') {
        prefs.activeColor = '#f6f7f9';
        toolDock.persistCurrentIntoToolMemory();
        toolDock.syncUI();
      } else if (!theme.isDark && prefs.activeColor === '#f6f7f9') {
        prefs.activeColor = '#1c1d21';
        toolDock.persistCurrentIntoToolMemory();
        toolDock.syncUI();
      }
      renderPagePopover();
      workspace.invalidatePageCache();
      workspace.requestStaticRedraw();
      workspace.scheduleSave();
    });
    themeWrap.appendChild(btn);
  }

  const tplWrap = document.getElementById('templateGrid');
  tplWrap.innerHTML = '';
  const curPage = activeNote.pages[workspace.getCurrentPageIndex()];
  for (const tpl of PAPER_TEMPLATES) {
    const activeTpl = templateScopeAll ? activeNote.defaultTemplate : curPage?.template;
    const btn = document.createElement('button');
    btn.className = 'template-btn' + (activeTpl === tpl ? ' active' : '');
    btn.innerHTML = templateSvgPreview(tpl);
    btn.addEventListener('click', () => {
      workspace.pushHistorySnapshot();
      if (templateScopeAll) {
        activeNote.defaultTemplate = tpl;
        activeNote.customTemplateId = null;
        for (const pg of activeNote.pages) {
          if (!pg.pdfBlobId) { pg.template = tpl; pg.customTemplateId = null; }
        }
      } else if (curPage && !curPage.pdfBlobId) {
        curPage.template = tpl;
        curPage.customTemplateId = null;
      }
      renderPagePopover();
      workspace.invalidatePageCache();
      workspace.requestStaticRedraw();
      workspace.scheduleSave();
    });
    tplWrap.appendChild(btn);
  }

  const layoutWrap = document.getElementById('layoutRow');
  layoutWrap.innerHTML = '';
  for (const mode of Object.keys(PAGE_LAYOUTS)) {
    const btn = document.createElement('button');
    btn.className = 'action-icon-pill' + (activeNote.layoutMode === mode ? ' active' : '');
    btn.innerHTML = iconSvg(mode, 16);
    btn.addEventListener('click', () => {
      workspace.pushHistorySnapshot();
      activeNote.layoutMode = mode;
      const dims = PAGE_LAYOUTS[mode];
      for (const pg of activeNote.pages) {
        if (!pg.pdfBlobId) {
          if (mode !== 'expandable') { pg.width = dims.width; pg.height = dims.height; }
          else { pg.width = Math.max(pg.width, dims.width); pg.height = Math.max(pg.height, dims.height); }
        }
      }
      renderPagePopover();
      workspace.invalidatePageCache();
      workspace.fitToWidth();
      workspace.scheduleSave();
    });
    layoutWrap.appendChild(btn);
  }

  const bColors = document.getElementById('badgeColors');
  bColors.innerHTML = '';
  for (const c of BADGE_COLORS) {
    const dot = document.createElement('button');
    dot.className = 'color-dot' + (activeNote.badgeColor === c ? ' active' : '');
    dot.style.background = c;
    dot.addEventListener('click', async () => {
      activeNote.badgeColor = c;
      renderPagePopover();
      await saveNote(activeNote);
      notes = await getAllNotes();
      workspace.updateNotesLookup(notes);
    });
    bColors.appendChild(dot);
  }

  const bIcons = document.getElementById('badgeIcons');
  bIcons.innerHTML = '';
  for (const ic of BADGE_ICONS) {
    const btn = document.createElement('button');
    btn.className = 'icon-btn' + (activeNote.badgeIcon === ic ? ' active' : '');
    btn.innerHTML = iconSvg(ic, 16);
    btn.addEventListener('click', async () => {
      activeNote.badgeIcon = ic;
      renderPagePopover();
      await saveNote(activeNote);
      notes = await getAllNotes();
      workspace.updateNotesLookup(notes);
    });
    bIcons.appendChild(btn);
  }

  const assignedWrap = document.getElementById('assignedTagsRow');
  assignedWrap.innerHTML = '';
  for (const tg of tags) {
    const btn = document.createElement('button');
    const on = (activeNote.tagIds || []).includes(tg.id);
    btn.className = 'tag-thumb-btn' + (on ? ' active' : '');
    btn.innerHTML = `<img src="${tg.dataUrl}" alt=""/>`;
    btn.addEventListener('click', async () => {
      activeNote.tagIds = activeNote.tagIds || [];
      if (on) activeNote.tagIds = activeNote.tagIds.filter((id) => id !== tg.id);
      else activeNote.tagIds.push(tg.id);
      await saveNote(activeNote);
      renderPagePopover();
    });
    assignedWrap.appendChild(btn);
  }
}

function renderLinksPopover(mode) {
  setIcon(document.getElementById('linksPopoverIcon'), mode === 'incoming' ? 'backlinks' : 'portal', 18);
  const grid = document.getElementById('linksPickerGrid');
  grid.innerHTML = '';
  const candidates = mode === 'incoming'
    ? notes.filter((n) => n.id !== activeNote.id && n.portals?.some((pt) => pt.targetNoteId === activeNote.id))
    : notes.filter((n) => n.id !== activeNote.id);

  for (const target of candidates) {
    const tile = document.createElement('button');
    tile.className = 'mini-link-tile';
    if (target.thumbnailDataUrl) {
      const img = document.createElement('img');
      img.src = target.thumbnailDataUrl;
      img.alt = '';
      tile.appendChild(img);
    }
    const badge = document.createElement('span');
    badge.className = 'portal-badge';
    badge.style.background = target.badgeColor || '#2563eb';
    badge.innerHTML = iconSvg(target.badgeIcon || 'file', 13);
    tile.appendChild(badge);
    tile.addEventListener('click', async () => {
      if (mode === 'incoming') await openNoteById(target.id, true);
      else {
        const pos = workspace.getVisibleCenterWorld();
        workspace.pushHistorySnapshot();
        activeNote.portals.push({ id: uid('pt'), pageIndex: pos.pageIndex, x: pos.x, y: pos.y, targetNoteId: target.id });
        workspace.renderPortals();
        workspace.scheduleSave();
        closeAllPopovers();
        flashToast('portal');
      }
    });
    grid.appendChild(tile);
  }
}

function closeAllPopovers() {
  const ids = ['inkPopover', 'insertPopover', 'pagePopover', 'linksPopover', 'stickersPopover'];
  let wasOpen = false;
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) {
      el.classList.add('hidden');
      wasOpen = true;
    }
  }
  return wasOpen;
}

function applyUiTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-ui-theme', theme);
  else document.documentElement.removeAttribute('data-ui-theme');
}

function flashToast(iconName) {
  const el = document.getElementById('visualToast');
  setIcon(el, iconName, 20);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 850);
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
