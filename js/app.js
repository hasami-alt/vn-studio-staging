import { icon } from './icons.js';
import { DEFAULT_DOC_CATEGORIES, IS_STAGING, PROFILES, store } from './store.js';
import {
  fetchFileContent,
  fetchFileHistory,
  pushFile,
  syncAuthHashes,
  syncWithGitHub,
  testConnection,
  updatePresence
} from './github.js';
import { isStrongPassword } from './crypto.js';
import {
  GITHUB_WARN_BYTES,
  MAX_ASSET_BYTES,
  dataUrlToBlobUrl,
  decodeTextDataUrl,
  formatBytes,
  getAssetTypeLabel,
  guessMimeFromName,
  isAudioMime,
  isImageMime,
  isPdfMime,
  isTextMime,
  isVideoMime,
  readFileAsDataUrl,
  sanitizeFileName
} from './assets.js';
import {
  STATUS_LABELS,
  buildSceneGraph,
  countWords,
  escapeHtml,
  getCategory,
  getDocGroup,
  parseDocument,
  serializeDocument,
  simpleLineDiff,
  slugifyId
} from './parser.js';
import { GraphView } from './graph.js';
import { renderEditorView } from './editor.js';
import { renderBranchBoard } from './board.js';
import { openPlayer } from './player.js';
import { insertAtCursor } from './editor.js';

const NAV_ITEMS = [
  { id: 'scenes', label: 'Сцены', iconName: 'scenes' },
  { id: 'map', label: 'Карта', iconName: 'map' },
  { id: 'characters', label: 'Персонажи', iconName: 'users' },
  { id: 'docs', label: 'Документы', iconName: 'docs' }
];

const appState = {
  tab: 'scenes',
  activeFilePath: null,
  activeBranch: null, // when set, opens Branch Board for that branch/group
  branchViewMode: 'squares', // squares | schema
  focusCardId: null,
  mapFilter: 'ALL',
  listFilter: 'ALL',
  searchQuery: '',
  searchOpen: false,
  syncState: 'idle', // idle | syncing | error
  syncError: '',
  selectedNodeId: null,
  selectedNodeMissing: false,
  activeEditorHandle: null
};

let pushTimer = null;
let saveDebounceTimer = null;
let pendingSaveTask = null;
let retryInterval = null;
let presenceTimer = null;
let lastPresencePath = null;
let lastPresenceSentAt = 0;
let toastTimer = null;
let graphInstance = null;
let boardHandle = null;

function publishPresence(path = '', title = '', force = false) {
  if (!store.isGitHubConfigured() || !navigator.onLine || !store.settings.activeProfile) return;
  const now = Date.now();
  if (!force && path === lastPresencePath && now - lastPresenceSentAt < 60000) return;
  lastPresencePath = path;
  lastPresenceSentAt = now;
  updatePresence(store, path, title).catch(() => {});
}

const elApp = document.getElementById('app');
const elSidebar = document.getElementById('sidebar');
const elBottomNav = document.getElementById('bottom-nav');
const elTopbar = document.getElementById('topbar');
const elWorkspace = document.getElementById('workspace');
const elModalRoot = document.getElementById('modal-root');
const elPlayerRoot = document.getElementById('player-root');
const elToastRoot = document.getElementById('toast-root');

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#12151a' : '#1e4d8c');
}

function showToast(text, kind = 'info') {
  if (toastTimer) clearTimeout(toastTimer);
  elToastRoot.innerHTML = `<div class="toast is-${kind}">${escapeHtml(text)}</div>`;
  toastTimer = setTimeout(() => {
    elToastRoot.innerHTML = '';
  }, 3000);
}

function formatTime(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '';
  }
}

function getSyncPill() {
  const dirtyCount = store.getDirtyFiles().length;
  const conflictCount = store.getConflictFiles().length;
  if (conflictCount > 0) {
    return { cls: 'is-conflict', icon: 'alert', label: `Конфликт (${conflictCount})` };
  }
  if (appState.syncState === 'syncing') {
    return { cls: 'is-syncing', icon: 'sync', label: 'Сохранение...' };
  }
  if (dirtyCount > 0 || pendingSaveTask) {
    return {
      cls: 'is-pending',
      icon: navigator.onLine ? 'cloud' : 'cloudOff',
      label: 'Не сохранено'
    };
  }
  if (appState.syncState === 'error') {
    return { cls: 'is-error', icon: 'alert', label: 'Не сохранено' };
  }
  return { cls: 'is-ok', icon: 'check', label: 'Сохранено' };
}

function getAllNavItems() {
  const custom = Array.isArray(store.settings.customTabs) ? store.settings.customTabs : [];
  return [
    ...NAV_ITEMS,
    ...custom.map((t) => ({ id: `custom:${t.id}`, customId: t.id, label: t.label, folder: t.folder, iconName: 'docs', isCustom: true }))
  ];
}

function renderNav() {
  const allItems = getAllNavItems();
  const navHtml = allItems.map((item) => {
    const active = !appState.activeFilePath && !appState.activeBranch && appState.tab === item.id;
    return `
      <div class="nav-row ${item.isCustom ? 'is-custom' : ''}">
        <button type="button" class="nav-btn ${active ? 'is-active' : ''}" data-nav="${escapeHtml(item.id)}" aria-current="${active ? 'page' : 'false'}">
          ${icon(item.iconName, 20)}
          <span>${escapeHtml(item.label)}</span>
        </button>
        ${item.isCustom ? `<button type="button" class="nav-del-btn" data-del-tab="${escapeHtml(item.customId)}" title="Убрать вкладку" aria-label="Убрать вкладку">${icon('close', 13)}</button>` : ''}
      </div>
    `;
  }).join('');

  const mobileNavHtml = NAV_ITEMS.map((item) => {
    const active = !appState.activeFilePath && !appState.activeBranch && appState.tab === item.id;
    return `
      <button type="button" class="nav-btn ${active ? 'is-active' : ''}" data-nav="${item.id}" aria-current="${active ? 'page' : 'false'}">
        ${icon(item.iconName, 20)}
        <span>${item.label}</span>
      </button>
    `;
  }).join('');

  elSidebar.innerHTML = `
    <div class="brand-block">
      <div class="brand-mark">${icon('map', 18)}</div>
      <div class="brand-name">VN Studio</div>
    </div>
    <nav class="sidebar-nav">
      ${navHtml}
      <button type="button" class="nav-add-subtle" data-add-custom-tab title="Добавить вкладку" aria-label="Добавить вкладку">
        ${icon('plus', 15)}<span>Добавить вкладку</span>
      </button>
    </nav>
    <div class="sidebar-bottom">
      <button type="button" class="sidebar-util" data-open-settings>
        ${icon('settings', 18)}<span>Настройки</span>
      </button>
    </div>
  `;

  elBottomNav.innerHTML = mobileNavHtml;
  elBottomNav.hidden = Boolean(appState.activeFilePath || appState.activeBranch);

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      destroyBoard();
      appState.activeEditorHandle?.destroy?.();
      appState.activeFilePath = null;
      appState.activeBranch = null;
      appState.activeEditorHandle = null;
      publishPresence('', '', true);
      appState.tab = btn.getAttribute('data-nav');
      appState.searchOpen = false;
      appState.searchQuery = '';
      render();
    });
  });

  elSidebar.querySelector('[data-add-custom-tab]')?.addEventListener('click', openAddCustomTabModal);

  elSidebar.querySelectorAll('[data-del-tab]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-del-tab');
      const tab = (store.settings.customTabs || []).find((t) => t.id === id);
      if (!tab) return;
      openConfirmModal(
        `Убрать вкладку «${tab.label}»?`,
        `Вкладка исчезнет из боковой панели. Сами .md файлы в папке ${tab.folder}/ останутся в разделе «Документы» и в GitHub.`,
        'Убрать',
        async () => {
          const next = (store.settings.customTabs || []).filter((t) => t.id !== id);
          await store.saveSettings({ customTabs: next });
          scheduleAutoPush();
          if (appState.tab === `custom:${id}`) appState.tab = 'docs';
          render();
        }
      );
    });
  });

  elSidebar.querySelector('[data-open-settings]')?.addEventListener('click', openSettingsModal);
}

function renderTopbar() {
  const pill = getSyncPill();
  const activeFile = appState.activeFilePath ? store.getFile(appState.activeFilePath) : null;

  let leftHtml;
  if (activeFile) {
    const parsed = parseDocument(activeFile.content, activeFile.path);
    const title = parsed.meta.title || parsed.meta.name || activeFile.path.split('/').pop();
    leftHtml = `
      <button type="button" class="icon-btn back-btn" data-go-back aria-label="Закрыть файл" title="Закрыть файл">${icon('close', 21)}</button>
      <h1 class="topbar-title is-file" id="topbar-title">${escapeHtml(title)}</h1>
    `;
  } else if (appState.activeBranch) {
    const bLabel = appState.activeBranch === 'ALL' ? 'Все сцены' : appState.activeBranch;
    leftHtml = `
      <button type="button" class="icon-btn back-btn" data-go-back-branch aria-label="Назад">${icon('back', 22)}</button>
      <h1 class="topbar-title is-file">${escapeHtml(bLabel)}</h1>
    `;
  } else if (appState.searchOpen) {
    leftHtml = `
      <button type="button" class="icon-btn" data-close-search aria-label="Закрыть поиск">${icon('back', 20)}</button>
      <input type="search" id="global-search" class="topbar-search" placeholder="Поиск по сценам, персам, тексту..." value="${escapeHtml(appState.searchQuery)}" autofocus>
    `;
  } else {
    const customTab = appState.tab.startsWith('custom:')
      ? (store.settings.customTabs || []).find((t) => `custom:${t.id}` === appState.tab)
      : null;
    const tabTitle = customTab
      ? customTab.label
      : ({
          scenes: 'Сцены',
          map: 'Карта веток',
          characters: 'Персонажи',
          docs: 'Документы'
        }[appState.tab] || 'VN Studio');
    leftHtml = `<h1 class="topbar-title">${escapeHtml(tabTitle)}</h1>`;
  }

  const activeProfile = store.settings.activeProfile;
  const profileObj = PROFILES.find((p) => p.id === activeProfile);

  elTopbar.innerHTML = `
    <div class="topbar-left">${leftHtml}${IS_STAGING ? '<span class="staging-pill" title="Тестовый сайт — отдельная локальная база">ТЕСТ</span>' : ''}</div>
    <div class="topbar-right">
      ${appState.activeBranch && !activeFile ? `
        <button type="button" class="btn btn-primary btn-sm" data-play-branch title="Запустить прочитку">
          ${icon('play', 14)}<span>Проиграть</span>
        </button>
      ` : ''}
      <button type="button" class="sync-pill ${pill.cls}" data-sync-click title="${escapeHtml(appState.syncError || 'Статус синхронизации')}">
        ${icon(pill.icon, 15, pill.cls === 'is-syncing' ? 'spin' : '')}
        <span>${pill.label}</span>
      </button>
      ${profileObj ? `
        <button type="button" class="profile-chip is-${profileObj.color}" data-open-profiles title="Профиль: ${profileObj.label}" aria-label="Профиль: ${profileObj.label}">
          <span class="pc-avatar">${profileObj.initial}</span>
          <span class="pc-label">${profileObj.label}</span>
        </button>
      ` : ''}
      ${!activeFile && !appState.activeBranch && !appState.searchOpen ? `
        <button type="button" class="icon-btn" data-open-search aria-label="Поиск" title="Поиск">${icon('search', 19)}</button>
      ` : ''}
      <button type="button" class="icon-btn mobile-only" data-open-settings aria-label="Настройки" title="Настройки">${icon('settings', 19)}</button>
    </div>
  `;

  elTopbar.querySelector('[data-open-profiles]')?.addEventListener('click', openProfileSwitcherModal);

  elTopbar.querySelector('[data-go-back]')?.addEventListener('click', () => {
    appState.activeEditorHandle?.destroy?.();
    appState.activeFilePath = null;
    appState.activeEditorHandle = null;
    publishPresence('', '', true);
    render();
  });

  elTopbar.querySelector('[data-go-back-branch]')?.addEventListener('click', () => {
    destroyBoard();
    appState.activeBranch = null;
    render();
  });

  elTopbar.querySelector('[data-play-branch]')?.addEventListener('click', () => {
    const graph = buildSceneGraph(store.getFilesList());
    const branchNodes = appState.activeBranch === 'ALL'
      ? graph.nodes
      : graph.nodes.filter((n) => n.group === appState.activeBranch);
    const startNode = branchNodes.find((n) => n.entry) || branchNodes[0];
    if (startNode) launchPlaytest(startNode.id);
    else showToast('В ветке пока нет сцен');
  });

  elTopbar.querySelector('[data-open-search]')?.addEventListener('click', () => {
    appState.searchOpen = true;
    renderTopbar();
    renderWorkspace();
    elTopbar.querySelector('#global-search')?.focus();
  });

  elTopbar.querySelector('[data-close-search]')?.addEventListener('click', () => {
    appState.searchOpen = false;
    appState.searchQuery = '';
    render();
  });

  const searchInput = elTopbar.querySelector('#global-search');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      appState.searchQuery = searchInput.value;
      renderWorkspace();
    });
  }

  elTopbar.querySelector('[data-sync-click]')?.addEventListener('click', () => {
    if (!store.isGitHubConfigured()) {
      openSettingsModal();
    } else {
      triggerSync(true);
    }
  });

  elTopbar.querySelector('[data-open-settings]')?.addEventListener('click', openSettingsModal);
}

