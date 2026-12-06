/* Roblox Account Manager — main app */
import * as store from './store.js';
import * as api from './api.js';
import { notify, logActivity, COLORS } from './notify.js';
import {
  $, $$, esc, sleep, fmtRel, fmtNum, toast, openModal, confirmDialog,
  showContextMenu, hideContextMenu, copyText, download, avatarHTML, openProtocol,
} from './ui.js';

/* ================================================================
   State
   ================================================================ */
const state = {
  route: 'accounts',
  search: '',
  groupFilter: null, // null | 'favorites' | 'ungrouped' | group name
  selection: new Set(),
  target: 'all', // 'selection' | 'all' | 'group:Name'
  viewMode: store.prefs.view || 'cards',
  sort: store.prefs.sort || 'recent',
  placeDraft: '',
  jobDraft: '',
  shuffle: false,
  currentPlace: null, // resolved game
  servers: { rows: [], cursor: null, stack: [], loading: false, order: 'Asc', placeId: null },
  queueLog: [],
  launching: false,
  queueStop: false, // set by Stop all — breaks the launch loop
  statusRunning: false,
  dragId: null, // drag-and-drop reorder (manual sort)
};

const TITLES = {
  accounts: 'Accounts',
  launch: 'Launch',
  servers: 'Server Browser',
  settings: 'Settings',
  help: 'Help',
};

let failedUnlockCount = 0;

/** ms before sensitive clipboard copies auto-clear (0 = never). */
const clearMs = () => (store.vault?.settings?.clipboardClearSecs || 0) * 1000;

/* ================================================================
   Boot / lock
   ================================================================ */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const btn = $('#theme-toggle');
  if (btn) btn.textContent = t === 'dark' ? '☀️' : '🌙';
  store.prefs.theme = t;
  store.savePrefs();
}

function setPasswordVisible(button, visible) {
  const input = document.getElementById(button.getAttribute('aria-controls'));
  input.type = visible ? 'text' : 'password';
  button.setAttribute('aria-pressed', String(visible));
  button.querySelector('use').setAttribute('href', visible ? '#gate-eye-off' : '#gate-eye');
}

function resetLockFields() {
  $('#create-form').reset();
  $('#unlock-form').reset();
  $$('.gate-reveal').forEach((button) => setPasswordVisible(button, false));
}

function showLock(mode) {
  // Discard old inputs when switching vaults, but leave first-load autofill alone.
  if (!$('#lock-screen').classList.contains('hidden')) resetLockFields();
  $('#app').classList.add('hidden');
  $('#lock-screen').classList.remove('hidden');
  $('#bulk-bar').classList.add('hidden');
  $('#create-form').classList.toggle('hidden', mode !== 'create');
  $('#unlock-form').classList.toggle('hidden', mode !== 'unlock');
  $('#create-error').classList.add('hidden');
  $('#unlock-error').classList.add('hidden');
  setTimeout(() => {
    (mode === 'create' ? $('#create-pass') : $('#unlock-pass'))?.focus();
  }, 50);
}

function enterApp() {
  resetLockFields();
  $('#lock-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  resetAutoLock();
  startScheduler();
  if (!location.hash) location.hash = '#/accounts';
  route();
  // v1.3.0: startup signed-out check + optional preset offer
  setTimeout(() => {
    runStartupCheck().catch(() => { /* network errors already toasted */ });
    maybeOfferPreset().catch(() => { /* user dismissed or pref off */ });
  }, 900);
}

function doLock() {
  store.lock();
  state.selection.clear();
  state.statusRunning = false;
  startupChecked = false;
  stopScheduler();
  showLock('unlock');
  toast('Vault locked', 'ok', 1800);
}

/* ---------- cookie auto-refresh scheduler (v1.1.0) ---------- */
let autoTimer = null;
function startScheduler() {
  clearInterval(autoTimer);
  autoTimer = setInterval(tickAuto, 60_000);
  setTimeout(tickAuto, 2500);
}
function stopScheduler() {
  clearInterval(autoTimer);
  autoTimer = null;
}
function tickAuto() {
  const mins = store.vault?.settings?.autoRefreshMins || 0;
  if (!mins || state.statusRunning || state.launching) return;
  if (Date.now() - (store.prefs.autoRefreshAt || 0) < mins * 60_000) return;
  store.prefs.autoRefreshAt = Date.now();
  store.savePrefs();
  const ids = store.vault.accounts.filter((a) => a.cookie).map((a) => a.id);
  if (!ids.length) return;
  toast(`⏱ Auto-refreshing ${ids.length} cookie${ids.length > 1 ? 's' : ''}…`, 'info', 3000);
  refreshStatus(ids);
}

/* auto lock */
let lockTimer = null;
function resetAutoLock() {
  clearTimeout(lockTimer);
  const m = store.vault?.settings?.autoLockMins || 0;
  if (m > 0 && store.vault) {
    lockTimer = setTimeout(doLock, m * 60_000);
  }
}

/* ================================================================
   Shell
   ================================================================ */
function bindShell() {
  $('#theme-toggle').addEventListener('click', () => {
    applyTheme(store.prefs.theme === 'dark' ? 'light' : 'dark');
  });

  $('#lock-btn').addEventListener('click', doLock);

  $('#add-account-btn').addEventListener('click', () => openAddModal());

  $('#global-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    if (state.route === 'accounts') renderAccounts($('#view'));
  });

  $('#new-group-btn').addEventListener('click', () => newGroupModal());

  $('#vault-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    await importFlow(text);
  });

  $('#import-vault-btn').addEventListener('click', () => $('#vault-file-input').click());

  $('#forget-vault-btn').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Delete vault?',
      message:
        'This permanently deletes the encrypted vault stored in this browser. <b>If you have no backup, your accounts are gone.</b>',
      confirmLabel: 'Delete everything',
      danger: true,
    });
    if (!ok) return;
    store.wipeEverything();
    showLock('create');
    toast('Vault deleted', 'warn');
  });

  $$('.gate-reveal').forEach((button) => {
    button.addEventListener('click', () => {
      setPasswordVisible(button, button.getAttribute('aria-pressed') !== 'true');
    });
  });

  /* create / unlock */
  $('#create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p1 = $('#create-pass').value;
    const p2 = $('#create-pass2').value;
    const err = $('#create-error');
    if (p1 !== p2) {
      err.textContent = 'Passwords do not match.';
      err.classList.remove('hidden');
      return;
    }
    if (p1.length < 4) {
      err.textContent = 'Use at least 4 characters (longer is much better).';
      err.classList.remove('hidden');
      return;
    }
    err.classList.add('hidden');
    try {
      await store.createVault(p1);
      enterApp();
      notify('security', 'Vault created', 'Master password set — vault initialized in this browser.', COLORS.ok);
      toast('Vault created — add your first account 🎉', 'ok');
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });

  $('#create-demo').addEventListener('click', async () => {
    const p1 = $('#create-pass').value;
    const p2 = $('#create-pass2').value;
    const password = p1.length >= 4 ? p1 : 'demo1234';
    if (p1.length >= 4 && p1 !== p2) {
      const err = $('#create-error');
      err.textContent = 'Passwords do not match (or leave them empty for the demo password).';
      err.classList.remove('hidden');
      return;
    }
    try {
      await store.createVault(password, { demo: true });
      enterApp();
      notify('security', 'Vault created (demo data)', 'Sample accounts seeded — remove them from Settings when ready.', COLORS.ok);
      toast(
        p1.length >= 4
          ? 'Demo vault created — unlock with your password'
          : 'Demo vault created — password is <b>demo1234</b>',
        'ok',
        5000
      );
    } catch (ex) {
      toast(ex.message, 'err');
    }
  });

  $('#unlock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#unlock-error');
    const pass = $('#unlock-pass').value;
    try {
      await store.unlock(pass);
      err.classList.add('hidden');
      failedUnlockCount = 0;
      enterApp();
      notify('security', 'Vault unlocked', 'Master password accepted.', COLORS.ok);
    } catch (ex) {
      err.textContent = ex.message || 'Incorrect password';
      err.classList.remove('hidden');
      $('#unlock-form').classList.remove('shake');
      void $('#unlock-form').offsetWidth;
      $('#unlock-form').classList.add('shake');
      failedUnlockCount += 1;
      notify(
        'security',
        `⚠ Failed unlock attempt #${failedUnlockCount}`,
        'Wrong master password at the lock screen. If this was not you, someone is trying to open your vault.',
        COLORS.bad
      );
    }
  });

  /* keyboard */
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && store.vault) {
      e.preventDefault();
      openPalette();
    }
    if (e.key === 'Escape') hideContextMenu();
  });

  $('#palette-btn').addEventListener('click', () => {
    if (store.vault) openPalette();
  });

  /* auto-lock activity */
  for (const ev of ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel']) {
    document.addEventListener(ev, () => {
      if (store.vault) resetAutoLock();
    }, { passive: true });
  }

  /* bulk bar delegation */
  $('#bulk-bar').addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const ids = [...state.selection];
    if (act === 'bulk-clear') { state.selection.clear(); render(); }
    if (act === 'bulk-launch') { location.hash = '#/launch'; setTimeout(() => render(), 0); }
    if (act === 'bulk-details') bulkDetailsModal(ids);
    if (act === 'bulk-refresh') refreshStatus(ids);
    if (act === 'bulk-move') moveGroupModal(ids);
    if (act === 'bulk-delete') {
      const ok = await confirmDialog({
        title: `Delete ${ids.length} account${ids.length > 1 ? 's' : ''}?`,
        message: 'Removed accounts (and their stored cookies) are erased from the vault. <b>This cannot be undone.</b>',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      const names = ids.map((i) => store.getAccount(i)?.username).filter(Boolean);
      store.removeAccounts(ids);
      state.selection.clear();
      render();
      notify('accounts', `${ids.length} accounts deleted`, `🗑 ${names.slice(0, 6).join(', ')}${names.length > 6 ? '…' : ''}`, COLORS.bad);
      toast('Deleted', 'ok');
    }
  });

  /* vault file input also used by settings import — same handler covers it */
}

async function importFlow(text) {
  const m = openModal({
    title: 'Import backup',
    body: (() => {
      const d = document.createElement('div');
      d.innerHTML = `
        <p class="muted" style="margin-top:0">Enter the <b>master password of the backup file</b> you are importing.</p>
        <label class="field"><span>Password</span><input type="password" id="imp-pass" autocomplete="off" /></label>
        ${
          store.vault
            ? `<label class="check"><input type="checkbox" id="imp-merge" checked /> Merge accounts into my current vault (skip duplicates)</label>`
            : '<div class="callout info">The imported vault will replace whatever is stored in this browser.</div>'
        }
        <div class="form-error hidden" id="imp-err"></div>`;
      return d;
    })(),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Import',
        primary: true,
        onClick: async (close) => {
          const pass = $('#imp-pass').value;
          const merge = !!$('#imp-merge')?.checked;
          const err = $('#imp-err');
          try {
            const res = await store.importVault(text, pass, { merge: store.vault ? merge : false });
            err.classList.add('hidden');
            close();
            if (res.merged) {
              render();
              notify('security', 'Vault merged from backup', `${res.added} account(s) merged.`, COLORS.ok);
              toast(`Merged ${res.added} accounts from backup`, 'ok');
            } else {
              showLock('unlock');
              notify('security', 'Vault replaced from backup', 'Imported vault now requires its own password.', COLORS.ok);
              toast('Backup imported — unlock with its password', 'ok', 4500);
            }
          } catch (ex) {
            err.textContent = ex.message;
            err.classList.remove('hidden');
            return false;
          }
        },
      },
    ],
  });
  void m;
}

/* ================================================================
   Router / render
   ================================================================ */
function route() {
  if (!store.vault) return;
  const hash = location.hash || '#/accounts';
  const r = hash.replace('#/', '').split('?')[0];
  state.route = TITLES[r] ? r : 'accounts';
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === state.route));
  hideContextMenu();
  render();
}

function render() {
  if (!store.vault) return;
  $('#page-title').textContent = TITLES[state.route];
  $('#global-search').classList.toggle('hidden', state.route !== 'accounts');
  $('#add-account-btn').classList.toggle(
    'hidden',
    !(state.route === 'accounts' || state.route === 'launch')
  );
  const v = $('#view');
  if (state.route === 'accounts') renderAccounts(v);
  else if (state.route === 'launch') renderLaunch(v);
  else if (state.route === 'servers') renderServers(v);
  else if (state.route === 'settings') renderSettings(v);
  else renderHelp(v);
  renderGroups();
  updateVaultMeta();
  updateBulkBar();
}

function updateVaultMeta() {
  const v = store.vault;
  if (!v) return;
  const expired = v.accounts.filter((a) => a.cookieStatus === 'expired').length;
  $('#vault-meta').textContent =
    `AES-256 · ${v.accounts.length} account${v.accounts.length === 1 ? '' : 's'}` +
    (expired ? ` · ${expired} expired` : '');
}

function groupItem(value, label, count, color, isGroup = false) {
  const active =
    (state.groupFilter === null && value === null) || state.groupFilter === value;
  return `<div class="group-item ${active ? 'active' : ''}" data-act="group-filter" data-group="${
    value === null ? '' : esc(value)
  }" data-isgroup="${isGroup ? 1 : 0}" title="${esc(label)}">
    <span class="g-dot" style="background:${color}"></span>
    <span class="g-name">${esc(label)}</span>
    <span class="g-count">${count}</span>
  </div>`;
}

function renderGroups() {
  const v = store.vault;
  if (!v) return;
  const counts = {};
  for (const a of v.accounts) {
    const g = a.group || '';
    counts[g] = (counts[g] || 0) + 1;
  }
  const favs = v.accounts.filter((a) => a.favorite).length;
  let html = groupItem(null, 'All accounts', v.accounts.length, 'var(--accent)');
  html += groupItem('favorites', 'Favorites', favs, '#ffb020');
  if (counts['']) html += groupItem('ungrouped', 'Ungrouped', counts[''], '#8b94a7');
  for (const g of v.groups) html += groupItem(g.name, g.name, counts[g.name] || 0, g.color, true);
  $('#groups-panel').innerHTML = html;
}

function updateBulkBar() {
  const bar = $('#bulk-bar');
  const show = state.route === 'accounts' && state.selection.size > 0;
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  bar.innerHTML = `
    <span class="count">${state.selection.size} selected</span>
    <button class="btn sm primary" data-act="bulk-launch">🚀 Launch</button>
    <button class="btn sm" data-act="bulk-details">Details</button>
    <button class="btn sm" data-act="bulk-move">Move to group…</button>
    <button class="btn sm" data-act="bulk-refresh">Refresh status</button>
    <button class="btn sm danger" data-act="bulk-delete">Delete</button>
    <button class="btn sm ghost" data-act="bulk-clear">Clear</button>`;
}

/* ================================================================
   Accounts view
   ================================================================ */
function filteredAccounts() {
  const v = store.vault;
  let list = [...v.accounts];
  if (state.groupFilter === 'favorites') list = list.filter((a) => a.favorite);
  else if (state.groupFilter === 'ungrouped') list = list.filter((a) => !a.group);
  else if (state.groupFilter) list = list.filter((a) => a.group === state.groupFilter);

  const q = state.search.trim().toLowerCase();
  if (q) {
    list = list.filter((a) =>
      [a.username, a.alias, a.notes, a.group, a.displayName, String(a.userId || '')]
        .some((x) => String(x || '').toLowerCase().includes(q))
    );
  }
  const s = state.sort;
  list.sort((a, b) => {
    if (s === 'manual') return (a.order ?? 1e9) - (b.order ?? 1e9);
    if (s === 'name') return (a.username || '').localeCompare(b.username || '');
    if (s === 'created') return (b.createdAt || 0) - (a.createdAt || 0);
    if (s === 'group') return (a.group || '~').localeCompare(b.group || '~') || (a.username || '').localeCompare(b.username || '');
    if (s === 'stale') return (a.lastUsedAt || 0) - (b.lastUsedAt || 0);
    return (b.lastUsedAt || 0) - (a.lastUsedAt || 0); // recent
  });
  return list;
}

function ageStr(created) {
  const y = (Date.now() - new Date(created)) / (365.25 * 86_400_000);
  return y >= 1 ? `${y.toFixed(1)}y old` : `${Math.max(1, Math.round(y * 12))}mo old`;
}

