/* Curated palettes, paper themes, templates, and visual badge metadata */

export const INK_PALETTE = [
  '#1c1d21', // Deep Ink
  '#f6f7f9', // Chalk White (for dark paper)
  '#2563eb', // Cobalt Blue
  '#dc2626', // Crimson Red
  '#059669', // Emerald
  '#d97706', // Amber
  '#7c3aed', // Violet
];

export const HIGHLIGHTER_PALETTE = [
  '#fde047', // Canary Yellow
  '#86efac', // Mint Green
  '#93c5fd', // Sky Blue
  '#f9a8d4', // Rose Pink
  '#fdba74', // Peach
  '#c4b5fd', // Lavender
];

export const PAPER_THEMES = {
  white: {
    id: 'white',
    bg: '#ffffff',
    line: 'rgba(28, 35, 51, 0.10)',
    margin: 'rgba(220, 60, 75, 0.24)',
    shadow: 'rgba(15, 23, 42, 0.08)',
    isDark: false,
  },
  cream: {
    id: 'cream',
    bg: '#faf6eb',
    line: 'rgba(94, 77, 52, 0.13)',
    margin: 'rgba(196, 74, 74, 0.24)',
    shadow: 'rgba(65, 48, 22, 0.09)',
    isDark: false,
  },
  sepia: {
    id: 'sepia',
    bg: '#f2e8d5',
    line: 'rgba(84, 62, 36, 0.16)',
    margin: 'rgba(176, 62, 54, 0.26)',
    shadow: 'rgba(55, 40, 20, 0.12)',
    isDark: false,
  },
  slate: {
    id: 'slate',
    bg: '#1e2128',
    line: 'rgba(226, 232, 240, 0.11)',
    margin: 'rgba(244, 114, 182, 0.24)',
    shadow: 'rgba(0, 0, 0, 0.35)',
    isDark: true,
  },
  midnight: {
    id: 'midnight',
    bg: '#0c0d10',
    line: 'rgba(255, 255, 255, 0.11)',
    margin: 'rgba(96, 165, 250, 0.28)',
    shadow: 'rgba(0, 0, 0, 0.5)',
    isDark: true,
  },
};

export const PAPER_TEMPLATES = [
  'blank',
  'ruled',
  'narrow',
  'grid',
  'dot',
  'cornell',
  'music',
];

export const PAGE_LAYOUTS = {
  portrait: { id: 'portrait', width: 794, height: 1123, expandable: false },
  landscape: { id: 'landscape', width: 1123, height: 794, expandable: false },
  expandable: { id: 'expandable', width: 1120, height: 1300, expandable: true },
};

export const BADGE_COLORS = [
  '#64748b', // Slate
  '#2563eb', // Blue
  '#059669', // Green
  '#d97706', // Amber
  '#dc2626', // Red
  '#7c3aed', // Purple
  '#db2777', // Pink
  '#0891b2', // Cyan
];

export const BADGE_ICONS = [
  'file',
  'book',
  'bulb',
  'flask',
  'compass',
  'music',
  'code',
  'layers',
  'calendar',
  'heart',
  'star',
  'globe',
];

export const DEFAULT_TOOL_SETTINGS = {
  ballpoint: { size: 2.5, color: '#1c1d21' },
  pen: { size: 4.5, color: '#1c1d21' },
  fountain: { size: 4.5, color: '#1c1d21' },
  brush: { size: 9, color: '#2563eb' },
  pencil: { size: 4.5, color: '#1c1d21' },
  highlighter: { size: 9, color: '#fde047' },
};

export const DEFAULT_FAVORITE_PENS = [
  { tool: 'ballpoint', color: '#1c1d21', size: 2.5, lineStyle: 'solid' },
  { tool: 'fountain', color: '#2563eb', size: 4.5, lineStyle: 'solid' },
  { tool: 'pen', color: '#dc2626', size: 4.5, lineStyle: 'solid' },
  { tool: 'highlighter', color: '#fde047', size: 9, lineStyle: 'solid' },
];

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const DEFAULT_PREFS = {
  uiTheme: 'system', // 'system' | 'light' | 'dark'
  pencilOnly: false,
  activeTool: 'pen',
  previousDrawTool: 'pen',
  activeColor: '#1c1d21',
  highlighterColor: '#fde047',
  strokeSize: 4.5,
  lineStyle: 'solid', // 'solid' | 'dashed' | 'dotted'
  shapeFill: false,
  eraserMode: 'whole', // 'whole' | 'slice' | 'highlighter'
  autoDeselectEraser: false,
  shapeSnap: true,
  toolSettings: Object.fromEntries(Object.entries(DEFAULT_TOOL_SETTINGS).map(([k, v]) => [k, { ...v }])),
  favoritePens: DEFAULT_FAVORITE_PENS.map((f) => ({ ...f })),
  dockEdge: 'bottom', // 'bottom' | 'top' | 'left' | 'right'
  recentNoteIds: [],
  showRecentStrip: false,
  showClusterEdges: true,
  lastNoteId: null,
};