function getAllCharacters() {
  const names = new Set();
  const charFiles = store.getFilesList().filter((f) => getCategory(f.path) === 'character');
  for (const f of charFiles) {
    const { meta } = parseDocument(f.content, f.path);
    if (meta.name) names.add(String(meta.name));
    else if (meta.title) names.add(String(meta.title));
  }
  return Array.from(names);
}

function destroyBoard() {
  if (boardHandle) {
    boardHandle.destroy();
    boardHandle = null;
  }
}

function launchPlaytest(startSceneId) {
  const getSceneById = (id) => {
    const graph = buildSceneGraph(store.getFilesList());
    const found = graph.nodes.find((n) => n.id === id);
    if (!found) return null;
    const f = store.getFile(found.path);
    if (!f) return null;
    return { ...found, content: f.content };
  };

  openPlayer(elPlayerRoot, startSceneId, getSceneById, {
    onEditScene: (id) => {
      const graph = buildSceneGraph(store.getFilesList());
      const found = graph.nodes.find((n) => n.id === id);
      if (found) {
        if (appState.activeBranch) {
          appState.focusCardId = id;
          appState.branchViewMode = 'squares';
          appState.activeFilePath = null;
          render();
        } else {
          openFile(found.path);
        }
      }
    },
    onCreateMissing: async (targetId) => {
      await createSceneById(targetId, targetId, appState.activeBranch || 'Старт');
    }
  });
}

function renderSearchResults() {
  const q = appState.searchQuery.trim().toLowerCase();
  if (!q) {
    elWorkspace.innerHTML = `<div class="empty-state"><p>Введите слово, имя персонажа или ID сцены.</p></div>`;
    return;
  }
  const matches = store.getFilesList().filter((f) => {
    if (f.isBinary || getCategory(f.path) === 'asset') {
      return (f.name || '').toLowerCase().includes(q) || f.path.toLowerCase().includes(q);
    }
    return f.path.toLowerCase().includes(q) || (f.content || '').toLowerCase().includes(q);
  });
  if (matches.length === 0) {
    elWorkspace.innerHTML = `<div class="empty-state"><p>Ничего не найдено по запросу «${escapeHtml(appState.searchQuery)}».</p></div>`;
    return;
  }

  const rows = matches.map((f) => {
    if (f.isBinary || getCategory(f.path) === 'asset') {
      const name = f.name || f.path.split('/').pop();
      const mime = f.mime || guessMimeFromName(name);
      return `
        <button type="button" class="list-row" data-open-asset="${escapeHtml(f.path)}">
          <div class="row-main">
            <div class="row-title">${escapeHtml(name)}</div>
            <div class="row-sub">${escapeHtml(getAssetTypeLabel(mime, name))} · ${escapeHtml(formatBytes(f.size || 0))}</div>
          </div>
          <div class="row-meta">assets</div>
        </button>
      `;
    }
    const { meta, body } = parseDocument(f.content, f.path);
    const title = meta.title || meta.name || f.path.split('/').pop();
    const idx = body.toLowerCase().indexOf(q);
    const snippet = idx >= 0
      ? body.slice(Math.max(0, idx - 32), idx + 84).replace(/\n/g, ' ')
      : body.slice(0, 90).replace(/\n/g, ' ');
    return `
      <button type="button" class="list-row" data-open-file="${escapeHtml(f.path)}">
        <div class="row-main">
          <div class="row-title">${escapeHtml(title)}</div>
          <div class="row-sub">${escapeHtml(snippet)}</div>
        </div>
        <div class="row-meta">${escapeHtml(f.path.split('/').slice(-2).join('/'))}</div>
      </button>
    `;
  }).join('');

  elWorkspace.innerHTML = `<div class="list-container">${rows}</div>`;
  elWorkspace.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => openFile(btn.getAttribute('data-open-file')));
  });
  elWorkspace.querySelectorAll('[data-open-asset]').forEach((btn) => {
    btn.addEventListener('click', () => openAssetViewer(btn.getAttribute('data-open-asset')));
  });
}

function renderScenesList() {
  const graph = buildSceneGraph(store.getFilesList());
  const groups = ['ALL', ...Array.from(new Set(graph.nodes.map((n) => n.group)))];
  if (!groups.includes(appState.listFilter)) appState.listFilter = 'ALL';

  const filtered = appState.listFilter === 'ALL'
    ? graph.nodes
    : graph.nodes.filter((n) => n.group === appState.listFilter);

  const grouped = new Map();
  for (const n of filtered) {
    if (!grouped.has(n.group)) grouped.set(n.group, []);
    grouped.get(n.group).push(n);
  }

  const totalWords = graph.nodes.reduce((sum, n) => sum + n.words, 0);
  const brokenCount = graph.missingNodes.length;

  const filterBar = groups.length > 2 ? `
    <div class="filter-strip" role="tablist" aria-label="Фильтр веток">
      ${groups.map((g) => `
        <button type="button" class="filter-item ${appState.listFilter === g ? 'is-active' : ''}" data-filter-group="${escapeHtml(g)}">
          ${g === 'ALL' ? 'Все' : escapeHtml(g)}
        </button>
      `).join('')}
    </div>
  ` : '';

  const sectionsHtml = Array.from(grouped.entries()).map(([groupName, nodes]) => {
    const startNode = nodes.find((n) => n.entry) || nodes[0];
    return `
    <section class="list-section">
      <div class="list-section-head branch-head">
        <button type="button" class="branch-open-btn" data-open-branch="${escapeHtml(groupName)}">
          ${icon('layout', 15)}
          <h2>${escapeHtml(groupName)}</h2>
          <span class="branch-count">${nodes.length}</span>
        </button>
        <div class="branch-head-actions">
          <button type="button" class="btn btn-sm" data-open-branch="${escapeHtml(groupName)}">Доска</button>
          <button type="button" class="icon-btn bc-mini-btn" data-play-group="${escapeHtml(startNode.id)}" title="Запустить ветку" aria-label="Запустить ветку">
            ${icon('play', 16)}
          </button>
        </div>
      </div>
      <div class="list-rows">
        ${nodes.map((n) => {
          const flags = [];
          const others = store.getOtherEditorsForPath(n.path);
          if (others.length) flags.push(`работает: ${others.join(', ')}`);
          if (n.entry) flags.push('Старт');
          if (n.ending) flags.push('Финал');
          if (n.isDeadEnd) flags.push('Тупик');
          if (n.brokenLinks.length) flags.push(`Нет ссылки: ${n.brokenLinks.length}`);
          if (n.conflict) flags.push('Конфликт');
          else if (n.dirty) flags.push('Локальная правка');
          const subText = [n.id, n.author || '', STATUS_LABELS[n.status] || n.status, `${n.words} сл.`, ...flags].filter(Boolean).join(' · ');
          return `
            <button type="button" class="list-row ${n.conflict ? 'is-conflict' : ''}" data-open-file="${escapeHtml(n.path)}">
              <div class="row-main">
                <div class="row-title">${escapeHtml(n.title)}</div>
                <div class="row-sub ${n.brokenLinks.length || n.conflict ? 'has-warning' : ''}">${escapeHtml(subText)}</div>
              </div>
              <div class="row-meta">${n.links.length ? `→ ${n.links.length}` : ''}</div>
            </button>
          `;
        }).join('')}
      </div>
    </section>
  `;
  }).join('');

  elWorkspace.innerHTML = `
    <div class="list-container">
      <div class="workspace-summary">
        <span>${graph.nodes.length} сцен · ${totalWords} слов${brokenCount ? ` · <strong class="text-danger">не хватает сцен: ${brokenCount}</strong>` : ''}</span>
        <div class="summary-actions">
          <button type="button" class="btn btn-sm" data-new-branch>${icon('fork', 15)}<span>Ветка</span></button>
          <button type="button" class="btn btn-primary btn-sm" data-new-item="scene">
            ${icon('plus', 16)}<span>Сцена</span>
          </button>
        </div>
      </div>
      ${filterBar}
      ${sectionsHtml || '<div class="empty-state"><p>Пока нет сцен. Нажмите «+ Ветка» или «+ Сцена», чтобы начать.</p></div>'}
    </div>
  `;

  elWorkspace.querySelectorAll('[data-open-branch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.activeBranch = btn.getAttribute('data-open-branch');
      appState.branchViewMode = 'squares';
      appState.focusCardId = null;
      render();
    });
  });

  elWorkspace.querySelectorAll('[data-play-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      launchPlaytest(btn.getAttribute('data-play-group'));
    });
  });

  elWorkspace.querySelectorAll('[data-filter-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.listFilter = btn.getAttribute('data-filter-group');
      renderScenesList();
    });
  });

  elWorkspace.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => openFile(btn.getAttribute('data-open-file')));
  });

  elWorkspace.querySelector('[data-new-branch]')?.addEventListener('click', () => openNewBranchModal());
  elWorkspace.querySelector('[data-new-item="scene"]')?.addEventListener('click', () => openNewItemModal('scene'));
}

