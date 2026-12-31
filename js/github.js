import { dataUrlToBase64, guessMimeFromName, isAssetPath } from './assets.js';

// GitHub REST API client for serverless Markdown & binary attachment storage, sync, conflicts, and commit history.

const API_BASE = 'https://api.github.com';

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

async function ghFetch(settings, endpoint, options = {}) {
  const url = `${API_BASE}${endpoint}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${settings.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    ...(options.headers || {})
  };
  const res = await fetch(url, {
    ...options,
    headers,
    cache: 'no-store'
  });
  return res;
}

export async function testConnection(settings) {
  if (!settings.owner || !settings.repo || !settings.token) {
    throw new Error('Заполните владельца, репозиторий и токен.');
  }
  const res = await ghFetch(settings, `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}`);
  if (res.status === 401) throw new Error('Неверный токен или истёк срок действия.');
  if (res.status === 404) throw new Error('Репозиторий не найден или у токена нет доступа.');
  if (!res.ok) throw new Error(`Ошибка GitHub: ${res.status}`);
  const repo = await res.json();
  return {
    fullName: repo.full_name,
    defaultBranch: repo.default_branch,
    private: repo.private
  };
}

export async function fetchRepoTree(settings) {
  const branch = encodeURIComponent(settings.branch || 'main');
  const res = await ghFetch(
    settings,
    `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/git/trees/${branch}?recursive=1`
  );
  if (res.status === 409) {
    // Empty repository
    return [];
  }
  if (res.status === 404) {
    throw new Error(`Ветка "${settings.branch || 'main'}" не найдена.`);
  }
  if (!res.ok) {
    throw new Error(`Не удалось получить список файлов (${res.status})`);
  }
  const data = await res.json();
  return (data.tree || []).filter((item) => {
    if (item.type !== 'blob') return false;
    const p = item.path;
    const lower = p.toLowerCase();
    // Ignore repo meta files so they don't clutter Документы
    if (lower === 'readme.md' || lower === 'ai_rules.md') return false;
    return lower.endsWith('.md') || p.startsWith('assets/');
  });
}

export async function fetchFileContent(settings, path, ref) {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : `?ref=${encodeURIComponent(settings.branch || 'main')}`;
  const res = await ghFetch(
    settings,
    `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/contents/${encodePath(path)}${q}`
  );
  if (!res.ok) {
    throw new Error(`Не удалось загрузить ${path} (${res.status})`);
  }
  const data = await res.json();
  let rawB64 = String(data.content || '').replace(/\s+/g, '');

  // GitHub /contents omits content for files > 1 MB; fall back to Git Blobs API cleanly
  if (!rawB64 && data.sha) {
    const blobRes = await ghFetch(
      settings,
      `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/git/blobs/${encodeURIComponent(data.sha)}`
    );
    if (blobRes.ok) {
      const blobData = await blobRes.json();
      rawB64 = String(blobData.content || '').replace(/\s+/g, '');
    }
  }

  if (isAssetPath(path)) {
    const mime = guessMimeFromName(path);
    return {
      path: data.path,
      sha: data.sha,
      size: data.size || 0,
      isBinary: true,
      mime,
      name: path.split('/').pop(),
      dataUrl: `data:${mime};base64,${rawB64}`,
      content: ''
    };
  }
  return {
    path: data.path,
    sha: data.sha,
    content: decodeBase64Utf8(rawB64)
  };
}

export async function pushFile(settings, file, message) {
  const authorSuffix = settings.authorName ? ` (${settings.authorName})` : '';
  const body = {
    message: message || `${file.baseSha ? 'Update' : 'Create'} ${file.path}${authorSuffix}`,
    content: file.isBinary ? dataUrlToBase64(file.dataUrl) : encodeBase64Utf8(file.content),
    branch: settings.branch || 'main'
  };
  if (file.baseSha) body.sha = file.baseSha;

  const res = await ghFetch(
    settings,
    `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/contents/${encodePath(file.path)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }
  );

  if (res.status === 409 || res.status === 422) {
    // Another collaborator updated or created this file
    const remote = await fetchFileContent(settings, file.path).catch(() => null);
    const err = new Error('conflict');
    err.code = 'CONFLICT';
    err.remote = remote;
    throw err;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Ошибка сохранения ${file.path}: ${res.status} ${errText}`);
  }
  const data = await res.json();
  return {
    sha: data.content.sha,
    commitSha: data.commit.sha
  };
}

export async function deleteRemoteFile(settings, file) {
  const authorSuffix = settings.authorName ? ` (${settings.authorName})` : '';
  const body = {
    message: `Delete ${file.path}${authorSuffix}`,
    sha: file.baseSha,
    branch: settings.branch || 'main'
  };
  const res = await ghFetch(
    settings,
    `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/contents/${encodePath(file.path)}`,
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }
  );
  if (res.status === 404) return true;
  if (!res.ok) throw new Error(`Не удалось удалить ${file.path} (${res.status})`);
  return true;
}

export async function fetchFileHistory(settings, path, perPage = 25) {
  const branch = encodeURIComponent(settings.branch || 'main');
  const res = await ghFetch(
    settings,
    `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/commits?path=${encodeURIComponent(path)}&sha=${branch}&per_page=${perPage}`
  );
  if (!res.ok) throw new Error(`Не удалось загрузить историю (${res.status})`);
  const commits = await res.json();
  return commits.map((c) => ({
    sha: c.sha,
    shortSha: c.sha.slice(0, 7),
    message: c.commit.message,
    author: c.commit.author?.name || c.author?.login || 'Автор',
    date: c.commit.author?.date || ''
  }));
}

export async function syncAuthHashes(store) {
  const settings = store.getGitHubSettings();
  if (!settings.owner || !settings.repo || !settings.token || !navigator.onLine) return false;
  const authPath = 'auth/profiles.json';
  let remoteSha = null;
  let remoteRecords = null;

  try {
    const remote = await fetchFileContent(settings, authPath);
    remoteSha = remote.sha;
    remoteRecords = JSON.parse(remote.content);
  } catch {
    // auth/profiles.json does not exist yet in private repo
  }

  if (remoteRecords) {
    await store.mergeRemotePasswordRecords(remoteRecords);
  }

  const localRecords = store.settings.profilePassRecords;
  const localNewer = ['hsm', 'tetwel'].some((id) => {
    const loc = localRecords?.[id]?.updatedAt || 0;
    const rem = remoteRecords?.[id]?.updatedAt || 0;
    return loc > rem;
  });

  if (!remoteRecords || localNewer) {
    const payload = JSON.stringify(localRecords, null, 2);
    await pushFile(
      settings,
      { path: authPath, content: payload, baseSha: remoteSha },
      `Update password hashes (${settings.authorName || 'auth'})`
    ).catch(() => {});
  }
  return true;
}

export async function syncWorkspaceConfig(store) {
  const settings = store.getGitHubSettings();
  if (!settings.owner || !settings.repo || !settings.token || !navigator.onLine) return false;
  const cfgPath = 'meta/workspace.json';
  let remoteSha = null;
  let remoteCfg = null;

  try {
    const remote = await fetchFileContent(settings, cfgPath);
    remoteSha = remote.sha;
    remoteCfg = JSON.parse(remote.content);
  } catch {
    // meta/workspace.json does not exist yet
  }

  const locUpdated = store.settings.workspaceConfigUpdatedAt || 0;
  const remUpdated = remoteCfg?.updatedAt || 0;

  if (remoteCfg && remUpdated > locUpdated) {
    const patch = { workspaceConfigUpdatedAt: remUpdated };
    if (Array.isArray(remoteCfg.customTabs)) patch.customTabs = remoteCfg.customTabs;
    if (Array.isArray(remoteCfg.docCategories) && remoteCfg.docCategories.length > 0) {
      patch.docCategories = remoteCfg.docCategories;
    }
    await store.saveSettings(patch);
    return true;
  }

  if (!remoteCfg || locUpdated > remUpdated) {
    const payload = JSON.stringify(
      {
        customTabs: store.settings.customTabs || [],
        docCategories: store.settings.docCategories || [],
        updatedAt: locUpdated || Date.now()
      },
      null,
      2
    );
    await pushFile(
      settings,
      { path: cfgPath, content: payload, baseSha: remoteSha },
      `Update workspace config (${settings.authorName || 'sync'})`
    ).catch(() => {});
  }
  return true;
}

const PRESENCE_PATH = 'meta/presence.json';
const PRESENCE_STALE_MS = 10 * 60 * 1000;

export function buildConflictCopyPath(origPath, author = 'local') {
  const safeAuthor = String(author || 'local').replace(/[^a-zA-Z0-9_-]/g, '') || 'local';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  const dotIdx = origPath.lastIndexOf('.');
  const slashIdx = origPath.lastIndexOf('/');
  if (dotIdx > slashIdx) {
    return `${origPath.slice(0, dotIdx)}__conflict_${safeAuthor}_${stamp}${origPath.slice(dotIdx)}`;
  }
  return `${origPath}__conflict_${safeAuthor}_${stamp}`;
}

export async function fetchPresence(store) {
  const settings = store.getGitHubSettings();
  if (!settings.owner || !settings.repo || !settings.token || !navigator.onLine) return {};
  try {
    const remote = await fetchFileContent(settings, PRESENCE_PATH);
    const parsed = JSON.parse(remote.content || '{}');
    store.setPresenceMap(parsed);
    return parsed;
  } catch {
    return {};
  }
}

export async function updatePresence(store, activePath = '', activeTitle = '', retried = false) {
  const settings = store.getGitHubSettings();
  const profileId = store.settings.activeProfile;
  if (!settings.owner || !settings.repo || !settings.token || !navigator.onLine || !profileId) return false;

  let remoteSha = null;
  let map = {};
  try {
    const remote = await fetchFileContent(settings, PRESENCE_PATH);
    remoteSha = remote.sha;
    const parsed = JSON.parse(remote.content || '{}');
    if (parsed && typeof parsed === 'object') map = parsed;
  } catch {
    // meta/presence.json does not exist yet
  }

  const now = Date.now();
  for (const k of Object.keys(map)) {
    if (!map[k] || now - (map[k].updatedAt || 0) > PRESENCE_STALE_MS) {
      delete map[k];
    }
  }

  if (activePath) {
    map[profileId] = { path: activePath, title: activeTitle || activePath.split('/').pop(), updatedAt: now };
  } else {
    delete map[profileId];
  }

  try {
    await pushFile(
      settings,
      { path: PRESENCE_PATH, content: JSON.stringify(map, null, 2), baseSha: remoteSha },
      `Presence (${profileId})`
    );
    store.setPresenceMap(map);
    return true;
  } catch (err) {
    if (err.code === 'CONFLICT' && !retried) {
      return updatePresence(store, activePath, activeTitle, true);
    }
    return false;
  }
}

export async function syncWithGitHub(store, options = {}) {
  const settings = store.getGitHubSettings();
  if (!store.isGitHubConfigured()) {
    return { status: 'unconfigured', pushed: 0, pulled: 0, conflicts: 0, conflictCopies: [] };
  }
  if (!navigator.onLine) {
    return { status: 'offline', pushed: 0, pulled: 0, conflicts: 0, conflictCopies: [] };
  }

  // Sync salted PBKDF2 password hashes + custom tabs/categories + live presence across devices
  await syncAuthHashes(store).catch(() => {});
  await syncWorkspaceConfig(store).catch(() => {});
  await fetchPresence(store).catch(() => {});

  let pushed = 0;
  let pulled = 0;
  let conflicts = 0;
  const conflictCopies = [];
  const pushedThisPass = new Set();

  async function saveBothVersionsOnConflict(localFile, remote) {
    const localContent = localFile.content || '';
    const remoteContent = remote ? (remote.content || '') : '';

    // Identical content (e.g. first connect against seeded starter files) -> no false conflict
    if (!localFile.isBinary && remote && remoteContent.trim() === localContent.trim()) {
      await store.putFileRecord({
        ...localFile,
        baseSha: remote.sha,
        dirty: false,
        isNew: false,
        conflict: null,
        lastSyncedAt: Date.now()
      });
      return false;
    }

    // Save local version as a separate conflict copy on GitHub AND locally so NOTHING is ever lost
    const copyPath = buildConflictCopyPath(localFile.path, settings.authorName || 'local');
    let copySha = null;
    try {
      const copyRes = await pushFile(
        settings,
        {
          path: copyPath,
          content: localContent,
          isBinary: Boolean(localFile.isBinary),
          dataUrl: localFile.dataUrl || '',
          baseSha: null
        },
        `Conflict copy of ${localFile.path} (${settings.authorName || 'local'})`
      );
      copySha = copyRes.sha;
    } catch {
      // Even if remote push of copy fails, still preserve locally as dirty
    }

    await store.putFileRecord({
      path: copyPath,
      content: localContent,
      size: localFile.size || 0,
      isBinary: Boolean(localFile.isBinary),
      mime: localFile.mime || '',
      name: copyPath.split('/').pop(),
      dataUrl: localFile.dataUrl || '',
      baseSha: copySha,
      dirty: !copySha,
      isNew: !copySha,
      deleted: false,
      conflict: null,
      updatedAt: Date.now(),
      lastSyncedAt: copySha ? Date.now() : null
    });

    // Pull remote version cleanly into original path AND keep visible conflict notice
    await store.putFileRecord({
      ...localFile,
      content: remote ? remoteContent : localContent,
      baseSha: remote ? remote.sha : localFile.baseSha,
      dirty: false,
      isNew: false,
      conflict: {
        localCopyPath: copyPath,
        localContent,
        content: remoteContent,
        sha: remote ? remote.sha : null,
        detectedAt: Date.now()
      },
      updatedAt: Date.now(),
      lastSyncedAt: Date.now()
    });

    conflictCopies.push({ path: localFile.path, copyPath });
    pushedThisPass.add(copyPath);
    return true;
  }

  // 1. Push dirty / deleted local files first
  const appendOnly = settings.appendOnlyBackup !== false;
  const dirty = store.getDirtyFiles();
  for (const file of dirty) {
    if (file.conflict && !options.forceResolve) continue;
    try {
      if (file.deleted) {
        if (file.baseSha) {
          if (appendOnly) {
            // Preserve archived copy inside 99_Archive/ (both text and binary!), then remove live path
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            const baseName = file.path.split('/').pop();
            const archivePath = `99_Archive/${stamp}_${baseName}`;
            await pushFile(
              settings,
              {
                path: archivePath,
                content: file.content || '',
                isBinary: Boolean(file.isBinary),
                dataUrl: file.dataUrl || '',
                baseSha: null
              },
              `Archive ${file.path} -> ${archivePath}${settings.authorName ? ` (${settings.authorName})` : ''}`
            );
          }
          await deleteRemoteFile(settings, file);
        }
        await store.removeFileRecord(file.path);
        pushed++;
      } else {
        const res = await pushFile(settings, file);
        pushedThisPass.add(file.path);
        await store.putFileRecord({
          ...file,
          baseSha: res.sha,
          dirty: false,
          isNew: false,
          conflict: null,
          lastSyncedAt: Date.now()
        });
        pushed++;
      }
    } catch (err) {
      if (err.code === 'CONFLICT') {
        const isReal = await saveBothVersionsOnConflict(file, err.remote);
        if (isReal) conflicts++;
        else pushed++;
      } else {
        throw err;
      }
    }
  }

  // 2. Fetch remote tree and pull new/changed files
  const remoteTree = await fetchRepoTree(settings);
  const remoteMap = new Map(remoteTree.map((item) => [item.path, item.sha]));

  // If remote backup repo is brand-new (0 project files) and we have clean local starter files, push them automatically
  if (remoteTree.length === 0) {
    for (const local of store.getFilesList(false)) {
      if (!local.baseSha && !local.deleted) {
        const res = await pushFile(settings, local, `Init ${local.path}${settings.authorName ? ` (${settings.authorName})` : ''}`);
        await store.putFileRecord({
          ...local,
          baseSha: res.sha,
          dirty: false,
          isNew: false,
          lastSyncedAt: Date.now()
        });
        pushed++;
      }
    }
    await store.saveSettings({ lastSyncAt: Date.now() });
    return { status: conflicts > 0 ? 'conflict' : 'ok', pushed, pulled, conflicts, conflictCopies };
  }

  for (const item of remoteTree) {
    const local = store.getFile(item.path);
    if (!local) {
      const fetched = await fetchFileContent(settings, item.path);
      await store.putFileRecord({
        path: item.path,
        content: fetched.content || '',
        size: fetched.size || 0,
        isBinary: Boolean(fetched.isBinary),
        mime: fetched.mime || '',
        name: fetched.name || '',
        dataUrl: fetched.dataUrl || '',
        baseSha: fetched.sha,
        dirty: false,
        isNew: false,
        deleted: false,
        conflict: null,
        updatedAt: Date.now(),
        lastSyncedAt: Date.now()
      });
      pulled++;
    } else if (local.baseSha !== item.sha) {
      if (!local.dirty) {
        const fetched = await fetchFileContent(settings, item.path);
        await store.putFileRecord({
          ...local,
          content: fetched.content || '',
          size: fetched.size || local.size || 0,
          isBinary: Boolean(fetched.isBinary),
          mime: fetched.mime || local.mime || '',
          name: fetched.name || local.name || '',
          dataUrl: fetched.dataUrl || local.dataUrl || '',
          baseSha: fetched.sha,
          conflict: null,
          updatedAt: Date.now(),
          lastSyncedAt: Date.now()
        });
        pulled++;
      } else if (!local.conflict && !local.isBinary) {
        const fetched = await fetchFileContent(settings, item.path);
        const isReal = await saveBothVersionsOnConflict(local, fetched);
        if (isReal) conflicts++;
      }
    }
  }

  // 3. Remove clean local files that were deleted remotely (never remove files pushed in this same sync pass)
  for (const local of store.getFilesList(false)) {
    if (local.baseSha && !local.dirty && !remoteMap.has(local.path) && !pushedThisPass.has(local.path)) {
      await store.removeFileRecord(local.path);
    }
  }

  await store.saveSettings({ lastSyncAt: Date.now() });
  return { status: conflicts > 0 ? 'conflict' : 'ok', pushed, pulled, conflicts, conflictCopies };
}
