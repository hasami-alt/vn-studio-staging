// Zero-dependency interactive SVG dialogue branch map with automatic layered DAG layout.
import { STATUS_LABELS, escapeHtml } from './parser.js';

const NODE_W = 196;
const NODE_H = 68;
const GAP_X = 72;
const GAP_Y = 34;
const PAD = 48;

function computeLayout(nodes, missingNodes, edges) {
  const all = [...nodes, ...missingNodes];
  const byId = new Map(all.map((n) => [n.id, n]));
  const adj = new Map(all.map((n) => [n.id, []]));
  const indeg = new Map(all.map((n) => [n.id, 0]));

  for (const e of edges) {
    if (byId.has(e.from) && byId.has(e.to) && e.from !== e.to) {
      adj.get(e.from).push(e.to);
      indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
    }
  }

  // BFS longest-path layering starting from entry nodes / 0-indegree nodes
  const level = new Map();
  const roots = all.filter((n) => n.entry || (indeg.get(n.id) === 0 && !n.missing));
  const queue = roots.length ? roots.map((n) => n.id) : (all[0] ? [all[0].id] : []);
  for (const r of queue) level.set(r, 0);

  const visitedCount = new Map();
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const lu = level.get(u) || 0;
    for (const v of adj.get(u) || []) {
      const nextLvl = lu + 1;
      const seen = visitedCount.get(`${u}->${v}`) || 0;
      if (seen > 2) continue; // cycle guard
      visitedCount.set(`${u}->${v}`, seen + 1);
      if (!level.has(v) || (nextLvl > level.get(v) && nextLvl <= all.length)) {
        level.set(v, nextLvl);
        queue.push(v);
      }
    }
  }

  for (const n of all) {
    if (!level.has(n.id)) level.set(n.id, 0);
  }

  // Group by layer
  const layers = new Map();
  for (const n of all) {
    const l = level.get(n.id);
    if (!layers.has(l)) layers.set(l, []);
    layers.get(l).push(n);
  }

  const maxLayer = Math.max(0, ...layers.keys());
  let maxRows = 1;
  for (const arr of layers.values()) {
    arr.sort((a, b) => {
      if (a.group !== b.group) return a.group.localeCompare(b.group, 'ru');
      return a.id.localeCompare(b.id);
    });
    if (arr.length > maxRows) maxRows = arr.length;
  }

  const totalH = maxRows * (NODE_H + GAP_Y) - GAP_Y + PAD * 2;
  const totalW = (maxLayer + 1) * (NODE_W + GAP_X) - GAP_X + PAD * 2;
  const positions = new Map();

  for (const [l, arr] of layers.entries()) {
    const colH = arr.length * (NODE_H + GAP_Y) - GAP_Y;
    const offsetY = (totalH - colH) / 2;
    const x = PAD + l * (NODE_W + GAP_X);
    arr.forEach((n, idx) => {
      positions.set(n.id, {
        x,
        y: offsetY + idx * (NODE_H + GAP_Y)
      });
    });
  }

  return { positions, width: Math.max(totalW, 420), height: Math.max(totalH, 320) };
}

export class GraphView {
  constructor(container, callbacks) {
    this.container = container;
    this.cb = callbacks;
    this.tx = 0;
    this.ty = 0;
    this.scale = 1;
    this.selectedId = null;
    this.pointers = new Map();
    this.dragStart = null;
    this.pinchStartDist = null;
    this.pinchStartScale = 1;
    this.lastGraph = null;
  }