function renderBranchView() {
  destroyBoard();
  const branchName = appState.activeBranch;
  const graph = buildSceneGraph(store.getFilesList());

  elWorkspace.innerHTML = `
    <div class="branch-shell">
      <div class="branch-subbar">
        <div class="segmented" role="tablist" aria-label="Вид ветки">
          <button type="button" class="seg-btn ${appState.branchViewMode === 'squares' ? 'is-active' : ''}" data-branch-mode="squares" role="tab">
            ${icon('layout', 15)}<span>Квадраты</span>
          </button>
          <button type="button" class="seg-btn ${appState.branchViewMode === 'schema' ? 'is-active' : ''}" data-branch-mode="schema" role="tab">
            ${icon('map', 15)}<span>Схема</span>
          </button>
        </div>
        <div class="branch-subbar-actions">
          <button type="button" class="btn btn-sm" data-branch-new-scene>${icon('plus', 15)}<span>Сцена</span></button>
        </div>
      </div>
      <div id="branch-content" class="branch-content"></div>
    </div>
  `;

  elWorkspace.querySelectorAll('[data-branch-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.branchViewMode = btn.getAttribute('data-branch-mode');
      renderBranchView();
    });
  });

  elWorkspace.querySelector('[data-branch-new-scene]')?.addEventListener('click', () => {
    openNewItemModal('scene', branchName === 'ALL' ? 'Старт' : branchName);
  });

  const contentEl = elWorkspace.querySelector('#branch-content');

  if (appState.branchViewMode === 'schema') {
    contentEl.innerHTML = `
      <div class="branch-schema-wrap">
        <div id="graph-stage" class="graph-stage"></div>
        <div id="node-peek" class="node-peek" hidden></div>
      </div>
    `;
    const stage = contentEl.querySelector('#graph-stage');
    const peek = contentEl.querySelector('#node-peek');
    const updatePeek = (id, missing) => {
      if (!id) { peek.hidden = true; return; }
      if (missing) {
        peek.innerHTML = `
          <div class="peek-main"><strong>${escapeHtml(id)}</strong><span>Сцена ещё не создана</span></div>
          <button type="button" class="btn btn-primary btn-sm" data-create-m="${escapeHtml(id)}">Создать</button>
        `;
        peek.hidden = false;
        peek.querySelector('[data-create-m]')?.addEventListener('click', () => createSceneById(id, id, branchName));
        return;
      }
      const n = graph.nodes.find((x) => x.id === id);
      if (!n) { peek.hidden = true; return; }
      peek.innerHTML = `
        <div class="peek-main"><strong>${escapeHtml(n.title)}</strong><span>${escapeHtml([n.id, `${n.words} сл.`].join(' · '))}</span></div>
        <div class="summary-actions">
          <button type="button" class="btn btn-sm" data-peek-play="${escapeHtml(n.id)}">${icon('play', 14)}</button>
          <button type="button" class="btn btn-primary btn-sm" data-peek-focus="${escapeHtml(n.id)}">К квадрату</button>
        </div>
      `;
      peek.hidden = false;
      peek.querySelector('[data-peek-play]')?.addEventListener('click', () => launchPlaytest(n.id));
      peek.querySelector('[data-peek-focus]')?.addEventListener('click', () => {
        appState.focusCardId = n.id;
        appState.branchViewMode = 'squares';
        renderBranchView();
      });
    };

    graphInstance = new GraphView(stage, {
      onSelectNode: (id, missing) => {
        appState.selectedNodeId = id;
        appState.selectedNodeMissing = missing;
        graphInstance._keepTransform = true;
        graphInstance.render(graph, branchName);
        updatePeek(id, missing);
      }
    });
    graphInstance.render(graph, branchName);
    return;
  }

  boardHandle = renderBranchBoard(contentEl, branchName, graph, (p) => store.getFile(p), {
    focusCardId: appState.focusCardId,
    activeProfile: store.settings.activeProfile,
    getOtherEditors: (p) => store.getOtherEditorsForPath(p),
    onFocusCard: (p, title) => publishPresence(p, title),
    onSaveCard: async (path, nextRaw) => {
      await store.saveLocalEdit(path, nextRaw);
      renderTopbar();
      scheduleAutoPush();
    },
    onPlayFrom: (id) => launchPlaytest(id),
    onOpenFull: (path) => {
      destroyBoard();
      openFile(path);
    },
    onAddChoice: (sceneId, scenePath, getCurrentBody) => {
      openAddChoiceModal(sceneId, scenePath, branchName, getCurrentBody);
    },
    onCreateFork: (sceneId, scenePath, getCurrentBody) => {
      openCreateForkModal(sceneId, scenePath, branchName, getCurrentBody);
    },
    onInsertDialogue: (textarea, afterInsert) => {
      openCharacterPickerModal((speaker) => {
        insertAtCursor(textarea, `\n\n**${speaker.toUpperCase()}:** `);
        afterInsert?.();
      });
    },
    onCreateMissing: async (targetId, grp) => {
      await createSceneById(targetId, targetId, grp === 'ALL' ? 'Старт' : grp, false);
      appState.focusCardId = targetId;
      renderBranchView();
    },
    onJumpExternal: (targetId) => {
      const targetNode = graph.nodes.find((x) => x.id === targetId);
      if (targetNode) {
        appState.activeBranch = targetNode.group;
        appState.focusCardId = targetId;
        render();
      }
    },
    onNewScene: (grp) => openNewItemModal('scene', grp === 'ALL' ? 'Старт' : grp)
  });
  appState.focusCardId = null;
}

function renderCharactersList() {
  const files = store.getFilesList().filter((f) => getCategory(f.path) === 'character');
  const rows = files.map((f) => {
    const { meta, body } = parseDocument(f.content, f.path);
    const name = meta.name || meta.title || f.path.split('/').pop().replace(/\.md$/i, '');
    const others = store.getOtherEditorsForPath(f.path);
    const sub = [meta.role || 'Персонаж', STATUS_LABELS[meta.status] || meta.status || '', others.length ? `работает: ${others.join(', ')}` : ''].filter(Boolean).join(' · ');
    return `
      <button type="button" class="list-row ${f.conflict ? 'is-conflict' : ''}" data-open-file="${escapeHtml(f.path)}">
        <div class="row-avatar">${escapeHtml(String(name).slice(0, 1).toUpperCase())}</div>
        <div class="row-main">
          <div class="row-title">${escapeHtml(name)}</div>
          <div class="row-sub">${escapeHtml(sub)}</div>
        </div>
        <div class="row-meta">${f.dirty ? 'правка' : `${countWords(body)} сл.`}</div>
      </button>
    `;
  }).join('');

  elWorkspace.innerHTML = `
    <div class="list-container">
      <div class="workspace-summary">
        <span>${files.length} персонажей</span>
        <button type="button" class="btn btn-primary btn-sm" data-new-item="character">
          ${icon('plus', 16)}<span>Персонаж</span>
        </button>
      </div>
      <div class="list-rows">
        ${rows || '<div class="empty-state"><p>Добавьте карточки персонажей с их ролью и манерой речи.</p></div>'}
      </div>
    </div>
  `;

  elWorkspace.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => openFile(btn.getAttribute('data-open-file')));
  });
  elWorkspace.querySelector('[data-new-item="character"]')?.addEventListener('click', () => openNewItemModal('character'));
}

function lookupAsset(ref) {
  const clean = String(ref || '').trim();
  const list = store.getFilesList().filter((f) => f.isBinary || f.path.startsWith('assets/'));
  const direct = list.find((f) => f.path === clean || f.path === `assets/${clean}`);
  if (direct) return direct;
  const lower = clean.toLowerCase();
  return list.find((f) => (f.name || f.path.split('/').pop()).toLowerCase() === lower) || null;
}

