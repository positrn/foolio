import { iconSvg } from './icons.js';

/**
 * Rotatable on-screen straightedge Ruler (Apple Notes style, #22).
 * Drag body to move; drag end knob to rotate (magnetic snap near 0/45/90/135°).
 */
export class RulerTool {
  constructor() {
    this.el = document.getElementById('virtualRuler');
    this.visible = false;
    this.x = window.innerWidth * 0.5;
    this.y = window.innerHeight * 0.48;
    this.angleDeg = 0;
    this.length = 520;
    this.thickness = 58;

    if (this.el) {
      this.buildDom();
      this.bindEvents();
      this.updateTransform();
    }
  }

  buildDom() {
    const ticks = [];
    for (let i = 0; i <= 50; i++) {
      const major = i % 5 === 0;
      const pct = (i / 50) * 100;
      ticks.push(`<span class="ruler-tick ${major ? 'major' : ''}" style="left:${pct}%"></span>`);
    }
    this.el.innerHTML = `
      <div class="ruler-ticks">${ticks.join('')}</div>
      <div class="ruler-angle-badge" id="rulerAngleBadge">0°</div>
      <button class="ruler-knob left" id="rulerRotateLeft" aria-label="Rotate">${iconSvg('rotate', 13)}</button>
      <button class="ruler-knob right" id="rulerRotateRight" aria-label="Rotate">${iconSvg('rotate', 13)}</button>
    `;
    this.angleBadge = this.el.querySelector('#rulerAngleBadge');
  }

  bindEvents() {
    let mode = null;
    let startX = 0;
    let startY = 0;
    let origX = 0;
    let origY = 0;
    let startAngle = 0;
    let origAngle = 0;

    const onDown = (nextMode, e) => {
      e.preventDefault();
      e.stopPropagation();
      mode = nextMode;
      startX = e.clientX;
      startY = e.clientY;
      origX = this.x;
      origY = this.y;
      origAngle = this.angleDeg;
      startAngle = (Math.atan2(e.clientY - this.y, e.clientX - this.x) * 180) / Math.PI;
      this.el.setPointerCapture?.(e.pointerId);
    };

    this.el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ruler-knob')) onDown('rotate', e);
      else onDown('move', e);
    });

    this.el.addEventListener('pointermove', (e) => {
      if (!mode) return;
      if (mode === 'move') {
        this.x = origX + (e.clientX - startX);
        this.y = origY + (e.clientY - startY);
      } else if (mode === 'rotate') {
        const cur = (Math.atan2(e.clientY - this.y, e.clientX - this.x) * 180) / Math.PI;
        let next = origAngle + (cur - startAngle);
        // Normalize to -180..180 and magnetically snap to 45° multiples
        next = ((next + 540) % 360) - 180;
        for (const snap of [-180, -135, -90, -45, 0, 45, 90, 135, 180]) {
          if (Math.abs(next - snap) < 4) {
            next = snap;
            break;
          }
        }
        this.angleDeg = Math.round(next * 10) / 10;
      }
      this.updateTransform();
    });

    const onUp = () => { mode = null; };
    this.el.addEventListener('pointerup', onUp);
    this.el.addEventListener('pointercancel', onUp);
  }

  toggle() {
    this.visible = !this.visible;
    if (this.el) this.el.classList.toggle('hidden', !this.visible);
    if (this.visible) {
      this.x = window.innerWidth * 0.5;
      this.y = window.innerHeight * 0.48;
      this.updateTransform();
    }
    return this.visible;
  }

  updateTransform() {
    if (!this.el) return;
    this.el.style.width = `${this.length}px`;
    this.el.style.height = `${this.thickness}px`;
    this.el.style.left = `${this.x - this.length * 0.5}px`;
    this.el.style.top = `${this.y - this.thickness * 0.5}px`;
    this.el.style.transform = `rotate(${this.angleDeg}deg)`;
    if (this.angleBadge) {
      const disp = Math.abs(Math.round(this.angleDeg === -180 ? 180 : this.angleDeg));
      this.angleBadge.textContent = `${disp}°`;
    }
  }

  /**
   * Projects a screen point onto the nearest straightedge ruler edge if within thresholdPx.
   * Returns { sx, sy, edge } or null.
   */
  projectIfNear(sx, sy, thresholdPx = 22) {
    if (!this.visible) return null;
    const rad = (this.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = sx - this.x;
    const dy = sy - this.y;
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;
    if (Math.abs(localX) > this.length * 0.5 + 14) return null;
    const halfH = this.thickness * 0.5;
    if (Math.abs(localY - -halfH) <= thresholdPx) {
      return this.localToScreen(localX, -halfH - 2, cos, sin, 'top');
    }
    if (Math.abs(localY - halfH) <= thresholdPx) {
      return this.localToScreen(localX, halfH + 2, cos, sin, 'bottom');
    }
    return null;
  }

  lockPointToEdge(sx, sy, edge) {
    const rad = (this.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = sx - this.x;
    const dy = sy - this.y;
    const localX = dx * cos + dy * sin;
    const halfH = this.thickness * 0.5;
    const edgeY = edge === 'top' ? -halfH - 2 : halfH + 2;
    return this.localToScreen(localX, edgeY, cos, sin, edge);
  }

  localToScreen(lx, ly, cos, sin, edge) {
    return {
      sx: this.x + lx * cos - ly * sin,
      sy: this.y + lx * sin + ly * cos,
      edge,
    };
  }
}