function reorderAccounts(dragId, targetId) {
  const accs = store.vault.accounts;
  const from = accs.findIndex((a) => a.id === dragId);
  const to = accs.findIndex((a) => a.id === targetId);
  if (from < 0 || to < 0 || from === to) return;
  const [moved] = accs.splice(from, 1);
  accs.splice(to, 0, moved);
  accs.forEach((a, i) => { a.order = i; });
  store.saveSoon();
  render();
}

function statusInfo(acc) {
  if (!acc.cookie) return { cls: 'none', text: acc.demo ? 'Demo account — no cookie' : 'No cookie — add one to launch' };
  if (acc.cookieStatus === 'checking') return { cls: 'checking', text: 'Checking…' };
  if (acc.cookieStatus === 'expired') return { cls: 'expired', text: 'Cookie expired — sign in again' };
  const p = acc.presence;
  if (p) {
    const t = p.userPresenceType ?? p.type;
    if (t === 2) return { cls: 'ingame', text: 'In game' };
    if (t === 1) return { cls: 'online', text: 'Online' };
    if (t === 0) return { cls: '', text: 'Offline' };
  }
  if (acc.cookieStatus === 'valid') return { cls: 'valid', text: 'Cookie valid' };
  return { cls: '', text: 'Not checked yet' };
}

const isStale = (a) => a.lastUsedAt && Date.now() - a.lastUsedAt > 20 * 86_400_000 && !a.demo;

function renderAccounts(root) {
  const list = filteredAccounts();
  const v = store.vault;
  const inGame = v.accounts.filter((a) => statusInfo(a).cls === 'ingame').length;
  const totalRobux = v.accounts.reduce((n, a) => n + (a.robux || 0), 0);

  const toolbar = `
    <div class="stats-row">
      <span class="stat-chip"><b>${v.accounts.length}</b> accounts</span>
      <span class="stat-chip"><b>${v.groups.length}</b> groups</span>
      <span class="stat-chip"><span class="dot" style="background:var(--green)"></span><b>${inGame}</b> in game</span>
      ${totalRobux > 0 ? `<span class="stat-chip" title="Sum across refreshed accounts">💰 <b>${fmtNum(totalRobux)}</b> robux</span>` : ''}
      <span class="stat-chip"><b>${v.favorites.length}</b> favorite places</span>
    </div>
    <div class="toolbar">
      <button class="btn sm" data-act="select-all">Select all shown</button>
      ${state.selection.size ? `<button class="btn sm ghost" data-act="select-none">Clear selection</button>` : ''}
      <button class="btn sm" data-act="refresh-status">🔄 Refresh status</button>
      ${state.sort === 'manual' ? `<span class="drag-hint" style="font-size:12.5px">↕ drag cards to reorder</span>` : ''}
      <div class="spacer"></div>
      <select data-act="set-sort" title="Sort">
        <option value="recent" ${state.sort === 'recent' ? 'selected' : ''}>Recently used</option>
        <option value="name" ${state.sort === 'name' ? 'selected' : ''}>Name A–Z</option>
        <option value="created" ${state.sort === 'created' ? 'selected' : ''}>Newest first</option>
        <option value="group" ${state.sort === 'group' ? 'selected' : ''}>Group</option>
        <option value="stale" ${state.sort === 'stale' ? 'selected' : ''}>Least recently used</option>
        <option value="manual" ${state.sort === 'manual' ? 'selected' : ''}>Manual order (drag)</option>
      </select>
      <button class="btn sm" data-act="toggle-view">${state.viewMode === 'cards' ? '☰ List' : '▦ Cards'}</button>
    </div>
    ${state.sort === 'manual' && state.viewMode !== 'cards' ? `<div class="muted" style="font-size:12.5px;margin:-6px 0 12px">Switch to <b>Cards</b> view to drag-reorder.</div>` : ''}`;

  if (!v.accounts.length) {
    root.innerHTML = toolbar + `
      <div class="empty-state">
        <div class="big">👥</div>
        <h3>No accounts yet</h3>
        <p>Add your own Roblox accounts. Everything is encrypted and stays on this device.</p>
        <div class="ways">
          <div class="way-card" data-act="add-cookie" style="cursor:pointer">
            <div class="ic">🍪</div><h4>Paste a cookie</h4>
            <p>Add an account with its <code>.ROBLOSECURITY</code> value</p>
          </div>
          <div class="way-card" data-act="add-username" style="cursor:pointer">
            <div class="ic">🔎</div><h4>Look up username</h4>
            <p>Add by username first, attach the cookie later</p>
          </div>
          <div class="way-card" data-act="add-bulk" style="cursor:pointer">
            <div class="ic">📋</div><h4>Bulk import</h4>
            <p>One <code>user:password</code> per line</p>
          </div>
          <div class="way-card" data-act="import-wizard" style="cursor:pointer">
            <div class="ic">📂</div><h4>Import a file</h4>
            <p>RAM/MultiHub JSON, CSV, <code>user:pass</code> or cookie lists</p>
          </div>
        </div>
        <button class="btn ghost" data-act="load-demo">Explore with demo accounts →</button>
      </div>`;
    return;
  }

  let body = '';
  if (state.viewMode === 'cards') {
    body = `<div class="card-grid">${list.map(accountCardHTML).join('')}</div>`;
    if (!list.length) body = `<div class="empty-state"><div class="big">🔍</div><h3>No matches</h3><p>Try another search or group.</p></div>`;
  } else {
    if (!list.length) body = `<div class="empty-state"><div class="big">🔍</div><h3>No matches</h3></div>`;
    else {
      body = `<table class="acct-table">
        <thead><tr>
          <th style="width:34px"></th><th>Account</th><th>Group</th><th>Status</th><th>Last used</th><th class="right">Actions</th>
        </tr></thead>
        <tbody>${list.map(accountRowHTML).join('')}</tbody>
      </table>`;
    }
  }
  root.innerHTML = toolbar + body;
}

function accountCardHTML(a) {
  const st = statusInfo(a);
  const sel = state.selection.has(a.id);
  const draggable = state.sort === 'manual';
  return `
  <div class="acct-card ${sel ? 'selected' : ''}" data-act="toggle-select" data-id="${a.id}" data-acct="1" draggable="${draggable}">
    ${isStale(a) ? '<span class="stale-ring" title="Not used in 20+ days"></span>' : ''}
    <button class="card-star ${a.favorite ? 'on' : ''}" data-act="fav" data-id="${a.id}" title="Favorite">${a.favorite ? '★' : '☆'}</button>
    <div class="acct-top">
      ${avatarHTML(a)}
      <div class="acct-name-block">
        <div class="acct-username">${esc(a.username || '(no username)')}</div>
        <div class="acct-alias">${a.alias ? esc(a.alias) : a.userId ? 'ID ' + a.userId : '&nbsp;'}</div>
      </div>
    </div>
    <div class="acct-meta">
      ${a.group ? `<span class="chip group-chip" data-act="filter-group" data-group="${esc(a.group)}">${esc(a.group)}</span>` : '<span class="chip">Ungrouped</span>'}
      ${a.robux != null ? `<span class="chip" title="Robux (last refresh)">💰 ${fmtNum(a.robux)}</span>` : ''}
      ${a.premium ? '<span class="chip fav" title="Premium member">⭐ Premium</span>' : ''}
      ${a.profileCreated ? `<span class="chip" title="Account created ${new Date(a.profileCreated).toLocaleDateString()}">${ageStr(a.profileCreated)}</span>` : ''}
      ${a.favorite ? '<span class="chip fav">★ fav</span>' : ''}
      ${a.savedPlaceId ? `<span class="chip" title="Saved Place ID">🎮 ${esc(a.savedPlaceId)}</span>` : ''}
      ${a.demo ? '<span class="chip">demo</span>' : ''}
    </div>
    <div class="acct-status"><span class="status-dot ${st.cls}"></span>${esc(st.text)}</div>
    <div class="acct-meta" style="margin-top:7px"><span class="chip" style="background:transparent;border:none;padding-left:0">used ${fmtRel(a.lastUsedAt)}</span></div>
    <div class="acct-actions">
      <button class="card-icon-btn" data-act="edit" data-id="${a.id}" title="Edit">✎</button>
      <button class="card-icon-btn" data-act="menu" data-id="${a.id}" title="More">⋯</button>
    </div>
  </div>`;
}

function accountRowHTML(a) {
  const st = statusInfo(a);
  const sel = state.selection.has(a.id);
  return `
  <tr class="${sel ? 'selected' : ''}" data-act="toggle-select" data-id="${a.id}" data-acct="1">
    <td><input type="checkbox" ${sel ? 'checked' : ''} style="pointer-events:none;accent-color:var(--accent)" tabindex="-1" /></td>
    <td><div class="cell-user">${avatarHTML(a)}<div><div style="font-weight:600">${esc(a.username || '?')}</div><div class="cell-sub">${a.alias ? esc(a.alias) : a.userId ? 'ID ' + a.userId : ''}</div></div></div></td>
    <td>${a.group ? `<span class="chip group-chip">${esc(a.group)}</span>` : '<span class="muted">—</span>'}</td>
    <td><span class="acct-status" style="margin:0"><span class="status-dot ${st.cls}"></span>${esc(st.text)}</span></td>
    <td class="muted">${fmtRel(a.lastUsedAt)}</td>
    <td class="right">
      <button class="card-icon-btn" data-act="edit" data-id="${a.id}">✎</button>
      <button class="card-icon-btn" data-act="menu" data-id="${a.id}">⋯</button>
    </td>
  </tr>`;
}

/* ---------------- add / edit ---------------- */
function groupSelectHTML(selected = '', id = 'f-group') {
  const v = store.vault;
  return `<select id="${id}">
    <option value="" ${!selected ? 'selected' : ''}>— No group —</option>
    ${v.groups.map((g) => `<option value="${esc(g.name)}" ${selected === g.name ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
    <option value="__new__">＋ New group…</option>
  </select>`;
}

function openAddModal(startTab = 'cookie') {
  const v = store.vault;
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="tabs">
      <button class="tab ${startTab === 'cookie' ? 'active' : ''}" data-tab="cookie">🍪 Cookie</button>
      <button class="tab ${startTab === 'username' ? 'active' : ''}" data-tab="username">🔎 Username</button>
      <button class="tab ${startTab === 'bulk' ? 'active' : ''}" data-tab="bulk">📋 user:pass</button>
      <button class="tab ${startTab === 'file' ? 'active' : ''}" data-tab="file">📂 File</button>
    </div>

    <div data-pane="cookie" class="${startTab === 'cookie' ? '' : 'hidden'}">
      <p class="muted" style="margin-top:0">Paste your own account's <code>.ROBLOSECURITY</code> cookie. It is validated against Roblox, then encrypted.</p>
      <label class="field"><span>.ROBLOSECURITY cookie</span>
        <textarea id="f-cookie" placeholder="_|WARNING:-DO-NOT-SHARE-THIS.|_..." rows="3"></textarea>
      </label>
      <div class="callout info" style="font-size:12.5px">
        <b>How to get it:</b> sign in at roblox.com → F12 → <i>Application</i> → <i>Cookies</i> → <code>.roblox.com</code> → copy the <code>.ROBLOSECURITY</code> value. <b>Only ever use cookies from accounts you own.</b>
      </div>
      <label class="field"><span>Group</span>${groupSelectHTML('', 'f-cookie-group')}</label>
      <div class="form-error hidden" id="add-err"></div>
    </div>

    <div data-pane="username" class="${startTab === 'username' ? '' : 'hidden'}">
      <p class="muted" style="margin-top:0">Add accounts by Roblox username (no cookie yet — attach one later to enable launching).</p>
      <label class="field"><span>Usernames (one per line)</span>
        <textarea id="f-usernames" rows="4" placeholder="SomeUser&#10;AnotherUser"></textarea>
      </label>
      <label class="field"><span>Group</span>${groupSelectHTML('', 'f-user-group')}</label>
      <div class="form-error hidden" id="add-err2"></div>
    </div>

    <div data-pane="bulk" class="${startTab === 'bulk' ? '' : 'hidden'}">
      <p class="muted" style="margin-top:0">Paste credentials, one per line: <code>username:password</code>. Passwords are encrypted in the vault (optional — cookies are what actually launch).</p>
      <label class="field"><span>Credentials</span>
        <textarea id="f-bulk" rows="5" placeholder="user1:pass1&#10;user2:pass2"></textarea>
      </label>
      <label class="field"><span>Group</span>${groupSelectHTML('', 'f-bulk-group')}</label>
    </div>

    <div data-pane="file" class="${startTab === 'file' ? '' : 'hidden'}">
      <p class="muted" style="margin-top:0">Import from a file — RAM/MultiHub-style JSON exports, CSV with headers, <code>user:pass</code> lists, or raw cookie lists. The wizard previews everything before importing.</p>
      <div class="way-card" style="width:100%;cursor:pointer" data-act="wizard-from-add">
        <div class="ic">📂</div><h4>Choose a file…</h4>
        <p>Opens the import wizard with preview + optional cookie validation</p>
      </div>
    </div>`;

  body.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (!tab) return;
    body.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    body.querySelectorAll('[data-pane]').forEach((p) =>
      p.classList.toggle('hidden', p.dataset.pane !== tab.dataset.tab)
    );
  });

  const m = openModal({
    title: 'Add account',
    body,
    wide: true,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Add',
        primary: true,
        stayOpen: true,
        onClick: async () => {
          const active = body.querySelector('.tab.active')?.dataset.tab || 'cookie';
          if (active === 'cookie') return await doAddCookie(body);
          if (active === 'username') return await doAddUsername(body);
          return await doAddBulk(body);
        },
      },
    ],
  });
  void m;
}

function pickGroup(selEl) {
  if (!selEl) return '';
  if (selEl.value === '__new__') {
    const name = prompt('New group name:');
    if (name && name.trim()) {
      store.addGroup(name);
      return name.trim();
    }
    return null; // cancelled
  }
  return selEl.value;
}

async function doAddCookie(body) {
  const err = body.querySelector('#add-err');
  err.classList.add('hidden');
  const cookie = body.querySelector('#f-cookie').value.trim();
  if (!cookie) {
    err.textContent = 'Paste a cookie first.';
    err.classList.remove('hidden');
    return false;
  }
  const group = pickGroup(body.querySelector('#f-cookie-group')) || '';
  const btn = body.closest('.modal').querySelector('.modal-foot .primary');
  btn.disabled = true;
  btn.textContent = 'Validating…';
  try {
    const u = await api.authenticate(cookie);
    const dup = store.vault.accounts.find((a) => a.userId === u.id || (a.username && a.username.toLowerCase() === u.name.toLowerCase()));
    if (dup) {
      err.textContent = `${u.name} is already in your vault.`;
      err.classList.remove('hidden');
      return false;
    }
    store.addAccount({
      username: u.name,
      userId: u.id,
      displayName: u.displayName,
      avatar: u.avatarUrl,
      cookie,
      group,
      cookieStatus: 'valid',
      lastCheckedAt: Date.now(),
    });
    body.querySelector('#f-cookie').value = '';
    render();
    notify('accounts', 'Account added', `🍪 \`${u.name}\` via cookie`, COLORS.info);
    toast(`Added <b>${esc(u.name)}</b>`, 'ok');
    return true;
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove('hidden');
    return false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Add';
  }
}