function pickAndUploadFiles(onUploaded) {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/*,audio/*,video/*,.pdf,.doc,.docx,.odt,.rtf,.xls,.xlsx,.ods,.ppt,.pptx,.odp,.txt,.md,.json,.csv,.zip,.rar,.7z';
  input.addEventListener('change', async () => {
    const chosen = Array.from(input.files || []);
    if (!chosen.length) return;
    let lastUploaded = null;
    for (const file of chosen) {
      if (file.size > MAX_ASSET_BYTES) {
        showToast(`${file.name} больше 100 МБ (лимит GitHub без LFS)`, 'error');
        continue;
      }
      if (file.size > GITHUB_WARN_BYTES) {
        showToast(`${file.name} очень большой — сохранится локально, GitHub API может ограничить загрузку`);
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const safeName = sanitizeFileName(file.name);
        const path = `assets/${safeName}`;
        const mime = file.type || guessMimeFromName(safeName);
        const existing = store.getFile(path);
        await store.putFileRecord({
          path,
          name: safeName,
          mime,
          size: file.size,
          dataUrl,
          content: '',
          isBinary: true,
          baseSha: existing ? existing.baseSha : null,
          dirty: true,
          isNew: !(existing && existing.baseSha),
          deleted: false,
          conflict: null,
          updatedAt: Date.now(),
          lastSyncedAt: existing ? existing.lastSyncedAt : null
        });
        lastUploaded = safeName;
      } catch (err) {
        showToast(err.message || 'Ошибка загрузки файла', 'error');
      }
    }
    if (lastUploaded) {
      showToast(`Файл загружен: ${lastUploaded}`);
      onUploaded?.(lastUploaded);
      scheduleAutoPush();
      renderTopbar();
      if (!appState.activeFilePath) renderWorkspace();
    }
  });
  input.click();
}

function openAssetViewer(assetPath) {
  const asset = lookupAsset(assetPath);
  if (!asset) {
    showToast('Файл не найден', 'error');
    return;
  }
  const name = asset.name || asset.path.split('/').pop();
  const mime = asset.mime || guessMimeFromName(name);
  const typeLabel = getAssetTypeLabel(mime, name);

  let previewHtml;
  let revokeBlobUrl = null;
  if (isImageMime(mime, name)) {
    previewHtml = `<div class="asset-viewer-media is-image"><img src="${escapeHtml(asset.dataUrl || '')}" alt="${escapeHtml(name)}"></div>`;
  } else if (isAudioMime(mime, name)) {
    previewHtml = `
      <div class="asset-viewer-media is-audio">
        <div class="asset-audio-name">${escapeHtml(name)}</div>
        <audio controls autoplay src="${escapeHtml(asset.dataUrl || '')}"></audio>
      </div>
    `;
  } else if (isVideoMime(mime, name)) {
    previewHtml = `<div class="asset-viewer-media is-video"><video controls src="${escapeHtml(asset.dataUrl || '')}"></video></div>`;
  } else if (isPdfMime(mime, name)) {
    let pdfSrc = asset.dataUrl || '';
    try {
      revokeBlobUrl = dataUrlToBlobUrl(asset.dataUrl || '', 'application/pdf');
      pdfSrc = revokeBlobUrl;
    } catch {
      revokeBlobUrl = null;
    }
    previewHtml = `<div class="asset-viewer-media is-pdf"><iframe src="${escapeHtml(pdfSrc)}" title="${escapeHtml(name)}"></iframe></div>`;
  } else if (isTextMime(mime, name)) {
    const textContent = decodeTextDataUrl(asset.dataUrl || '');
    previewHtml = `<div class="asset-viewer-media is-text"><pre class="asset-text-preview">${escapeHtml(textContent || '(Пустой файл)')}</pre></div>`;
  } else {
    previewHtml = `
      <div class="asset-viewer-media is-generic">
        <p><strong>${escapeHtml(typeLabel)}</strong> · ${escapeHtml(formatBytes(asset.size || 0))}</p>
        <p>${escapeHtml(name)}</p>
        <p>Встроенный просмотр недоступен — нажмите «Скачать», чтобы открыть файл локально.</p>
      </div>
    `;
  }

  openModal(
    name,
    `
      ${previewHtml}
      <div class="asset-viewer-meta">
        <span>${escapeHtml(typeLabel)} · ${escapeHtml(formatBytes(asset.size || 0))} · <code>![[${escapeHtml(name)}]]</code></span>
      </div>
      <div class="asset-viewer-actions">
        <button type="button" class="btn btn-sm" id="av-copy">${icon('copy', 15)}<span>Ссылка</span></button>
        <button type="button" class="btn btn-sm" id="av-download">${icon('download', 15)}<span>Скачать</span></button>
        <button type="button" class="btn btn-sm danger-hover" id="av-delete">${icon('trash', 15)}<span>Удалить</span></button>
        <button type="button" class="btn btn-primary btn-sm" data-close-modal>${icon('close', 15)}<span>Закрыть</span></button>
      </div>
    `,
    (sheet) => {
      sheet.querySelector('#av-copy').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(`![[${name}]]`);
          showToast(`Скопировано: ![[${name}]]`);
        } catch {
          showToast('Не удалось скопировать', 'error');
        }
      });
      sheet.querySelector('#av-download').addEventListener('click', () => {
        const a = document.createElement('a');
        a.href = asset.dataUrl || '';
        a.download = name;
        a.click();
      });
      sheet.querySelector('#av-delete').addEventListener('click', () => {
        openConfirmModal(
          'Удалить файл?',
          `Файл ${name} будет удалён локально (в приватном резервном репозитории он перейдёт в 99_Archive/).`,
          'Удалить',
          async () => {
            await store.markDeleted(asset.path);
            closeModal();
            showToast('Файл удалён');
            scheduleAutoPush();
            renderWorkspace();
          },
          true
        );
      });
    },
    true,
    revokeBlobUrl ? () => URL.revokeObjectURL(revokeBlobUrl) : null
  );
}

function renderDocsList() {
  const all = store.getFilesList();
  const files = all.filter((f) => getCategory(f.path) === 'doc');
  const assets = all.filter((f) => getCategory(f.path) === 'asset' || f.isBinary);
  const grouped = new Map();
  for (const f of files) {
    const { meta } = parseDocument(f.content, f.path);
    const group = getDocGroup(f.path, meta);
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push({ file: f, meta });
  }

  const assetsHtml = assets.length ? `
    <section class="list-section">
      <div class="list-section-head">
        <h2>Файлы и медиа</h2>
        <span>${assets.length}</span>
      </div>
      <div class="asset-grid">
        ${assets.map((a) => {
          const name = a.name || a.path.split('/').pop();
          const mime = a.mime || guessMimeFromName(name);
          const isImg = isImageMime(mime, name);
          return `
            <button type="button" class="asset-tile" data-open-asset="${escapeHtml(a.path)}">
              ${isImg
                ? `<div class="asset-thumb"><img src="${escapeHtml(a.dataUrl || '')}" alt="${escapeHtml(name)}" loading="lazy"></div>`
                : `<div class="asset-thumb is-icon"><span>${escapeHtml(getAssetTypeLabel(mime, name))}</span></div>`
              }
              <div class="asset-tile-info">
                <div class="asset-tile-name">${escapeHtml(name)}</div>
                <div class="asset-tile-sub">${escapeHtml(formatBytes(a.size || 0))}${a.dirty ? ' · не сохр.' : ''}</div>
              </div>
            </button>
          `;
        }).join('')}
      </div>
    </section>
  ` : '';

  const sectionsHtml = Array.from(grouped.entries()).map(([group, items]) => `
    <section class="list-section">
      <div class="list-section-head">
        <h2>${escapeHtml(group)}</h2>
        <span>${items.length}</span>
      </div>
      <div class="list-rows">
        ${items.map(({ file, meta }) => {
          const others = store.getOtherEditorsForPath(file.path);
          return `
          <button type="button" class="list-row ${file.conflict ? 'is-conflict' : ''}" data-open-file="${escapeHtml(file.path)}">
            <div class="row-main">
              <div class="row-title">${escapeHtml(meta.title || file.path.split('/').pop())}</div>
              <div class="row-sub">${escapeHtml(file.path)}${others.length ? ` · работает: ${escapeHtml(others.join(', '))}` : ''}</div>
            </div>
            <div class="row-meta">${file.dirty ? 'не сохр.' : `${countWords(file.content)} сл.`}</div>
          </button>
        `;
        }).join('')}
      </div>
    </section>
  `).join('');

  const customTabs = Array.isArray(store.settings.customTabs) ? store.settings.customTabs : [];
  const mobileCustomTabsHtml = `
    <div class="mobile-custom-tabs" role="tablist" aria-label="Свои разделы">
      ${customTabs.map((t) => `
        <button type="button" class="filter-item" data-open-custom-tab="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>
      `).join('')}
      <button type="button" class="filter-item is-add" data-add-custom-tab-mobile>+ Раздел</button>
    </div>
  `;

  elWorkspace.innerHTML = `
    <div class="list-container">
      <div class="workspace-summary">
        <span>${files.length} док. · ${assets.length} файл.</span>
        <div class="summary-actions">
          <button type="button" class="btn btn-sm" data-upload-asset>${icon('paperclip', 15)}<span>Файл</span></button>
          <button type="button" class="btn btn-sm" data-manage-cats>Направления</button>
          <button type="button" class="btn btn-primary btn-sm" data-new-item="doc">${icon('plus', 16)}<span>Документ</span></button>
        </div>
      </div>
      ${mobileCustomTabsHtml}
      ${assetsHtml}
      ${sectionsHtml || (!assetsHtml ? '<div class="empty-state"><p>Создайте документ или загрузите Word, PDF, фото, аудио и другие файлы.</p></div>' : '')}
    </div>
  `;

  elWorkspace.querySelectorAll('[data-open-custom-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.tab = `custom:${btn.getAttribute('data-open-custom-tab')}`;
      render();
    });
  });
  elWorkspace.querySelector('[data-add-custom-tab-mobile]')?.addEventListener('click', openAddCustomTabModal);
  elWorkspace.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => openFile(btn.getAttribute('data-open-file')));
  });
  elWorkspace.querySelectorAll('[data-open-asset]').forEach((btn) => {
    btn.addEventListener('click', () => openAssetViewer(btn.getAttribute('data-open-asset')));
  });
  elWorkspace.querySelector('[data-upload-asset]')?.addEventListener('click', () => pickAndUploadFiles());
  elWorkspace.querySelector('[data-manage-cats]')?.addEventListener('click', () => openManageCategoriesModal());
  elWorkspace.querySelector('[data-new-item="doc"]')?.addEventListener('click', () => openNewItemModal('doc'));
}

function getDocCategories() {
  const list = store.settings.docCategories;
  return (Array.isArray(list) && list.length > 0) ? list : DEFAULT_DOC_CATEGORIES;
}

function openManageCategoriesModal(onDone) {
  const cats = getDocCategories();
  openModal(
    'Направления (папки)',
    `
      <p class="modal-text">Управляйте списком разделов для новых документов. Удаление направления не удаляет уже созданные файлы.</p>
      <div class="picker-list">
        ${cats.map((c) => `
          <div class="picker-row">
            <span><strong>${escapeHtml(c.label)}</strong> <span class="picker-id">${escapeHtml(c.id)}</span></span>
            <button type="button" class="blk-icon-btn is-del" data-remove-cat="${escapeHtml(c.id)}" title="Убрать направление" aria-label="Убрать">${icon('close', 14)}</button>
          </div>
        `).join('')}
      </div>
      <form class="picker-custom" id="add-cat-form">
        <input type="text" name="label" placeholder="Новое направление (например: Диалоги NPC)" required autocomplete="off">
        <button type="submit" class="btn btn-primary btn-sm">Добавить</button>
      </form>
    `,
    (sheet) => {
      sheet.querySelectorAll('[data-remove-cat]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-remove-cat');
          const cur = getDocCategories();
          if (cur.length <= 1) {
            showToast('Должно остаться хотя бы одно направление', 'error');
            return;
          }
          const next = cur.filter((c) => c.id !== id);
          await store.saveSettings({ docCategories: next });
          scheduleAutoPush();
          openManageCategoriesModal(onDone);
        });
      });

      sheet.querySelector('#add-cat-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const label = String(new FormData(e.target).get('label') || '').trim();
        if (!label) return;
        const id = `07_${slugifyId(label) || Date.now().toString(36)}`;
        const cur = getDocCategories();
        if (cur.some((c) => c.id === id || c.label.toLowerCase() === label.toLowerCase())) {
          showToast('Такое направление уже есть', 'error');
          return;
        }
        const next = [...cur, { id, label }];
        await store.saveSettings({ docCategories: next });
        scheduleAutoPush();
        openManageCategoriesModal(onDone);
      });

      if (onDone) {
        sheet.querySelector('[data-close-modal]')?.addEventListener('click', () => onDone(), { once: true });
      }
    }
  );
}

function renderCustomTabView(customTab) {
  const prefix = `${customTab.folder}/`;
  const files = store.getFilesList().filter((f) => f.path.startsWith(prefix));
  const rows = files.map((f) => {
    const { meta, body } = parseDocument(f.content, f.path);
    const title = meta.title || meta.name || f.path.split('/').pop().replace(/\.md$/i, '');
    return `
      <button type="button" class="list-row ${f.conflict ? 'is-conflict' : ''}" data-open-file="${escapeHtml(f.path)}">
        <div class="row-main">
          <div class="row-title">${escapeHtml(title)}</div>
          <div class="row-sub">${escapeHtml(f.path)}</div>
        </div>
        <div class="row-meta">${f.dirty ? 'не сохр.' : `${countWords(body)} сл.`}</div>
      </button>
    `;
  }).join('');

  elWorkspace.innerHTML = `
    <div class="list-container">
      <div class="workspace-summary">
        <span>${files.length} записей</span>
        <button type="button" class="btn btn-primary btn-sm" data-new-custom-doc>${icon('plus', 16)}<span>Запись</span></button>
      </div>
      <div class="list-rows">
        ${rows || `<div class="empty-state"><p>Во вкладке «${escapeHtml(customTab.label)}» пока пусто.</p></div>`}
      </div>
    </div>
  `;

  elWorkspace.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => openFile(btn.getAttribute('data-open-file')));
  });
  elWorkspace.querySelector('[data-new-custom-doc]')?.addEventListener('click', () => {
    openModal(
      `Новая запись — ${customTab.label}`,
      `
        <form class="form-stack" id="new-custom-doc-form">
          <label class="field">
            <span>Название</span>
            <input type="text" name="title" required autofocus autocomplete="off">
          </label>
          <div class="modal-actions">
            <button type="button" class="btn" data-cancel>Отмена</button>
            <button type="submit" class="btn btn-primary">Создать</button>
          </div>
        </form>
      `,
      (sheet) => {
        sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
        sheet.querySelector('#new-custom-doc-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const title = String(new FormData(e.target).get('title') || '').trim();
          if (!title) return;
          const slug = slugifyId(title);
          const path = `${customTab.folder}/${slug}.md`;
          const content = serializeDocument({ title, group: customTab.label, status: 'draft' }, `# ${title}\n\n`);
          await store.saveLocalEdit(path, content);
          closeModal();
          openFile(path);
          scheduleAutoPush();
        });
      }
    );
  });
}

function openAddCustomTabModal() {
  openModal(
    'Новая вкладка',
    `
      <form class="form-stack" id="add-tab-form">
        <label class="field">
          <span>Название раздела</span>
          <input type="text" name="label" placeholder="Например: Локации, Музыка, Заметки" required autofocus autocomplete="off">
        </label>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Отмена</button>
          <button type="submit" class="btn btn-primary">Добавить</button>
        </div>
      </form>
    `,
    (sheet) => {
      sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
      sheet.querySelector('#add-tab-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const label = String(new FormData(e.target).get('label') || '').trim();
        if (!label) return;
        const id = slugifyId(label) || `tab_${Date.now().toString(36)}`;
        const folder = `05_${id}`;
        const existing = Array.isArray(store.settings.customTabs) ? store.settings.customTabs : [];
        if (existing.some((t) => t.id === id)) {
          showToast('Такая вкладка уже есть', 'error');
          return;
        }
        const nextTabs = [...existing, { id, label, folder }];
        await store.saveSettings({ customTabs: nextTabs });
        scheduleAutoPush();
        closeModal();
        appState.tab = `custom:${id}`;
        render();
      });
    }
  );
}

function renderMapView() {
  const graph = buildSceneGraph(store.getFilesList());
  const groups = ['ALL', ...Array.from(new Set(graph.nodes.map((n) => n.group)))];
  if (!groups.includes(appState.mapFilter)) appState.mapFilter = 'ALL';

  elWorkspace.innerHTML = `
    <div class="map-shell">
      <div class="map-toolbar">
        <div class="filter-strip">
          ${groups.map((g) => `
            <button type="button" class="filter-item ${appState.mapFilter === g ? 'is-active' : ''}" data-map-group="${escapeHtml(g)}">
              ${g === 'ALL' ? 'Все ветки' : escapeHtml(g)}
            </button>
          `).join('')}
        </div>
        <div class="map-zoom-controls">
          <button type="button" class="icon-btn" data-zoom="out" aria-label="Отдалить">${icon('zoomOut', 18)}</button>
          <button type="button" class="icon-btn" data-zoom="fit" aria-label="Поместить всё">${icon('fit', 18)}</button>
          <button type="button" class="icon-btn" data-zoom="in" aria-label="Приблизить">${icon('zoomIn', 18)}</button>
        </div>
      </div>
      <div id="graph-stage" class="graph-stage"></div>
      <div class="map-legend">
        <span><i class="leg-dot is-entry"></i>Старт</span>
        <span><i class="leg-dot is-ending"></i>Финал</span>
        <span><i class="leg-dot is-deadend"></i>Тупик</span>
        <span><i class="leg-dot is-missing"></i>Нет сцены</span>
      </div>
      <div id="node-peek" class="node-peek" hidden></div>
    </div>
  `;

  const stage = document.getElementById('graph-stage');
  const peek = document.getElementById('node-peek');

  const updatePeek = (id, missing) => {
    if (!id) {
      peek.hidden = true;
      return;
    }
    if (missing) {
      peek.innerHTML = `
        <div class="peek-main">
          <strong>${escapeHtml(id)}</strong>
          <span>На эту сцену есть переход, но файл ещё не создан.</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-create-missing="${escapeHtml(id)}">Создать</button>
      `;
      peek.hidden = false;
      peek.querySelector('[data-create-missing]')?.addEventListener('click', () => {
        createSceneById(id);
      });
      return;
    }
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) {
      peek.hidden = true;
      return;
    }
    const metaParts = [node.group, STATUS_LABELS[node.status] || node.status, `${node.words} сл.`];
    if (node.links.length) metaParts.push(`выходов: ${node.links.length}`);
    if (node.brokenLinks.length) metaParts.push(`битых ссылок: ${node.brokenLinks.length}`);
    peek.innerHTML = `
      <div class="peek-main">
        <strong>${escapeHtml(node.title)}</strong>
        <span>${escapeHtml(metaParts.join(' · '))}</span>
      </div>
      <button type="button" class="btn btn-primary btn-sm" data-open-node="${escapeHtml(node.path)}">Открыть</button>
    `;
    peek.hidden = false;
    peek.querySelector('[data-open-node]')?.addEventListener('click', () => {
      openFile(node.path);
    });
  };

  graphInstance = new GraphView(stage, {
    onSelectNode: (id, missing) => {
      appState.selectedNodeId = id;
      appState.selectedNodeMissing = missing;
      graphInstance._keepTransform = true;
      graphInstance.render(graph, appState.mapFilter);
      updatePeek(id, missing);
    }
  });
  graphInstance.selectedId = appState.selectedNodeId;
  graphInstance.render(graph, appState.mapFilter);
  if (appState.selectedNodeId) updatePeek(appState.selectedNodeId, appState.selectedNodeMissing);

  elWorkspace.querySelectorAll('[data-map-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.mapFilter = btn.getAttribute('data-map-group');
      renderMapView();
    });
  });

  elWorkspace.querySelector('[data-zoom="in"]')?.addEventListener('click', () => graphInstance?.zoomBy(1.22));
  elWorkspace.querySelector('[data-zoom="out"]')?.addEventListener('click', () => graphInstance?.zoomBy(0.82));
  elWorkspace.querySelector('[data-zoom="fit"]')?.addEventListener('click', () => graphInstance?.fitToScreen());
}

function renderWorkspace() {
  if (appState.activeFilePath) {
    const file = store.getFile(appState.activeFilePath);
    if (!file) {
      appState.activeFilePath = null;
    } else {
      appState.activeEditorHandle?.destroy?.();
      appState.activeEditorHandle = renderEditorView(elWorkspace, file, {
        otherEditors: store.getOtherEditorsForPath(file.path),
        isOnlineSync: store.isGitHubConfigured() && navigator.onLine,
        onTitleChange: (nextTitle) => {
          const t = document.getElementById('topbar-title');
          if (t) t.textContent = nextTitle;
        },
        onChange: (fullContent, onSavedLocally) => {
          renderTopbar(); // immediately show "Не сохранено"
          if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
          pendingSaveTask = async () => {
            pendingSaveTask = null;
            await store.saveLocalEdit(file.path, fullContent);
            onSavedLocally?.();
            renderTopbar();
            scheduleAutoPush();
          };
          // Save right after a word/action (space/newline/punctuation) or short pause
          const tail = fullContent.slice(-1);
          const delay = /[\s.,!?;:\n]/.test(tail) ? 120 : 450;
          saveDebounceTimer = setTimeout(() => {
            if (pendingSaveTask) pendingSaveTask();
          }, delay);
        },
        onJumpToScene: (targetId) => {
          const graph = buildSceneGraph(store.getFilesList());
          const found = graph.nodes.find((n) => n.id === targetId);
          if (found) {
            openFile(found.path);
          } else {
            openConfirmModal(
              `Создать сцену «${targetId}»?`,
              'Файл с таким ID ещё не существует. Создать новый черновик прямо сейчас?',
              'Создать',
              () => createSceneById(targetId)
            );
          }
        },
        onCopy: async (text) => {
          try {
            await navigator.clipboard.writeText(text);
            showToast('Markdown скопирован');
          } catch {
            showToast('Не удалось скопировать', 'error');
          }
        },
        onOpenHistory: (f) => openHistoryModal(f),
        onDelete: (f) => {
          openConfirmModal(
            'Удалить файл?',
            `Файл ${f.path} будет удалён. Если подключён GitHub, старая версия останется в истории репозитория.`,
            'Удалить',
            async () => {
              await store.markDeleted(f.path);
              appState.activeFilePath = null;
              appState.activeEditorHandle = null;
              render();
              showToast('Файл удалён');
              scheduleAutoPush();
            },
            true
          );
        },
        onResolveConflict: (f) => openConflictModal(f),
        onOpenConflictCopy: (copyPath) => openFile(copyPath),
        onDismissConflict: async (f) => {
          await store.putFileRecord({ ...f, conflict: null });
          render();
        },
        onPlayScene: (sceneId) => launchPlaytest(sceneId),
        onUndoToast: () => showToast('Действие отменено'),
        onRedoToast: () => showToast('Действие повторено'),
        onConfirmDeleteBlock: (preview, onConfirm) => {
          openConfirmModal(
            'Удалить блок из сцены?',
            `${preview}\n\nВы всегда сможете вернуть его кнопкой отмены (↩).`,
            'Удалить',
            onConfirm,
            true
          );
        },
        onPickCharacter: (onPick) => openCharacterPickerModal(onPick),
        onPickSceneTarget: (onPick) => openScenePickerModal(onPick),
        getCharacters: () => getAllCharacters(),
        getSceneOptions: () => buildSceneGraph(store.getFilesList()).nodes.map((n) => ({ id: n.id, title: n.title, group: n.group })),
        lookupAsset: (ref) => lookupAsset(ref),
        onOpenAsset: (assetPath) => openAssetViewer(assetPath),
        onAttachFile: (onUploaded) => pickAndUploadFiles(onUploaded),
        onCreateSceneFromEditor: async (titleHint, groupHint) => {
          const newId = uniqueSceneId(titleHint || 'scene');
          await createSceneById(newId, titleHint || newId, groupHint || 'Старт', false);
          showToast(`Создана сцена «${titleHint || newId}»`);
          return newId;
        }
      });
      return;
    }
  }

  if (appState.activeBranch) {
    renderBranchView();
    return;
  }

  if (appState.searchOpen) {
    renderSearchResults();
    return;
  }

  if (appState.tab === 'scenes') renderScenesList();
  else if (appState.tab === 'map') renderMapView();
  else if (appState.tab === 'characters') renderCharactersList();
  else if (appState.tab.startsWith('custom:')) {
    const customTab = (store.settings.customTabs || []).find((t) => `custom:${t.id}` === appState.tab);
    if (customTab) renderCustomTabView(customTab);
    else renderDocsList();
  } else renderDocsList();
}

function render() {
  if (!store.settings.activeProfile) {
    // Hard gate: hide & empty workspace DOM so bypassing overlay in DevTools reveals nothing
    destroyBoard();
    appState.activeEditorHandle?.destroy?.();
    appState.activeEditorHandle = null;
    elApp.hidden = true;
    elSidebar.innerHTML = '';
    elTopbar.innerHTML = '';
    elWorkspace.innerHTML = '';
    elBottomNav.innerHTML = '';
    renderProfileGate();
    return;
  }
  elApp.hidden = false;
  const existingGate = document.getElementById('profile-gate');
  if (existingGate) existingGate.remove();
  renderNav();
  renderTopbar();
  renderWorkspace();
}

function renderProfileGate(selectedId = null, mode = 'pick', errorText = '') {
  let gate = document.getElementById('profile-gate');
  if (!gate) {
    gate = document.createElement('div');
    gate.id = 'profile-gate';
    gate.className = 'profile-gate';
    document.body.appendChild(gate);
  }

  if (!selectedId || mode === 'pick') {
    gate.innerHTML = `
      <div class="pg-card">
        <div class="pg-brand">
          <div class="brand-mark">${icon('map', 18)}</div>
          <span>VN Studio</span>
        </div>
        <h1>Вход в профиль</h1>
        <p class="pg-sub">Выберите профиль и введите пароль. Пароль никуда не отправляется — проверяется хеш PBKDF2-SHA256.</p>
        <div class="pg-profiles">
          ${PROFILES.map((p) => `
            <button type="button" class="pg-profile-btn is-${p.color}" data-pick-profile="${p.id}">
              <span class="pg-avatar">${p.initial}</span>
              <span class="pg-name">${p.label}</span>
              <span class="pg-hint">${escapeHtml(p.githubUser)}</span>
            </button>
          `).join('')}
        </div>
        ${store.settings.activeProfile ? `<button type="button" class="btn" data-pg-cancel>Вернуться в ${escapeHtml(store.settings.activeProfile)}</button>` : ''}
      </div>
    `;
    gate.querySelector('[data-pg-cancel]')?.addEventListener('click', () => {
      gate.remove();
    });
    gate.querySelectorAll('[data-pick-profile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-pick-profile');
        renderProfileGate(id, 'login', '');
      });
    });
    return;
  }

  const profile = PROFILES.find((p) => p.id === selectedId);
  gate.innerHTML = `
    <div class="pg-card">
      <div class="pg-top">
        <button type="button" class="icon-btn" data-pg-back aria-label="Назад">${icon('back', 20)}</button>
        <span class="pg-avatar is-sm is-${profile.color}">${profile.initial}</span>
        <strong>${profile.label}</strong>
      </div>
      <h1>Введите пароль</h1>
      <p class="pg-sub">Профиль ${escapeHtml(profile.label)} · GitHub: <code>${escapeHtml(profile.githubUser)}</code></p>
      <form class="form-stack" id="pg-form">
        <div class="field">
          <label for="pg-password">Пароль</label>
          <div class="pw-input-wrap">
            <input id="pg-password" type="password" name="password" required autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="Введите пароль">
            <button type="button" class="pw-toggle-btn" id="pg-toggle-pw" aria-label="Показать пароль" aria-pressed="false">${icon('eye', 18)}</button>
          </div>
        </div>
        ${errorText ? `<div class="pg-error">${escapeHtml(errorText)}</div>` : ''}
        <button type="submit" class="btn btn-primary pg-submit" id="pg-submit-btn">Войти</button>
      </form>
      <p class="pg-note">На новом устройстве до подключения ключа действует начальный пароль. Нажмите на значок глаза, чтобы проверить раскладку и символы. После входа пароль в этом браузере не спрашивается.</p>
    </div>
  `;

  const pwInput = gate.querySelector('#pg-password');
  const toggleBtn = gate.querySelector('#pg-toggle-pw');
  if (window.matchMedia('(hover: hover)').matches) {
    pwInput?.focus();
  }
  toggleBtn?.addEventListener('click', () => {
    const show = pwInput.type === 'password';
    pwInput.type = show ? 'text' : 'password';
    toggleBtn.innerHTML = icon(show ? 'eyeOff' : 'eye', 18);
    toggleBtn.setAttribute('aria-pressed', String(show));
    toggleBtn.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
    pwInput.focus();
  });

  gate.querySelector('[data-pg-back]').addEventListener('click', () => renderProfileGate(null, 'pick'));
  gate.querySelector('#pg-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = gate.querySelector('#pg-submit-btn');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Проверка...';
    const fd = new FormData(e.target);
    const pw = String(fd.get('password') || '');
    try {
      const res = await store.authenticateAndSelectProfile(selectedId, pw);
      if (!res.ok) {
        renderProfileGate(selectedId, 'login', res.error);
        return;
      }
      gate.remove();
      render();
      showToast(`Вы вошли как ${selectedId}`);
      if (store.isGitHubConfigured() && navigator.onLine) {
        triggerSync(false);
      }
    } catch (err) {
      renderProfileGate(
        selectedId,
        'login',
        err?.message || 'Не удалось проверить пароль. Попробуйте открыть сайт в Chrome/Safari по HTTPS.'
      );
    }
  });
}

function openProfileSwitcherModal() {
  const current = store.settings.activeProfile;
  const curProfile = PROFILES.find((p) => p.id === current);
  openModal(
    'Профиль',
    `
      <div class="picker-list">
        ${PROFILES.map((p) => {
          const isCur = p.id === current;
          return `
            <button type="button" class="picker-row" data-switch-profile="${p.id}">
              <span class="profile-row-left">
                <span class="pg-avatar is-sm is-${p.color}">${p.initial}</span>
                <strong>${p.label}</strong>
              </span>
              <span class="picker-id">${isCur ? 'активен' : 'вход по паролю'}</span>
            </button>
          `;
        }).join('')}
      </div>
      <p class="modal-text">GitHub этого профиля: <code>${escapeHtml(curProfile?.githubUser || '')}</code> · вход запомнен в этом браузере.</p>
      <div class="settings-btn-row">
        <button type="button" class="btn btn-primary" id="change-pw-btn">Сменить пароль (${escapeHtml(current)})</button>
      </div>
    `,
    (sheet) => {
      sheet.querySelectorAll('[data-switch-profile]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-switch-profile');
          closeModal();
          if (target === current) return;
          renderProfileGate(target, 'login', '');
        });
      });
      sheet.querySelector('#change-pw-btn').addEventListener('click', () => {
        closeModal();
        openChangePasswordModal(current);
      });
    }
  );
}

function openChangePasswordModal(profileId) {
  openModal(
    `Смена пароля (${profileId})`,
    `
      <form class="form-stack" id="change-pw-form">
        <p class="modal-text">Минимум 8 символов, заглавная и строчная буквы и цифра. В приватный GitHub уйдёт только новый хеш PBKDF2-SHA256, сам пароль никуда не отправляется.</p>
        <div class="field">
          <label for="cp-old-pw">Текущий пароль</label>
          <div class="pw-input-wrap">
            <input id="cp-old-pw" type="password" name="oldPw" required autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false">
            <button type="button" class="pw-toggle-btn" data-toggle-pw="cp-old-pw" aria-label="Показать пароль" aria-pressed="false">${icon('eye', 18)}</button>
          </div>
        </div>
        <div class="field">
          <label for="cp-new-pw">Новый пароль</label>
          <div class="pw-input-wrap">
            <input id="cp-new-pw" type="password" name="newPw" minlength="8" required autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false">
            <button type="button" class="pw-toggle-btn" data-toggle-pw="cp-new-pw" aria-label="Показать пароль" aria-pressed="false">${icon('eye', 18)}</button>
          </div>
        </div>
        <div class="field">
          <label for="cp-confirm-pw">Повторите новый пароль</label>
          <div class="pw-input-wrap">
            <input id="cp-confirm-pw" type="password" name="confirmPw" minlength="8" required autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false">
            <button type="button" class="pw-toggle-btn" data-toggle-pw="cp-confirm-pw" aria-label="Показать пароль" aria-pressed="false">${icon('eye', 18)}</button>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Отмена</button>
          <button type="submit" class="btn btn-primary">Обновить пароль</button>
        </div>
      </form>
    `,
    (sheet) => {
      sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
      sheet.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetId = btn.getAttribute('data-toggle-pw');
          const inp = sheet.querySelector(`#${targetId}`);
          if (!inp) return;
          const show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          btn.innerHTML = icon(show ? 'eyeOff' : 'eye', 18);
          btn.setAttribute('aria-pressed', String(show));
          btn.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
          inp.focus();
        });
      });
      sheet.querySelector('#change-pw-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const oldPw = String(fd.get('oldPw') || '');
        const newPw = String(fd.get('newPw') || '');
        const confirmPw = String(fd.get('confirmPw') || '');
        if (!isStrongPassword(newPw)) {
          showToast('Нужно 8+ символов: заглавная, строчная и цифра', 'error');
          return;
        }
        if (newPw !== confirmPw) {
          showToast('Новые пароли не совпадают', 'error');
          return;
        }
        try {
          const res = await store.changeProfilePassword(profileId, oldPw, newPw);
          if (!res.ok) {
            showToast(res.error, 'error');
            return;
          }
          closeModal();
          showToast('Пароль обновлён');
          if (store.isGitHubConfigured() && navigator.onLine) {
            syncAuthHashes(store).catch(() => {});
          }
        } catch (err) {
          showToast(err?.message || 'Не удалось обновить пароль', 'error');
        }
      });
    }
  );
}

function openFile(path) {
  appState.activeEditorHandle?.destroy?.();
  appState.activeEditorHandle = null;
  appState.activeFilePath = path;
  appState.searchOpen = false;
  const f = store.getFile(path);
  const title = f ? (parseDocument(f.content, path).meta.title || path.split('/').pop()) : path.split('/').pop();
  publishPresence(path, title, true);
  render();
}

async function createSceneById(id, titleOverride, groupOverride = 'Старт', openInEditor = true) {
  const safeId = slugifyId(id);
  const group = (groupOverride || 'Старт').trim();
  const folder = slugifyId(group) || 'scenes';
  const existingNode = buildSceneGraph(store.getFilesList()).nodes.find((n) => n.id === safeId);
  if (existingNode) {
    if (openInEditor) openFile(existingNode.path);
    return existingNode.path;
  }
  const path = `03_Script/${folder}/${safeId}.md`;
  const content = serializeDocument(
    {
      id: safeId,
      title: titleOverride || safeId,
      group,
      status: 'draft',
      author: store.settings.authorName || '',
      ending: false
    },
    '[Фон: ]\n\n'
  );
  await store.saveLocalEdit(path, content);
  if (openInEditor) openFile(path);
  scheduleAutoPush();
  return path;
}

function scheduleAutoPush() {
  if (!store.isGitHubConfigured() || !store.settings.autoSync || !navigator.onLine) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    triggerSync(false);
  }, 1500);
}

async function flushPending() {
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  if (pendingSaveTask) {
    await pendingSaveTask();
  }
}

async function triggerSync(manual = false) {
  if (appState.syncState === 'syncing') return;
  if (!store.isGitHubConfigured()) {
    if (manual) openSettingsModal();
    return;
  }
  if (!navigator.onLine) {
    if (manual) showToast('Нет интернета. Правки сохранены на устройстве.');
    renderTopbar();
    return;
  }

  await flushPending();

  appState.syncState = 'syncing';
  appState.syncError = '';
  renderTopbar();

  try {
    const res = await syncWithGitHub(store);
    appState.syncState = 'idle';
    if (res.conflicts > 0) {
      showToast(`Конфликт: сохранены обе версии (${res.conflicts}). Откройте файл для сравнения.`, 'error');
    } else if (manual) {
      if (res.pushed || res.pulled) showToast(`Готово: отправлено ${res.pushed}, получено ${res.pulled}`);
      else showToast('Всё уже актуально');
    }
    if (appState.activeEditorHandle) {
      const f = store.getFile(appState.activeFilePath);
      if (f && !f.dirty) appState.activeEditorHandle.updateSaveLabel('Сохранено в GitHub');
    }
    if (res.pulled > 0) renderNav();
    renderTopbar();
    if (!appState.activeFilePath && (res.pulled > 0 || res.conflicts > 0 || manual)) renderWorkspace();
  } catch (err) {
    appState.syncState = 'error';
    appState.syncError = err.message || 'Ошибка синхронизации';
    if (manual) showToast(appState.syncError, 'error');
    renderTopbar();
  }
}

// ---------- Modals ----------

let modalCleanup = null;

function closeModal() {
  if (modalCleanup) {
    try { modalCleanup(); } catch {}
    modalCleanup = null;
  }
  elModalRoot.hidden = true;
  elModalRoot.innerHTML = '';
}

function openModal(title, bodyHtml, onMount, wide = false, onClose = null) {
  if (modalCleanup) {
    try { modalCleanup(); } catch {}
    modalCleanup = null;
  }
  modalCleanup = onClose;
  elModalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal>
      <div class="modal-sheet ${wide ? 'is-wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="modal-header">
          <h2>${escapeHtml(title)}</h2>
          <button type="button" class="icon-btn" data-close-modal aria-label="Закрыть">${icon('close', 20)}</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  elModalRoot.hidden = false;
  elModalRoot.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target === el || el.tagName === 'BUTTON') closeModal();
    });
  });
  onMount?.(elModalRoot.querySelector('.modal-sheet'));
}

function openConfirmModal(title, message, confirmLabel, onConfirm, isDanger = false) {
  openModal(
    title,
    `
      <p class="modal-text">${escapeHtml(message)}</p>
      <div class="modal-actions">
        <button type="button" class="btn" data-cancel>Отмена</button>
        <button type="button" class="btn ${isDanger ? 'btn-danger' : 'btn-primary'}" data-confirm>${escapeHtml(confirmLabel)}</button>
      </div>
    `,
    (sheet) => {
      sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
      sheet.querySelector('[data-confirm]').addEventListener('click', async () => {
        closeModal();
        await onConfirm();
      });
    }
  );
}

function openCharacterPickerModal(onPick) {
  const chars = getAllCharacters();
  openModal(
    'Кто говорит?',
    `
      ${chars.length ? `
        <div class="picker-list">
          ${chars.map((c) => `<button type="button" class="picker-row" data-pick="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}
        </div>
      ` : '<p class="modal-text">Персонажей пока нет. Введите имя прямо ниже или добавьте карточки в разделе «Персонажи».</p>'}
      <div class="picker-custom">
        <input type="text" placeholder="Имя говорящего..." id="custom-speaker" autofocus>
        <button type="button" class="btn btn-primary btn-sm" id="add-custom-speaker">Вставить</button>
      </div>
    `,
    (sheet) => {
      sheet.querySelectorAll('[data-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          closeModal();
          onPick(btn.getAttribute('data-pick'));
        });
      });
      const input = sheet.querySelector('#custom-speaker');
      const submit = () => {
        const val = input.value.trim();
        if (!val) return;
        closeModal();
        onPick(val);
      };
      sheet.querySelector('#add-custom-speaker').addEventListener('click', submit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
      });
    }
  );
}

function openNewBranchModal() {
  openModal(
    'Новая ветка',
    `
      <form class="form-stack" id="new-branch-form">
        <label class="field">
          <span>Название ветки / главы</span>
          <input type="text" name="branch" placeholder="Например: Глава 1" required autofocus autocomplete="off">
        </label>
        <label class="field">
          <span>Первая сцена</span>
          <input type="text" name="title" placeholder="Название стартовой сцены" required autocomplete="off">
        </label>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Отмена</button>
          <button type="submit" class="btn btn-primary">Создать и открыть доску</button>
        </div>
      </form>
    `,
    (sheet) => {
      sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
      sheet.querySelector('#new-branch-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const branch = String(fd.get('branch') || '').trim();
        const title = String(fd.get('title') || '').trim();
        if (!branch || !title) return;
        const id = uniqueSceneId(title);
        await createSceneById(id, title, branch, false);
        closeModal();
        appState.activeBranch = branch;
        appState.branchViewMode = 'squares';
        appState.focusCardId = id;
        render();
      });
    }
  );
}

function uniqueSceneId(base) {
  const existing = new Set(buildSceneGraph(store.getFilesList()).nodes.map((n) => n.id));
  const slug = slugifyId(base) || 'scene';
  if (!existing.has(slug)) return slug;
  let i = 2;
  while (existing.has(`${slug}_${i}`)) i++;
  return `${slug}_${i}`;
}

function appendChoiceLineToScene(body, choiceText, targetId, note = '') {
  const trimmed = String(body || '').trimEnd();
  const hasChoiceHeading = /\*\*ВЫБОР:\*\*/i.test(trimmed);
  const noteSuffix = note ? ` (${note})` : '';
  const choiceLine = `- ${choiceText} -> ${targetId}${noteSuffix}`;
  if (hasChoiceHeading) return `${trimmed}\n${choiceLine}\n`;
  return `${trimmed}${trimmed ? '\n\n' : ''}**ВЫБОР:**\n${choiceLine}\n`;
}

