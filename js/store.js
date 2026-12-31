// Offline-first IndexedDB storage (no local snapshots; clean save-on-action + versioned GitHub backup).
import { STARTER_FILES } from './demoData.js';
import {
  INITIAL_PASSWORD_RECORDS,
  createPasswordRecord,
  decryptSecret,
  encryptSecret,
  verifyPasswordRecord
} from './crypto.js';

export const IS_STAGING = /staging|preview/i.test(`${location.hostname}${location.pathname}`);
const DB_NAME = IS_STAGING ? 'vn-studio-staging-db' : 'vn-studio-db';
const FILES_STORE = 'files';
const META_STORE = 'meta';

export const PROFILES = [
  { id: 'hsm', label: 'hsm', initial: 'H', color: 'hsm', githubUser: 'hasami-alt' },
  { id: 'tetwel', label: 'tetwel', initial: 'T', color: 'tetwel', githubUser: 'tetwel' }
];

export const DEFAULT_DOC_CATEGORIES = [
  { id: '00_Meta', label: 'Концепт и правила' },
  { id: '01_World', label: 'Лор и мир' },
  { id: '01_Locations', label: 'Локации' },
  { id: '01_Timeline', label: 'Хронология' },
  { id: '02_Factions', label: 'Фракции и группы' },
  { id: '03_Plot', label: 'Сюжет и арки' },
  { id: '03_Endings', label: 'Концовки' },
  { id: '04_Art', label: 'Арт, спрайты и CG' },
  { id: '04_Audio', label: 'Музыка и звуки' },
  { id: '04_UI', label: 'Интерфейс и механики' },
  { id: '05_Tech', label: 'Техническое и код' },
  { id: '06_Notes', label: 'Идеи и заметки' },
  { id: '99_Archive', label: 'Архив' }
];

export const DEFAULT_SETTINGS = {
  owner: 'hasami-alt',
  repo: 'vn-studio-backup',
  branch: 'main',
  activeProfile: '',
  authorName: '',
  profilePassRecords: {
    hsm: { ...INITIAL_PASSWORD_RECORDS.hsm },
    tetwel: { ...INITIAL_PASSWORD_RECORDS.tetwel }
  },
  profileTokenEnc: { hsm: null, tetwel: null },
  profileSessionToken: { hsm: '', tetwel: '' },
  rateLimits: {
    hsm: { fails: 0, lockUntil: 0 },
    tetwel: { fails: 0, lockUntil: 0 }
  },
  appendOnlyBackup: true,
  autoSync: true,
  customTabs: [], // [{ id, label, folder }]
  docCategories: DEFAULT_DOC_CATEGORIES.map((c) => ({ ...c })),
  workspaceConfigUpdatedAt: 0,
  theme: 'light',
  lastSyncAt: null,
  projectName: 'Новый проект'
};

