import { setIcon } from './icons.js';

/**
 * Interactive Obsidian-style Visual Mind Graph with:
 * - Local Neighborhood depth toggle (All / 1-Hop / 2-Hop, #40)
 * - Direct Drag-to-Link portal creation mode (#40)
 * - Persistent spatial canvas node coordinates saved to IndexedDB (#41)
 * - Tag stamp & badge color cluster threads (#39)
 */
export class GraphView {
  constructor(callbacks) {
    this.cb = callbacks;
    this.modal = document.getElementById('graphModal');
    this.canvas = document.getElementById('graphCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.btnCluster = document.getElementById('btnGraphClusterEdges');
    this.btnDepth = document.getElementById('btnGraphDepth');
    this.btnLinkMode = document.getElementById('btnGraphLinkMode');
    this.btnUnpin = document.getElementById('btnGraphUnpin');

    this.isOpen = false;
    this.showClusterEdges = true;
    this.depthMode = 'all'; // 'all' | '1' | '2'
    this.linkMode = false;
    this.linkDraft = null;
    this.nodes = [];
    this.edges = [];
    this.allNotes = [];
    this.activeNoteId = null;
    this.imageCache = new Map();

    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.draggingNode = null;
    this.panning = false;
    this.pointerStart = null;
    this.pointerMoved = false;
    this.hoveredNode = null;
    this.rafId = null;
    this.physicsTicks = 0;

    setIcon(document.getElementById('btnGraphClose'), 'close', 18);
    setIcon(document.getElementById('btnGraphReset'), 'center', 18);
    setIcon(this.btnCluster, 'cluster', 18);
    if (this.btnLinkMode) setIcon(this.btnLinkMode, 'linkDrag', 18);
    if (this.btnUnpin) setIcon(this.btnUnpin, 'pin', 17);

    this.bindEvents();
  }

  bindEvents() {
    document.getElementById('btnGraphClose').addEventListener('click', () => this.close());
    document.getElementById('btnGraphReset').addEventListener('click', () => this.fitCamera());
    this.btnCluster.addEventListener('click', () => {
      this.showClusterEdges = !this.showClusterEdges;
      this.btnCluster.classList.toggle('active', this.showClusterEdges);
      this.draw();
    });
    this.btnDepth?.addEventListener('click', () => {
      const order = ['all', '1', '2'];
      this.depthMode = order[(order.indexOf(this.depthMode) + 1) % order.length];
      this.btnDepth.textContent = this.depthMode === 'all' ? '∞' : `${this.depthMode}H`;
      this.buildGraph(this.allNotes);
      this.fitCamera();
      this.physicsTicks = 0;
      this.startLoop();
    });
    this.btnLinkMode?.addEventListener('click', () => {
      this.linkMode = !this.linkMode;
      this.btnLinkMode.classList.toggle('active', this.linkMode);
    });
    this.btnUnpin?.addEventListener('click', () => {
      for (const n of this.nodes) {
        n.pinned = false;
        n.note.graphPinned = false;
        n.note.graphX = null;
        n.note.graphY = null;
      }
      this.cb.onPersistGraphLayout?.(this.nodes.map((n) => n.note));
      this.physicsTicks = 0;
      this.startLoop();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const w = this.screenToWorld(sx, sy);

      this.pointerStart = { sx, sy };
      this.pointerMoved = false;
      this.canvas.setPointerCapture?.(e.pointerId);

      const hit = this.findNodeAt(w.x, w.y);
      if (hit && this.linkMode) {
        this.linkDraft = { source: hit, wx: w.x, wy: w.y };
      } else if (hit) {
        this.draggingNode = hit;
        hit.pinned = true;
      } else {
        this.panning = true;
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const w = this.screenToWorld(sx, sy);

      if (this.pointerStart && Math.hypot(sx - this.pointerStart.sx, sy - this.pointerStart.sy) > 7) {
        this.pointerMoved = true;
      }

      if (this.linkDraft) {
        this.linkDraft.wx = w.x;
        this.linkDraft.wy = w.y;
        this.draw();
        return;
      }

      if (this.draggingNode) {
        this.draggingNode.x = w.x;
        this.draggingNode.y = w.y;
        this.draggingNode.vx = 0;
        this.draggingNode.vy = 0;
        this.draw();
        return;
      }

      if (this.panning && this.pointerStart) {
        this.panX += sx - this.pointerStart.sx;
        this.panY += sy - this.pointerStart.sy;
        this.pointerStart = { sx, sy };
        this.draw();
        return;
      }

      const hover = this.findNodeAt(w.x, w.y);
      if (hover !== this.hoveredNode) {
        this.hoveredNode = hover;
        this.canvas.style.cursor = hover ? 'pointer' : 'grab';
        this.draw();
      }
    });

    const onEnd = (e) => {
      if (this.linkDraft) {
        const rect = this.canvas.getBoundingClientRect();
        const w = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        const target = this.findNodeAt(w.x, w.y);
        const source = this.linkDraft.source;
        this.linkDraft = null;
        if (target && target.id !== source.id) {
          this.cb.onCreatePortalLink?.(source.id, target.id);
          this.edges.push({ source, target, kind: 'portal' });
        }
        this.draw();
        return;
      }

      if (this.draggingNode && !this.pointerMoved) {
        const chosen = this.draggingNode.id;
        this.draggingNode = null;
        this.close();
        this.cb.onSelectNote(chosen);
        return;
      }
      if (this.draggingNode) {
        // Persist permanent spatial node coordinate (#41)
        this.draggingNode.note.graphX = this.draggingNode.x;
        this.draggingNode.note.graphY = this.draggingNode.y;
        this.draggingNode.note.graphPinned = true;
        this.draggingNode.pinned = true;
        this.cb.onPersistGraphLayout?.([this.draggingNode.note]);
      }
      this.draggingNode = null;
      this.panning = false;
      this.pointerStart = null;
    };

    this.canvas.addEventListener('pointerup', onEnd);
    this.canvas.addEventListener('pointercancel', onEnd);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const wx = (sx - this.panX) / this.zoom;
        const wy = (sy - this.panY) / this.zoom;
        this.zoom = Math.max(0.28, Math.min(2.6, this.zoom * Math.exp(-e.deltaY * 0.0025)));
        this.panX = sx - wx * this.zoom;
        this.panY = sy - wy * this.zoom;
        this.draw();
      },
      { passive: false }
    );
  }