function openAddChoiceModal(sceneId, scenePath, branchName, getCurrentBody) {
  const graph = buildSceneGraph(store.getFilesList());
  const targetOptions = graph.nodes
    .filter((n) => n.id !== sceneId)
    .map((n) => `<option value="${escapeHtml(n.id)}">${escapeHtml(n.title)} (${escapeHtml(n.id)})</option>`)
    .join('');

  openModal(
    'Добавить выбор в диалоге',
    `
      <form class="form-stack" id="add-choice-form">
        <label class="field">
          <span>Текст варианта выбора</span>
          <input type="text" name="text" placeholder="Что может ответить игрок" required autofocus autocomplete="off">
        </label>
        <label class="field">
          <span>Куда ведёт</span>
          <select name="targetMode">
            <option value="__new__">Создать новый квадрат (новую сцену)</option>
            ${targetOptions}
          </select>
        </label>
        <label class="field" id="new-scene-name-wrap">
          <span>Название нового квадрата</span>
          <input type="text" name="newTitle" placeholder="Оставьте пустым = как текст выбора" autocomplete="off">
        </label>
        <label class="field">
          <span>Условие / эффект (необязательно)</span>
          <input type="text" name="note" placeholder="например: trust +1" autocomplete="off">
        </label>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Отмена</button>
          <button type="submit" class="btn btn-primary">Добавить выбор</button>
        </div>
      </form>
    `,
    (sheet) => {
      const form = sheet.querySelector('#add-choice-form');
      const select = form.querySelector('[name="targetMode"]');
      const wrap = form.querySelector('#new-scene-name-wrap');
      select.addEventListener('change', () => {
        wrap.hidden = select.value !== '__new__';
      });
      sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const text = String(fd.get('text') || '').trim();
        const mode = String(fd.get('targetMode'));
        const newTitle = String(fd.get('newTitle') || '').trim() || text;
        const note = String(fd.get('note') || '').trim();
        if (!text) return;

        let targetId = mode;
        const grp = branchName === 'ALL' ? (parseDocument(store.getFile(scenePath)?.content || '', scenePath).meta.group || 'Старт') : branchName;
        if (mode === '__new__') {
          targetId = uniqueSceneId(newTitle);
          await createSceneById(targetId, newTitle, grp, false);
        }

        const file = store.getFile(scenePath);
        if (file) {
          const parsed = parseDocument(file.content, scenePath);
          const curBody = getCurrentBody ? getCurrentBody() : parsed.body;
          const nextBody = appendChoiceLineToScene(curBody, text, targetId, note);
          await store.saveLocalEdit(scenePath, serializeDocument(parsed.meta, nextBody));
          scheduleAutoPush();
        }
        closeModal();
        appState.focusCardId = mode === '__new__' ? targetId : sceneId;
        renderBranchView();
      });
    }
  );
}