  render(graph, filterGroup = 'ALL') {
    const visibleNodes = filterGroup === 'ALL'
      ? graph.nodes
      : graph.nodes.filter((n) => n.group === filterGroup);
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = graph.edges.filter((e) => visibleIds.has(e.from) || visibleIds.has(e.to));
    const visibleMissing = graph.missingNodes.filter((m) =>
      visibleEdges.some((e) => e.to === m.id && visibleIds.has(e.from))
    );
    const allAllowed = new Set([
      ...visibleIds,
      ...visibleMissing.map((m) => m.id)
    ]);
    const finalEdges = visibleEdges.filter((e) => allAllowed.has(e.from) && allAllowed.has(e.to));

    const layout = computeLayout(visibleNodes, visibleMissing, finalEdges);
    this.lastGraph = { ...graph, visibleNodes, visibleMissing, finalEdges, layout };

    if (visibleNodes.length === 0) {
      this.container.innerHTML = `<div class="empty-state"><p>Пока нет сцен для отображения карты.</p></div>`;
      return;
    }

    const edgePaths = finalEdges.map((e) => {
      const p1 = layout.positions.get(e.from);
      const p2 = layout.positions.get(e.to);
      if (!p1 || !p2) return '';

      let d;
      if (p2.x > p1.x + 10) {
        const x1 = p1.x + NODE_W;
        const y1 = p1.y + NODE_H / 2;
        const x2 = p2.x;
        const y2 = p2.y + NODE_H / 2;
        const dx = Math.max(40, (x2 - x1) * 0.5);
        d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      } else {
        // Back-edge or same-column arc
        const x1 = p1.x + NODE_W / 2;
        const y1 = p1.y;
        const x2 = p2.x + NODE_W / 2;
        const y2 = p2.y;
        const lift = 36 + Math.abs(x1 - x2) * 0.1;
        d = `M ${x1} ${y1} C ${x1} ${y1 - lift}, ${x2} ${y2 - lift}, ${x2} ${y2}`;
      }

      const active = this.selectedId && (e.from === this.selectedId || e.to === this.selectedId);
      const cls = `graph-edge ${e.broken ? 'is-broken' : ''} ${active ? 'is-active' : ''}`;
      const marker = e.broken ? 'url(#arrow-broken)' : (active ? 'url(#arrow-active)' : 'url(#arrow)');
      return `<path class="${cls}" d="${d}" marker-end="${marker}" />`;
    }).join('');

    const nodeEls = [...visibleNodes, ...visibleMissing].map((n) => {
      const pos = layout.positions.get(n.id);
      if (!pos) return '';
      const classes = ['graph-node'];
      if (n.missing) classes.push('is-missing');
      else if (n.ending) classes.push('is-ending');
      else if (n.entry) classes.push('is-entry');
      else if (n.isDeadEnd) classes.push('is-deadend');
      if (n.conflict) classes.push('is-conflict');
      if (this.selectedId === n.id) classes.push('is-selected');

      const subtitle = n.missing
        ? 'Создать сцену'
        : (n.ending ? 'Финал' : (n.isDeadEnd ? 'Тупик' : (STATUS_LABELS[n.status] || n.status)));
      const metaRight = n.missing ? '' : (n.dirty ? 'не сохранено' : `${n.words} сл.`);
      const safeTitle = n.title.length > 22 ? n.title.slice(0, 21) + '…' : n.title;

      return `
        <g class="${classes.join(' ')}" data-node-id="${escapeHtml(n.id)}" data-missing="${n.missing ? '1' : '0'}" transform="translate(${pos.x}, ${pos.y})">
          <rect width="${NODE_W}" height="${NODE_H}" rx="12" ry="12"/>
          <text class="gn-title" x="14" y="27">${escapeHtml(safeTitle)}</text>
          <text class="gn-sub" x="14" y="49">${escapeHtml(subtitle)}</text>
          ${metaRight ? `<text class="gn-meta" x="${NODE_W - 14}" y="49" text-anchor="end">${escapeHtml(metaRight)}</text>` : ''}
        </g>
      `;
    }).join('');

    this.container.innerHTML = `
      <svg class="graph-svg" width="100%" height="100%" role="img" aria-label="Карта веток сценария">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" class="arrow-default"/>
          </marker>
          <marker id="arrow-active" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" class="arrow-active"/>
          </marker>
          <marker id="arrow-broken" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" class="arrow-broken"/>
          </marker>
        </defs>
        <g class="graph-viewport">
          <g class="graph-edges">${edgePaths}</g>
          <g class="graph-nodes">${nodeEls}</g>
        </g>
      </svg>
    `;

    const prevTransform = { tx: this.tx, ty: this.ty, scale: this.scale };
    this.svg = this.container.querySelector('.graph-svg');
    this.viewport = this.container.querySelector('.graph-viewport');
    this.bindInteractions();
    if (this._keepTransform) {
      this.tx = prevTransform.tx;
      this.ty = prevTransform.ty;
      this.scale = prevTransform.scale;
      this._keepTransform = false;
      this.applyTransform();
    } else {
      this.fitToScreen();
    }
  }