async function doAddUsername(body) {
  const err = body.querySelector('#add-err2');
  err.classList.add('hidden');
  const names = body.querySelector('#f-usernames').value
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!names.length) {
    err.textContent = 'Enter at least one username.';
    err.classList.remove('hidden');
    return false;
  }
  const group = pickGroup(body.querySelector('#f-user-group')) || '';
  try {
    const { users } = await api.lookupUsernames(names);
    if (!users.length) {
      err.textContent = 'No matching users found.';
      err.classList.remove('hidden');
      return false;
    }
    const avatars = await api.getAvatars(users.map((u) => u.id)).catch(() => ({ avatars: {} }));
    let added = 0;
    let skipped = 0;
    const addedNames = [];
    for (const u of users) {
      if (store.vault.accounts.some((a) => a.userId === u.id)) {
        skipped++;
        continue;
      }
      store.addAccount({
        username: u.name,
        userId: u.id,
        displayName: u.displayName,
        avatar: avatars.avatars?.[String(u.id)] || null,
        group,
      });
      added++;
      addedNames.push(u.name);
    }
    render();
    if (added) notify('accounts', `Account${added === 1 ? '' : 's'} added`, `🔎 ${addedNames.slice(0, 6).join(', ')}${addedNames.length > 6 ? '…' : ''}`, COLORS.info);
    toast(`Added ${added} account${added === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} duplicate${skipped > 1 ? 's' : ''}` : ''}`, 'ok');
    return true;
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove('hidden');
    return false;
  }
}

async function doAddBulk(body) {
  const lines = body.querySelector('#f-bulk').value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) {
    toast('Nothing to import', 'warn');
    return false;
  }
  const group = pickGroup(body.querySelector('#f-bulk-group')) || '';
  let added = 0;
  let skipped = 0;
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx < 1) {
      skipped++;
      continue;
    }
    const username = line.slice(0, idx).trim();
    const password = line.slice(idx + 1);
    if (store.vault.accounts.some((a) => a.username.toLowerCase() === username.toLowerCase())) {
      skipped++;
      continue;
    }
    store.addAccount({ username, password, group });
    added++;
  }
  render();
  if (added) notify('accounts', 'Credentials imported', `📋 ${added} user:pass line(s) — passwords stored encrypted.`, COLORS.info);
  toast(`Imported ${added} credential${added === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped)` : ''}`, 'ok');
  return true;
}

function openEditModal(id) {
  const a = store.getAccount(id);
  if (!a) return;
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="acct-top" style="margin-bottom:16px">
      ${avatarHTML(a)}
      <div class="acct-name-block">
        <div class="acct-username">${esc(a.username || '?')}</div>
        <div class="acct-alias">${a.userId ? 'User ID ' + a.userId : 'No userId yet'}</div>
      </div>
    </div>
    <label class="field"><span>Alias / nickname</span><input type="text" id="e-alias" value="${esc(a.alias)}" placeholder="e.g. Main account" /></label>
    <label class="field"><span>Group</span>${groupSelectHTML(a.group, 'e-group')}</label>
    <label class="field"><span>Notes</span><textarea id="e-notes" rows="2" style="font-family:inherit">${esc(a.notes)}</textarea></label>
    <label class="field"><span>.ROBLOSECURITY cookie ${a.cookie ? '•••• saved' : '(empty)'}</span>
      <textarea id="e-cookie" rows="2" placeholder="${a.cookie ? 'Paste a new cookie to replace the saved one' : '_|WARNING|_...'}">${a.cookie ? '' : ''}</textarea>
    </label>
    ${a.cookie ? '<div class="muted" style="margin:-6px 0 10px;font-size:12px">Leave the cookie box empty to keep the saved one.</div>' : ''}
    <label class="field"><span>Saved password (optional)</span><input type="text" id="e-pass" value="${esc(a.password)}" placeholder="stored encrypted" /></label>
    <div class="id-row">
      <label class="field grow"><span>Saved Place ID</span><input type="text" id="e-place" value="${esc(a.savedPlaceId)}" placeholder="e.g. 2753915549" /></label>
      <label class="field grow"><span>Saved Job ID</span><input type="text" id="e-job" value="${esc(a.savedJobId)}" placeholder="optional" /></label>
    </div>
    <div class="form-error hidden" id="e-err"></div>`;

  openModal({
    title: 'Edit account',
    body,
    wide: true,
    actions: [
      {
        label: 'Delete',
        danger: true,
        left: true,
        onClick: async (close) => {
          const ok = await confirmDialog({
            title: `Delete ${a.username || 'account'}?`,
            message: 'The account and its stored cookie are erased from the vault.',
            confirmLabel: 'Delete',
            danger: true,
          });
          if (!ok) return false;
          store.removeAccounts([a.id]);
          state.selection.delete(a.id);
          close();
          render();
          notify('accounts', 'Account deleted', `🗑 \`${a.username}\``, COLORS.bad);
          toast('Account deleted', 'ok');
        },
      },
      { label: 'Cancel' },
      {
        label: 'Save',
        primary: true,
        onClick: (close) => {
          const err = body.querySelector('#e-err');
          err.classList.add('hidden');
          const newCookie = body.querySelector('#e-cookie').value.trim();
          let group = pickGroup(body.querySelector('#e-group'));
          if (group === null) group = a.group;
          store.updateAccount(a.id, {
            alias: body.querySelector('#e-alias').value.trim(),
            group,
            notes: body.querySelector('#e-notes').value,
            password: body.querySelector('#e-pass').value,
            savedPlaceId: body.querySelector('#e-place').value.trim(),
            savedJobId: body.querySelector('#e-job').value.trim(),
            ...(newCookie ? { cookie: newCookie, cookieStatus: 'unknown', lastCheckedAt: null } : {}),
          });
          close();
          render();
          toast('Saved', 'ok');
        },
      },
    ],
  });
}