function openCreateForkModal(sceneId, scenePath, branchName, getCurrentBody) {
  openModal(
    'Создать развилку',
    `
      <form class="form-stack" id="create-fork-form">
        <p class="modal-text">Создаст новые связанные квадраты-сцены и сразу добавит переходы из текущего квадрата.</p>
        <label class="field">
          <span>Вариант 1</span>
          <input type="text" name="opt1" placeholder="Например: Пойти направо" required autofocus autocomplete="off">
        </label>
        <label class="field">
          <span>Вариант 2</span>
          <input type="text" name="opt2" placeholder="Например: Пойти налево" autocomplete="off">
        </label>
        <label class="field">
          <span>Вариант 3 (необязательно)</span>
          <input type="text" name="opt3" placeholder="Оставьте пустым, если нужно 2" autocomplete="off">
        </label>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Отмена</button>
          <button type="submit" class="btn btn-primary">Создать квадраты</button>
        </div>
      </form>
    `,
    (sheet) => {
      sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
      sheet.querySelector('#create-fork-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const options = ['opt1', 'opt2', 'opt3']
          .map((k) => String(fd.get(k) || '').trim())
          .filter(Boolean);
        if (!options.length) return;

        const file = store.getFile(scenePath);
        if (!file) return;
        const parsed = parseDocument(file.content, scenePath);
        const grp = branchName === 'ALL' ? (parsed.meta.group || 'Старт') : branchName;
        let nextBody = getCurrentBody ? getCurrentBody() : parsed.body;
        let firstNewId = null;

        for (const opt of options) {
          const newId = uniqueSceneId(opt);
          if (!firstNewId) firstNewId = newId;
          await createSceneById(newId, opt, grp, false);
          if (options.length === 1) {
            const trimmed = String(nextBody || '').trimEnd();
            nextBody = `${trimmed}${trimmed ? '\n\n' : ''}-> ${newId}\n`;
          } else {
            nextBody = appendChoiceLineToScene(nextBody, opt, newId);
          }
        }

        await store.saveLocalEdit(scenePath, serializeDocument(parsed.meta, nextBody));
        scheduleAutoPush();
        closeModal();
        appState.focusCardId = firstNewId || sceneId;
        renderBranchView();
        showToast(options.length === 1 ? 'Создана следующая сцена' : `Создана развилка на ${options.length} квадрата`);
      });
    }
  );
}