function openDB() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('База занята другой открытой вкладкой VN Studio. Закройте все остальные вкладки этого сайта и обновите страницу.'));
    }, 2500);
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    // Open without forcing a version bump so older open tabs never deadlock on upgrade
    const req = indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        db.createObjectStore(FILES_STORE, { keyPath: 'path' });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' });
      }
    };
    req.onblocked = () => {
      done(reject, new Error('Закройте другие старые вкладки VN Studio и обновите страницу.'));
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      // Safety check: if a fresh DB somehow lacked required stores, upgrade once
      if (!db.objectStoreNames.contains(FILES_STORE) || !db.objectStoreNames.contains(META_STORE)) {
        const nextVer = db.version + 1;
        db.close();
        const up = indexedDB.open(DB_NAME, nextVer);
        up.onupgradeneeded = () => {
          const udb = up.result;
          if (!udb.objectStoreNames.contains(FILES_STORE)) udb.createObjectStore(FILES_STORE, { keyPath: 'path' });
          if (!udb.objectStoreNames.contains(META_STORE)) udb.createObjectStore(META_STORE, { keyPath: 'key' });
        };
        up.onblocked = () => done(reject, new Error('Закройте другие старые вкладки VN Studio и обновите страницу.'));
        up.onsuccess = () => {
          up.result.onversionchange = () => up.result.close();
          done(resolve, up.result);
        };
        up.onerror = () => done(reject, up.error);
        return;
      }
      done(resolve, db);
    };
    req.onerror = () => done(reject, req.error);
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
    this.activeToken = ''; // Decrypted token kept in memory only after password auth
    this.activePasswordMem = ''; // Kept only for current unlocked session to re-encrypt token updates
    this.presence = {}; // { hsm: { path, title, updatedAt }, tetwel: { ... } }
    this.listeners = new Set();
  }

  setPresenceMap(map) {
    this.presence = (map && typeof map === 'object') ? map : {};
    this.emit('presence');
  }

  getActiveEditorsForPath(path) {
    if (!path || !this.presence) return [];
    const now = Date.now();
    const TTL = 4 * 60 * 1000;
    return Object.entries(this.presence)
      .filter(([, info]) => info && info.path === path && (now - (info.updatedAt || 0) < TTL))
      .map(([id]) => id);
  }

  getOtherEditorsForPath(path) {
    const me = this.settings.activeProfile;
    return this.getActiveEditorsForPath(path).filter((id) => id !== me);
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

    // Ask browser for persistent storage
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }

    // Ensure non-extractable device session key exists (lets trusted browser stay logged in cleanly)
    await this.ensureDeviceKey();

    // Restore decrypted token for remembered active profile in this browser
    if (this.settings.activeProfile) {
      const wrapped = this.settings.profileSessionToken?.[this.settings.activeProfile];
      if (wrapped) {
        this.activeToken = await this.unwrapSessionToken(wrapped).catch(() => '');
      }
    }

    const initialized = await this.getMeta('initialized');
    if (!initialized && this.files.size === 0) {
      await this.seedStarterFiles(false);
      await this.setMeta('initialized', true);
      await this.setMeta('rulesSeeded', true);
    } else if (!this.files.has('00_Meta/rules.md') && !(await this.getMeta('rulesSeeded'))) {
      const rulesTemplate = STARTER_FILES.find((f) => f.path === '00_Meta/rules.md');
      if (rulesTemplate) {
        await this.putFileRecord({
          path: rulesTemplate.path,
          content: rulesTemplate.content,
          baseSha: null,
          dirty: false,
          isNew: true,
          deleted: false,
          conflict: null,
          updatedAt: Date.now(),
          lastSyncedAt: null
        });
      }
      await this.setMeta('rulesSeeded', true);
    }
    this.emit('init');
  }

  async ensureDeviceKey() {
    let key = null;
    try {
      key = await this.getMeta('deviceWrapKey');
      if (!key && globalThis.crypto?.subtle) {
        key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        await this.setMeta('deviceWrapKey', key);
      }
      this.deviceKey = key || null;
    } catch {
      this.deviceKey = null;
    }
  }

  async wrapSessionToken(token) {
    if (!token || !this.deviceKey) return '';
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.deviceKey, new TextEncoder().encode(token));
    const toB64 = (u8) => btoa(String.fromCharCode(...u8));
    return { iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
  }

  async unwrapSessionToken(wrapped) {
    if (!wrapped || !wrapped.ct || !wrapped.iv || !this.deviceKey) return '';
    const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(wrapped.iv) },
      this.deviceKey,
      fromB64(wrapped.ct)
    );
    return new TextDecoder().decode(pt);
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
    const saved = await this.getMeta('settings');
    const merged = {
      ...DEFAULT_SETTINGS,
      ...(saved || {}),
      profilePassRecords: {
        hsm: { ...INITIAL_PASSWORD_RECORDS.hsm },
        tetwel: { ...INITIAL_PASSWORD_RECORDS.tetwel },
        ...((saved && saved.profilePassRecords) || {})
      },
      profileTokenEnc: {
        hsm: null,
        tetwel: null,
        ...((saved && saved.profileTokenEnc) || {})
      },
      profileSessionToken: {
        hsm: '',
        tetwel: '',
        ...((saved && saved.profileSessionToken) || {})
      },
      rateLimits: {
        hsm: { fails: 0, lockUntil: 0 },
        tetwel: { fails: 0, lockUntil: 0 },
        ...((saved && saved.rateLimits) || {})
      },
      docCategories: (saved && Array.isArray(saved.docCategories) && saved.docCategories.length > 0)
        ? saved.docCategories
        : DEFAULT_DOC_CATEGORIES.map((c) => ({ ...c }))
    };
    // Ensure plain legacy token is never kept in settings
    delete merged.token;
    delete merged.profileTokens;
    delete merged.profilePassHashes;
    this.settings = merged;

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
    if (patch.customTabs !== undefined || patch.docCategories !== undefined) {
      if (patch.workspaceConfigUpdatedAt === undefined) {
        next.workspaceConfigUpdatedAt = Date.now();
      }
    }
    this.settings = next;
    await this.setMeta('settings', this.settings);
    this.emit('settings');
  }

  getGitHubSettings() {
    return {
      owner: this.settings.owner || 'hasami-alt',
      repo: this.settings.repo || 'vn-studio-backup',
      branch: this.settings.branch || 'main',
      token: this.activeToken || '',
      authorName: this.settings.activeProfile || '',
      appendOnlyBackup: this.settings.appendOnlyBackup !== false
    };
  }

  isGitHubConfigured() {
    return Boolean(this.settings.owner && this.settings.repo && this.activeToken);
  }

  getRateLimitRemainingMs(profileId) {
    const rl = this.settings.rateLimits?.[profileId];
    if (!rl || !rl.lockUntil) return 0;
    return Math.max(0, rl.lockUntil - Date.now());
  }

  async recordFailedAttempt(profileId) {
    const cur = this.settings.rateLimits?.[profileId] || { fails: 0, lockUntil: 0 };
    const fails = cur.fails + 1;
    let lockMs = 0;
    if (fails >= 10) lockMs = 5 * 60 * 1000;
    else if (fails >= 8) lockMs = 2 * 60 * 1000;
    else if (fails >= 5) lockMs = 30 * 1000;

    const rateLimits = {
      ...this.settings.rateLimits,
      [profileId]: { fails, lockUntil: lockMs ? Date.now() + lockMs : 0 }
    };
    await this.saveSettings({ rateLimits });
    return { fails, lockMs };
  }

  async resetFailedAttempts(profileId) {
    const rateLimits = {
      ...this.settings.rateLimits,
      [profileId]: { fails: 0, lockUntil: 0 }
    };
    await this.saveSettings({ rateLimits });
  }

  async authenticateAndSelectProfile(profileId, password) {
    const validProfile = PROFILES.find((p) => p.id === profileId);
    if (!validProfile) return { ok: false, error: 'Неизвестный профиль.' };

    const remain = this.getRateLimitRemainingMs(profileId);
    if (remain > 0) {
      return { ok: false, error: `Слишком много попыток. Подождите ${Math.ceil(remain / 1000)} сек.` };
    }

    const rec = this.settings.profilePassRecords?.[profileId] || INITIAL_PASSWORD_RECORDS[profileId];
    let effectivePassword = String(password || '');
    let ok = await verifyPasswordRecord(effectivePassword, rec);
    if (!ok) {
      const trimmed = effectivePassword.trim();
      if (trimmed && trimmed !== effectivePassword) {
        ok = await verifyPasswordRecord(trimmed, rec);
        if (ok) effectivePassword = trimmed;
      }
    }
    if (!ok) {
      const info = await this.recordFailedAttempt(profileId);
      if (info.lockMs > 0) {
        return { ok: false, error: `Слишком много неверных попыток. Блокировка на ${Math.round(info.lockMs / 1000)} сек.` };
      }
      const left = Math.max(0, 5 - info.fails);
      return { ok: false, error: `Неверный пароль. Осталось попыток до паузы: ${left}.` };
    }

    await this.resetFailedAttempts(profileId);
    this.activePasswordMem = effectivePassword;

    // Decrypt this profile's personal GitHub token if stored
    let token = '';
    const enc = this.settings.profileTokenEnc?.[profileId];
    if (enc) {
      token = await decryptSecret(enc, effectivePassword).catch(() => '');
    } else if (this.settings.profileSessionToken?.[profileId]) {
      token = await this.unwrapSessionToken(this.settings.profileSessionToken[profileId]).catch(() => '');
    }
    this.activeToken = token;

    const wrapped = token ? await this.wrapSessionToken(token) : '';
    const profileSessionToken = { ...this.settings.profileSessionToken, [profileId]: wrapped };

    await this.saveSettings({
      activeProfile: profileId,
      authorName: profileId,
      profileSessionToken
    });
    return { ok: true };
  }

  async setProfileToken(profileId, token, passwordOverride = '') {
    const clean = String(token || '').trim();
    this.activeToken = clean;
    const pw = passwordOverride || this.activePasswordMem;
    const nextEnc = { ...this.settings.profileTokenEnc };
    if (clean && pw) {
      nextEnc[profileId] = await encryptSecret(clean, pw);
    } else if (!clean) {
      nextEnc[profileId] = null;
    }
    const wrapped = clean ? await this.wrapSessionToken(clean) : '';
    const profileSessionToken = { ...this.settings.profileSessionToken, [profileId]: wrapped };
    await this.saveSettings({
      profileTokenEnc: nextEnc,
      profileSessionToken
    });
  }

  async changeProfilePassword(profileId, oldPassword, newPassword) {
    const rec = this.settings.profilePassRecords?.[profileId] || INITIAL_PASSWORD_RECORDS[profileId];
    const ok = await verifyPasswordRecord(oldPassword, rec);
    if (!ok) return { ok: false, error: 'Неверный текущий пароль.' };

    const newRec = await createPasswordRecord(newPassword);
    const profilePassRecords = {
      ...this.settings.profilePassRecords,
      [profileId]: newRec
    };

    // Re-encrypt this profile's GitHub token with the new password
    const profileTokenEnc = { ...this.settings.profileTokenEnc };
    let currentToken = this.activeToken;
    if (!currentToken && profileTokenEnc[profileId]) {
      currentToken = await decryptSecret(profileTokenEnc[profileId], oldPassword).catch(() => '');
    }
    if (currentToken) {
      profileTokenEnc[profileId] = await encryptSecret(currentToken, newPassword);
    }

    this.activePasswordMem = newPassword;
    await this.saveSettings({ profilePassRecords, profileTokenEnc });
    return { ok: true, record: newRec };
  }

  async mergeRemotePasswordRecords(remoteRecords) {
    if (!remoteRecords || typeof remoteRecords !== 'object') return false;
    let changed = false;
    const next = { ...this.settings.profilePassRecords };
    for (const p of PROFILES) {
      const rem = remoteRecords[p.id];
      const loc = next[p.id];
      if (rem && rem.salt && rem.hash && (rem.updatedAt || 0) > (loc?.updatedAt || 0)) {
        next[p.id] = {
          salt: rem.salt,
          hash: rem.hash,
          iter: rem.iter || 310000,
          updatedAt: rem.updatedAt
        };
        changed = true;
      }
    }
    if (changed) {
      await this.saveSettings({ profilePassRecords: next });
    }
    return changed;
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

  async resetToCleanWorkspace() {
    await this.clearAllFiles();
    await this.seedStarterFiles(false);
    await this.setMeta('initialized', true);
    this.emit('files');
  }

  async saveLocalEdit(path, content) {
    const existing = this.files.get(path);
    const record = {
      path,
      content,
      baseSha: existing ? existing.baseSha : null,
      dirty: true,
      isNew: existing ? Boolean(existing.isNew && !existing.baseSha) : true,
      deleted: false,
      conflict: existing ? existing.conflict : null,
      updatedAt: Date.now(),
      lastSyncedAt: existing ? existing.lastSyncedAt : null
    };
    await this.putFileRecord(record);
    return record;
  }

  async markDeleted(path) {
    const existing = this.files.get(path);
    if (!existing) return;
    if (!existing.baseSha || !this.isGitHubConfigured()) {
      await this.removeFileRecord(path);
      return;
    }
    existing.deleted = true;
    existing.dirty = true;
    existing.updatedAt = Date.now();
    await this.putFileRecord(existing);
  }
}

export const store = new Store();