  open(notes, activeNoteId) {
    this.isOpen = true;
    this.allNotes = notes;
    this.activeNoteId = activeNoteId;
    this.modal.classList.remove('hidden');

    const rect = this.modal.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.floor(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * this.dpr));

    this.buildGraph(notes);
    this.fitCamera();
    this.physicsTicks = 0;
    this.startLoop();
  }

  close() {
    this.isOpen = false;
    this.modal.classList.add('hidden');
    cancelAnimationFrame(this.rafId);
  }

  filterByHopDepth(notes) {
    if (this.depthMode === 'all' || !this.activeNoteId) return notes;
    const maxHops = Number(this.depthMode);
    const adj = new Map();
    for (const n of notes) adj.set(n.id, new Set());
    for (const n of notes) {
      for (const p of n.portals || []) {
        if (adj.has(p.targetNoteId)) {
          adj.get(n.id).add(p.targetNoteId);
          adj.get(p.targetNoteId).add(n.id);
        }
      }
    }
    const visited = new Set([this.activeNoteId]);
    let frontier = [this.activeNoteId];
    for (let d = 0; d < maxHops; d++) {
      const next = [];
      for (const id of frontier) {
        for (const nb of adj.get(id) || []) {
          if (!visited.has(nb)) {
            visited.add(nb);
            next.push(nb);
          }
        }
      }
      frontier = next;
    }
    return notes.filter((n) => visited.has(n.id));
  }

  buildGraph(notes) {
    const visibleNotes = this.filterByHopDepth(notes);
    const count = visibleNotes.length;
    const radius = Math.max(140, count * 38);
    this.nodes = visibleNotes.map((n, idx) => {
      const angle = (idx / Math.max(1, count)) * Math.PI * 2;
      if (n.thumbnailDataUrl && !this.imageCache.has(n.thumbnailDataUrl)) {
        const img = new Image();
        img.onload = () => { if (this.isOpen) this.draw(); };
        img.src = n.thumbnailDataUrl;
        this.imageCache.set(n.thumbnailDataUrl, img);
      }
      const hasSavedPos = typeof n.graphX === 'number' && typeof n.graphY === 'number';
      return {
        id: n.id,
        note: n,
        x: hasSavedPos ? n.graphX : Math.cos(angle) * radius,
        y: hasSavedPos ? n.graphY : Math.sin(angle) * radius,
        vx: 0,
        vy: 0,
        w: 88,
        h: 118,
        pinned: Boolean(n.graphPinned && hasSavedPos),
      };
    });

    const nodeMap = new Map(this.nodes.map((nd) => [nd.id, nd]));
    this.edges = [];
    const seenPortalPairs = new Set();

    for (const n of visibleNotes) {
      for (const p of n.portals || []) {
        if (nodeMap.has(p.targetNoteId) && p.targetNoteId !== n.id) {
          const key = `${n.id}->${p.targetNoteId}`;
          if (!seenPortalPairs.has(key)) {
            seenPortalPairs.add(key);
            this.edges.push({ source: nodeMap.get(n.id), target: nodeMap.get(p.targetNoteId), kind: 'portal' });
          }
        }
      }
    }

    for (let i = 0; i < this.nodes.length; i++) {
      for (let j = i + 1; j < this.nodes.length; j++) {
        const a = this.nodes[i];
        const b = this.nodes[j];
        const sharedTag = (a.note.tagIds || []).some((tid) => (b.note.tagIds || []).includes(tid));
        if (sharedTag || (a.note.badgeColor && a.note.badgeColor === b.note.badgeColor)) {
          this.edges.push({ source: a, target: b, kind: sharedTag ? 'tag' : 'cluster' });
        }
      }
    }
  }

  fitCamera() {
    const rect = this.modal.getBoundingClientRect();
    if (!this.nodes.length) {
      this.zoom = 1;
      this.panX = rect.width * 0.5;
      this.panY = rect.height * 0.5;
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x - n.w);
      minY = Math.min(minY, n.y - n.h);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    const spanW = Math.max(260, maxX - minX + 120);
    const spanH = Math.max(260, maxY - minY + 120);
    this.zoom = Math.max(0.45, Math.min(1.2, Math.min(rect.width / spanW, rect.height / spanH)));
    this.panX = rect.width * 0.5 - ((minX + maxX) * 0.5) * this.zoom;
    this.panY = rect.height * 0.5 - ((minY + maxY) * 0.5) * this.zoom;
    this.draw();
  }

  screenToWorld(sx, sy) {
    return { x: (sx - this.panX) / this.zoom, y: (sy - this.panY) / this.zoom };
  }

  findNodeAt(wx, wy) {
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const n = this.nodes[i];
      if (wx >= n.x - n.w * 0.5 && wx <= n.x + n.w * 0.5 && wy >= n.y - n.h * 0.5 && wy <= n.y + n.h * 0.5) return n;
    }
    return null;
  }

  stepPhysics() {
    const N = this.nodes.length;
    if (N <= 1) return;
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const a = this.nodes[i];
        const b = this.nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist < 385) {
          const force = (6800 / (dist * dist)) * 0.9;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          if (!a.pinned) { a.vx -= fx; a.vy -= fy; }
          if (!b.pinned) { b.vx += fx; b.vy += fy; }
        }
      }
    }
    for (const e of this.edges) {
      if (e.kind !== 'portal' && !this.showClusterEdges) continue;
      const dx = e.target.x - e.source.x;
      const dy = e.target.y - e.source.y;
      const dist = Math.hypot(dx, dy) || 1;
      const rest = e.kind === 'portal' ? 210 : 280;
      const strength = e.kind === 'portal' ? 0.032 : 0.01;
      const force = (dist - rest) * strength;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      if (!e.source.pinned) { e.source.vx += fx; e.source.vy += fy; }
      if (!e.target.pinned) { e.target.vx -= fx; e.target.vy -= fy; }
    }
    for (const n of this.nodes) {
      if (n.pinned) continue;
      n.vx = (n.vx - n.x * 0.004) * 0.82;
      n.vy = (n.vy - n.y * 0.004) * 0.82;
      n.x += n.vx;
      n.y += n.vy;
    }
  }

  startLoop() {
    const tick = () => {
      if (!this.isOpen) return;
      if (this.physicsTicks < 130) {
        this.stepPhysics();
        this.physicsTicks++;
        this.draw();
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.draw();
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  draw() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    ctx.save();
    ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.panX * this.dpr, this.panY * this.dpr);

    for (const e of this.edges) {
      if (e.kind !== 'portal' && !this.showClusterEdges) continue;
      const isHi = this.hoveredNode && (this.hoveredNode === e.source || this.hoveredNode === e.target);
      ctx.save();
      if (e.kind === 'portal') {
        ctx.strokeStyle = isHi ? '#2563eb' : 'rgba(59, 130, 246, 0.58)';
        ctx.lineWidth = isHi ? 3 : 2.1;
      } else if (e.kind === 'tag') {
        ctx.strokeStyle = isHi ? '#059669' : 'rgba(16, 185, 129, 0.42)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 3]);
      } else {
        ctx.strokeStyle = isHi ? e.source.note.badgeColor : 'rgba(148, 163, 184, 0.28)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 5]);
      }
      const mx = (e.source.x + e.target.x) * 0.5;
      const my = (e.source.y + e.target.y) * 0.5 - 24;
      ctx.beginPath();
      ctx.moveTo(e.source.x, e.source.y);
      ctx.quadraticCurveTo(mx, my, e.target.x, e.target.y);
      ctx.stroke();

      if (e.kind === 'portal') {
        const tx = 0.25 * e.source.x + 0.5 * mx + 0.25 * e.target.x;
        const ty = 0.25 * e.source.y + 0.5 * my + 0.25 * e.target.y;
        const ang = Math.atan2(e.target.y - e.source.y, e.target.x - e.source.x);
        ctx.fillStyle = isHi ? '#2563eb' : 'rgba(59, 130, 246, 0.85)';
        ctx.beginPath();
        ctx.moveTo(tx + Math.cos(ang) * 7, ty + Math.sin(ang) * 7);
        ctx.lineTo(tx + Math.cos(ang + 2.4) * 6, ty + Math.sin(ang + 2.4) * 6);
        ctx.lineTo(tx + Math.cos(ang - 2.4) * 6, ty + Math.sin(ang - 2.4) * 6);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // Active drag-to-link preview line
    if (this.linkDraft) {
      ctx.save();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2.6;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(this.linkDraft.source.x, this.linkDraft.source.y);
      ctx.lineTo(this.linkDraft.wx, this.linkDraft.wy);
      ctx.stroke();
      ctx.restore();
    }

    for (const n of this.nodes) {
      const x = n.x - n.w * 0.5;
      const y = n.y - n.h * 0.5;
      const isActive = n.id === this.activeNoteId;
      const isHover = n === this.hoveredNode;

      ctx.save();
      ctx.shadowColor = isActive ? 'rgba(37, 99, 235, 0.35)' : 'rgba(15, 23, 42, 0.18)';
      ctx.shadowBlur = isActive || isHover ? 22 : 12;
      ctx.shadowOffsetY = 5;
      roundRect(ctx, x, y, n.w, n.h, 12);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();

      ctx.save();
      roundRect(ctx, x, y, n.w, n.h, 12);
      ctx.clip();
      const img = n.note.thumbnailDataUrl ? this.imageCache.get(n.note.thumbnailDataUrl) : null;
      if (img && img.complete && img.naturalWidth > 0) ctx.drawImage(img, x, y, n.w, n.h);
      ctx.restore();

      ctx.save();
      roundRect(ctx, x, y, n.w, n.h, 12);
      ctx.lineWidth = isActive ? 3.2 : isHover ? 2.4 : 1.3;
      ctx.strokeStyle = isActive ? '#2563eb' : isHover ? '#60a5fa' : 'rgba(100, 116, 139, 0.35)';
      ctx.stroke();

      ctx.fillStyle = n.note.badgeColor || '#2563eb';
      ctx.beginPath();
      ctx.arc(x + 14, y + 14, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      if (n.pinned) {
        ctx.fillStyle = '#059669';
        ctx.beginPath();
        ctx.arc(x + n.w - 12, y + 12, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.restore();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