function openScenePickerModal(onPick) {
  const graph = buildSceneGraph(store.getFilesList());
  openModal(
    'Куда ведёт переход?',
    `
      <div class="picker-list">
        ${graph.nodes.map((n) => `
          <button type="button" class="picker-row" data-pick="${escapeHtml(n.id)}">
            <span>${escapeHtml(n.title)}</span>
            <span class="picker-id">${escapeHtml(n.id)}</span>
          </button>
        `).join('')}
      </div>
      <div class="picker-custom">
        <input type="text" placeholder="Новый ID (например, s04_roof)" id="custom-target">
        <button type="button" class="btn btn-primary btn-sm" id="add-custom-target">Вставить</button>
      </div>
    `,
    (sheet) => {
      sheet.querySelectorAll('[data-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          closeModal();
          onPick(btn.getAttribute('data-pick'));
        });
      });
      sheet.querySelector('#add-custom-target').addEventListener('click', () => {
        const raw = sheet.querySelector('#custom-target').value.trim();
        if (!raw) return;
        closeModal();
        onPick(slugifyId(raw));
      });
    }
  );
}

function openNewItemModal(kind, defaultGroup = 'Старт') {
  const labels = {
    scene: { title: 'Новая сцена', nameLabel: 'Название сцены', folder: 'start', folderLabel: 'Ветка / глава' },
    character: { title: 'Новый персонаж', nameLabel: 'Имя персонажа', folder: 'Персонажи', folderLabel: 'Группа' },
    doc: { title: 'Новый документ', nameLabel: 'Название', folder: '00_Meta', folderLabel: 'Папка' }
  }[kind];

  openModal(
    labels.title,
    `
      <form class="form-stack" id="new-item-form">
        <label class="field">
          <span>${labels.nameLabel}</span>
          <input type="text" name="title" required autocomplete="off" autofocus>
        </label>
        ${kind === 'scene' ? `
          <label class="field">
            <span>ID сцены (латиница, для переходов)</span>
            <input type="text" name="id" placeholder="например: p03_station" autocomplete="off">
          </label>
          <label class="field">
            <span>Ветка / глава</span>
            <input type="text" name="group" value="${escapeHtml(defaultGroup)}" autocomplete="off">
          </label>
        ` : ''}
        ${kind === 'character' ? `
          <label class="field">
            <span>Роль</span>
            <input type="text" name="role" placeholder="Друг детства, антагонист..." autocomplete="off">
          </label>
        ` : ''}
        ${kind === 'doc' ? `
          <label class="field">
            <span>Направление (папка)</span>
            <select name="folder">
              ${getDocCategories().map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)} (${escapeHtml(c.id)})</option>`).join('')}
            </select>
          </label>
          <button type="button" class="btn btn-sm" id="edit-cats-inline" style="align-self:flex-start">Добавить / убрать направления</button>
        ` : ''}
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Отмена</button>
          <button type="submit" class="btn btn-primary">Создать</button>
        </div>
      </form>
    `,
    (sheet) => {
      const form = sheet.querySelector('#new-item-form');
      const titleInput = form.querySelector('[name="title"]');
      const idInput = form.querySelector('[name="id"]');
      if (idInput) {
        titleInput.addEventListener('input', () => {
          if (!idInput.dataset.touched) idInput.value = slugifyId(titleInput.value);
        });
        idInput.addEventListener('input', () => {
          idInput.dataset.touched = '1';
        });
      }
      sheet.querySelector('#edit-cats-inline')?.addEventListener('click', () => {
        openManageCategoriesModal(() => openNewItemModal('doc'));
      });
      sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const title = String(fd.get('title') || '').trim();
        if (!title) return;

        let path;
        let content;
        if (kind === 'scene') {
          const id = slugifyId(String(fd.get('id') || title));
          const group = String(fd.get('group') || 'Черновики').trim();
          const folder = slugifyId(group);
          path = `03_Script/${folder}/${id}.md`;
          content = serializeDocument(
            { id, title, group, status: 'draft', author: store.settings.authorName || '', ending: false },
            '[Фон: ]\n\n*Начало сцены.*\n'
          );
        } else if (kind === 'character') {
          const role = String(fd.get('role') || '').trim();
          const slug = slugifyId(title);
          path = `02_Characters/${slug}.md`;
          content = serializeDocument(
            { name: title, role, group: 'Персонажи', status: 'draft' },
            `# ${title}\n\n## Коротко\n\n## Голос и манера речи\n- \n\n## Нужные спрайты\n- Нейтральный\n`
          );
        } else {
          const folder = String(fd.get('folder') || '00_Meta');
          const slug = slugifyId(title);
          path = `${folder}/${slug}.md`;
          content = serializeDocument(
            { title, status: 'draft' },
            `# ${title}\n\n`
          );
        }

        await store.saveLocalEdit(path, content);
        closeModal();
        if (kind === 'scene' && appState.activeBranch) {
          appState.focusCardId = slugifyId(String(fd.get('id') || title));
          renderBranchView();
        } else {
          openFile(path);
        }
        scheduleAutoPush();
      });
    }
  );
}

async function openHistoryModal(file) {
  if (!store.isGitHubConfigured()) {
    openModal(
      'История версий',
      `
        <p class="modal-text">История версий хранится в приватном репозитории <code>${escapeHtml(store.settings.owner)}/${escapeHtml(store.settings.repo)}</code>. Подключите токен вашего профиля в настройках.</p>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Понятно</button>
          <button type="button" class="btn btn-primary" data-go-settings>Настройки</button>
        </div>
      `,
      (sheet) => {
        sheet.querySelector('[data-cancel]').addEventListener('click', closeModal);
        sheet.querySelector('[data-go-settings]').addEventListener('click', () => {
          closeModal();
          openSettingsModal();
        });
      }
    );
    return;
  }

  openModal(
    'История версий',
    `<div id="history-root"><p class="modal-text">Загрузка версий из GitHub...</p></div>`,
    async (sheet) => {
      const root = sheet.querySelector('#history-root');
      try {
        const commits = await fetchFileHistory(store.getGitHubSettings(), file.path);
        if (!commits.length) {
          root.innerHTML = `<div class="empty-state"><p>Для этого файла пока нет сохранённых версий в GitHub.</p></div>`;
          return;
        }
        root.innerHTML = `
          <div class="history-list">
            ${commits.map((c) => `
              <button type="button" class="history-row" data-commit="${escapeHtml(c.sha)}">
                <div class="row-main">
                  <div class="row-title">${escapeHtml(c.message)}</div>
                  <div class="row-sub">${escapeHtml(c.author)} · ${escapeHtml(formatTime(c.date))}</div>
                </div>
                <div class="row-meta"><code>${escapeHtml(c.shortSha)}</code></div>
              </button>
            `).join('')}
          </div>
          <div id="history-preview"></div>
        `;

        root.querySelectorAll('[data-commit]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const sha = btn.getAttribute('data-commit');
            const previewEl = root.querySelector('#history-preview');
            previewEl.innerHTML = `<p class="modal-text">Загрузка версии...</p>`;
            try {
              const oldData = await fetchFileContent(store.getGitHubSettings(), file.path, sha);
              const diff = simpleLineDiff(oldData.content, file.content);
              previewEl.innerHTML = `
                <div class="diff-header">
                  <strong>Коммит ${escapeHtml(sha.slice(0, 7))} → текущая</strong>
                  <button type="button" class="btn btn-primary btn-sm" id="restore-version-btn">Восстановить</button>
                </div>
                <div class="diff-view">
                  ${diff.map((line) => `<div class="diff-line is-${line.type}">${line.type === 'add' ? '+' : (line.type === 'del' ? '-' : ' ')} ${escapeHtml(line.text)}</div>`).join('')}
                </div>
              `;
              previewEl.querySelector('#restore-version-btn').addEventListener('click', async () => {
                await store.saveLocalEdit(file.path, oldData.content);
                closeModal();
                showToast('Версия восстановлена');
                if (appState.activeFilePath === file.path && appState.activeEditorHandle) {
                  appState.activeEditorHandle.setContent(oldData.content);
                }
                scheduleAutoPush();
              });
            } catch (err) {
              previewEl.innerHTML = `<p class="modal-text text-danger">${escapeHtml(err.message)}</p>`;
            }
          });
        });
      } catch (err) {
        root.innerHTML = `<p class="modal-text text-danger">${escapeHtml(err.message)}</p>`;
      }
    },
    true
  );
}