function accountMenu(x, y, id) {
  const a = store.getAccount(id);
  if (!a) return;
  const place = state.currentPlace;
  const items = [
    { label: 'Edit…', icon: '✎', onClick: () => openEditModal(id) },
    { label: state.selection.has(id) ? 'Deselect' : 'Select', icon: '☑', onClick: () => toggleSelect(id) },
  ];
  if (a.userId) {
    items.push({
      label: 'Open profile',
      icon: '🌐',
      onClick: () => window.open(`https://www.roblox.com/users/${a.userId}/profile`, '_blank', 'noopener'),
    });
  }
  items.push({ label: 'Refresh status', icon: '🔄', onClick: () => refreshStatus([id]) });
  items.push('-');
  items.push({ label: 'Copy username', icon: '📋', onClick: () => copyText(a.username, 'Username copied') });
  if (a.userId) items.push({ label: 'Copy user ID', icon: '📋', onClick: () => copyText(String(a.userId), 'User ID copied') });
  if (a.password) {
    items.push({ label: 'Copy password', icon: '🔐', onClick: () => copyText(a.password, 'Password copied', clearMs()) });
    items.push({ label: 'Copy user:pass combo', icon: '📋', onClick: () => copyText(`${a.username}:${a.password}`, 'Combo copied', clearMs()) });
  }
  if (a.cookie) {
    items.push('-');
    items.push({
      label: 'Copy cookie ⚠',
      icon: '🍪',
      danger: true,
      onClick: async () => {
        const ok = await confirmDialog({
          title: 'Copy cookie?',
          message:
            'Your <code>.ROBLOSECURITY</code> cookie is a full login to this account. <b>Never paste it into a website, chat, or “verification” bot.</b> Anyone with it controls the account.',
          confirmLabel: 'Copy anyway',
          danger: true,
        });
        if (ok) {
          const did = await copyText(a.cookie, 'Cookie copied — keep it safe', clearMs());
          if (did) notify('sensitive', '🍪 Cookie copied', `\`${a.username}\` — the clipboard now holds a full login.`, COLORS.warn);
        }
      },
    });
  }
  if (place && a.cookie) {
    items.push({
      label: 'Copy launch link ⚠',
      icon: '🚀',
      danger: true,
      onClick: () => copyLaunchLinkFor(a),
    });
  }
  items.push('-');
  items.push({ label: 'Move to group…', icon: '📁', onClick: () => moveGroupModal([id]) });
  items.push({
    label: a.favorite ? 'Remove favorite' : '★ Favorite',
    icon: '★',
    onClick: () => {
      store.updateAccount(id, { favorite: !a.favorite });
      render();
    },
  });
  items.push('-');
  items.push({
    label: 'Delete',
    icon: '🗑',
    danger: true,
    onClick: async () => {
      const ok = await confirmDialog({
        title: `Delete ${a.username || 'account'}?`,
        message: 'The account and its stored cookie are erased from the vault.',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      store.removeAccounts([id]);
      state.selection.delete(id);
      render();
      notify('accounts', 'Account deleted', `🗑 \`${a.username}\``, COLORS.bad);
      toast('Account deleted', 'ok');
    },
  });
  showContextMenu(x, y, items);
}

function toggleSelect(id) {
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  if (state.selection.size && state.target === 'all') state.target = 'selection';
  if (!state.selection.size && state.target === 'selection') state.target = 'all';
  render();
}

/* ---------------- status refresh ---------------- */
function showProgress(text) {
  const p = $('#progress-pill');
  p.textContent = text + (state.statusRunning ? '  ·  click to stop' : '');
  p.classList.remove('hidden');
  p.onclick = state.statusRunning ? () => { state.statusRunning = false; } : null;
  p.style.cursor = state.statusRunning ? 'pointer' : 'default';
}
function hideProgress() {
  $('#progress-pill').classList.add('hidden');
  $('#progress-pill').onclick = null;
}

async function refreshStatus(ids) {
  if (state.statusRunning) return;
  const list = ids.map((i) => store.getAccount(i)).filter(Boolean);
  if (!list.length) return;
  const before = new Map(list.map((a) => [a.id, a.cookieStatus]));
  state.statusRunning = true;
  for (let i = 0; i < list.length; i++) {
    if (!state.statusRunning) break;
    const acc = list[i];
    showProgress(`Checking ${i + 1}/${list.length} · ${esc(acc.username)}`);
    if (!acc.cookie) {
      acc.cookieStatus = 'none';
      continue;
    }
    try {
      const u = await api.authenticate(acc.cookie);
      acc.username = u.name;
      acc.userId = u.id;
      acc.displayName = u.displayName;
      if (u.avatarUrl) acc.avatar = u.avatarUrl;
      if (u.created) acc.profileCreated = u.created;
      acc.cookieStatus = 'valid';
      try {
        const p = await api.getPresence(acc.cookie, [u.id]);
        acc.presence = p?.userPresence?.[0] || p?.userPresences?.[0] || null;
      } catch {
        acc.presence = null;
      }
      // enrichment: Robux + Premium (v1.1.0) — non-fatal on failure
      try {
        const info = await api.accountInfo(acc.cookie, u.id);
        if (info.robux != null) acc.robux = info.robux;
        if (info.premium != null) acc.premium = info.premium;
        acc.infoAt = Date.now();
      } catch { /* economy endpoints rate-limit independently */ }
    } catch (ex) {
      if (ex.status === 429) {
        toast('Roblox rate-limited us — wait a minute and retry', 'warn');
        break;
      }
      if (ex.status === 401 || ex.status === 403) acc.cookieStatus = 'expired';
      else acc.cookieStatus = 'unknown';
      acc.presence = null;
    }
    acc.lastCheckedAt = Date.now();
    if (state.route === 'accounts') renderAccounts($('#view'));
    if (i < list.length - 1) await sleep(450);
  }
  state.statusRunning = false;
  hideProgress();
  store.saveSoon();
  render();
  // v1.1.0: alert on cookies that *newly* expired this run
  const newlyExpired = list.filter(
    (a) => a.cookieStatus === 'expired' && before.get(a.id) !== 'expired'
  );
  for (const a of newlyExpired) {
    notify('security', '🚨 Cookie expired', `\`${a.username}\` — sign in again and paste a fresh cookie.`, COLORS.bad);
  }
  const expired = list.filter((a) => a.cookieStatus === 'expired').length;
  toast(
    expired ? `Checked ${list.length} — ${expired} cookie${expired > 1 ? 's' : ''} expired` : `Checked ${list.length} account${list.length > 1 ? 's' : ''} ✓`,
    expired ? 'warn' : 'ok'
  );
}

/* ================================================================
   Launch view
   ================================================================ */
function targetAccounts() {
  const v = store.vault;
  let t = state.target;
  if (t === 'selection' && !state.selection.size) t = 'all';
  if (t === 'selection') return [...state.selection].map((i) => store.getAccount(i)).filter(Boolean);
  if (t.startsWith('group:')) return v.accounts.filter((a) => a.group === t.slice(6));
  return [...v.accounts];
}

function targetSelectHTML() {
  const v = store.vault;
  const opts = [];
  if (state.selection.size) {
    opts.push(`<option value="selection" ${state.target === 'selection' ? 'selected' : ''}>Selected accounts (${state.selection.size})</option>`);
  }
  opts.push(`<option value="all" ${state.target === 'all' || (state.target === 'selection' && !state.selection.size) ? 'selected' : ''}>All accounts (${v.accounts.length})</option>`);
  for (const g of v.groups) {
    const n = v.accounts.filter((a) => a.group === g.name).length;
    if (n) opts.push(`<option value="group:${esc(g.name)}" ${state.target === `group:${g.name}` ? 'selected' : ''}>Group: ${esc(g.name)} (${n})</option>`);
  }
  return `<select id="target-select">${opts.join('')}</select>`;
}

function renderLaunch(root) {
  const v = store.vault;
  const place = state.currentPlace;
  const isFav = place && v.favorites.some((f) => f.placeId === place.placeId);

  const placePanel = `
    <div class="panel">
      <h3>🎮 Destination <span class="spacer"></span></h3>
      ${
        place
          ? `<div class="game-card">
              ${place.iconUrl ? `<img src="${esc(place.iconUrl)}" alt="" referrerpolicy="no-referrer" />` : '<div style="width:64px;height:64px;border-radius:10px;background:var(--panel-3);display:flex;align-items:center;justify-content:center;font-size:26px">🎮</div>'}
              <div class="g-meta">
                <div class="g-name">${esc(place.name)}</div>
                <div class="g-sub">by ${esc(place.creatorName || '?')} · Place <code>${esc(place.placeId)}</code> · ${fmtNum(place.playing)} playing / ${fmtNum(place.maxPlayers)} max</div>
              </div>
              <div class="g-actions">
                <button class="icon-btn" data-act="toggle-fav" title="Favorite">${isFav ? '★' : '☆'}</button>
                <button class="btn sm" data-act="change-place">Change</button>
              </div>
            </div>`
          : `<div class="id-row">
              <label class="field grow" style="margin:0"><span>Place ID</span>
                <input type="text" id="place-input" placeholder="e.g. 2753915549  (the number in a game's URL)" value="${esc(state.placeDraft)}" />
              </label>
              <button class="btn primary" data-act="resolve-place">Load game</button>
            </div>
            <div class="muted" style="margin-top:8px;font-size:12.5px">Paste a game URL to extract the Place ID automatically — or use recents below.</div>`
      }

      ${
        place
          ? `<div class="id-row mt">
              <label class="field grow" style="margin:0"><span>Job ID (optional — join a specific server)</span>
                <input type="text" id="job-input" placeholder="Paste a Job ID, a private-server link, or vip:CODE" value="${esc(state.jobDraft)}" />
              </label>
              <label class="setting-inline" title="Pick a random server from the loaded server list on each launch">
                <input type="checkbox" id="shuffle-toggle" ${state.shuffle ? 'checked' : ''} style="accent-color:var(--accent)" /> Shuffle Job ID
              </label>
              <button class="btn" data-act="parse-link">Paste link…</button>
            </div>`
          : ''
      }

      <div class="id-row mt" style="padding-top:10px;border-top:1px dashed var(--border)">
        <label class="field grow" style="margin:0"><span>👥 Follow a player — load the game they're playing right now</span>
          <input type="text" id="follow-name" placeholder="Roblox username" autocomplete="off" />
        </label>
        <button class="btn primary" data-act="follow-player">Find & load</button>
      </div>
      <div class="muted" style="margin-top:6px;font-size:12px">Uses presence data from one of your logged-in accounts. Roblox doesn't expose a player's exact server to apps, so you'll join that game's server list — pick the server from there.</div>

      ${
        v.recents.length
          ? `<div class="chips-row">${v.recents
              .slice(0, 8)
              .map(
                (r) => `<span class="place-chip" data-act="pick-place" data-place="${esc(r.placeId)}" title="${esc(r.name)}">
                  ${r.iconUrl ? `<img src="${esc(r.iconUrl)}" referrerpolicy="no-referrer"/>` : ''}
                  ${esc(r.name.length > 18 ? r.name.slice(0, 17) + '…' : r.name)}
                </span>`
              )
              .join('')}</div>`
          : ''
      }
      ${
        v.favorites.length
          ? `<div class="chips-row">${v.favorites
              .slice(0, 8)
              .map(
                (r) => `<span class="place-chip" data-act="pick-place" data-place="${esc(r.placeId)}" title="${esc(r.name)}">★ ${esc(
                  r.name.length > 18 ? r.name.slice(0, 17) + '…' : r.name
                )}</span>`
              )
              .join('')}</div>`
          : ''
      }
    </div>`;

  const targetPanel = `
    <div class="panel">
      <h3>👤 Target accounts</h3>
      <div class="id-row">
        <div class="grow">${targetSelectHTML()}</div>
        <span class="muted" style="font-size:12.5px">
          ${state.selection.size ? 'Selection active — pick accounts in the Accounts view.' : 'Tip: select specific accounts in Accounts view for precise targeting.'}
        </span>
      </div>
      <div class="settings-strip mt">
        <span class="setting-inline">⏱ delay <input type="number" id="delay-input" min="1" max="60" value="${v.settings.launchDelay}" /> s</span>
        <span class="setting-inline" title="Running several Roblox clients at once may violate Roblox's terms — enable at your own risk">
          <input type="checkbox" id="multi-toggle" ${v.settings.multiRoblox ? 'checked' : ''} style="accent-color:var(--accent)" /> Multi Roblox ${v.settings.multiRoblox ? 'ON' : 'off'}
        </span>
        <span class="setting-inline">✋ confirm before launch: ${v.settings.confirmLaunch ? 'on' : 'off'}</span>
      </div>
    </div>`;

  const actionsPanel = `
    <div class="panel">
      <h3>🚀 Actions</h3>
      <div class="launch-actions">
        <button class="btn primary lg" data-act="launch" ${state.launching ? 'disabled' : ''}>Launch ${state.launching ? '…' : 'as account(s)'}</button>
        ${
          state.launching
            ? `<button class="btn lg danger" data-act="stop-queue">⏹ Stop all</button>`
            : `<button class="btn lg" data-act="launch-all">🚀 Launch all</button>`
        }
        <button class="btn lg" data-act="quick-launch">Open in Roblox app</button>
        <button class="btn lg" data-act="copy-link">Copy launch link ⚠</button>
        <button class="btn lg ghost" data-act="save-to-accounts">💾 Save place to targets</button>
        <button class="btn lg ghost" data-act="preset-save-launch">💾 Save preset</button>
      </div>
      <div class="muted mt" style="font-size:12.5px">
        <b>Launch as account(s)</b> gets a one-time login ticket per account from its cookie — each client joins <i>as that account</i>.
        <b>Launch all</b> ignores the selection and queues every account.
        <b>Open in Roblox app</b> just opens the game with whoever is signed into the Roblox app.
        Approve the browser's “Open Roblox?” prompt (tick <i>Always allow</i> to streamline).
      </div>
      <div id="queue-log" class="queue-log mt ${state.queueLog.length ? '' : 'hidden'}">${queueHTML()}</div>
    </div>`;

  root.innerHTML = placePanel + targetPanel + actionsPanel;
}

function queueHTML() {
  return state.queueLog
    .map(
      (l) =>
        `<div class="queue-line ${l.cls}"><span class="t">${l.t}</span><span class="who">${esc(l.who)}</span><span>${esc(l.msg)}</span></div>`
    )
    .join('');
}
function logQueue(who, cls, msg) {
  state.queueLog.push({
    who,
    cls,
    msg,
    t: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
  });
  if (state.queueLog.length > 60) state.queueLog.shift();
  const el = $('#queue-log');
  if (el) {
    el.classList.remove('hidden');
    el.innerHTML = queueHTML();
    el.scrollTop = el.scrollHeight;
  }
}

async function resolvePlace(raw) {
  let pid = String(raw || '').trim();
  // accept full URLs
  if (/^https?:/i.test(pid)) {
    const parsed = parseJoinLink(pid);
    if (parsed.placeId) pid = parsed.placeId;
    if (parsed.jobId || parsed.linkCode) {
      state.jobDraft = parsed.jobId || `vip:${parsed.linkCode}`;
    }
  }
  if (!/^\d+$/.test(pid)) {
    toast('Enter a numeric Place ID (or paste a game URL)', 'warn');
    return;
  }
  try {
    const p = await api.getPlace(pid);
    state.currentPlace = p;
    state.placeDraft = '';
    store.prefs.lastPlace = p;
    store.savePrefs();
    render();
    toast(`Loaded <b>${esc(p.name)}</b>`, 'ok', 2200);
  } catch (ex) {
    toast(ex.message, 'err');
  }
}

function parseJoinLink(text) {
  const out = {};
  const t = String(text || '').trim();
  if (!t) return out;
  if (/^vip:/i.test(t)) {
    out.linkCode = t.slice(4).trim();
    return out;
  }
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(t)) {
    out.jobId = t;
    return out;
  }
  if (/^\d+$/.test(t)) {
    out.placeId = t;
    return out;
  }
  try {
    const u = new URL(t.startsWith('http') ? t : 'https://' + t);
    const q = u.searchParams;
    const placeId = q.get('placeId') || u.pathname.match(/\/games\/(\d+)/)?.[1] || '';
    if (placeId) out.placeId = placeId;
    const job = q.get('gameInstanceId') || q.get('jobId') || q.get('gameId');
    if (job) out.jobId = job;
    if (q.get('linkCode')) out.linkCode = q.get('linkCode');
    if (q.get('accessCode')) out.accessCode = q.get('accessCode');
    return out;
  } catch {
    return out;
  }
}

function isUuid(s) {
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(s);
}

function jobParams() {
  const raw = state.jobDraft.trim();
  if (!raw) return {};
  if (/^https?:/i.test(raw) || /^vip:/i.test(raw)) {
    const p = parseJoinLink(raw);
    if (p.placeId && !state.currentPlace) resolvePlace(p.placeId);
    return p;
  }
  if (isUuid(raw)) return { jobId: raw };
  if (/^[A-Za-z0-9_-]{16,}$/.test(raw)) return { linkCode: raw }; // bare private-server code
  toast('Job ID box: paste a Job ID (uuid), a private-server link, or vip:CODE', 'warn');
  return { __invalid: true };
}

async function runLaunchQueue(opts = {}) {
  if (state.launching) {
    toast('A launch queue is already running', 'warn');
    return;
  }
  const place = state.currentPlace;
  if (!place?.placeId) {
    toast('Load a Place ID first', 'warn');
    return;
  }
  const targets = targetAccounts();
  if (!targets.length) {
    toast('No target accounts', 'warn');
    return;
  }
  const jp = opts.jobId !== undefined ? { jobId: opts.jobId } : jobParams();
  if (jp.__invalid) return;

  const withCookie = targets.filter((a) => a.cookie);
  const skipped = targets.length - withCookie.length;

  if (store.vault.settings.confirmLaunch) {
    const listHtml = withCookie
      .slice(0, 12)
      .map((a) => `<li>${esc(a.username)}${a.group ? ` <span class="muted">(${esc(a.group)})</span>` : ''}</li>`)
      .join('');
    const ok = await confirmDialog({
      title: `Launch ${withCookie.length} account${withCookie.length === 1 ? '' : 's'}?`,
      message:
        `Into <b>${esc(place.name)}</b>` +
        (jp.jobId || jp.linkCode ? ' <b>(specific server)</b>' : '') +
        `<br><ul style="margin:8px 0 0;padding-left:18px">${listHtml}${withCookie.length > 12 ? `<li>…and ${withCookie.length - 12} more</li>` : ''}</ul>` +
        (skipped ? `<br><span style="color:var(--amber)">${skipped} account(s) have no cookie and will be skipped.</span>` : ''),
      confirmLabel: 'Launch 🚀',
    });
    if (!ok) return;
  }

  if (!withCookie.length) {
    toast('None of the target accounts have a cookie', 'err');
    return;
  }

  state.launching = true;
  state.queueStop = false;
  state.queueLog = [];
  render();
  showProgress(`0/${withCookie.length}`);
  logQueue('queue', 'run', `${withCookie.length} account(s) → ${place.name}${jp.jobId ? ' [specific server]' : ''}${jp.linkCode ? ' [private server]' : ''}`);
  logQueue('hint', '', 'approve the “Open Roblox?” prompt — tick Always allow to streamline');

  const delay = Math.max(1, Number(store.vault.settings.launchDelay) || 3);
  let ok = 0;
  let fail = 0;
  let stopped = false;
  for (let i = 0; i < withCookie.length; i++) {
    if (state.queueStop) {
      stopped = true;
      logQueue('stop', 'err', `⏹ stopped — ${withCookie.length - i} account(s) skipped`);
      break;
    }
    const acc = withCookie[i];
    logQueue(acc.username, 'run', 'requesting login ticket…');
    try {
      const res = await api.getTicket({
        cookie: acc.cookie,
        placeId: place.placeId,
        jobId: jp.jobId || null,
        linkCode: jp.linkCode || null,
        accessCode: jp.accessCode || null,
      });
      openProtocol(res.link);
      ok++;
      logQueue(acc.username, 'ok', 'launched ✓');
      store.markUsed(acc.id);
    } catch (ex) {
      fail++;
      logQueue(acc.username, 'err', ex.message);
    }
    showProgress(`${i + 1}/${withCookie.length}`);
    if (i < withCookie.length - 1 && !state.queueStop) await sleep(delay * 1000);
  }

  store.touchRecents(place);
  state.launching = false;
  state.queueStop = false;
  hideProgress();
  render();
  if (stopped) {
    logQueue('done', 'run', `stopped — ${ok} launched, ${withCookie.length - ok - fail} skipped`);
    toast(`Queue stopped — ${ok} launched`, 'warn');
  } else {
    logQueue('done', fail ? 'run' : 'ok', `${ok} launched${fail ? `, ${fail} failed` : ''}`);
    toast(
      fail ? `Launched ${ok}, ${fail} failed — check the log` : `Launched ${ok} account${ok === 1 ? '' : 's'} 🚀`,
      fail ? 'warn' : 'ok'
    );
  }
}

function quickLaunch() {
  const place = state.currentPlace;
  if (!place?.placeId) {
    toast('Load a Place ID first', 'warn');
    return;
  }
  const jp = jobParams();
  if (jp.__invalid) return;
  let link = `roblox://experiences/start?placeId=${encodeURIComponent(place.placeId)}`;
  if (jp.jobId) link += `&gameInstanceId=${encodeURIComponent(jp.jobId)}`;
  openProtocol(link);
  store.touchRecents(place);
  toast('Opening Roblox — joins as your signed-in app session', 'ok');
}

async function copyLaunchLinkFor(acc) {
  const place = state.currentPlace || store.prefs.lastPlace;
  if (!place?.placeId) {
    toast('Load a Place ID first', 'warn');
    return;
  }
  const ok = await confirmDialog({
    title: '⚠ Share launch link?',
    message:
      'This link embeds a <b>single-use login ticket for ' +
      esc(acc.username) +
      '</b>. Whoever opens it while it is valid can join a game <b>as that account</b> from their own computer. Never make links when someone asks you to “verify”, “join my server”, or “test something”. Links expire within about a minute.',
    confirmLabel: 'Create link',
    danger: true,
  });
  if (!ok) return;
  try {
    const jp = jobParams();
    const res = await api.getTicket({
      cookie: acc.cookie,
      placeId: place.placeId,
      jobId: jp.jobId || null,
      linkCode: jp.linkCode || null,
      accessCode: jp.accessCode || null,
    });
    copyText(res.link, 'Launch link copied — expires in ~1 minute', clearMs());
    notify('sensitive', '🚀 Launch link created', `\`${acc.username}\` → ${place.name} — single-use ticket in clipboard.`, COLORS.warn);
    store.markUsed(acc.id);
  } catch (ex) {
    toast(ex.message, 'err');
  }
}

/* ================================================================
   Servers view
   ================================================================ */
function renderServers(root) {
  const place = state.currentPlace;
  const s = state.servers;
  const samePlace = s.placeId === place?.placeId;

  if (!place) {
    root.innerHTML = `
      <div class="panel">
        <h3>📡 Server Browser</h3>
        <div class="id-row">
          <label class="field grow" style="margin:0"><span>Place ID</span>
            <input type="text" id="srv-place" placeholder="Load a game first — or type a Place ID here" value="${esc(state.placeDraft)}" />
          </label>
          <button class="btn primary" data-act="srv-load">Load servers</button>
        </div>
        <p class="muted mt">The server browser shows public servers for a place — player counts, FPS, ping — and lets you push your selected accounts straight into one of them.</p>
      </div>`;
    return;
  }

  const rows = samePlace ? s.rows : [];
  root.innerHTML = `
    <div class="panel">
      <h3>📡 ${esc(place.name)} <span class="spacer"></span>
        <span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0">Place ${esc(place.placeId)}</span>
      </h3>
      <div class="toolbar" style="margin-bottom:12px">
        <button class="btn sm primary" data-act="srv-refresh" ${s.loading ? 'disabled' : ''}>${s.loading ? 'Loading…' : '↻ Refresh'}</button>
        <button class="btn sm" data-act="srv-smallest" ${!rows.length ? 'disabled' : ''}>Join smallest server</button>
        <button class="btn sm" data-act="srv-random" ${!rows.length ? 'disabled' : ''} title="Join a randomly picked server from the loaded list">🎲 Random server</button>
        <div class="spacer"></div>
        <select data-act="srv-order">
          <option value="Asc" ${s.order === 'Asc' ? 'selected' : ''}>Smallest first</option>
          <option value="Desc" ${s.order === 'Desc' ? 'selected' : ''}>Biggest first</option>
        </select>
        <button class="btn sm" data-act="change-place">Change game</button>
      </div>
      ${
        rows.length
          ? `<table class="srv-table">
              <thead><tr><th>#</th><th>Players</th><th>FPS</th><th>Ping</th><th>Server ID</th><th class="right">Actions</th></tr></thead>
              <tbody>${rows
                .map((r, i) => {
                  const pct = r.maxPlayers ? Math.round((r.playing / r.maxPlayers) * 100) : 0;
                  return `<tr>
                    <td class="muted">${i + 1}</td>
                    <td><span class="bar-players"><i style="width:${pct}%"></i></span><b>${r.playing}</b> / ${r.maxPlayers}</td>
                    <td>${r.fps != null ? Math.round(r.fps) : '—'}</td>
                    <td>${r.ping != null ? Math.round(r.ping) + ' ms' : '—'}</td>
                    <td class="srv-id" title="${esc(r.id)}">${esc(r.id.slice(0, 8))}…</td>
                    <td class="right">
                      <button class="btn sm primary" data-act="srv-join" data-job="${esc(r.id)}">Join</button>
                      <button class="btn sm" data-act="srv-copy" data-job="${esc(r.id)}">Copy ID</button>
                    </td>
                  </tr>`;
                })
                .join('')}</tbody>
            </table>
            <div class="pager">
              <button class="btn sm" data-act="srv-prev" ${s.stack.length ? '' : 'disabled'}>← Prev</button>
              <span class="muted" style="font-size:12.5px">${rows.length} servers${s.cursor ? ' · more available' : ''}</span>
              <button class="btn sm" data-act="srv-next" ${s.cursor ? '' : 'disabled'}>Next →</button>
            </div>`
          : `<div class="empty-note">${s.loading ? 'Loading servers…' : 'No servers loaded yet — hit Refresh.'}</div>
             <div class="callout info" style="font-size:12.5px">Join targets the selected account(s) (or your first account with a cookie). Public-server lists are paginated by Roblox — use Next to page through.</div>`
      }
    </div>`;
}

async function fetchServers({ append = false, cursor = '' } = {}) {
  const place = state.currentPlace;
  if (!place) return;
  const s = state.servers;
  s.loading = true;
  if (state.route === 'servers') renderServers($('#view'));
  try {
    const data = await api.getServers({ placeId: place.placeId, cursor, limit: 50, sortOrder: s.order });
    if (append) s.rows = s.rows.concat(data.servers);
    else s.rows = data.servers;
    s.cursor = data.nextPageCursor;
    s.placeId = place.placeId;
    if (!append) s.stack = [];
  } catch (ex) {
    toast(ex.message, 'err');
  } finally {
    s.loading = false;
    if (state.route === 'servers') renderServers($('#view'));
  }
}

/* ================================================================
   Settings view
   ================================================================ */
function renderSettings(root) {
  const v = store.vault;
  const s = v.settings;
  const w = store.prefs.webhook;
  root.innerHTML = `
    <div class="settings-grid">
      <div class="panel">
        <h3>🎨 Appearance</h3>
        <div class="setting-row">
          <div><div class="s-label">Theme</div><div class="s-desc">Dark or light interface.</div></div>
          <div class="s-ctl"><select data-set="theme">
            <option value="dark" ${store.prefs.theme === 'dark' ? 'selected' : ''}>🌙 Dark</option>
            <option value="light" ${store.prefs.theme === 'light' ? 'selected' : ''}>☀️ Light</option>
          </select></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Default account view</div><div class="s-desc">Cards or dense list.</div></div>
          <div class="s-ctl"><select data-set="viewMode">
            <option value="cards" ${state.viewMode === 'cards' ? 'selected' : ''}>▦ Cards</option>
            <option value="list" ${state.viewMode === 'list' ? 'selected' : ''}>☰ List</option>
          </select></div>
        </div>
      </div>

      <div class="panel">
        <h3>🚀 Launching</h3>
        <div class="setting-row">
          <div><div class="s-label">Delay between launches</div><div class="s-desc">Seconds between each account's ticket request. Roblox rate-limits bursts — 3–5s is safe.</div></div>
          <div class="s-ctl"><input type="number" min="1" max="60" data-set="launchDelay" value="${s.launchDelay}" /></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Confirm before launch</div><div class="s-desc">Show the target list before a queue starts.</div></div>
          <div class="s-ctl"><label class="check"><input type="checkbox" data-set="confirmLaunch" ${s.confirmLaunch ? 'checked' : ''} /></label></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Multi Roblox</div><div class="s-desc">Run several Roblox clients at once. This requires a multi-instance setup on your PC and <b>may violate Roblox's terms</b> — the toggle is stored for parity with desktop tools; enable at your own risk.</div></div>
          <div class="s-ctl"><label class="check"><input type="checkbox" data-set="multiRoblox" ${s.multiRoblox ? 'checked' : ''} /></label></div>
        </div>
      </div>

      <div class="panel">
        <h3>🔒 Security</h3>
        <div class="setting-row">
          <div><div class="s-label">Auto-lock</div><div class="s-desc">Lock the vault after inactivity.</div></div>
          <div class="s-ctl"><select data-set="autoLockMins">
            ${[0, 5, 15, 30, 60].map((m) => `<option value="${m}" ${s.autoLockMins === m ? 'selected' : ''}>${m === 0 ? 'Never' : m + ' min'}</option>`).join('')}
          </select></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Change master password</div><div class="s-desc">Re-encrypts the whole vault with a new password.</div></div>
          <div class="s-ctl"><button class="btn sm" data-act="change-pass">Change…</button></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Lock now</div><div class="s-desc">Immediately return to the lock screen.</div></div>
          <div class="s-ctl"><button class="btn sm" data-act="lock-now">🔒 Lock</button></div>
        </div>
      </div>

      <div class="panel">
        <h3>🔔 Discord security alerts</h3>
        <div class="setting-row">
          <div><div class="s-label">Enable alerts</div><div class="s-desc">RoVault posts security events to your Discord channel — you'll know the moment something happens, even from the lock screen.</div></div>
          <div class="s-ctl"><label class="check"><input type="checkbox" data-set="webhookEnabled" ${w.enabled ? 'checked' : ''} /></label></div>
        </div>
        <label class="field"><span>Webhook URL (write-only secret)</span>
          <input type="password" id="wh-url" data-set="webhookUrl" value="${esc(w.url)}" placeholder="https://discord.com/api/webhooks/…" autocomplete="off" spellcheck="false" />
        </label>
        <div class="s-label" style="margin-bottom:8px">Alert categories</div>
        <div class="settings-strip" style="margin-bottom:4px">
          <label class="check setting-inline"><input type="checkbox" data-set="webhookCat" data-cat="security" ${w.cats.security ? 'checked' : ''} /> 🔐 Security — unlocks, exports, password, deletes</label>
          <label class="check setting-inline"><input type="checkbox" data-set="webhookCat" data-cat="accounts" ${w.cats.accounts ? 'checked' : ''} /> 👥 Accounts — added / removed</label>
          <label class="check setting-inline"><input type="checkbox" data-set="webhookCat" data-cat="sensitive" ${w.cats.sensitive ? 'checked' : ''} /> ⚠️ Sensitive — cookie & launch-link copies</label>
        </div>
        <div class="mt" style="display:flex;gap:9px;align-items:center;flex-wrap:wrap">
          <button class="btn sm primary" data-act="webhook-test">Send test alert</button>
          <span class="muted" style="font-size:12px">Stored in browser prefs (not the vault) so lock-screen alerts work. Events never contain cookies, passwords or the webhook URL.</span>
        </div>
      </div>

      <div class="panel">
        <h3>⏱ Automation</h3>
        <div class="setting-row">
          <div><div class="s-label">Cookie auto-refresh</div><div class="s-desc">Re-validates every cookie on an interval, updates Robux/Premium/presence, and fires a 🚨 webhook the moment one expires.</div></div>
          <div class="s-ctl"><select data-set="autoRefreshMins">
            ${[0, 30, 60, 360, 720, 1440].map((m) => `<option value="${m}" ${s.autoRefreshMins === m ? 'selected' : ''}>${m === 0 ? 'Off' : m < 60 ? m + ' min' : m / 60 + ' h'}</option>`).join('')}
          </select></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Clipboard auto-clear</div><div class="s-desc">Sensitive copies (cookies, passwords, launch links) wipe themselves from the clipboard after this long — only if you haven't copied something else.</div></div>
          <div class="s-ctl"><select data-set="clipboardClearSecs">
            ${[0, 15, 30, 60].map((m) => `<option value="${m}" ${s.clipboardClearSecs === m ? 'selected' : ''}>${m === 0 ? 'Never' : m + ' s'}</option>`).join('')}
          </select></div>
        </div>
      </div>

      <div class="panel">
        <h3>📋 Activity log</h3>
        <div class="muted" style="font-size:12px;margin:-4px 0 10px">Last 60 security events on this device — the same events sent to Discord. Titles only, never secrets.</div>
        <div class="queue-log" style="max-height:210px">
          ${
            (store.prefs.activity || []).length
              ? store.prefs.activity
                  .slice(0, 25)
                  .map(
                    (e) =>
                      `<div class="queue-line"><span class="t">${new Date(e.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span class="who">${esc(e.title)}</span></div>`
                  )
                  .join('')
              : '<div class="empty-note">No events yet — unlock, add an account or copy something sensitive.</div>'
          }
        </div>
        <button class="btn sm mt" data-act="activity-clear">Clear log</button>
      </div>

      <div class="panel">
        <h3>🚀 Presets <span class="muted" style="font-weight:400;font-size:12.5px;text-transform:none">— saved workspaces</span></h3>
        <div class="muted" style="margin:-4px 0 10px;font-size:12px">A preset captures the Launch view: game, Job ID, shuffle, delay and target accounts. Load or re-run it any time.</div>
        <div class="setting-row">
          <div><div class="s-label">Save current setup</div><div class="s-desc">Captures whatever the Launch view holds right now.</div></div>
          <div class="s-ctl">
            <input type="text" id="preset-name" placeholder="Preset name…" autocomplete="off" style="width:150px" />
            <button class="btn sm primary" data-act="preset-save">Save</button>
          </div>
        </div>
        <label class="check mt">
          <input type="checkbox" id="offer-preset-toggle" ${store.prefs.offerPresetOnUnlock ? 'checked' : ''} />
          Offer my most-used preset after unlocking
        </label>
        ${
          (store.prefs.presets || []).length
            ? `<div class="queue-log mt" style="max-height:200px">${(store.prefs.presets || [])
                .map(
                  (p) => `<div class="queue-line">
                    <span class="who" style="min-width:110px">${esc(p.name)}</span>
                    <span class="muted" style="flex:1">${p.placeId ? `Place ${esc(String(p.placeId))}` : 'no game'} · ${p.target === 'selection' ? `${(p.accountIds || []).length} selected` : esc(p.target || 'all')} · ${new Date(p.createdAt).toLocaleDateString()}</span>
                    <span style="display:flex;gap:6px">
                      <button class="btn sm" data-act="preset-load" data-id="${esc(p.id)}">Load</button>
                      <button class="btn sm primary" data-act="preset-run" data-id="${esc(p.id)}">Run</button>
                      <button class="btn sm ghost" data-act="preset-delete" data-id="${esc(p.id)}" title="Delete preset">✕</button>
                    </span>
                  </div>`
                )
                .join('')}</div>`
            : '<div class="empty-note">No presets yet — set up the Launch view, then save it here (or hit “💾 Save preset” on the Launch page).</div>'
        }
      </div>

      <div class="panel">
        <h3>💾 Backup & data</h3>
        <div class="setting-row">
          <div><div class="s-label">Export encrypted backup</div><div class="s-desc">Portable vault file — restore with your master password.</div></div>
          <div class="s-ctl"><button class="btn sm" data-act="export-enc">Export</button></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Import backup</div><div class="s-desc">Restore an encrypted RoVault vault file (merge or replace).</div></div>
          <div class="s-ctl"><button class="btn sm" data-act="import-vault">Import…</button></div>
        </div>
        ${(() => {
          const ab = store.autoBackupInfo();
          return `<div class="setting-row">
            <div><div class="s-label">Auto-backups</div><div class="s-desc">${
              ab.count
                ? `${ab.count} snapshot${ab.count > 1 ? 's' : ''} · latest ${new Date(ab.lastAt).toLocaleString()} · keeps last 3, every 30 min while you work`
                : 'No snapshots yet — taken automatically as you work (last 3, encrypted, every 30 min).'
            }</div></div>
            <div class="s-ctl">
              <button class="btn sm" data-act="ab-restore" ${ab.count ? '' : 'disabled'}>Restore latest…</button>
              <button class="btn sm" data-act="ab-download" ${ab.count ? '' : 'disabled'}>Download</button>
              <button class="btn sm ghost" data-act="ab-clear" ${ab.count ? '' : 'disabled'}>Clear</button>
            </div>
          </div>`;
        })()}
        <div class="setting-row">
          <div><div class="s-label">Import accounts from file</div><div class="s-desc">Wizard for RAM/MultiHub JSON, CSV, <code>user:pass</code> lists and cookie lists — preview first, validate cookies after.</div></div>
          <div class="s-ctl"><button class="btn sm" data-act="import-wizard">Wizard…</button></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Export decrypted JSON ⚠</div><div class="s-desc">Readable plaintext — cookies included. Only for migrating off this machine, then delete it.</div></div>
          <div class="s-ctl"><button class="btn sm danger" data-act="export-plain">Export…</button></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label">Remove demo accounts</div><div class="s-desc">Deletes the sample cards from the demo vault.</div></div>
          <div class="s-ctl"><button class="btn sm" data-act="clear-demo">Remove</button></div>
        </div>
        <div class="setting-row">
          <div><div class="s-label" style="color:var(--red)">Delete everything</div><div class="s-desc">Erases the vault from this browser. No recovery without a backup file.</div></div>
          <div class="s-ctl"><button class="btn sm danger" data-act="delete-all">Delete…</button></div>
        </div>
      </div>

      <div class="panel">
        <h3>ℹ️ About</h3>
        <p class="muted" style="margin-top:0;font-size:13px;line-height:1.7">
          <b style="color:var(--text)">RoVault v1.3.0</b> — Roblox Account Manager, Web Edition<br/>
          An open-source-style local tool inspired by
          <a href="https://github.com/ic3w0lf22/Roblox-Account-Manager" target="_blank" rel="noopener" style="color:var(--accent)">Roblox Account Manager</a>
          (ic3w0lf22) and
          <a href="https://github.com/Roblox-MultiHub/Roblox-MultiHub" target="_blank" rel="noopener" style="color:var(--accent)">Roblox MultiHub</a>.
          Not affiliated with or endorsed by Roblox Corporation.<br/><br/>
          🔐 Your vault is encrypted with AES-256-GCM (PBKDF2, 250k rounds) and stored only in this browser.
          Cookies are sent only to Roblox itself, via the local server.
        </p>
      </div>
    </div>`;
}

async function changePasswordModal() {
  const body = document.createElement('div');
  body.innerHTML = `
    <label class="field"><span>Current password</span><input type="password" id="cp-old" autocomplete="off" /></label>
    <label class="field"><span>New password</span><input type="password" id="cp-new" autocomplete="new-password" /></label>
    <label class="field"><span>Confirm new password</span><input type="password" id="cp-new2" autocomplete="new-password" /></label>
    <div class="form-error hidden" id="cp-err"></div>`;
  openModal({
    title: 'Change master password',
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Change password',
        primary: true,
        onClick: async (close) => {
          const err = body.querySelector('#cp-err');
          err.classList.add('hidden');
          const oldP = body.querySelector('#cp-old').value;
          const n1 = body.querySelector('#cp-new').value;
          const n2 = body.querySelector('#cp-new2').value;
          if (n1.length < 4) {
            err.textContent = 'New password must be at least 4 characters.';
            err.classList.remove('hidden');
            return false;
          }
          if (n1 !== n2) {
            err.textContent = 'New passwords do not match.';
            err.classList.remove('hidden');
            return false;
          }
          try {
            await store.changePassword(oldP, n1);
            close();
            notify('security', 'Master password changed', 'Vault re-encrypted with the new password.', COLORS.ok);
            toast('Master password changed', 'ok');
          } catch (ex) {
            err.textContent = ex.message;
            err.classList.remove('hidden');
            return false;
          }
        },
      },
    ],
  });
}

async function deleteAllModal() {
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="callout danger">This erases every account, cookie and setting stored in this browser. There is <b>no undo</b>.</div>
    <label class="field"><span>Type DELETE to confirm</span><input type="text" id="da-confirm" placeholder="DELETE" autocomplete="off" /></label>`;
  openModal({
    title: 'Delete entire vault',
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Delete everything',
        danger: true,
        onClick: async (close) => {
          if (body.querySelector('#da-confirm').value !== 'DELETE') {
            toast('Type DELETE exactly to confirm', 'warn');
            return false;
          }
          await notify('security', '🗑 Vault deleted', 'Everything erased from this browser via Settings.', COLORS.bad);
          store.wipeEverything();
          close();
          showLock('create');
          toast('Vault deleted', 'warn');
        },
      },
    ],
  });
}

function moveGroupModal(ids) {
  if (!ids.length) return;
  const body = document.createElement('div');
  body.innerHTML = `
    <p class="muted" style="margin-top:0">Move ${ids.length} account${ids.length > 1 ? 's' : ''} to:</p>
    ${groupSelectHTML('', 'mv-group')}`;
  openModal({
    title: 'Move to group',
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Move',
        primary: true,
        onClick: (close) => {
          const g = pickGroup(body.querySelector('#mv-group'));
          if (g === null) {
            toast('Cancelled', 'warn', 1500);
            return false;
          }
          for (const id of ids) store.updateAccount(id, { group: g });
          close();
          render();
          toast(`Moved to ${g || 'Ungrouped'}`, 'ok');
        },
      },
    ],
  });
}

function newGroupModal() {
  const body = document.createElement('div');
  body.innerHTML = `
    <label class="field"><span>Group name</span><input type="text" id="ng-name" placeholder="e.g. Main" maxlength="40" /></label>
    <div class="muted" style="font-size:12.5px">Tip: start the name with a number (e.g. <code>1Main</code>) to control sort order in other tools.</div>`;
  openModal({
    title: 'New group',
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Create',
        primary: true,
        onClick: (close) => {
          const name = body.querySelector('#ng-name').value.trim();
          if (!name) return false;
          const g = store.addGroup(name);
          if (!g) {
            toast('That group already exists', 'warn');
            return false;
          }
          close();
          render();
          toast(`Group “${esc(name)}” created`, 'ok');
        },
      },
    ],
  });
}

/* ================================================================
   Help view
   ================================================================ */
function renderHelp(root) {
  root.innerHTML = `
  <div class="help-section">
    <h2>🚀 Getting started</h2>
    <ol>
      <li><b>Create your vault</b> with a master password. Everything after that is encrypted with it — <b>there is no password recovery</b>, so export a backup (Settings → Backup) once you've added accounts.</li>
      <li><b>Add accounts.</b> The most reliable way is pasting each account's <code>.ROBLOSECURITY</code> cookie (sign in at roblox.com → F12 → Application → Cookies → <code>.roblox.com</code>). You can also add by username first and attach cookies later, or bulk-import <code>user:password</code> lines.</li>
      <li><b>Organize</b> accounts into groups, give them aliases and notes, star your favorites.</li>
      <li><b>Launch:</b> enter a game's Place ID (the number in its URL), pick target accounts, hit <i>Launch as account(s)</i>. Add a Job ID or paste a private-server link to land in one specific server.</li>
      <li><b>Servers tab</b> lists public servers — join the smallest one, or push your whole selection into a chosen server.</li>
    </ol>

    <div class="callout danger">
      <b>⚠️ Security rules — read these</b><br/>
      • A <code>.ROBLOSECURITY</code> cookie <b>is a full login</b>. Never paste yours into a website, chat, form, or “verification” bot — and never accept a cookie from someone else.<br/>
      • <b>Never generate a launch link when someone asks you to.</b> The original project's README warns: links can be used to join games using your account. If a stranger asks for a “join link”, “rbx-player link” or “auth thing”, say no.<br/>
      • Turn on <b>2-Step Verification</b> and a verified email on every account you store here.<br/>
      • Only store accounts <b>you own</b>. Roblox doesn't encourage account sharing.<br/>
      • Back up with the <i>encrypted</i> export. Treat any decrypted export like a password list.
    </div>

    <h2>⚖️ Fair use</h2>
    <div class="callout warn">
      Running multiple Roblox clients and automating input can be treated as abusive by Roblox and <b>may get accounts moderated</b>. Multi Roblox, anti-AFK and macro features exist in desktop tools (like the ones this project is inspired by); enabling multi-instance is your call and your risk. Use your own accounts, keep launches gentle (the default 3s delay exists because Roblox rate-limits authentication), and expect things to break when Roblox changes the client.
    </div>

    <h2>🧩 Feature reference</h2>
    <table class="feat-table">
      <tr><th>Feature</th><th>Where</th></tr>
      <tr><td>Add via cookie / username / user:pass</td><td>Accounts → ＋ Add account</td></tr>
      <tr><td>Groups, aliases, notes, favorites</td><td>Sidebar + card menus</td></tr>
      <tr><td>Cookie validation & presence (online / in game)</td><td>🔄 Refresh status</td></tr>
      <tr><td>Launch by Place ID, Job ID, private-server link</td><td>Launch tab</td></tr>
      <tr><td>Shuffle Job ID (random server per launch)</td><td>Launch → toggle next to Job ID</td></tr>
      <tr><td>Launch queue with configurable delay</td><td>Launch → Settings strip</td></tr>
      <tr><td>Server browser (players / FPS / ping)</td><td>Servers tab</td></tr>
      <tr><td>Recent + favorite games</td><td>Launch tab chips</td></tr>
      <tr><td>Per-account saved Place/Job IDs</td><td>Edit account</td></tr>
      <tr><td>Copy cookie / password / user:pass / launch link</td><td>Right-click a card</td></tr>
      <tr><td>Encrypted vault, backups, auto-lock, change password</td><td>Settings</td></tr>
      <tr><td>Discord security alerts (unlocks, failed unlocks, exports, copies)</td><td>Settings → Discord security alerts</td></tr>
      <tr><td>Cookie auto-refresh on an interval + expiry alerts</td><td>Settings → Automation</td></tr>
      <tr><td>Manual sort — drag cards to arrange your own order</td><td>Accounts → Sort → Manual order</td></tr>
      <tr><td>Account badges: 💰 Robux, ⭐ Premium, account age (refresh with status)</td><td>Accounts → 🔄 Refresh status</td></tr>
      <tr><td>Clipboard auto-clear for cookies/passwords/launch links</td><td>Settings → Automation</td></tr>
      <tr><td>In-app activity log (mirrors Discord alerts)</td><td>Settings → Activity log</td></tr>
      <tr><td>Import wizard — RAM/MultiHub JSON, CSV, user:pass, cookie lists</td><td>Accounts → Add → File · or Settings</td></tr>
      <tr><td>Command palette — jump anywhere, run any action</td><td><code>Ctrl+K</code> or the ⌘ button</td></tr>
      <tr><td>Installable app + offline shell (PWA)</td><td>Browser install prompt / manifest</td></tr>
      <tr><td>Startup check — reports which cookies got signed out</td><td>Runs automatically after every unlock</td></tr>
      <tr><td>Launch all / ⏹ Stop all — queue control</td><td>Launch page → Actions</td></tr>
      <tr><td>🎲 Random server · 👥 Follow a player</td><td>Server browser · Launch page</td></tr>
      <tr><td>Presets — save/restore a whole launch workspace</td><td>Launch → 💾 Save preset · Settings → Presets</td></tr>
      <tr><td>Auto-backups — rotating encrypted snapshots (keeps 3)</td><td>Settings → Backup &amp; data</td></tr>
      <tr><td>Local HTTP API</td><td>This server — see README</td></tr>
    </table>

    <h2>❓ FAQ</h2>
    <p><b>“Cookie rejected — this account is signed out”?</b> Roblox expired or revoked it. Open the account in a normal browser, log in again, and paste a fresh cookie via Edit.</p>
    <p><b>429 / rate limited?</b> Roblox throttles authentication bursts. Wait a minute, and raise the launch delay (Settings → Launching).</p>
    <p><b>Nothing happens when I launch?</b> Approve the browser's “Open Roblox?” prompt — tick <i>Always allow</i>. If your Roblox app isn't installed or is outdated, the link does nothing.</p>
    <p><b>Can I run several clients at once?</b> Not from a browser alone — that needs a multi-instance setup on the desktop (see the Fair use note). This tool queues launches; the Roblox app decides how many clients open.</p>
    <p><b>Where is my data?</b> Encrypted in this browser's local storage (localStorage), on this machine only. The local server proxies Roblox API calls and never stores your cookies.</p>
    <p><b>Lost the vault?</b> Only a backup file can restore it — the encryption is real, and that's the point.</p>

    <h2> Credits</h2>
    <p>
      Feature set inspired by <a href="https://github.com/ic3w0lf22/Roblox-Account-Manager" target="_blank" rel="noopener" style="color:var(--accent)">Roblox Account Manager</a> by ic3w0lf22 (archived) and
      <a href="https://github.com/Roblox-MultiHub/Roblox-MultiHub" target="_blank" rel="noopener" style="color:var(--accent)">Roblox MultiHub</a>.
      Not affiliated with Roblox Corporation. Use at your own risk.
    </p>
  </div>`;
}

/* ================================================================
   View event delegation
   ================================================================ */
function bindViewEvents() {
  const view = $('#view');

  view.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const id = el.dataset.id;

    switch (act) {
      case 'toggle-select':
        if (e.target.closest('button, input, select, a')) break;
        toggleSelect(id);
        break;
      case 'fav': {
        e.stopPropagation();
        const a = store.getAccount(id);
        store.updateAccount(id, { favorite: !a.favorite });
        render();
        break;
      }
      case 'edit':
        e.stopPropagation();
        openEditModal(id);
        break;
      case 'menu': {
        e.stopPropagation();
        const r = el.getBoundingClientRect();
        accountMenu(r.left, r.bottom + 4, id);
        break;
      }
      case 'filter-group':
        e.stopPropagation();
        state.groupFilter = el.dataset.group;
        render();
        break;
      case 'group-filter': {
        const g = el.dataset.group;
        state.groupFilter = g === '' ? null : g;
        state.selection.clear();
        if (state.route !== 'accounts') location.hash = '#/accounts';
        render();
        break;
      }
      case 'select-all':
        for (const a of filteredAccounts()) state.selection.add(a.id);
        if (state.target === 'all') state.target = 'selection';
        render();
        break;
      case 'select-none':
        state.selection.clear();
        state.target = 'all';
        render();
        break;
      case 'refresh-status':
        refreshStatus([...state.selection].length ? [...state.selection] : filteredAccounts().map((a) => a.id));
        break;
      case 'toggle-view':
        state.viewMode = state.viewMode === 'cards' ? 'list' : 'cards';
        store.prefs.view = state.viewMode;
        store.savePrefs();
        render();
        break;
      case 'add-cookie': openAddModal('cookie'); break;
      case 'add-username': openAddModal('username'); break;
      case 'add-bulk': openAddModal('bulk'); break;
      case 'import-wizard': openImportWizard(); break;
      case 'wizard-from-add':
        el.closest('.modal-overlay')?.remove();
        openImportWizard();
        break;
      case 'load-demo': {
        const ok = await confirmDialog({
          title: 'Load demo accounts?',
          message: 'Adds six sample cards (no cookies) so you can explore the UI. Remove them anytime from Settings.',
          confirmLabel: 'Load demo',
        });
        if (!ok) break;
        const names = ['PixelGrinder', 'TradeKing_2013', 'AFKfarmerJoe', 'VaultAltOne', 'BuilderBuddy', 'NoobSlayer9000'];
        const groups = ['Main', 'Trading', 'Alts', 'Alts', 'Main', ''];
        const now = Date.now();
        names.forEach((n, i) => {
          if (store.vault.accounts.some((a) => a.username === n)) return;
          const acc = store.addAccount({ username: n, group: groups[i], demo: true });
          acc.lastUsedAt = now - (i + 1) * 86_400_000;
          acc.createdAt = now - 40 * 86_400_000;
        });
        store.saveSoon();
        render();
        toast('Demo accounts added', 'ok');
        break;
      }

      /* launch view */
      case 'resolve-place': {
        const input = $('#place-input') || $('#srv-place');
        resolvePlace(input?.value || state.placeDraft);
        break;
      }
      case 'change-place':
        state.currentPlace = null;
        state.placeDraft = '';
        state.servers.rows = [];
        state.servers.placeId = null;
        store.prefs.lastPlace = null;
        store.savePrefs();
        render();
        break;
      case 'toggle-fav': {
        if (!state.currentPlace) break;
        const added = store.toggleFavoritePlace(state.currentPlace);
        render();
        toast(added ? 'Added to favorites ★' : 'Removed from favorites', 'ok', 1800);
        break;
      }
      case 'pick-place':
        resolvePlace(el.dataset.place);
        if (state.route !== 'launch' && el.closest('.chips-row')) location.hash = '#/launch';
        break;
      case 'parse-link': {
        const text = prompt('Paste a game URL, private-server link, Job ID, or vip:CODE:');
        if (!text) break;
        const p = parseJoinLink(text);
        if (p.placeId) resolvePlace(p.placeId);
        if (p.jobId) state.jobDraft = p.jobId;
        else if (p.linkCode) state.jobDraft = `vip:${p.linkCode}`;
        render();
        toast('Link parsed', 'ok', 1800);
        break;
      }
      case 'launch':
        runLaunchQueue();
        break;
      case 'launch-all':
        state.target = 'all';
        render();
        runLaunchQueue();
        break;
      case 'stop-queue':
        state.queueStop = true;
        logQueue('stop', 'run', 'stopping after the current account…');
        toast('Stopping after the current launch…', 'warn', 2500);
        break;
      case 'preset-save-launch':
        openPresetSaveModal();
        break;
      case 'follow-player': {
        const fname = ($('#follow-name')?.value || '').trim();
        if (!fname) {
          toast('Enter the Roblox username to follow', 'warn');
          break;
        }
        const withCookie = store.vault.accounts.filter((a) => a.cookie);
        if (!withCookie.length) {
          toast('Add an account with a cookie first — presence lookups need one', 'err');
          break;
        }
        showProgress(`Looking up ${fname}…`);
        try {
          const { users } = await api.lookupUsernames([fname]);
          const hit = (users || []).find(
            (u) => (u.name || '').toLowerCase() === fname.toLowerCase()
          ) || users?.[0];
          if (!hit) {
            hideProgress();
            toast(`No Roblox user named “${esc(fname)}”`, 'err');
            break;
          }
          const p = await api.getPresence(withCookie[0].cookie, [hit.id]);
          const pres = p?.userPresence?.[0] || p?.userPresences?.[0];
          const placeId = pres?.placeId || pres?.rootPlaceId;
          if (!placeId) {
            hideProgress();
            toast(`${esc(hit.name)} isn't in a game right now`, 'warn');
            break;
          }
          state.placeDraft = String(placeId);
          const pl = await api.getPlace(placeId);
          state.currentPlace = pl;
          store.prefs.lastPlace = pl;
          store.savePrefs();
          state.jobDraft = '';
          state.shuffle = false;
          state.servers = { rows: [], cursor: null, stack: [], loading: false, order: state.servers.order, placeId: null };
          hideProgress();
          render();
          toast(
            `Following <b>${esc(hit.name)}</b> — they're in <b>${esc(pl.name)}</b>. Load servers to see the list.`,
            'ok',
            5500
          );
          logActivity('accounts', '👥 Follow-a-player', `${hit.name} → ${pl.name}`);
        } catch (ex) {
          hideProgress();
          toast(ex.message || 'Player lookup failed', 'err');
        }
        break;
      }
      case 'quick-launch':
        quickLaunch();
        break;
      case 'copy-link': {
        const targets = targetAccounts().filter((a) => a.cookie);
        if (!targets.length) {
          toast('No target account with a cookie', 'warn');
          break;
        }
        copyLaunchLinkFor(targets[0]);
        break;
      }
      case 'save-to-accounts': {
        if (!state.currentPlace) {
          toast('Load a place first', 'warn');
          break;
        }
        const targets = targetAccounts();
        const jp = jobParams();
        for (const a of targets) {
          store.updateAccount(a.id, {
            savedPlaceId: state.currentPlace.placeId,
            savedJobId: jp.jobId || '',
          });
        }
        render();
        toast(`Saved place to ${targets.length} account${targets.length === 1 ? '' : 's'}`, 'ok');
        break;
      }

      /* servers view */
      case 'srv-load': {
        const input = $('#srv-place');
        const val = input?.value || state.placeDraft;
        await resolvePlace(val);
        if (state.currentPlace) fetchServers();
        break;
      }
      case 'srv-refresh':
        fetchServers();
        break;
      case 'srv-next':
        if (state.servers.cursor) {
          state.servers.stack.push(state.servers.cursor);
          fetchServers({ append: true, cursor: state.servers.cursor });
        }
        break;
      case 'srv-prev': {
        const prev = state.servers.stack.pop();
        if (prev !== undefined) fetchServers({ cursor: prev });
        else fetchServers();
        break;
      }
      case 'srv-join': {
        const job = el.dataset.job;
        const targets = targetAccounts().filter((a) => a.cookie);
        if (!targets.length) {
          toast('Select an account with a cookie first', 'warn');
          break;
        }
        if (state.target !== 'selection' || state.selection.size === 1) {
          runLaunchQueue({ jobId: job });
        } else {
          runLaunchQueue({ jobId: job });
        }
        break;
      }
      case 'srv-copy':
        copyText(el.dataset.job, 'Server ID copied');
        break;
      case 'srv-smallest': {
        const smallest = [...state.servers.rows].sort((a, b) => a.playing - b.playing)[0];
        if (!smallest) break;
        runLaunchQueue({ jobId: smallest.id });
        break;
      }
      case 'srv-random': {
        const rows = state.servers.rows;
        if (!rows.length) {
          toast('Load servers first — hit Refresh', 'warn');
          break;
        }
        const pick = rows[Math.floor(Math.random() * rows.length)];
        logQueue('random', 'run', `picked server ${pick.id.slice(0, 8)}… (${pick.playing}/${pick.maxPlayers})`);
        runLaunchQueue({ jobId: pick.id });
        break;
      }

      /* settings actions */
      case 'change-pass': changePasswordModal(); break;
      case 'lock-now': doLock(); break;
      case 'webhook-test': {
        const url = ($('#wh-url')?.value || '').trim();
        store.prefs.webhook.url = url;
        store.savePrefs();
        if (!url) {
          toast('Paste your Discord webhook URL first', 'warn');
          break;
        }
        el.disabled = true;
        try {
          await api.notifyDiscord(url, {
            title: '✅ RoVault test alert',
            description:
              'Security logging is working. Failed unlocks, exports, password changes and sensitive copies will show up here.',
            color: COLORS.ok,
            timestamp: new Date().toISOString(),
            footer: { text: 'RoVault · test' },
          });
          toast('Test alert sent to Discord ✓', 'ok');
        } catch (ex) {
          toast(ex.message, 'err');
        } finally {
          el.disabled = false;
        }
        break;
      }
      case 'export-enc': {
        const fname = `rovault-backup-${new Date().toISOString().slice(0, 10)}.json`;
        const blob = await store.exportVaultBlob();
        download(fname, blob);
        notify('sensitive', '💾 Encrypted backup exported', fname, COLORS.info);
        toast('Encrypted backup downloaded', 'ok');
        break;
      }
      case 'import-vault':
        $('#vault-file-input').click();
        break;
      case 'export-plain': {
        const ok1 = await confirmDialog({
          title: 'Export decrypted vault?',
          message:
            'The file will contain <b>every cookie and password in plain text</b>. Anyone who opens it owns your accounts. Export only to migrate, then delete the file.',
          confirmLabel: 'I understand — export',
          danger: true,
        });
        if (!ok1) break;
        const ok2 = await confirmDialog({
          title: 'Last chance',
          message: 'Really write a plaintext password list to your downloads folder?',
          confirmLabel: 'Export plaintext',
          danger: true,
        });
        if (!ok2) break;
        download(`rovault-PLAINTEXT-${new Date().toISOString().slice(0, 10)}.json`, await store.exportPlain());
        notify('sensitive', '⚠ Plaintext vault exported', 'File contains every cookie + password in plain text — delete it when done.', COLORS.bad);
        toast('Plaintext export downloaded — delete it when done', 'warn', 5000);
        break;
      }
      case 'clear-demo': {
        const n = store.removeDemoAccounts();
        render();
        toast(n ? `Removed ${n} demo account${n > 1 ? 's' : ''}` : 'No demo accounts found', n ? 'ok' : 'warn');
        break;
      }
      case 'delete-all': deleteAllModal(); break;
      case 'activity-clear':
        store.prefs.activity = [];
        store.savePrefs();
        render();
        toast('Activity log cleared', 'ok', 1600);
        break;

      /* presets (v1.3.0) */
      case 'preset-save': {
        const input = $('#preset-name');
        const name = (input?.value || '').trim();
        if (!name) {
          toast('Name the preset first', 'warn');
          break;
        }
        capturePreset(name);
        break;
      }
      case 'preset-load': {
        const p = (store.prefs.presets || []).find((x) => x.id === el.dataset.id);
        if (p) loadPreset(p);
        break;
      }
      case 'preset-run': {
        const p = (store.prefs.presets || []).find((x) => x.id === el.dataset.id);
        if (p) loadPreset(p, { run: true });
        break;
      }
      case 'preset-delete': {
        store.prefs.presets = (store.prefs.presets || []).filter((x) => x.id !== el.dataset.id);
        store.savePrefs();
        render();
        toast('Preset deleted', 'ok', 1600);
        break;
      }

      /* auto-backups (v1.3.0) */
      case 'ab-restore': {
        const slots = store.listAutoBackups();
        if (!slots.length) {
          toast('No auto-backups yet', 'warn');
          break;
        }
        importFlow(slots[0].blob);
        break;
      }
      case 'ab-download': {
        const slots = store.listAutoBackups();
        if (!slots.length) {
          toast('No auto-backups yet', 'warn');
          break;
        }
        download(
          `rovault-autobackup-${new Date(slots[0].ts).toISOString().slice(0, 16).replace(':', '')}.json`,
          slots[0].blob
        );
        notify('sensitive', '💾 Auto-backup downloaded', 'Encrypted snapshot exported to downloads.', COLORS.info);
        toast('Auto-backup downloaded', 'ok');
        break;
      }
      case 'ab-clear': {
        const ok = await confirmDialog({
          title: 'Clear auto-backups?',
          message: 'Deletes the locally stored snapshots. Your main vault is untouched — manual exports stay wherever you saved them.',
          confirmLabel: 'Clear snapshots',
          danger: true,
        });
        if (!ok) break;
        store.clearAutoBackups();
        render();
        toast('Auto-backups cleared', 'ok', 1800);
        break;
      }
    }
  });

  /* change / input events */
  view.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.act === 'set-sort') {
      state.sort = el.value;
      store.prefs.sort = el.value;
      store.savePrefs();
      renderAccounts($('#view'));
      return;
    }
    if (el.dataset.act === 'srv-order') {
      state.servers.order = el.value;
      fetchServers();
      return;
    }
    if (el.id === 'target-select') {
      state.target = el.value;
      return;
    }
    if (el.id === 'shuffle-toggle') {
      state.shuffle = el.checked;
      return;
    }
    if (el.id === 'multi-toggle') {
      store.vault.settings.multiRoblox = el.checked;
      store.saveSoon();
      render();
      if (el.checked) {
        toast('Multi Roblox stored as ON — running several clients needs a desktop multi-instance setup and may break Roblox rules', 'warn', 6000);
      }
      return;
    }
    if (el.id === 'offer-preset-toggle') {
      store.prefs.offerPresetOnUnlock = el.checked;
      store.savePrefs();
      toast(el.checked ? 'Preset offer enabled after unlock' : 'Preset offer disabled', 'ok', 2200);
      return;
    }
    const set = el.dataset.set;
    if (set) {
      const v = store.vault;
      if (set === 'theme') applyTheme(el.value);
      else if (set === 'viewMode') {
        state.viewMode = el.value;
        store.prefs.view = el.value;
        store.savePrefs();
      } else if (set === 'launchDelay') v.settings.launchDelay = Math.min(60, Math.max(1, Number(el.value) || 3));
      else if (set === 'confirmLaunch') v.settings.confirmLaunch = el.checked;
      else if (set === 'multiRoblox') v.settings.multiRoblox = el.checked;
      else if (set === 'autoLockMins') {
        v.settings.autoLockMins = Number(el.value) || 0;
        resetAutoLock();
      } else if (set === 'webhookEnabled') {
        store.prefs.webhook.enabled = el.checked;
        store.savePrefs();
        return;
      } else if (set === 'webhookUrl') {
        store.prefs.webhook.url = el.value.trim();
        store.savePrefs();
        return;
      } else if (set === 'webhookCat') {
        store.prefs.webhook.cats[el.dataset.cat] = el.checked;
        store.savePrefs();
        return;
      } else if (set === 'autoRefreshMins') {
        v.settings.autoRefreshMins = Number(el.value) || 0;
        store.prefs.autoRefreshAt = Date.now(); // restart the interval on change
        store.savePrefs();
      } else if (set === 'clipboardClearSecs') {
        v.settings.clipboardClearSecs = Number(el.value) || 0;
      }
      store.saveSoon();
      if (set === 'multiRoblox') renderSettings($('#view'));
    }
  });

  view.addEventListener('input', (e) => {
    const el = e.target;
    if (el.id === 'place-input') state.placeDraft = el.value;
    if (el.id === 'job-input') state.jobDraft = el.value;
    if (el.id === 'srv-place') state.placeDraft = el.value;
    if (el.id === 'delay-input') {
      store.vault.settings.launchDelay = Math.min(60, Math.max(1, Number(el.value) || 3));
      store.saveSoon();
    }
  });

  view.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.target.id === 'place-input' || e.target.id === 'srv-place') {
      e.preventDefault();
      resolvePlace(e.target.value);
    }
  });

  /* context menu on cards */
  view.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('[data-acct]');
    if (!card) return;
    e.preventDefault();
    accountMenu(e.clientX, e.clientY, card.dataset.id);
  });

  /* drag-and-drop reordering (manual sort, v1.1.0) */
  view.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.acct-card[draggable="true"]');
    if (!card) return;
    state.dragId = card.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', card.dataset.id);
  });
  view.addEventListener('dragover', (e) => {
    if (!state.dragId) return;
    const card = e.target.closest('.acct-card');
    if (!card || card.dataset.id === state.dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    $$('.acct-card.drag-over').forEach((c) => c.classList.remove('drag-over'));
    card.classList.add('drag-over');
  });
  view.addEventListener('dragleave', (e) => {
    const c = e.target.closest?.('.acct-card');
    if (c) c.classList.remove('drag-over');
  });
  view.addEventListener('drop', (e) => {
    if (!state.dragId) return;
    const card = e.target.closest('.acct-card');
    e.preventDefault();
    $$('.acct-card.drag-over').forEach((c) => c.classList.remove('drag-over'));
    if (card && card.dataset.id !== state.dragId) {
      reorderAccounts(state.dragId, card.dataset.id);
      toast('Order saved', 'ok', 1400);
    }
    state.dragId = null;
  });
  view.addEventListener('dragend', () => {
    state.dragId = null;
    $$('.acct-card.drag-over').forEach((c) => c.classList.remove('drag-over'));
  });

  /* groups panel context menu */
  $('#groups-panel').addEventListener('contextmenu', (e) => {
    const item = e.target.closest('.group-item');
    if (!item) return;
    const name = item.dataset.group;
    if (!name || item.dataset.isgroup !== '1') return;
    e.preventDefault();
    const x = e.clientX;
    const y = e.clientY;
    showContextMenu(x, y, [
      {
        label: 'Rename group…',
        onClick: () => {
          const body = document.createElement('div');
          body.innerHTML = `<label class="field"><span>New name</span><input type="text" id="rg-name" value="${esc(name)}" /></label>`;
          openModal({
            title: `Rename “${name}”`,
            body,
            actions: [
              { label: 'Cancel' },
              {
                label: 'Rename',
                primary: true,
                onClick: (close) => {
                  const nn = body.querySelector('#rg-name').value.trim();
                  if (!nn) return false;
                  store.renameGroup(name, nn);
                  if (state.groupFilter === name) state.groupFilter = nn;
                  close();
                  render();
                  toast('Group renamed', 'ok');
                },
              },
            ],
          });
        },
      },
      {
        label: 'Delete group',
        danger: true,
        onClick: async () => {
          const n = store.vault.accounts.filter((a) => a.group === name).length;
          const ok = await confirmDialog({
            title: `Delete group “${name}”?`,
            message: n
              ? `${n} account(s) will become ungrouped. Accounts themselves are kept.`
              : 'This group is empty.',
            confirmLabel: 'Delete group',
            danger: true,
          });
          if (!ok) return;
          store.deleteGroup(name);
          if (state.groupFilter === name) state.groupFilter = null;
          render();
          toast('Group deleted', 'ok');
        },
      },
    ]);
  });
}

