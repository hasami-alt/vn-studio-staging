// Branch Board: GPU-accelerated pan/zoom/pinch canvas of editable scene squares
// with live SVG Bezier arrows, fork/choice actions, and mobile+PC ergonomics.
import { icon } from './icons.js';
import { escapeHtml, parseDocument, serializeDocument } from './parser.js';

const MIN_SCALE = 0.25;
const MAX_SCALE = 2.0;

// In-memory viewport state per branch so adding choices/forks keeps your zoom & pan
const branchViewports = new Map();

function computeColumns(nodes, edges) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));

  for (const e of edges) {
    if (byId.has(e.from) && byId.has(e.to) && e.from !== e.to) {
      adj.get(e.from).push(e.to);
      indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
    }
  }

  const level = new Map();
  const roots = nodes.filter((n) => n.entry || indeg.get(n.id) === 0);
  const queue = roots.length ? roots.map((n) => n.id) : (nodes[0] ? [nodes[0].id] : []);
  for (const r of queue) level.set(r, 0);

  const seen = new Map();
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const lu = level.get(u) || 0;
    for (const v of adj.get(u) || []) {
      const k = `${u}->${v}`;
      const cnt = seen.get(k) || 0;
      if (cnt > 2) continue;
      seen.set(k, cnt + 1);
      const nextLvl = lu + 1;
      if (!level.has(v) || (nextLvl > level.get(v) && nextLvl <= nodes.length)) {
        level.set(v, nextLvl);
        queue.push(v);
      }
    }
  }
  for (const n of nodes) if (!level.has(n.id)) level.set(n.id, 0);

  const cols = new Map();
  for (const n of nodes) {
    const l = level.get(n.id);
    if (!cols.has(l)) cols.set(l, []);
    cols.get(l).push(n);
  }
  const maxCol = Math.max(0, ...cols.keys());
  const orderedCols = [];
  for (let i = 0; i <= maxCol; i++) {
    orderedCols.push(cols.get(i) || []);
  }
  return orderedCols;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function renderBranchBoard(container, branchName, graph, getFile, callbacks) {
  const branchNodes = branchName === 'ALL'
    ? graph.nodes
    : graph.nodes.filter((n) => n.group === branchName);
  const branchIds = new Set(branchNodes.map((n) => n.id));
  const branchEdges = graph.edges.filter((e) => branchIds.has(e.from) && branchIds.has(e.to));
  const cols = computeColumns(branchNodes, branchEdges);

  if (branchNodes.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <p>В этой ветке пока нет сцен.</p>
        <button type="button" class="btn btn-primary btn-sm" data-board-new-scene>${icon('plus', 16)}<span>Создать первую сцену</span></button>
      </div>
    `;
    container.querySelector('[data-board-new-scene]')?.addEventListener('click', () => callbacks.onNewScene?.(branchName));
    return { destroy() {}, redraw() {}, zoomIn() {}, zoomOut() {}, fitToScreen() {}, resetZoom() {} };
  }

  const renderCard = (n) => {
    const file = getFile(n.path);
    const parsed = parseDocument(file ? file.content : '', n.path);
    const linksHtml = n.links.map((l) => {
      const targetExists = graph.nodes.some((x) => x.id === l.target);
      const inBranch = branchIds.has(l.target);
      const labelText = l.label || (l.isChoice ? 'Выбор' : 'Переход');
      return `
        <button type="button" class="bc-link ${!targetExists ? 'is-broken' : ''}" data-jump-card="${escapeHtml(l.target)}" data-exists="${targetExists ? '1' : '0'}" title="${targetExists ? 'Перейти к квадрату' : 'Создать эту сцену'}">
          <span class="bc-link-text">${escapeHtml(labelText)}</span>
          <span class="bc-link-target">→ ${escapeHtml(l.target)}${!targetExists ? ' (нет)' : (!inBranch ? ' ↗' : '')}</span>
        </button>
      `;
    }).join('');

    const badges = [];
    if (n.entry) badges.push('Старт');
    if (n.ending) badges.push('Финал');
    if (n.isDeadEnd && !n.ending) badges.push('Тупик');

    const others = callbacks.getOtherEditors ? callbacks.getOtherEditors(n.path) : [];
    return `
      <article class="board-card ${n.entry ? 'is-entry' : ''} ${n.ending ? 'is-ending' : ''} ${n.conflict ? 'is-conflict' : ''}" data-card-id="${escapeHtml(n.id)}" data-card-path="${escapeHtml(n.path)}">
        <div class="bc-head">
          <input type="text" class="bc-title-input" value="${escapeHtml(parsed.meta.title || n.id)}" aria-label="Название сцены" data-bc-title>
          <div class="bc-head-actions">
            <button type="button" class="icon-btn bc-mini-btn" data-bc-play="${escapeHtml(n.id)}" title="Проиграть с этой сцены" aria-label="Проиграть">
              ${icon('play', 16)}
            </button>
            <button type="button" class="icon-btn bc-mini-btn" data-bc-open="${escapeHtml(n.path)}" title="Открыть полный редактор" aria-label="Открыть полный редактор">
              ${icon('expand', 15)}
            </button>
          </div>
        </div>
        <div class="bc-meta">
          <code>${escapeHtml(n.id)}</code>
          ${n.author ? `<span class="profile-dot is-${escapeHtml(n.author.toLowerCase())}">${escapeHtml(n.author)}</span>` : ''}
          ${others.length ? `<span class="presence-pill">работает: ${escapeHtml(others.join(', '))}</span>` : ''}
          ${badges.length ? `<span class="bc-flag">${escapeHtml(badges.join(' · '))}</span>` : ''}
          <span class="bc-save" data-bc-save>${file?.dirty ? 'черновик' : 'ок'}</span>
        </div>
        <textarea class="bc-textarea" placeholder="Пишите текст, реплики (**ИМЯ:** ...), [Фон: ...]..." data-bc-body>${escapeHtml(parsed.body)}</textarea>
        ${linksHtml ? `<div class="bc-links">${linksHtml}</div>` : ''}
        <div class="bc-actions">
          <button type="button" class="bc-act-btn" data-bc-choice="${escapeHtml(n.id)}">${icon('choice', 15)}<span>Выбор</span></button>
          <button type="button" class="bc-act-btn" data-bc-fork="${escapeHtml(n.id)}">${icon('fork', 15)}<span>Развилка</span></button>
          <button type="button" class="bc-act-btn" data-bc-speak="${escapeHtml(n.id)}">${icon('message', 15)}<span>Реплика</span></button>
        </div>
      </article>
    `;
  };

  container.innerHTML = `
    <div class="board-stage" id="board-stage">
      <div class="board-viewport" id="board-viewport">
        <svg class="board-arrows" id="board-arrows" aria-hidden="true">
          <defs>
            <marker id="ba-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" class="arrow-default"/>
            </marker>
          </defs>
        </svg>
        <div class="board-columns" id="board-columns">
          ${cols.map((col, idx) => `
            <div class="board-col" data-col="${idx}">
              ${col.map(renderCard).join('')}
            </div>
          `).join('')}
        </div>
      </div>

      <div class="board-hud" role="toolbar" aria-label="Масштаб доски">
        <button type="button" class="hud-btn" data-hud="out" title="Отдалить (Ctrl −)" aria-label="Отдалить">${icon('zoomOut', 17)}</button>
        <button type="button" class="hud-pct" data-hud="reset" title="Сбросить масштаб 100% (Ctrl 0)">100%</button>
        <button type="button" class="hud-btn" data-hud="in" title="Приблизить (Ctrl +)" aria-label="Приблизить">${icon('zoomIn', 17)}</button>
        <span class="hud-sep" aria-hidden="true"></span>
        <button type="button" class="hud-btn" data-hud="fit" title="Поместить всю ветку (Shift 1)" aria-label="Поместить всё">${icon('fit', 17)}</button>
      </div>
    </div>
  `;

  const stage = container.querySelector('#board-stage');
  const viewport = container.querySelector('#board-viewport');
  const arrowsSvg = container.querySelector('#board-arrows');
  const pctBtn = container.querySelector('[data-hud="reset"]');

  // Viewport transform state
  const saved = branchViewports.get(branchName);
  const vp = saved
    ? { ...saved }
    : { tx: 24, ty: 24, scale: 1 };

  let rafId = null;
  let arrowRafId = null;
  let spaceHeld = false;

  const saveViewport = () => {
    branchViewports.set(branchName, { tx: vp.tx, ty: vp.ty, scale: vp.scale });
  };

  const applyTransform = (animate = false) => {
    if (animate) {
      viewport.classList.add('is-animating');
      clearTimeout(applyTransform._t);
      applyTransform._t = setTimeout(() => viewport.classList.remove('is-animating'), 240);
    } else {
      viewport.classList.remove('is-animating');
    }
    viewport.style.transform = `translate3d(${vp.tx.toFixed(1)}px, ${vp.ty.toFixed(1)}px, 0) scale(${vp.scale.toFixed(4)})`;
    if (pctBtn) pctBtn.textContent = `${Math.round(vp.scale * 100)}%`;
    saveViewport();
  };

  const scheduleApply = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      applyTransform(false);
    });
  };

  const drawArrows = () => {
    if (!viewport || !arrowsSvg) return;
    const vpRect = viewport.getBoundingClientRect();
    const s = vp.scale || 1;
    const w = Math.max(viewport.scrollWidth, viewport.offsetWidth, 100);
    const h = Math.max(viewport.scrollHeight, viewport.offsetHeight, 100);

    arrowsSvg.setAttribute('width', String(w));
    arrowsSvg.setAttribute('height', String(h));
    arrowsSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    arrowsSvg.querySelectorAll('path.ba-path').forEach((p) => p.remove());

    const ns = 'http://www.w3.org/2000/svg';
    for (const e of branchEdges) {
      const fromEl = viewport.querySelector(`[data-card-id="${CSS.escape(e.from)}"]`);
      const toEl = viewport.querySelector(`[data-card-id="${CSS.escape(e.to)}"]`);
      if (!fromEl || !toEl) continue;

      const r1 = fromEl.getBoundingClientRect();
      const r2 = toEl.getBoundingClientRect();
      // Convert screen coordinates back into unscaled viewport coordinates
      const x1 = (r1.right - vpRect.left) / s;
      const y1 = (r1.top - vpRect.top + r1.height * 0.5) / s;
      const x2 = (r2.left - vpRect.left) / s;
      const y2 = (r2.top - vpRect.top + r2.height * 0.5) / s;

      const path = document.createElementNS(ns, 'path');
      let d;
      if (x2 >= x1 - 4) {
        const dx = Math.max(38, (x2 - x1) * 0.48);
        d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      } else {
        const sx = (r1.left - vpRect.left + r1.width * 0.5) / s;
        const sy = (r1.top - vpRect.top) / s;
        const ex = (r2.left - vpRect.left + r2.width * 0.5) / s;
        const ey = (r2.top - vpRect.top) / s;
        const lift = 36;
        d = `M ${sx} ${sy} C ${sx} ${sy - lift}, ${ex} ${ey - lift}, ${ex} ${ey}`;
      }
      path.setAttribute('d', d);
      path.setAttribute('class', 'ba-path');
      path.setAttribute('marker-end', 'url(#ba-arrow)');
      arrowsSvg.appendChild(path);
    }
  };

  const scheduleArrows = () => {
    if (arrowRafId) return;
    arrowRafId = requestAnimationFrame(() => {
      arrowRafId = null;
      drawArrows();
    });
  };

  const zoomAt = (screenX, screenY, nextScale, animate = false) => {
    const rect = stage.getBoundingClientRect();
    const cx = screenX - rect.left;
    const cy = screenY - rect.top;
    const clamped = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    const ratio = clamped / vp.scale;
    vp.tx = cx - (cx - vp.tx) * ratio;
    vp.ty = cy - (cy - vp.ty) * ratio;
    vp.scale = clamped;
    applyTransform(animate);
  };

  const zoomBy = (factor, animate = true) => {
    const rect = stage.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, vp.scale * factor, animate);
  };

  const centerOnCard = (cardId, targetScale = null, animate = true) => {
    const card = viewport.querySelector(`[data-card-id="${CSS.escape(cardId)}"]`);
    if (!card) return;
    const stageRect = stage.getBoundingClientRect();
    const vpRect = viewport.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const s = vp.scale;

    const cardCenterX = (cardRect.left - vpRect.left + cardRect.width / 2) / s;
    const cardCenterY = (cardRect.top - vpRect.top + cardRect.height / 2) / s;

    const nextS = targetScale !== null ? clamp(targetScale, MIN_SCALE, MAX_SCALE) : s;
    vp.scale = nextS;
    vp.tx = stageRect.width / 2 - cardCenterX * nextS;
    // Slight upward offset on mobile so software keyboard doesn't cover card
    const yRatio = window.innerWidth < 720 ? 0.34 : 0.46;
    vp.ty = stageRect.height * yRatio - cardCenterY * nextS;
    applyTransform(animate);
  };

  const fitToScreen = (animate = true) => {
    const stageRect = stage.getBoundingClientRect();
    if (!stageRect.width || !stageRect.height) return;
    const contentW = viewport.offsetWidth || 360;
    const contentH = viewport.offsetHeight || 240;
    const padX = window.innerWidth < 720 ? 24 : 56;
    const padY = window.innerWidth < 720 ? 84 : 76;
    const sx = (stageRect.width - padX) / contentW;
    const sy = (stageRect.height - padY) / contentH;
    const targetScale = clamp(Math.min(sx, sy, 1), MIN_SCALE, 1);

    vp.scale = targetScale;
    vp.tx = (stageRect.width - contentW * targetScale) / 2;
    vp.ty = Math.max(18, (stageRect.height - contentH * targetScale - 36) / 2);
    applyTransform(animate);
  };

  const resetZoom = (animate = true) => {
    if (callbacks.focusCardId) {
      centerOnCard(callbacks.focusCardId, 1, animate);
      return;
    }
    const firstCard = viewport.querySelector('.board-card');
    if (firstCard && vp.scale < 0.95) {
      centerOnCard(firstCard.getAttribute('data-card-id'), 1, animate);
    } else {
      const rect = stage.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1, animate);
    }
  };

  // Auto-grow textareas
  const fitHeight = (ta) => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(96, Math.min(340, ta.scrollHeight))}px`;
  };

  // Bind card controls
  container.querySelectorAll('.board-card').forEach((card) => {
    const id = card.getAttribute('data-card-id');
    const path = card.getAttribute('data-card-path');
    const titleInput = card.querySelector('[data-bc-title]');
    const bodyInput = card.querySelector('[data-bc-body]');
    const saveEl = card.querySelector('[data-bc-save]');

    fitHeight(bodyInput);

    let saveTimer = null;
    const commitCardSave = async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const latestFile = getFile(path);
      if (!latestFile) return;
      const latestParsed = parseDocument(latestFile.content, path);
      latestParsed.meta.title = titleInput.value.trim() || id;
      if (callbacks.activeProfile) {
        latestParsed.meta.author = callbacks.activeProfile;
      }
      const nextRaw = serializeDocument(latestParsed.meta, bodyInput.value);
      if (nextRaw === latestFile.content) return;
      await callbacks.onSaveCard?.(path, nextRaw);
      if (saveEl) saveEl.textContent = navigator.onLine ? 'ок' : 'офлайн';
      scheduleArrows();
    };
    const scheduleSave = () => {
      if (saveEl) saveEl.textContent = 'не сохр.';
      if (saveTimer) clearTimeout(saveTimer);
      const tail = (bodyInput.value || '').slice(-1);
      const delay = /[\s.,!?;:\n]/.test(tail) ? 140 : 450;
      saveTimer = setTimeout(commitCardSave, delay);
    };
    const flushCardOnHide = () => {
      if (saveTimer) commitCardSave();
    };
    window.addEventListener('pagehide', flushCardOnHide);
    card._flushSave = flushCardOnHide;

    titleInput.addEventListener('input', scheduleSave);
    bodyInput.addEventListener('input', () => {
      fitHeight(bodyInput);
      scheduleArrows();
      scheduleSave();
    });

    // Mobile comfort: if zoomed way out when tapping a textarea/title to type, smoothly zoom to 100% on this card
    const ensureReadableForTyping = () => {
      if (vp.scale < 0.85) {
        centerOnCard(id, 1, true);
      }
      callbacks.onFocusCard?.(path, titleInput.value.trim() || id);
    };
    bodyInput.addEventListener('focus', ensureReadableForTyping);
    titleInput.addEventListener('focus', ensureReadableForTyping);

    card.querySelector('[data-bc-play]')?.addEventListener('click', () => callbacks.onPlayFrom?.(id));
    card.querySelector('[data-bc-open]')?.addEventListener('click', () => callbacks.onOpenFull?.(path));
    card.querySelector('[data-bc-choice]')?.addEventListener('click', () => callbacks.onAddChoice?.(id, path, () => bodyInput.value));
    card.querySelector('[data-bc-fork]')?.addEventListener('click', () => callbacks.onCreateFork?.(id, path, () => bodyInput.value));
    card.querySelector('[data-bc-speak]')?.addEventListener('click', () => {
      callbacks.onInsertDialogue?.(bodyInput, () => {
        fitHeight(bodyInput);
        scheduleArrows();
        scheduleSave();
      });
    });

    card.querySelectorAll('[data-jump-card]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-jump-card');
        const exists = btn.getAttribute('data-exists') === '1';
        if (!exists) {
          callbacks.onCreateMissing?.(targetId, branchName);
          return;
        }
        const targetCard = viewport.querySelector(`[data-card-id="${CSS.escape(targetId)}"]`);
        if (targetCard) {
          centerOnCard(targetId, Math.max(vp.scale, window.innerWidth < 720 ? 0.95 : 0.85), true);
          targetCard.classList.add('is-flash');
          setTimeout(() => targetCard.classList.remove('is-flash'), 900);
        } else {
          callbacks.onJumpExternal?.(targetId);
        }
      });
    });
  });

  // ---------- Pan & Pinch Zoom Interactions ----------
  const pointers = new Map();
  let panStart = null;
  let pinchStart = null;
  let lastTap = 0;

  const isInteractiveTarget = (target) => {
    if (spaceHeld) return false;
    return Boolean(target.closest('textarea, input, button, select, a, .board-hud'));
  };

  stage.addEventListener('pointerdown', (e) => {
    // Allow middle-button pan anywhere on PC
    const isMiddle = e.button === 1;
    if (!isMiddle && e.button !== 0 && e.pointerType === 'mouse') return;

    // For single-pointer on an input/button, let native interaction happen
    if (pointers.size === 0 && !isMiddle && isInteractiveTarget(e.target)) {
      return;
    }

    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      // Double-tap empty background toggles fit <-> 100%
      if (!isInteractiveTarget(e.target) && e.pointerType !== 'mouse') {
        const now = Date.now();
        if (now - lastTap < 280) {
          if (Math.abs(vp.scale - 1) < 0.08) fitToScreen(true);
          else resetZoom(true);
          lastTap = 0;
          pointers.clear();
          return;
        }
        lastTap = now;
      }

      panStart = { x: e.clientX, y: e.clientY, tx: vp.tx, ty: vp.ty };
      stage.classList.add('is-panning');
      stage.setPointerCapture?.(e.pointerId);
    } else if (pointers.size === 2) {
      // Two-finger pinch zoom works smoothly
      const pts = Array.from(pointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      pinchStart = {
        dist: Math.max(dist, 10),
        scale: vp.scale,
        midX,
        midY,
        tx: vp.tx,
        ty: vp.ty
      };
      panStart = null;
      stage.setPointerCapture?.(e.pointerId);
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1 && panStart) {
      vp.tx = panStart.tx + (e.clientX - panStart.x);
      vp.ty = panStart.ty + (e.clientY - panStart.y);
      scheduleApply();
    } else if (pointers.size === 2 && pinchStart) {
      const pts = Array.from(pointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const rect = stage.getBoundingClientRect();
      const nextScale = clamp(pinchStart.scale * (dist / pinchStart.dist), MIN_SCALE, MAX_SCALE);
      const ratio = nextScale / pinchStart.scale;
      const anchorX = pinchStart.midX - rect.left;
      const anchorY = pinchStart.midY - rect.top;

      vp.scale = nextScale;
      vp.tx = anchorX - (anchorX - pinchStart.tx) * ratio + (midX - pinchStart.midX);
      vp.ty = anchorY - (anchorY - pinchStart.ty) * ratio + (midY - pinchStart.midY);
      scheduleApply();
    }
  });

  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 0) {
      panStart = null;
      stage.classList.remove('is-panning');
    }
  };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  // Wheel zoom & trackpad pan (PC)
  const onWheel = (e) => {
    // Allow natural scrolling inside a textarea that actually overflows vertically
    const ta = e.target.closest?.('textarea');
    if (ta && !e.ctrlKey && !e.metaKey && ta.scrollHeight > ta.clientHeight + 2) {
      const atTop = ta.scrollTop <= 0 && e.deltaY < 0;
      const atBottom = ta.scrollTop + ta.clientHeight >= ta.scrollHeight - 1 && e.deltaY > 0;
      if (!atTop && !atBottom) return;
    }

    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      // Pinch-to-zoom on trackpad or Ctrl+Wheel on mouse
      const factor = Math.exp(-e.deltaY * 0.008);
      zoomAt(e.clientX, e.clientY, vp.scale * factor, false);
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      // Smooth 2D trackpad pan or Shift+wheel horizontal pan
      vp.tx -= (e.shiftKey ? (e.deltaY || e.deltaX) : e.deltaX);
      vp.ty -= (e.shiftKey ? 0 : e.deltaY);
      scheduleApply();
    } else {
      // Mouse wheel on board pans cleanly or zooms? Zoom feels great when over empty space; pan when scrolling over long columns.
      if (!e.target.closest('.board-card')) {
        const factor = e.deltaY < 0 ? 1.1 : 0.91;
        zoomAt(e.clientX, e.clientY, vp.scale * factor, false);
      } else {
        vp.tx -= e.deltaX;
        vp.ty -= e.deltaY;
        scheduleApply();
      }
    }
  };
  stage.addEventListener('wheel', onWheel, { passive: false });

  // Touch pinch fallback for Safari/iOS multi-touch stability
  let iosPinchStartDist = null;
  let iosPinchStartScale = 1;
  const onTouchStart = (e) => {
    if (e.touches.length === 2) {
      iosPinchStartDist = Math.hypot(
        e.touches[1].clientX - e.touches[0].clientX,
        e.touches[1].clientY - e.touches[0].clientY
      );
      iosPinchStartScale = vp.scale;
    }
  };
  const onTouchMove = (e) => {
    if (e.touches.length === 2 && iosPinchStartDist) {
      e.preventDefault();
      const dist = Math.hypot(
        e.touches[1].clientX - e.touches[0].clientX,
        e.touches[1].clientY - e.touches[0].clientY
      );
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      zoomAt(midX, midY, iosPinchStartScale * (dist / iosPinchStartDist), false);
    }
  };
  const onTouchEnd = (e) => {
    if (e.touches.length < 2) iosPinchStartDist = null;
  };
  stage.addEventListener('touchstart', onTouchStart, { passive: true });
  stage.addEventListener('touchmove', onTouchMove, { passive: false });
  stage.addEventListener('touchend', onTouchEnd, { passive: true });

  // Floating HUD buttons
  stage.querySelector('[data-hud="in"]')?.addEventListener('click', () => zoomBy(1.2));
  stage.querySelector('[data-hud="out"]')?.addEventListener('click', () => zoomBy(0.83));
  stage.querySelector('[data-hud="fit"]')?.addEventListener('click', () => fitToScreen(true));
  stage.querySelector('[data-hud="reset"]')?.addEventListener('click', () => resetZoom(true));

  // Keyboard shortcuts (PC)
  const onKeyDown = (e) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (e.code === 'Space' && !typing) {
      spaceHeld = true;
      stage.classList.add('is-space-pan');
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      zoomBy(1.18);
    } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
      e.preventDefault();
      zoomBy(0.85);
    } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault();
      resetZoom(true);
    } else if (e.shiftKey && e.key === '1' && !typing) {
      e.preventDefault();
      fitToScreen(true);
    }
  };
  const onKeyUp = (e) => {
    if (e.code === 'Space') {
      spaceHeld = false;
      stage.classList.remove('is-space-pan');
    }
  };
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);

  // Observe card/content resizes so arrows stay pixel-exact
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => scheduleArrows()) : null;
  if (ro) ro.observe(viewport);

  const onResize = () => scheduleArrows();
  window.addEventListener('resize', onResize);

  // Initial transform & arrows
  requestAnimationFrame(() => {
    drawArrows();
    if (!saved) {
      // First open of this branch: fit nicely if multiple columns, or center first card comfortably
      if (cols.length >= 2) fitToScreen(false);
      else {
        const firstId = branchNodes[0]?.id;
        if (firstId) centerOnCard(firstId, 1, false);
        else applyTransform(false);
      }
    } else {
      applyTransform(false);
    }

    if (callbacks.focusCardId) {
      setTimeout(() => {
        centerOnCard(callbacks.focusCardId, Math.max(vp.scale, window.innerWidth < 720 ? 0.96 : 0.9), true);
        const card = viewport.querySelector(`[data-card-id="${CSS.escape(callbacks.focusCardId)}"]`);
        if (card) {
          card.classList.add('is-flash');
          setTimeout(() => card.classList.remove('is-flash'), 900);
        }
      }, 40);
    }
  });

  return {
    destroy() {
      if (rafId) cancelAnimationFrame(rafId);
      if (arrowRafId) cancelAnimationFrame(arrowRafId);
      ro?.disconnect();
      container.querySelectorAll('.board-card').forEach((c) => {
        if (c._flushSave) {
          c._flushSave();
          window.removeEventListener('pagehide', c._flushSave);
        }
      });
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('touchstart', onTouchStart);
      stage.removeEventListener('touchmove', onTouchMove);
      stage.removeEventListener('touchend', onTouchEnd);
    },
    redraw: scheduleArrows,
    zoomIn: () => zoomBy(1.2),
    zoomOut: () => zoomBy(0.83),
    fitToScreen: () => fitToScreen(true),
    resetZoom: () => resetZoom(true)
  };
}
