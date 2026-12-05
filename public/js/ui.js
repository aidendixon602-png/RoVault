/* UI primitives: toasts, modals, context menu, helpers. */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function fmtRel(ts) {
  if (!ts) return 'never';
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

export function fmtNum(n) {
  if (n == null) return '—';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 10_000) return (n / 1000).toFixed(0) + 'K';
  if (n >= 1_000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}

/* ---------------- toasts ---------------- */
export function toast(msg, type = 'info', ms = 3400) {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = msg;
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateX(24px)';
    setTimeout(() => el.remove(), 260);
  }, ms);
  while (root.children.length > 5) root.firstChild.remove();
}

/* ---------------- modal ---------------- */
/**
 * openModal({ title, body, actions, wide, onClose })
 * body: HTMLElement
 * actions: [{ label, primary, danger, left, onClick(close), disabled }]
 * returns { close, el }
 */
export function openModal({ title, body, actions = [], wide = false, onClose }) {
  const root = $('#modal-root');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const modal = document.createElement('div');
  modal.className = 'modal' + (wide ? ' wide' : '');

  const head = document.createElement('div');
  head.className = 'modal-head';
  head.innerHTML = `<h2>${esc(title)}</h2>`;
  const x = document.createElement('button');
  x.className = 'modal-x';
  x.textContent = '✕';
  head.appendChild(x);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'modal-body';
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);

  const foot = document.createElement('div');
  foot.className = 'modal-foot';
  for (const a of actions) {
    const b = document.createElement('button');
    b.className =
      'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : '') + (a.left ? ' left' : '');
    b.textContent = a.label;
    if (a.disabled) b.disabled = true;
    b.addEventListener('click', async () => {
      if (a.onClick) {
        b.disabled = true;
        try {
          const keep = await a.onClick(close);
          if (keep === false) return; // stay open on explicit false
        } finally {
          if (b.isConnected) b.disabled = a.disabled || false;
        }
      }
      if (!a.stayOpen) close();
    });
    foot.appendChild(b);
  }

  modal.append(head, bodyEl);
  if (foot.children.length) modal.appendChild(foot);
  overlay.appendChild(modal);
  root.appendChild(overlay);

  function close() {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  }
  function onKey(e) {
    if (e.key === 'Escape' && root.contains(overlay)) {
      e.stopPropagation();
      close();
    }
  }
  x.addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);

  return { close, el: bodyEl, modal };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const body = document.createElement('div');
    body.innerHTML = `<div style="font-size:13.5px;line-height:1.6;color:var(--muted)">${message}</div>`;
    const m = openModal({
      title,
      body,
      onClose: () => {
        if (!settled) resolve(false);
      },
      actions: [
        {
          label: 'Cancel',
          onClick: () => {
            settled = true;
            resolve(false);
          },
        },
        {
          label: confirmLabel,
          primary: !danger,
          danger,
          onClick: () => {
            settled = true;
            resolve(true);
          },
        },
      ],
    });
    void m;
  });
}

/* ---------------- context menu ---------------- */
export function showContextMenu(x, y, items) {
  const menu = $('#ctx-menu');
  menu.innerHTML = '';
  for (const it of items) {
    if (it === '-') {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      menu.appendChild(s);
      continue;
    }
    const b = document.createElement('button');
    b.className = 'ctx-item' + (it.danger ? ' danger' : '');
    b.innerHTML = `${it.icon ? `<span>${it.icon}</span>` : ''}<span>${esc(it.label)}</span>${it.key ? `<span class="k">${esc(it.key)}</span>` : ''}`;
    b.addEventListener('click', () => {
      hideContextMenu();
      it.onClick?.();
    });
    menu.appendChild(b);
  }
  menu.classList.remove('hidden');
  // keep on screen
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  menu.style.left = Math.min(x, window.innerWidth - mw - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - mh - 8) + 'px';
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, { once: true });
  }, 0);
  function onDoc(e) {
    if (!menu.contains(e.target)) hideContextMenu();
    else document.addEventListener('mousedown', onDoc, { once: true });
  }
}
export function hideContextMenu() {
  $('#ctx-menu')?.classList.add('hidden');
}

/* ---------------- clipboard / download ---------------- */
/**
 * Copy text with an optional auto-clear (v1.1.0): if clearMs > 0, the
 * clipboard is wiped after that delay — but only if it still holds what
 * we copied (won't clobber something you copied since).
 */
export async function copyText(text, okMsg = 'Copied to clipboard', clearMs = 0) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
    toast(okMsg, 'ok');
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      copied = true;
      toast(okMsg, 'ok');
    } catch {
      toast('Could not copy — clipboard blocked', 'err');
      return false;
    }
  }
  if (copied && clearMs > 0 && navigator.clipboard?.readText) {
    setTimeout(() => {
      navigator.clipboard
        .readText()
        .then((t) => {
          if (t === text) return navigator.clipboard.writeText('');
        })
        .catch(() => { /* clipboard permission revoked — ignore */ });
    }, clearMs);
  }
  return copied;
}

export function download(filename, text, mime = 'application/json') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ---------------- misc ---------------- */
export function initials(name) {
  const s = String(name || '?').trim();
  return (s[0] || '?').toUpperCase() + (s[1] || '').toLowerCase();
}

export function hueFor(s) {
  let h = 0;
  for (const c of String(s || 'x')) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export function avatarHTML(acc, cls = 'avatar') {
  if (acc.avatar) {
    return `<img class="${cls}" src="${esc(acc.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`;
  }
  const h = hueFor(acc.username || acc.id);
  return `<div class="${cls} initials" style="background:hsl(${h},55%,42%)">${esc(initials(acc.username || '?'))}</div>`;
}

/** Open a custom protocol link (roblox://, roblox-player:). */
export function openProtocol(link) {
  const a = document.createElement('a');
  a.href = link;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