/* ================================================================
   Command palette (v1.2.0)
   ================================================================ */
function paletteItems(query) {
  const q = query.trim().toLowerCase();
  const items = [];
  const add = (icon, label, hint, run) =>
    items.push({ icon, label, hint, run, hay: `${label} ${hint || ''}`.toLowerCase() });

  add('👥', 'Go to Accounts', 'navigation', () => { location.hash = '#/accounts'; });
  add('🚀', 'Go to Launch', 'navigation', () => { location.hash = '#/launch'; });
  add('📡', 'Go to Servers', 'navigation', () => { location.hash = '#/servers'; });
  add('⚙️', 'Go to Settings', 'navigation', () => { location.hash = '#/settings'; });
  add('❓', 'Go to Help', 'navigation', () => { location.hash = '#/help'; });
  add('＋', 'Add account', 'action', () => openAddModal());
  add('📂', 'Import accounts from file…', 'action', () => openImportWizard());
  add('🔄', 'Refresh account status', 'action', () =>
    refreshStatus(filteredAccounts().map((a) => a.id)));
  add('🔒', 'Lock vault', 'action', () => doLock());
  add('🌙', 'Toggle theme', 'action', () =>
    applyTheme(store.prefs.theme === 'dark' ? 'light' : 'dark'));
  add('💾', 'Export encrypted backup', 'action', async () => {
    const fname = `rovault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    download(fname, await store.exportVaultBlob());
    notify('sensitive', '💾 Encrypted backup exported', fname, COLORS.info);
    toast('Encrypted backup downloaded', 'ok');
  });
  add('🔔', 'Send Discord test alert', 'action', async () => {
    const url = store.prefs.webhook?.url;
    if (!url) { toast('No webhook URL saved — set one in Settings', 'warn'); return; }
    try {
      await api.notifyDiscord(url, {
        title: '✅ RoVault test alert (from command palette)',
        color: COLORS.ok,
        timestamp: new Date().toISOString(),
        footer: { text: 'RoVault · test' },
      });
      toast('Test alert sent ✓', 'ok');
    } catch (ex) { toast(ex.message, 'err'); }
  });

  // accounts → use in Launch
  for (const a of store.vault.accounts) {
    add('👤', `Use ${a.username || 'account'} in Launch`, `account${a.group ? ' · ' + a.group : ''}`, () => {
      state.selection.clear();
      state.selection.add(a.id);
      state.target = 'selection';
      location.hash = '#/launch';
      toast(`Launch target: <b>${esc(a.username)}</b>`, 'ok', 2200);
    });
  }
  // games
  for (const r of [...store.vault.favorites, ...store.vault.recents]) {
    add('🎮', `Play ${r.name}`, `place ${r.placeId}`, () => {
      location.hash = '#/launch';
      resolvePlace(r.placeId);
    });
  }
  // groups
  for (const g of store.vault.groups) {
    add('📁', `Filter group: ${g.name}`, 'navigation', () => {
      state.groupFilter = g.name;
      state.selection.clear();
      location.hash = '#/accounts';
      render();
    });
  }

  if (!q) return items.slice(0, 12);
  const starts = [];
  const includes = [];
  for (const it of items) {
    if (it.label.toLowerCase().startsWith(q)) starts.push(it);
    else if (it.hay.includes(q)) includes.push(it);
  }
  return [...starts, ...includes].slice(0, 20);
}

function openPalette() {
  if (!store.vault || document.querySelector('#pal-input')) return;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal wide" style="width:min(580px,100%);margin-top:11vh;align-self:flex-start">
      <div class="modal-head">
        <h2>⌘ Command palette</h2>
        <button class="modal-x" data-pal-close>✕</button>
      </div>
      <div class="modal-body" style="padding-top:10px">
        <input type="text" id="pal-input" placeholder="Type a command, account, game or group…" autocomplete="off" spellcheck="false" style="font-size:15px" />
        <div id="pal-results" style="margin-top:10px;max-height:330px;overflow-y:auto;display:flex;flex-direction:column;gap:3px"></div>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const input = overlay.querySelector('#pal-input');
  const results = overlay.querySelector('#pal-results');
  let list = [];
  let sel = 0;

  function close() {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  }
  function renderResults() {
    list = paletteItems(input.value);
    sel = Math.min(sel, Math.max(0, list.length - 1));
    results.innerHTML = list.length
      ? list
          .map(
            (it, i) =>
              `<button class="ctx-item pal-item ${i === sel ? 'sel' : ''}" data-pal-i="${i}">
                <span>${it.icon}</span><span>${esc(it.label)}</span>
                ${it.hint ? `<span class="pal-hint">${esc(it.hint)}</span>` : ''}
              </button>`
          )
          .join('')
      : '<div class="empty-note">No matches — try “launch”, “lock”, a username or a game.</div>';
  }
  function run(i) {
    const it = list[i];
    if (!it) return;
    close();
    it.run();
  }
  function onKey(e) {
    if (!overlay.isConnected) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      return;
    }
    if (e.target !== input) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      sel = Math.min(sel + 1, list.length - 1);
      renderResults();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      sel = Math.max(sel - 1, 0);
      renderResults();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(sel);
    }
  }
  input.addEventListener('input', () => {
    sel = 0;
    renderResults();
  });
  results.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pal-i]');
    if (b) run(Number(b.dataset.palI));
  });
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('[data-pal-close]').addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);

  renderResults();
  input.focus();
}

/* ================================================================
   Import wizard (v1.2.0)
   ================================================================ */
function mapJsonRow(r) {
  if (!r || typeof r !== 'object') return {};
  const pick = (keys) => {
    for (const want of keys) {
      for (const k of Object.keys(r)) {
        if (k.toLowerCase() === want) {
          const v = r[k];
          if (v != null && String(v).trim() !== '') return String(v).trim();
        }
      }
    }
    return '';
  };
  return {
    username: pick(['username', 'user', 'login', 'account', 'robloxuser', 'name']),
    password: pick(['password', 'pass', 'pwd', 'passw']),
    cookie: pick(['cookie', 'robloxsecurity', 'roblosecurity', 'security', 'session', 'token']),
    alias: pick(['alias', 'nickname', 'nick']),
    group: pick(['group', 'folder', 'category']),
    notes: pick(['notes', 'note', 'comment', 'comments']),
  };
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/** Auto-detect what kind of account file we were handed. */
function parseImportFile(text, filename) {
  const t = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!t) return { error: 'File is empty' };

  // JSON: encrypted vault / account array / object with accounts
  try {
    const j = JSON.parse(t);
    if (j && j.format === 'ram-vault') return { vault: true };
    const arr = Array.isArray(j) ? j : Array.isArray(j?.accounts) ? j.accounts : null;
    if (arr) {
      const rows = arr.map(mapJsonRow).filter((r) => r.username || r.cookie || r.password);
      if (rows.length) return { type: 'JSON export', rows };
      return { error: 'JSON found, but no recognizable account fields (looked for username / password / cookie / alias / group / notes).' };
    }
    if (j && typeof j === 'object') return { error: 'Unrecognized JSON structure — for RoVault vault files use Settings → Import backup instead.' };
  } catch { /* not JSON — fall through to text formats */ }

  const lines = t
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (!lines.length) return { error: 'No content found in file.' };

  // Cookie list (modern warning prefix or explicit .ROBLOSECURITY=)
  const cookieLines = lines.filter(
    (l) => l.includes('_|WARNING:-DO-NOT-SHARE-THIS.|_') || l.startsWith('.ROBLOSECURITY=')
  );
  if (cookieLines.length && cookieLines.length >= Math.ceil(lines.length * 0.6)) {
    return {
      type: 'Cookie list',
      rows: cookieLines.map((c) => ({
        cookie: c.startsWith('.ROBLOSECURITY=') ? c.slice('.ROBLOSECURITY='.length) : c,
      })),
    };
  }

  // CSV with a header row
  const first = lines[0].toLowerCase();
  if (lines.length > 1 && first.includes(',') && /user|name/.test(first) && /(pass|cookie)/.test(first)) {
    const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const rows = lines
      .slice(1)
      .map((l) => {
        const cells = parseCsvLine(l);
        const o = {};
        headers.forEach((h, i) => { o[h] = (cells[i] ?? '').trim(); });
        return mapJsonRow(o);
      })
      .filter((r) => r.username || r.password || r.cookie);
    if (rows.length) return { type: 'CSV', rows };
  }

  // user:pass lines (password may contain colons — split at first)
  const pairs = [];
  for (const l of lines) {
    const i = l.indexOf(':');
    if (i > 0 && !l.startsWith('http') && !l.includes('_|WARNING')) {
      pairs.push({ username: l.slice(0, i).trim(), password: l.slice(i + 1) });
    }
  }
  if (pairs.length && pairs.length >= Math.ceil(lines.length * 0.8)) {
    return { type: 'user:pass list', rows: pairs };
  }

  return {
    error:
      'Unrecognized file. Supported: RoVault/RAM-style JSON exports, CSV with username/password/cookie headers, user:pass lines, and cookie lists.',
  };
}

function openImportWizard() {
  if (!store.vault) return;
  const wiz = { rows: [], type: '', filename: '' };

  const body = document.createElement('div');
  body.innerHTML = `
    <div class="way-card" id="wiz-drop" style="width:100%;cursor:pointer;padding:26px;margin-bottom:14px">
      <div class="ic">📂</div>
      <h4>Drop a file here or click to choose</h4>
      <p>JSON exports · CSV · <code>user:pass</code> lists · cookie lists</p>
    </div>
    <input type="file" id="wiz-file" class="hidden-input" accept=".json,.csv,.txt,.dat,text/plain,application/json" />
    <label class="field"><span>Group for imported accounts</span>${groupSelectHTML('', 'wiz-group')}</label>
    <label class="check" id="wiz-validate-row">
      <input type="checkbox" id="wiz-validate" checked />
      Validate cookies after import (fills usernames/avatars and flags expired ones — ~0.5 s each)
    </label>
    <div id="wiz-preview" class="mt"></div>`;

  const m = openModal({
    title: 'Import accounts from file',
    body,
    wide: true,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Import',
        primary: true,
        onClick: async (close) => {
          if (!wiz.rows.length) {
            toast('Choose a file first', 'warn');
            return false;
          }
          await runImport(wiz, body);
          close();
        },
      },
    ],
  });

  const fileInput = body.querySelector('#wiz-file');
  const drop = body.querySelector('#wiz-drop');
  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
  drop.addEventListener('dragleave', () => { drop.style.borderColor = ''; });
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.style.borderColor = '';
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) handleFile(f);
  });

  async function handleFile(file) {
    let text;
    try {
      text = await file.text();
    } catch {
      toast('Could not read file', 'err');
      return;
    }
    const res = parseImportFile(text, file.name);
    if (res.vault) {
      m.close();
      importFlow(text);
      return;
    }
    if (res.error) {
      body.querySelector('#wiz-preview').innerHTML = `<div class="form-error">${esc(res.error)}</div>`;
      wiz.rows = [];
      return;
    }
    wiz.rows = res.rows;
    wiz.type = res.type;
    wiz.filename = file.name;
    const hasCookies = res.rows.some((r) => r.cookie);
    body.querySelector('#wiz-validate-row').style.display = hasCookies ? '' : 'none';
    const sample = res.rows
      .slice(0, 6)
      .map((r) => {
        const name = r.username || (r.cookie ? '(cookie — username filled on validate)' : '(no name)');
        const bits = [];
        if (r.password) bits.push('password ✓');
        if (r.cookie) bits.push('cookie ✓');
        if (r.alias) bits.push(`alias: ${esc(r.alias)}`);
        if (r.group) bits.push(`group: ${esc(r.group)}`);
        return `<div class="queue-line"><span class="who">${esc(name)}</span><span class="muted">${bits.join(' · ')}</span></div>`;
      })
      .join('');
    body.querySelector('#wiz-preview').innerHTML = `
      <div class="callout info">Detected <b>${esc(res.type)}</b> — <b>${res.rows.length}</b> account(s) from <code>${esc(file.name)}</code>${
        res.rows.length > 6 ? ` (showing first 6 of ${res.rows.length})` : ''
      }</div>
      <div class="queue-log" style="max-height:150px">${sample}</div>`;
  }
}

async function runImport(wiz, body) {
  const v = store.vault;
  const group = pickGroup(body.querySelector('#wiz-group')) || '';
  const validate = !!body.querySelector('#wiz-validate')?.checked && wiz.rows.some((r) => r.cookie);
  const seenUsers = new Set(v.accounts.map((a) => (a.username || '').toLowerCase()).filter(Boolean));
  const seenCookies = new Set(v.accounts.map((a) => a.cookie).filter(Boolean));

  let added = 0;
  let skipped = 0;
  const fresh = [];
  for (const r of wiz.rows) {
    const u = (r.username || '').toLowerCase();
    if ((u && seenUsers.has(u)) || (r.cookie && seenCookies.has(r.cookie))) {
      skipped++;
      continue;
    }
    const acc = store.addAccount({
      username: r.username || '',
      password: r.password || '',
      cookie: r.cookie || '',
      alias: r.alias || '',
      group: group || r.group || '',
      notes: r.notes || '',
    });
    if (u) seenUsers.add(u);
    if (r.cookie) seenCookies.add(r.cookie);
    fresh.push(acc);
    added++;
  }

  if (validate) {
    const withCookie = fresh.filter((a) => a.cookie);
    for (let i = 0; i < withCookie.length; i++) {
      const acc = withCookie[i];
      showProgress(`Validating ${i + 1}/${withCookie.length}`);
      try {
        const u = await api.authenticate(acc.cookie);
        acc.username = u.name;
        acc.userId = u.id;
        acc.displayName = u.displayName;
        if (u.avatarUrl) acc.avatar = u.avatarUrl;
        if (u.created) acc.profileCreated = u.created;
        acc.cookieStatus = 'valid';
        acc.lastCheckedAt = Date.now();
      } catch {
        acc.cookieStatus = 'expired';
        acc.lastCheckedAt = Date.now();
      }
      if (i < withCookie.length - 1) await sleep(450);
    }
    hideProgress();
  }

  store.saveSoon();
  render();
  notify('accounts', 'File import', `📂 ${added} added from \`${wiz.filename}\`${skipped ? `, ${skipped} skipped` : ''}`, COLORS.info);
  toast(
    `Imported ${added} account${added === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} duplicate${skipped > 1 ? 's' : ''}` : ''}${
      validate ? ' — cookies validated' : ''
    }`,
    'ok',
    4500
  );
}

/* ================================================================
   Startup check · presets · follow-player · bulk details (v1.3.0)
   ================================================================ */
let startupChecked = false;

/** MultiHub-style startup sweep: verify every cookie once after unlock. */
async function runStartupCheck() {
  if (startupChecked || !store.vault || window.__SMOKE__) return;
  startupChecked = true;
  const accounts = store.vault.accounts;
  if (!accounts.length) return;
  await sleep(400);
  if (!store.vault) return;
  await refreshStatus(accounts.map((a) => a.id));
  if (!store.vault) return;
  const expired = accounts.filter((a) => a.cookieStatus === 'expired').length;
  const unknown = accounts.filter((a) => a.cookieStatus === 'unknown').length;
  if (expired || unknown) {
    logActivity(
      'security',
      '🔐 Startup check',
      `${expired} signed out, ${unknown} unverified — of ${accounts.length} accounts`,
      COLORS.bad
    );
  } else {
    logActivity('security', '🔐 Startup check', `All ${accounts.length} cookies valid ✓`, COLORS.ok);
  }
}

/** Optionally offer the most-used preset right after unlock (Settings toggle). */
async function maybeOfferPreset() {
  if (window.__SMOKE__ || !store.prefs.offerPresetOnUnlock) return;
  const presets = store.prefs.presets || [];
  if (!presets.length || !store.vault?.accounts?.length) return;
  await sleep(1600);
  if (!store.vault) return;
  const last = [...presets].sort(
    (a, b) => (b.lastUsedAt || b.createdAt) - (a.lastUsedAt || a.createdAt)
  )[0];
  const ok = await confirmDialog({
    title: 'Restore preset?',
    message: `Load <b>${esc(last.name)}</b> — game, target accounts, delay and shuffle — from your last session?`,
    confirmLabel: 'Restore preset',
  });
  if (ok && store.vault) await loadPreset(last);
}

function capturePreset(name) {
  const p = {
    id: crypto.randomUUID(),
    name,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    placeId: state.currentPlace?.placeId || (state.placeDraft || '').trim() || null,
    jobId: (state.jobDraft || '').trim(),
    shuffle: !!state.shuffle,
    delaySecs: Number(store.vault.settings.launchDelay) || 3,
    target: state.target,
    accountIds: state.target === 'selection' ? [...state.selection] : [],
  };
  store.prefs.presets = [p, ...(store.prefs.presets || [])].slice(0, 12);
  store.savePrefs();
  logActivity('accounts', '💾 Preset saved', name);
  toast(`Preset <b>${esc(name)}</b> saved`, 'ok');
  render();
  return p;
}

async function loadPreset(p, { run = false } = {}) {
  if (!p || !store.vault) return;
  if (p.placeId) {
    state.placeDraft = String(p.placeId);
    try {
      const pl = await api.getPlace(p.placeId);
      state.currentPlace = pl;
      store.prefs.lastPlace = pl;
      store.savePrefs();
    } catch {
      state.currentPlace = { placeId: String(p.placeId), name: `Place ${p.placeId}` };
    }
    state.servers = { rows: [], cursor: null, stack: [], loading: false, order: state.servers.order, placeId: null };
  }
  state.jobDraft = p.jobId || '';
  state.shuffle = !!p.shuffle;
  if (p.delaySecs) {
    store.vault.settings.launchDelay = p.delaySecs;
    store.saveSoon();
  }
  state.selection = new Set((p.accountIds || []).filter((id) => store.getAccount(id)));
  state.target =
    p.target === 'selection' && state.selection.size
      ? 'selection'
      : p.target && p.target.startsWith('group:')
        ? p.target
        : 'all';
  p.lastUsedAt = Date.now();
  store.savePrefs();
  location.hash = '#/launch';
  render();
  toast(`Preset <b>${esc(p.name)}</b> loaded${run ? ' — launching…' : ''}`, 'ok');
  if (run) runLaunchQueue();
}

function openPresetSaveModal() {
  const body = document.createElement('div');
  body.innerHTML = `
    <p class="muted" style="margin-top:0">Saves the current Launch setup — game, Job ID, shuffle, delay and target accounts — for one-click restore (or auto-offer after unlock).</p>
    <label class="field"><span>Preset name</span>
      <input type="text" id="preset-modal-name" placeholder="e.g. Daily grind" autocomplete="off" />
    </label>
    <div class="muted" style="font-size:12.5px">
      Game: <b>${esc(state.currentPlace?.name || (state.placeDraft ? `Place ${esc(state.placeDraft)}` : 'none loaded'))}</b>
      · targets: <b>${state.target === 'selection' ? `${state.selection.size} selected` : esc(state.target)}</b>
      · delay: <b>${store.vault.settings.launchDelay}s</b>
    </div>`;
  openModal({
    title: 'Save preset',
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        primary: true,
        onClick: (close) => {
          const name = body.querySelector('#preset-modal-name').value.trim();
          if (!name) {
            toast('Name the preset first', 'warn');
            return false;
          }
          capturePreset(name);
          close();
        },
      },
    ],
  });
}

/** Bulk "Details" — age / Robux / Premium / status for the whole selection. */
function bulkDetailsModal(ids) {
  const rows = ids.map((i) => store.getAccount(i)).filter(Boolean);
  if (!rows.length) return;
  const body = document.createElement('div');
  const paint = () => {
    body.innerHTML = `
      <div class="muted" style="margin-top:0;font-size:12.5px">
        ${rows.length} selected — cached details. <b>Refresh details</b> re-checks Roblox for live status, age, Robux and Premium.
      </div>
      <div style="overflow:auto;max-height:330px">
        <table class="srv-table">
          <thead><tr><th>Account</th><th>Group</th><th>Status</th><th>Age</th><th>Robux</th><th>Premium</th><th>Last used</th></tr></thead>
          <tbody>${rows
            .map((a) => {
              const st = statusInfo(a);
              return `<tr>
                <td><b>${esc(a.username || '—')}</b>${a.alias ? `<br/><span class="muted">${esc(a.alias)}</span>` : ''}</td>
                <td>${esc(a.group || '—')}</td>
                <td>${esc(st.text)}</td>
                <td>${a.profileCreated ? esc(ageStr(a.profileCreated)) : '—'}</td>
                <td>${a.robux != null ? '💰 ' + fmtNum(a.robux) : '—'}</td>
                <td>${a.premium ? '⭐ Yes' : '—'}</td>
                <td>${a.lastUsedAt ? esc(fmtRel(a.lastUsedAt)) : '—'}</td>
              </tr>`;
            })
            .join('')}</tbody>
        </table>
      </div>`;
  };
  paint();
  openModal({
    title: `Details — ${rows.length} selected`,
    body,
    wide: true,
    actions: [
      {
        label: 'Refresh details',
        primary: true,
        stayOpen: true,
        onClick: async () => {
          await refreshStatus(ids);
          paint();
        },
      },
      { label: 'Close' },
    ],
  });
}

/* ================================================================
   Init
   ================================================================ */
function init() {
  store.loadPrefs();
  applyTheme(store.prefs.theme);
  state.viewMode = store.prefs.view || 'cards';
  state.sort = store.prefs.sort || 'recent';
  state.currentPlace = store.prefs.lastPlace || null;

  bindShell();
  bindViewEvents();

  window.addEventListener('hashchange', route);

  // PWA: register the offline shell (http/https only)
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* previews may block SW */ });
  }

  if (!store.hasVault()) showLock('create');
  else showLock('unlock');
}

init();
