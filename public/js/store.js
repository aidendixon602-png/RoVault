/* Vault state, encrypted persistence, prefs, demo data. */
import { encryptVault, decryptVault, reencrypt, DEFAULT_ITERATIONS } from './crypto.js';

const VAULT_KEY = 'ram_vault_v1';
const PREFS_KEY = 'ram_prefs_v1';

/* ---------- safe storage (previews may block localStorage) ---------- */
let storageWarned = false;
function ls() {
  try {
    const t = '__ram_test__';
    localStorage.setItem(t, '1');
    localStorage.removeItem(t);
    return localStorage;
  } catch {
    if (!storageWarned) {
      storageWarned = true;
      console.warn('localStorage unavailable — vault lives in memory only. Export a backup before closing!');
    }
    return null;
  }
}
const memoryStore = new Map();
const memLS = {
  getItem: (k) => (memoryStore.has(k) ? memoryStore.get(k) : null),
  setItem: (k, v) => memoryStore.set(k, String(v)),
  removeItem: (k) => memoryStore.delete(k),
};
function store() {
  return ls() || memLS;
}

/* ---------- prefs (plain, non-sensitive) ----------
 * webhook config intentionally lives here, not in the encrypted vault:
 * failed-unlock and vault-deleted alerts must work while locked.        */
export const prefs = {
  theme: 'dark',
  view: 'cards',
  sort: 'recent',
  lastPlace: null, // { placeId, universeId, name, iconUrl, creatorName, playing, maxPlayers }
  hasVault: false,
  webhook: { enabled: true, url: '', cats: { security: true, accounts: true, sensitive: true } },
  activity: [], // in-app security event log (titles only, no secrets)
  autoRefreshAt: 0, // last cookie auto-refresh run
  presets: [], // launch workspaces: { id, name, placeId, jobId, shuffle, delaySecs, target, accountIds }
  offerPresetOnUnlock: false, // offer the most-used preset after unlock
};