  applyTransform() {
    if (!this.viewport) return;
    this.viewport.setAttribute('transform', `translate(${this.tx}, ${this.ty}) scale(${this.scale})`);
  }

  fitToScreen() {
    if (!this.lastGraph || !this.container) return;
    const rect = this.container.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const { width, height } = this.lastGraph.layout;
    const scaleX = rect.width / width;
    const scaleY = rect.height / height;
    this.scale = Math.max(0.2, Math.min(1.15, Math.min(scaleX, scaleY) * 0.92));
    this.tx = (rect.width - width * this.scale) / 2;
    this.ty = (rect.height - height * this.scale) / 2;
    this.applyTransform();
  }

  zoomBy(factor) {
    if (!this.container) return;
    const rect = this.container.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const next = Math.max(0.18, Math.min(2.4, this.scale * factor));
    this.tx = cx - (cx - this.tx) * (next / this.scale);
    this.ty = cy - (cy - this.ty) * (next / this.scale);
    this.scale = next;
    this.applyTransform();
  }

  bindInteractions() {
    if (!this.svg) return;
    let moved = false;
    let downNode = null;

    this.svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const targetNode = e.target.closest?.('[data-node-id]') || null;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.svg.setPointerCapture?.(e.pointerId);
      if (this.pointers.size === 1) {
        this.dragStart = { x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty };
        downNode = targetNode ? {
          id: targetNode.getAttribute('data-node-id'),
          missing: targetNode.getAttribute('data-missing') === '1'
        } : null;
        moved = false;
      } else if (this.pointers.size === 2) {
        const pts = Array.from(this.pointers.values());
        this.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.pinchStartScale = this.scale;
        downNode = null;
      }
    });

    this.svg.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pointers.size === 1 && this.dragStart) {
        const dx = e.clientX - this.dragStart.x;
        const dy = e.clientY - this.dragStart.y;
        if (Math.hypot(dx, dy) > 6) moved = true;
        this.tx = this.dragStart.tx + dx;
        this.ty = this.dragStart.ty + dy;
        this.applyTransform();
      } else if (this.pointers.size === 2 && this.pinchStartDist) {
        moved = true;
        const pts = Array.from(this.pointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const factor = dist / this.pinchStartDist;
        const next = Math.max(0.18, Math.min(2.4, this.pinchStartScale * factor));
        const rect = this.container.getBoundingClientRect();
        const cx = (pts[0].x + pts[1].x) / 2 - rect.left;
        const cy = (pts[0].y + pts[1].y) / 2 - rect.top;
        this.tx = cx - (cx - this.tx) * (next / this.scale);
        this.ty = cy - (cy - this.ty) * (next / this.scale);
        this.scale = next;
        this.applyTransform();
      }
    });

    const endPointer = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchStartDist = null;
      if (this.pointers.size === 0 && !moved) {
        if (downNode) {
          this.selectedId = downNode.id;
          this.cb.onSelectNode?.(downNode.id, downNode.missing);
        } else {
          this.selectedId = null;
          this.cb.onSelectNode?.(null, false);
        }
      }
      if (this.pointers.size === 0) {
        this.dragStart = null;
        downNode = null;
      }
    };

    this.svg.addEventListener('pointerup', endPointer);
    this.svg.addEventListener('pointercancel', endPointer);

    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.container.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const next = Math.max(0.18, Math.min(2.4, this.scale * factor));
      this.tx = cx - (cx - this.tx) * (next / this.scale);
      this.ty = cy - (cy - this.ty) * (next / this.scale);
      this.scale = next;
      this.applyTransform();
    }, { passive: false });
  }
}
