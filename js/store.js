// Offline-first IndexedDB storage for VN Studio with local version snapshots & staging DB isolation.
import { STARTER_FILES } from './demoData.js';

export const IS_STAGING = /staging|preview/i.test(`${location.hostname}${location.pathname}`);
const DB_NAME = IS_STAGING ? 'vn-studio-staging-db' : 'vn-studio-db';
const DB_VERSION = 2;
const FILES_STORE = 'files';
const META_STORE = 'meta';
const SNAPSHOTS_STORE = 'snapshots';
const MAX_SNAPSHOTS_PER_FILE = 40;

export const PROFILES = [
  { id: 'hsm', label: 'hsm', initial: 'H', color: 'hsm' },
  { id: 'tetwel', label: 'tetwel', initial: 'T', color: 'tetwel' }
];

export const DEFAULT_SETTINGS = {
  owner: 'hasami-alt',
  repo: 'vn-studio-backup',
  branch: 'main',
  token: '',
  activeProfile: '',
  authorName: '',
  profileTokens: { hsm: '', tetwel: '' },
  profilePassHashes: { hsm: '', tetwel: '' },
  appendOnlyBackup: true,
  autoSync: true,
  theme: 'light',
  lastSyncAt: null,
  projectName: 'Новый проект'
};

export async function hashProfilePassword(profileId, password) {
  const input = new TextEncoder().encode(`vn-studio::${profileId}::${String(password)}`);
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const buf = await globalThis.crypto.subtle.digest('SHA-256', input);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback for non-secure local origins without subtle crypto
  let h = 2166136261;
  for (const byte of input) {
    h ^= byte;
    h = Math.imul(h, 16777619);
  }
  return `fnv-${(h >>> 0).toString(16)}`;
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        db.createObjectStore(FILES_STORE, { keyPath: 'path' });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(SNAPSHOTS_STORE)) {
        const snapStore = db.createObjectStore(SNAPSHOTS_STORE, { keyPath: 'id' });
        snapStore.createIndex('by_path', 'path', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

class Store {
  constructor() {
    this.db = null;
    this.files = new Map();
    this.settings = { ...DEFAULT_SETTINGS };
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event = 'change') {
    for (const fn of this.listeners) fn(event);
  }

  async init() {
    this.db = await openDB();
    await this.loadAll();

    // Ask browser for persistent storage so scripts aren't evicted under low disk space
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }

    // Preload clean starter workspace on first open, or migrate untouched old demo data
    const initialized = await this.getMeta('initialized');
    const schemaVersion = await this.getMeta('schemaVersion');
    const isOldUntouchedDemo = () => {
      if (this.isGitHubConfigured() || this.files.size === 0) return false;
      const paths = Array.from(this.files.keys());
      const hasFakeTrain = this.files.has('03_Script/00_prologue/p01_intro.md') &&
        this.files.has('02_Characters/anna.md') &&
        this.files.has('02_Characters/mark.md');
      const allLocalOnly = paths.every((p) => {
        const f = this.files.get(p);
        return f && !f.baseSha;
      });
      return hasFakeTrain && allLocalOnly;
    };

    if ((!initialized && this.files.size === 0) || (schemaVersion !== 2 && isOldUntouchedDemo())) {
      await this.clearAllFiles();
      await this.seedStarterFiles(false);
      await this.setMeta('initialized', true);
      await this.setMeta('schemaVersion', 2);
    } else if (schemaVersion !== 2) {
      await this.setMeta('schemaVersion', 2);
    }
    this.emit('init');
  }

  async addSnapshot(path, content, author = '', reason = 'auto') {
    if (!this.db || !path) return;
    const list = await this.getSnapshots(path);
    // Avoid duplicating identical consecutive snapshot
    if (list.length > 0 && list[0].content === content) return;
    const entry = {
      id: `${path}::${Date.now()}::${Math.random().toString(36).slice(2, 6)}`,
      path,
      content,
      author: author || this.settings.activeProfile || '',
      reason,
      createdAt: Date.now()
    };
    const tx = this.db.transaction(SNAPSHOTS_STORE, 'readwrite');
    const s = tx.objectStore(SNAPSHOTS_STORE);
    s.put(entry);
    // Prune oldest beyond MAX_SNAPSHOTS_PER_FILE
    if (list.length >= MAX_SNAPSHOTS_PER_FILE) {
      for (const old of list.slice(MAX_SNAPSHOTS_PER_FILE - 1)) {
        s.delete(old.id);
      }
    }
    await txPromise(tx);
  }

  async getSnapshots(path) {
    if (!this.db || !this.db.objectStoreNames.contains(SNAPSHOTS_STORE)) return [];
    const tx = this.db.transaction(SNAPSHOTS_STORE, 'readonly');
    const idx = tx.objectStore(SNAPSHOTS_STORE).index('by_path');
    const req = idx.getAll(path);
    const list = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  async getTotalSnapshotCount() {
    if (!this.db || !this.db.objectStoreNames.contains(SNAPSHOTS_STORE)) return 0;
    const tx = this.db.transaction(SNAPSHOTS_STORE, 'readonly');
    const req = tx.objectStore(SNAPSHOTS_STORE).count();
    return new Promise((resolve) => {
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    });
  }

  async resetToCleanWorkspace() {
    await this.clearAllFiles();
    await this.seedStarterFiles(false);
    await this.setMeta('initialized', true);
    await this.setMeta('schemaVersion', 2);
    this.emit('files');
  }

  async getMeta(key) {
    const tx = this.db.transaction(META_STORE, 'readonly');
    const req = tx.objectStore(META_STORE).get(key);
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result ? req.result.value : undefined);
      req.onerror = () => reject(req.error);
    });
  }

  async setMeta(key, value) {
    const tx = this.db.transaction(META_STORE, 'readwrite');
    tx.objectStore(META_STORE).put({ key, value });
    await txPromise(tx);
  }

  async loadAll() {
    const savedSettings = await this.getMeta('settings');
    this.settings = { ...DEFAULT_SETTINGS, ...(savedSettings || {}) };

    const tx = this.db.transaction(FILES_STORE, 'readonly');
    const req = tx.objectStore(FILES_STORE).getAll();
    const list = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });

    this.files.clear();
    for (const f of list) this.files.set(f.path, f);
  }

  async saveSettings(patch) {
    const next = { ...this.settings, ...patch };
    if (patch.activeProfile) {
      next.authorName = patch.activeProfile;
      const savedToken = next.profileTokens?.[patch.activeProfile];
      if (savedToken && !patch.token) next.token = savedToken;
    }
    if (patch.token !== undefined && next.activeProfile) {
      next.profileTokens = {
        ...(next.profileTokens || {}),
        [next.activeProfile]: patch.token
      };
    }
    this.settings = next;
    await this.setMeta('settings', this.settings);
    this.emit('settings');
  }

  hasProfilePassword(profileId) {
    return Boolean(this.settings.profilePassHashes?.[profileId]);
  }

  async setProfilePassword(profileId, password) {
    const hash = await hashProfilePassword(profileId, password);
    const nextHashes = {
      ...(this.settings.profilePassHashes || {}),
      [profileId]: hash
    };
    await this.saveSettings({ profilePassHashes: nextHashes });
  }

  async verifyProfilePassword(profileId, password) {
    const stored = this.settings.profilePassHashes?.[profileId];
    if (!stored) return false;
    const hash = await hashProfilePassword(profileId, password);
    return hash === stored;
  }

  async lockProfile() {
    await this.saveSettings({ activeProfile: '', authorName: '' });
  }

  async selectProfile(profileId) {
    const valid = PROFILES.find((p) => p.id === profileId);
    if (!valid) return;
    const savedToken = this.settings.profileTokens?.[valid.id] || this.settings.token || '';
    await this.saveSettings({
      activeProfile: valid.id,
      authorName: valid.id,
      token: savedToken
    });
  }

  isGitHubConfigured() {
    return Boolean(this.settings.owner && this.settings.repo && this.settings.token);
  }

  getFilesList(includeDeleted = false) {
    const list = Array.from(this.files.values());
    return includeDeleted ? list : list.filter((f) => !f.deleted);
  }

  getFile(path) {
    return this.files.get(path) || null;
  }

  getDirtyFiles() {
    return Array.from(this.files.values()).filter((f) => f.dirty || f.deleted);
  }

  getConflictFiles() {
    return Array.from(this.files.values()).filter((f) => f.conflict);
  }

  async putFileRecord(record) {
    this.files.set(record.path, record);
    const tx = this.db.transaction(FILES_STORE, 'readwrite');
    tx.objectStore(FILES_STORE).put(record);
    await txPromise(tx);
    this.emit('files');
  }

  async removeFileRecord(path) {
    this.files.delete(path);
    const tx = this.db.transaction(FILES_STORE, 'readwrite');
    tx.objectStore(FILES_STORE).delete(path);
    await txPromise(tx);
    this.emit('files');
  }

  async clearAllFiles() {
    this.files.clear();
    const tx = this.db.transaction(FILES_STORE, 'readwrite');
    tx.objectStore(FILES_STORE).clear();
    await txPromise(tx);
    this.emit('files');
  }

  async seedStarterFiles(markDirty = false) {
    const now = Date.now();
    const tx = this.db.transaction(FILES_STORE, 'readwrite');
    const store = tx.objectStore(FILES_STORE);
    for (const item of STARTER_FILES) {
      const record = {
        path: item.path,
        content: item.content,
        baseSha: null,
        dirty: markDirty,
        isNew: markDirty,
        deleted: false,
        conflict: null,
        updatedAt: now,
        lastSyncedAt: null
      };
      this.files.set(item.path, record);
      store.put(record);
    }
    await txPromise(tx);
    this.emit('files');
  }

  async saveLocalEdit(path, content, snapshotReason = 'edit') {
    const existing = this.files.get(path);
    const now = Date.now();
    const record = {
      path,
      content,
      baseSha: existing ? existing.baseSha : null,
      dirty: true,
      isNew: existing ? Boolean(existing.isNew && !existing.baseSha) : true,
      deleted: false,
      conflict: existing ? existing.conflict : null,
      updatedAt: now,
      lastSyncedAt: existing ? existing.lastSyncedAt : null
    };
    await this.putFileRecord(record);
    // Keep local offline recovery snapshot (throttled: every >= 20s or explicit reason)
    if (snapshotReason !== 'edit' || !existing || (now - (existing.lastSnapAt || 0) >= 20000)) {
      await this.addSnapshot(path, content, this.settings.activeProfile || '', snapshotReason).catch(() => {});
      record.lastSnapAt = now;
      this.files.set(path, record);
    }
    return record;
  }

  async markDeleted(path) {
    const existing = this.files.get(path);
    if (!existing) return;
    // Always preserve a snapshot before removing locally
    await this.addSnapshot(path, existing.content, this.settings.activeProfile || '', 'before_delete').catch(() => {});
    if (!existing.baseSha || !this.isGitHubConfigured()) {
      await this.removeFileRecord(path);
      return;
    }
    existing.deleted = true;
    existing.dirty = true;
    existing.updatedAt = Date.now();
    await this.putFileRecord(existing);
  }

  async renameLocalFile(oldPath, newPath, newContent) {
    const existing = this.files.get(oldPath);
    const content = newContent !== undefined ? newContent : (existing ? existing.content : '');
    if (oldPath !== newPath) {
      await this.saveLocalEdit(newPath, content);
      if (existing) await this.markDeleted(oldPath);
    } else {
      await this.saveLocalEdit(oldPath, content);
    }
  }
}

export const store = new Store();