export function loadPrefs() {
  try {
    const raw = store().getItem(PREFS_KEY);
    if (raw) Object.assign(prefs, JSON.parse(raw));
  } catch { /* ignore */ }
  // resilient nested defaults (older/newer shapes)
  prefs.webhook = { enabled: true, url: '', ...(prefs.webhook || {}) };
  prefs.webhook.cats = { security: true, accounts: true, sensitive: true, ...(prefs.webhook.cats || {}) };
  prefs.activity = Array.isArray(prefs.activity) ? prefs.activity : [];
  prefs.autoRefreshAt = prefs.autoRefreshAt || 0;
  prefs.presets = Array.isArray(prefs.presets) ? prefs.presets : [];
  prefs.offerPresetOnUnlock = !!prefs.offerPresetOnUnlock;
}
export function savePrefs() {
  try {
    store().setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch { /* ignore */ }
}

/* ---------- vault ---------- */
export let vault = null;
let session = null; // { key, salt, iterations }
let saveTimer = null;

export function hasVault() {
  try {
    return !!store().getItem(VAULT_KEY);
  } catch {
    return false;
  }
}

export function freshVault() {
  return {
    version: 1,
    createdAt: Date.now(),
    accounts: [],
    groups: [
      { name: 'Main', color: '#4f8cff' },
      { name: 'Alts', color: '#7c5cff' },
      { name: 'Trading', color: '#2ecc71' },
    ],
    recents: [], // { placeId, name, iconUrl, at }
    favorites: [], // { placeId, name, iconUrl }
    settings: {
      launchDelay: 3,
      multiRoblox: false,
      confirmLaunch: true,
      autoLockMins: 0,
      autoRefreshMins: 0, // 0 = off; cookie re-validation interval
      clipboardClearSecs: 30, // auto-clear sensitive clipboard copies (0 = never)
    },
  };
}

function normalize(v) {
  const fresh = freshVault();
  v.accounts ||= [];
  v.groups ||= [];
  v.recents ||= [];
  v.favorites ||= [];
  v.settings = { ...fresh.settings, ...(v.settings || {}) };
  v.accounts.forEach((a, i) => {
    a.id ||= crypto.randomUUID();
    a.createdAt ||= Date.now();
    a.notes ||= '';
    a.alias ||= '';
    a.group ||= '';
    a.cookie ||= '';
    a.password ||= '';
    a.order ??= i;
  });
  return v;
}

export async function createVault(password, { demo = false } = {}) {
  vault = freshVault();
  if (demo) seedDemo(vault);
  const blob = await encryptVault(vault, password);
  store().setItem(VAULT_KEY, JSON.stringify(blob));
  const { key, salt, iterations } = await decryptVault(blob, password);
  session = { key, salt, iterations };
  prefs.hasVault = true;
  savePrefs();
}

export async function unlock(password) {
  const raw = store().getItem(VAULT_KEY);
  if (!raw) throw new Error('No vault found');
  const blob = JSON.parse(raw);
  const { obj, key, salt, iterations } = await decryptVault(blob, password);
  vault = normalize(obj);
  session = { key, salt, iterations };
}

export function lock() {
  vault = null;
  session = null;
}

export async function persist() {
  if (!vault || !session) return;
  const blob = await reencrypt(vault, session.key, session.salt, session.iterations);
  store().setItem(VAULT_KEY, JSON.stringify(blob));
  maybeAutoBackup();
}

/* ---------- auto-backups (v1.3.0) ---------------------------------------
 * Rotating encrypted snapshots of the vault file itself, taken at most
 * every 30 min while you work. Same format as manual exports, so restore
 * asks for the master password that was active when the snapshot was made. */
const AUTO_KEY = 'rovault_autobackup_v1';
const AUTO_KEEP = 3;
const AUTO_EVERY = 30 * 60 * 1000;

function readAutoSlots() {
  try {
    const raw = store().getItem(AUTO_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function autoBackupInfo() {
  const slots = readAutoSlots();
  return { count: slots.length, lastAt: slots[0]?.ts || 0 };
}

export function listAutoBackups() {
  return readAutoSlots();
}

export function clearAutoBackups() {
  try {
    store().removeItem(AUTO_KEY);
  } catch { /* ignore */ }
}

function maybeAutoBackup() {
  if (!vault || !session) return;
  const raw = store().getItem(VAULT_KEY);
  if (!raw) return;
  try {
    const slots = readAutoSlots();
    const now = Date.now();
    if (slots.length && now - (slots[0].ts || 0) < AUTO_EVERY) return;
    slots.unshift({ ts: now, blob: raw });
    while (slots.length > AUTO_KEEP) slots.pop();
    store().setItem(AUTO_KEY, JSON.stringify(slots));
  } catch {
    /* quota pressure — keep a single newest snapshot instead */
    try {
      store().setItem(AUTO_KEY, JSON.stringify([{ ts: Date.now(), blob: raw }]));
    } catch { /* give up silently; manual export still works */ }
  }
}

/** Debounced save — coalesces rapid changes. */
export function saveSoon(ms = 400) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    persist().catch((e) => console.error('save failed', e));
  }, ms);
}

export async function changePassword(oldPass, newPass) {
  const raw = store().getItem(VAULT_KEY);
  const blob = JSON.parse(raw);
  await decryptVault(blob, oldPass); // verify
  const nb = await encryptVault(vault, newPass);
  store().setItem(VAULT_KEY, JSON.stringify(nb));
  const { key, salt, iterations } = await decryptVault(nb, newPass);
  session = { key, salt, iterations };
  maybeAutoBackup();
}

export async function exportVaultBlob() {
  return store().getItem(VAULT_KEY);
}

export async function exportPlain() {
  return JSON.stringify(vault, null, 2);
}

/** Import: parse+verify password, optionally merge, re-encrypt with given password. */
export async function importVault(text, password, { merge = false } = {}) {
  const blob = JSON.parse(text);
  const { obj } = await decryptVault(blob, password);
  const incoming = normalize(obj);
  if (merge && vault) {
    const seen = new Set(vault.accounts.map((a) => a.userId || a.username.toLowerCase()));
    for (const a of incoming.accounts) {
      const key = a.userId || (a.username || '').toLowerCase();
      if (key && seen.has(key)) continue;
      a.id = crypto.randomUUID();
      vault.accounts.push(a);
    }
    for (const g of incoming.groups) {
      if (!vault.groups.some((x) => x.name === g.name)) vault.groups.push(g);
    }
    await persist();
    return { merged: true, added: incoming.accounts.length };
  }
  vault = incoming;
  const nb = await encryptVault(vault, password);
  store().setItem(VAULT_KEY, JSON.stringify(nb));
  const { key, salt, iterations } = await decryptVault(nb, password);
  session = { key, salt, iterations };
  prefs.hasVault = true;
  savePrefs();
  maybeAutoBackup();
  return { merged: false };
}

export function wipeEverything() {
  try {
    store().removeItem(VAULT_KEY);
    store().removeItem(PREFS_KEY);
    store().removeItem(AUTO_KEY);
  } catch { /* ignore */ }
  vault = null;
  session = null;
  prefs.hasVault = false;
  // keep theme, drop webhook config + last place
  prefs.webhook = { enabled: true, url: '', cats: { security: true, accounts: true, sensitive: true } };
  prefs.lastPlace = null;
}

/* ---------- accounts ---------- */
export function addAccount(data) {
  const acc = {
    id: crypto.randomUUID(),
    username: data.username || '',
    userId: data.userId || null,
    displayName: data.displayName || '',
    avatar: data.avatar || null,
    alias: data.alias || '',
    group: data.group || '',
    notes: data.notes || '',
    cookie: data.cookie || '',
    password: data.password || '',
    favorite: false,
    createdAt: Date.now(),
    order: vault.accounts.length,
    lastUsedAt: null,
    lastCheckedAt: null,
    cookieStatus: data.cookie ? 'unknown' : 'none',
    presence: null,
    robux: null,
    premium: null,
    profileCreated: data.profileCreated || null,
    infoAt: null,
    savedPlaceId: data.savedPlaceId || '',
    savedJobId: data.savedJobId || '',
    demo: !!data.demo,
  };
  vault.accounts.push(acc);
  saveSoon();
  return acc;
}

export function getAccount(id) {
  return vault.accounts.find((a) => a.id === id);
}

export function removeAccounts(ids) {
  const set = new Set(ids);
  vault.accounts = vault.accounts.filter((a) => !set.has(a.id));
  saveSoon();
}

export function updateAccount(id, patch) {
  const acc = getAccount(id);
  if (!acc) return null;
  Object.assign(acc, patch);
  saveSoon();
  return acc;
}

export function markUsed(id) {
  const acc = getAccount(id);
  if (acc) {
    acc.lastUsedAt = Date.now();
    saveSoon();
  }
}

export function touchRecents(place) {
  if (!place?.placeId) return;
  vault.recents = vault.recents.filter((r) => r.placeId !== place.placeId);
  vault.recents.unshift({
    placeId: place.placeId,
    name: place.name,
    iconUrl: place.iconUrl || null,
    at: Date.now(),
  });
  vault.recents = vault.recents.slice(0, 14);
  saveSoon();
}

export function toggleFavoritePlace(place) {
  const i = vault.favorites.findIndex((f) => f.placeId === place.placeId);
  if (i >= 0) vault.favorites.splice(i, 1);
  else {
    vault.favorites.unshift({ placeId: place.placeId, name: place.name, iconUrl: place.iconUrl || null });
    vault.favorites = vault.favorites.slice(0, 20);
  }
  saveSoon();
  return i < 0;
}

/* ---------- groups ---------- */
export function addGroup(name, color) {
  const clean = String(name).trim().slice(0, 40);
  if (!clean) return null;
  if (vault.groups.some((g) => g.name.toLowerCase() === clean.toLowerCase())) return null;
  const g = { name: clean, color: color || randomColor(clean) };
  vault.groups.push(g);
  saveSoon();
  return g;
}

export function renameGroup(oldName, newName) {
  const g = vault.groups.find((x) => x.name === oldName);
  const clean = String(newName).trim().slice(0, 40);
  if (!g || !clean) return false;
  g.name = clean;
  for (const a of vault.accounts) if (a.group === oldName) a.group = clean;
  saveSoon();
  return true;
}

export function deleteGroup(name) {
  vault.groups = vault.groups.filter((g) => g.name !== name);
  for (const a of vault.accounts) if (a.group === name) a.group = '';
  saveSoon();
}

export function randomColor(seed) {
  let h = 0;
  for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h}, 70%, 60%)`;
}

/* ---------- demo data ---------- */
function seedDemo(v) {
  const now = Date.now();
  const day = 86_400_000;
  const demoAccounts = [
    ['PixelGrinder', 'Main', 'Daily driver — events & quests', 1],
    ['TradeKing_2013', 'Trading', 'Holds the limiteds. Never launch into random servers.', 3],
    ['AFKfarmerJoe', 'Alts', 'Storage for cash drops', 12],
    ['VaultAltOne', 'Alts', '', 26],
    ['BuilderBuddy', 'Main', 'Studio test account', 6],
    ['NoobSlayer9000', '', 'Made this one for slap battles lol', 2],
  ];
  for (const [username, group, notes, daysAgo] of demoAccounts) {
    const acc = {
      id: crypto.randomUUID(),
      username,
      userId: null,
      displayName: username,
      avatar: null,
      alias: daysAgo === 1 && username === 'PixelGrinder' ? 'Main account' : '',
      group,
      notes,
      cookie: '',
      password: '',
      favorite: username === 'PixelGrinder',
      createdAt: now - daysAgo * day - 40 * day,
      lastUsedAt: now - daysAgo * day,
      lastCheckedAt: null,
      cookieStatus: 'none',
      presence: null,
      savedPlaceId: '',
      savedJobId: '',
      demo: true,
    };
    v.accounts.push(acc);
  }
  v.recents = [
    { placeId: '2753915549', name: 'Blox Fruits', iconUrl: null, at: now - 3600_000 },
    { placeId: '6403373529', name: 'Slap Battles', iconUrl: null, at: now - 9 * 3600_000 },
    { placeId: '286090429', name: 'Adopt Me!', iconUrl: null, at: now - 2 * day },
  ];
  v.favorites = [
    { placeId: '2753915549', name: 'Blox Fruits', iconUrl: null },
    { placeId: '6403373529', name: 'Slap Battles', iconUrl: null },
  ];
}

export function removeDemoAccounts() {
  const before = vault.accounts.length;
  vault.accounts = vault.accounts.filter((a) => !a.demo);
  saveSoon();
  return before - vault.accounts.length;
}

export { DEFAULT_ITERATIONS };
