import { iconSvg, setIcon } from './icons.js';
import { drawPageStrokesLayered } from './inkEngine.js';

/**
 * Reusable visual vector Elements / Stickers tray backed by IndexedDB (#37).
 */
export class StickersDrawer {
  constructor(callbacks) {
    this.cb = callbacks;
    this.panel = document.getElementById('stickersPopover');
    this.grid = document.getElementById('stickersGrid');
    if (this.panel) {
      setIcon(document.getElementById('stickersIcon'), 'sticker', 18);
    }
  }

  toggle(stickers) {
    if (!this.panel) return;
    const opening = this.panel.classList.contains('hidden');
    if (opening) {
      this.render(stickers);
      this.panel.classList.remove('hidden');
    } else {
      this.panel.classList.add('hidden');
    }
  }

  close() {
    this.panel?.classList.add('hidden');
  }

  render(stickers) {
    if (!this.grid) return;
    this.grid.innerHTML = '';
    for (const st of stickers || []) {
      const tile = document.createElement('div');
      tile.className = 'sticker-tile';
      const canvas = document.createElement('canvas');
      canvas.width = 120;
      canvas.height = 120;
      const ctx = canvas.getContext('2d');
      const bw = Math.max(10, st.width || 120);
      const bh = Math.max(10, st.height || 120);
      const sc = Math.min(92 / bw, 92 / bh);
      ctx.save();
      ctx.translate((120 - bw * sc) * 0.5, (120 - bh * sc) * 0.5);
      ctx.scale(sc, sc);
      drawPageStrokesLayered(ctx, st.strokes || [], { isDarkPaper: false });
      ctx.restore();
      tile.appendChild(canvas);

      const del = document.createElement('button');
      del.className = 'portal-unlink-btn';
      del.style.opacity = '0.85';
      del.innerHTML = iconSvg('close', 11);
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cb.onDeleteSticker(st.id);
      });
      tile.appendChild(del);

      tile.addEventListener('click', () => {
        this.cb.onStampSticker(st);
        this.close();
      });
      this.grid.appendChild(tile);
    }
  }
}