function openConflictModal(file) {
  if (!file.conflict) return;
  const copyPath = file.conflict.localCopyPath || '';
  const localText = file.conflict.localContent !== undefined ? file.conflict.localContent : file.content;
  const remoteText = file.conflict.content !== undefined ? file.conflict.content : file.content;
  openModal(
    'Конфликт версий (обе сохранены)',
    `
      <p class="modal-text">Ничего не потерялось: ваша версия сохранена отдельно${copyPath ? ` в <code>${escapeHtml(copyPath)}</code>` : ''}. Выберите, какую версию оставить основной.</p>
      <div class="conflict-grid">
        <div class="conflict-col">
          <div class="conflict-head">Ваша копия ${copyPath ? `(${escapeHtml(copyPath.split('/').pop())})` : '(на устройстве)'}</div>
          <pre class="conflict-code">${escapeHtml(localText)}</pre>
        </div>
        <div class="conflict-col">
          <div class="conflict-head">Версия на GitHub</div>
          <pre class="conflict-code">${escapeHtml(remoteText)}</pre>
        </div>
      </div>
      <div class="modal-actions">
        ${copyPath ? `<button type="button" class="btn" data-open-copy>Открыть копию</button>` : ''}
        <button type="button" class="btn" data-take-remote>Оставить с GitHub</button>
        <button type="button" class="btn btn-primary" data-keep-local>Заменить моей копией</button>
      </div>
    `,
    (sheet) => {
      sheet.querySelector('[data-open-copy]')?.addEventListener('click', () => {
        closeModal();
        openFile(copyPath);
      });
      sheet.querySelector('[data-take-remote]').addEventListener('click', async () => {
        await store.putFileRecord({
          ...file,
          content: remoteText,
          baseSha: file.conflict.sha,
          dirty: false,
          conflict: null,
          lastSyncedAt: Date.now()
        });
        closeModal();
        showToast('Оставлена версия с GitHub (копия сохранена)');
        render();
      });
      sheet.querySelector('[data-keep-local]').addEventListener('click', async () => {
        const updated = {
          ...file,
          content: localText,
          baseSha: file.conflict.sha,
          dirty: true,
          conflict: null
        };
        await store.putFileRecord(updated);
        closeModal();
        await triggerSync(true);
        render();
      });
    },
    true
  );
}

function buildAiBundleMarkdown() {
  const files = store.getFilesList().filter((f) => !f.isBinary && getCategory(f.path) !== 'asset').sort((a, b) => a.path.localeCompare(b.path));
  const lines = [
    '# Полный сценарий визуальной новеллы',
    '',
    'Ниже собраны концепт, переменные, персонажи и все сцены в формате Markdown.',
    'Переходы обозначены как `-> id_сцены`.',
    ''
  ];
  for (const f of files) {
    lines.push(`---`);
    lines.push(`## FILE: ${f.path}`);
    lines.push('');
    lines.push(f.content.trim());
    lines.push('');
  }
  return lines.join('\n');
}

function openAiExportModal() {
  const bundle = buildAiBundleMarkdown();
  openModal(
    'Экспорт для ИИ',
    `
      <p class="modal-text">Весь проект (концепт, персонажи, переменные и все сцены) собран в один чистый Markdown-файл. Удобно вставить в чат с ИИ, чтобы сгенерировать код новеллы.</p>
      <textarea class="export-preview" readonly>${escapeHtml(bundle)}</textarea>
      <div class="modal-actions">
        <button type="button" class="btn" id="dl-md-btn">${icon('download', 16)}<span>Скачать .md</span></button>
        <button type="button" class="btn btn-primary" id="copy-bundle-btn">${icon('copy', 16)}<span>Скопировать всё</span></button>
      </div>
    `,
    (sheet) => {
      sheet.querySelector('#copy-bundle-btn').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(bundle);
          showToast('Весь сценарий скопирован');
        } catch {
          showToast('Не удалось скопировать', 'error');
        }
      });
      sheet.querySelector('#dl-md-btn').addEventListener('click', () => {
        const blob = new Blob([bundle], { type: 'text/markdown;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'visual-novel-script.md';
        a.click();
        URL.revokeObjectURL(a.href);
      });
    },
    true
  );
}

function openSettingsModal() {
  const s = store.settings;
  const curProfile = PROFILES.find((p) => p.id === s.activeProfile);
  openModal(
    'Настройки и GitHub',
    `
      <form class="form-stack" id="settings-form">
        <div class="settings-section-title">Приватное хранилище (профиль: ${escapeHtml(s.activeProfile)} · GitHub: ${escapeHtml(curProfile?.githubUser || '')})</div>
        <p class="settings-footnote">${store.isGitHubConfigured()
          ? `Подключено к <code>${escapeHtml(s.owner)}/${escapeHtml(s.repo)}</code>`
          : 'Токен не задан — пока сохраняется только на устройстве.'}</p>
        <div class="form-row-2">
          <label class="field">
            <span>Владелец репозитория</span>
            <input type="text" name="owner" value="${escapeHtml(s.owner)}" placeholder="hasami-alt" autocomplete="off">
          </label>
          <label class="field">
            <span>Репозиторий</span>
            <input type="text" name="repo" value="${escapeHtml(s.repo)}" placeholder="vn-studio-backup" autocomplete="off">
          </label>
        </div>
        <label class="field">
          <span>Личный Fine-grained Token для ${escapeHtml(curProfile?.githubUser || '')} (доступ ТОЛЬКО к vn-studio-backup: Contents Read & Write)</span>
          <input type="password" name="token" value="${escapeHtml(store.activeToken)}" placeholder="github_pat_..." autocomplete="off">
        </label>
        <a class="settings-link" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Создать Fine-grained токен на GitHub ↗</a>
        <p class="settings-footnote">Токен шифруется в браузере (AES-GCM 256) ключом из вашего пароля и расшифровывается только после входа.</p>
        <label class="check-field">
          <input type="checkbox" name="appendOnlyBackup" ${s.appendOnlyBackup !== false ? 'checked' : ''}>
          <span>Только автосохранение с версиями (не удалять файлы из резервного репо — переносить в 99_Archive)</span>
        </label>
        <label class="check-field">
          <input type="checkbox" name="autoSync" ${s.autoSync ? 'checked' : ''}>
          <span>Автоматически сохранять после действия</span>
        </label>

        <div class="settings-btn-row">
          <button type="submit" class="btn btn-primary">Сохранить</button>
          <button type="button" class="btn" id="test-gh-btn">Проверить и синхр.</button>
        </div>

        <hr class="divider">

        <div class="settings-section-title">Оформление и инструменты</div>
        <div class="settings-btn-row">
          <button type="button" class="btn" id="toggle-theme-btn">
            ${icon(s.theme === 'dark' ? 'sun' : 'moon', 16)}
            <span>${s.theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}</span>
          </button>
          <button type="button" class="btn" id="export-ai-settings">
            ${icon('sparkles', 16)}<span>Экспорт для ИИ</span>
          </button>
          <button type="button" class="btn" id="backup-json-btn">
            ${icon('download', 16)}<span>Бэкап JSON</span>
          </button>
          <button type="button" class="btn" id="push-starter-btn">
            Залить файлы в репу
          </button>
          <button type="button" class="btn" id="reset-clean-btn">
            Начать с чистого листа
          </button>
        </div>
        ${s.lastSyncAt ? `<div class="settings-footnote">Последняя синхронизация: ${escapeHtml(formatTime(s.lastSyncAt))}</div>` : ''}
      </form>
    `,
    (sheet) => {
      const form = sheet.querySelector('#settings-form');
      const applyForm = async () => {
        const fd = new FormData(form);
        await store.saveSettings({
          owner: String(fd.get('owner') || '').trim() || 'hasami-alt',
          repo: String(fd.get('repo') || '').trim() || 'vn-studio-backup',
          branch: 'main',
          appendOnlyBackup: Boolean(form.querySelector('[name="appendOnlyBackup"]').checked),
          autoSync: Boolean(form.querySelector('[name="autoSync"]').checked)
        });
        await store.setProfileToken(store.settings.activeProfile, String(fd.get('token') || '').trim());
      };

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await applyForm();
        closeModal();
        showToast('Настройки сохранены');
        renderTopbar();
      });

      sheet.querySelector('#test-gh-btn').addEventListener('click', async () => {
        await applyForm();
        try {
          const info = await testConnection(store.getGitHubSettings());
          showToast(`Подключено к ${info.fullName}`);
          await triggerSync(true);
          closeModal();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheet.querySelector('#toggle-theme-btn').addEventListener('click', async () => {
        const next = store.settings.theme === 'dark' ? 'light' : 'dark';
        await store.saveSettings({ theme: next });
        applyTheme(next);
        openSettingsModal();
      });

      sheet.querySelector('#export-ai-settings').addEventListener('click', () => {
        closeModal();
        openAiExportModal();
      });

      sheet.querySelector('#backup-json-btn').addEventListener('click', () => {
        const data = JSON.stringify(store.getFilesList(false), null, 2);
        const blob = new Blob([data], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `vn-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
      });

      sheet.querySelector('#push-starter-btn').addEventListener('click', async () => {
        await applyForm();
        if (!store.isGitHubConfigured()) {
          showToast('Сначала вставьте ваш GitHub токен', 'error');
          return;
        }
        try {
          const ghSettings = store.getGitHubSettings();
          await testConnection(ghSettings);
          const files = store.getFilesList(false);
          for (const f of files) {
            if (!f.baseSha) {
              try {
                const res = await pushFile(ghSettings, f, `Init ${f.path}`);
                await store.putFileRecord({ ...f, baseSha: res.sha, dirty: false, isNew: false, lastSyncedAt: Date.now() });
              } catch (err) {
                if (err.code !== 'CONFLICT') throw err;
              }
            }
          }
          await triggerSync(true);
          closeModal();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheet.querySelector('#reset-clean-btn').addEventListener('click', () => {
        openConfirmModal(
          'Очистить локальный проект?',
          'Все локальные файлы будут заменены чистым стартовым шаблоном (концепт, пустые переменные и одна пустая сцена «Начало»). Файлы на GitHub это не удалит.',
          'Очистить',
          async () => {
            destroyBoard();
            appState.activeFilePath = null;
            appState.activeBranch = null;
            await store.resetToCleanWorkspace();
            render();
            showToast('Чистый проект готов');
          },
          true
        );
      });
    },
    true
  );
}

// ---------- Boot ----------

async function boot() {
  try {
    await store.init();
    applyTheme(store.settings.theme);
    render();
  } catch (err) {
    document.body.innerHTML = `
      <div class="profile-gate">
        <div class="pg-card">
          <h1>Не удалось запустить базу</h1>
          <p class="pg-sub">${escapeHtml(err?.message || 'Закройте другие старые вкладки VN Studio и обновите страницу.')}</p>
          <button type="button" class="btn btn-primary pg-submit" id="boot-reload-btn">Обновить страницу</button>
        </div>
      </div>
    `;
    document.getElementById('boot-reload-btn')?.addEventListener('click', () => location.reload());
    return;
  }

  // Sync automatically on open and when network returns
  if (store.isGitHubConfigured() && navigator.onLine) {
    triggerSync(false);
  }

  // Flush any pending keystroke save immediately when closing tab, locking phone, or switching app
  window.addEventListener('pagehide', () => {
    flushPending();
    publishPresence('', '', true);
  });
  window.addEventListener('beforeunload', () => { flushPending(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPending();
    } else if (document.visibilityState === 'visible' && store.isGitHubConfigured() && store.settings.autoSync && navigator.onLine) {
      triggerSync(false);
    }
  });

  // Presence heartbeat every 90s while actively editing a file
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = setInterval(() => {
    if (appState.activeFilePath && document.visibilityState === 'visible') {
      const f = store.getFile(appState.activeFilePath);
      const title = f ? (parseDocument(f.content, f.path).meta.title || f.path.split('/').pop()) : '';
      publishPresence(appState.activeFilePath, title, true);
    }
  }, 90000);

  window.addEventListener('online', () => {
    renderTopbar();
    if (store.isGitHubConfigured()) triggerSync(true);
  });
  window.addEventListener('offline', () => renderTopbar());

  // Periodic background sync (push & auto-pull collaborator changes without interrupting typing)
  if (retryInterval) clearInterval(retryInterval);
  retryInterval = setInterval(() => {
    if (store.isGitHubConfigured() && store.settings.autoSync && navigator.onLine && document.visibilityState === 'visible') {
      triggerSync(false);
    }
  }, 25000);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !elModalRoot.hidden) {
      closeModal();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (store.isGitHubConfigured()) triggerSync(true);
      else showToast('Сохранено локально на устройстве');
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
