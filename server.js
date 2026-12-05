/**
 * RoVault — Roblox Account Manager (Web Edition) — local server
 *
 * - Serves the web UI (public/)
 * - Proxies a small set of Roblox web APIs so the browser never hits
 *   roblox.com directly (CORS, cookies, CSRF dance handled here)
 * - Issues authentication tickets to build roblox-player:// launch links
 *
 * Auth for the local API: a per-boot token injected into index.html and
 * required on every /api request (X-RAM-Token header), plus an Origin
 * check so random websites can't drive the proxy through your browser.
 *
 * Zero npm dependencies. Node 18+ (uses global fetch).
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);
const TOKEN = crypto.randomBytes(24).toString('hex');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ROBLOX_ORIGIN = 'https://www.roblox.com';
const VERSION = '1.3.0';

/* Discord webhook relay — only genuine discord.com webhook URLs may pass,
 * so this endpoint can never be used as an open SSRF proxy. */
const DISCORD_WEBHOOK_RE =
  /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,40}\/[\w-]{10,250}$/;
let lastWebhookAt = 0;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

/* ------------------------------------------------------------------ */
/* Small TTL cache                                                      */
/* ------------------------------------------------------------------ */
const cache = new Map();
function cacheGet(key, ttlMs) {
  const e = cache.get(key);
  if (e && Date.now() - e.t < ttlMs) return e.v;
  return undefined;
}
function cacheSet(key, v) {
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 800) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                         */
/* ------------------------------------------------------------------ */
function send(res, status, obj, headers = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': typeof obj === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function rfetch(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    return await fetch(url, {
      ...opts,
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', ...(opts.headers || {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

/** GET a Roblox API as JSON, with a friendly error on failure. */
async function rjson(url, opts = {}) {
  const res = await rfetch(url, opts);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (!res.ok) {
    const msg = data?.errors?.[0]?.message || data?.message || `Roblox API error (${res.status})`;
    const err = new Error(res.status === 429 ? 'Roblox rate-limited this request — wait a minute and retry' : msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * POST to a Roblox API with a .ROBLOSECURITY cookie, performing the
 * standard x-csrf-token dance automatically.
 */
async function robloxPost(url, body, cookie, { emptyBody = false } = {}) {
  const base = {
    Cookie: cookie,
    Origin: ROBLOX_ORIGIN,
    Referer: `${ROBLOX_ORIGIN}/`,
  };
  const mk = (extra = {}) =>
    rfetch(url, {
      method: 'POST',
      headers: { ...base, ...(emptyBody ? {} : { 'Content-Type': 'application/json' }), ...extra },
      body: emptyBody ? '' : JSON.stringify(body ?? {}),
    });

  let res = await mk();
  if (res.status === 403) {
    const csrf = res.headers.get('x-csrf-token');
    if (csrf) res = await mk({ 'x-csrf-token': csrf });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const msg = data?.errors?.[0]?.message || data?.message || `Roblox API error (${res.status})`;
    const err = new Error(res.status === 401 || res.status === 403 ? 'Cookie rejected — this account is signed out' : msg);
    err.status = res.status;
    err.res = res;
    throw err;
  }
  return { data, res };
}

function normalizeCookie(raw) {
  let c = String(raw || '').trim().replace(/^["']|["']$/g, '');
  if (!c) throw Object.assign(new Error('Empty cookie'), { status: 400 });
  if (!c.includes('=')) c = `.ROBLOSECURITY=${c}`;
  if (!/\.ROBLOSECURITY=/.test(c) && !/=/i.test(c)) {
    throw Object.assign(new Error('Invalid cookie format'), { status: 400 });
  }
  return c;
}

function requireDigits(v, name) {
  const s = String(v ?? '').trim();
  if (!/^\d{1,20}$/.test(s)) {
    throw Object.assign(new Error(`Invalid ${name}`), { status: 400 });
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* Roblox endpoints                                                     */
/* ------------------------------------------------------------------ */

/** Validate a cookie → authenticated user profile (+ avatar). */
async function apiAuthenticate(cookie) {
  let auth;
  try {
    auth = await rjson('https://users.roblox.com/v1/users/authenticated', {
      headers: { Cookie: cookie },
    });
  } catch (e) {
    if (e.status === 401 || e.status === 403) {
      throw Object.assign(new Error('Cookie rejected — this account is signed out'), { status: 401 });
    }
    throw e;
  }
  let avatarUrl = null;
  try {
    const th = await rjson(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${auth.id}&size=150x150&format=Png&isCircular=false`
    );
    avatarUrl = th?.data?.[0]?.imageUrl || null;
  } catch { /* avatar is optional */ }
  return {
    id: auth.id,
    name: auth.name,
    displayName: auth.displayName,
    about: auth.about ?? '',
    created: auth.created ?? null,
    isBanned: auth.isBanned ?? false,
    avatarUrl,
  };
}

/** Presence for one or more users (requires a valid cookie). */
async function apiPresence(userIds, cookie) {
  const { data } = await robloxPost('https://presence.roblox.com/v1/presence/users', { userIds });
  return data;
}

/** Authentication ticket → roblox-player launch link. */
async function apiTicket(cookie, { placeId, jobId, linkCode, accessCode }) {
  const headers = { Cookie: cookie, Origin: ROBLOX_ORIGIN, Referer: `${ROBLOX_ORIGIN}/` };
  const url = 'https://auth.roblox.com/v1/authentication-ticket/';
  let res = await rfetch(url, { method: 'POST', headers, body: '' });
  if (res.status === 403) {
    const csrf = res.headers.get('x-csrf-token');
    if (!csrf) {
      throw Object.assign(new Error('Roblox refused the session (no CSRF token)'), { status: res.status });
    }
    res = await rfetch(url, { method: 'POST', headers: { ...headers, 'x-csrf-token': csrf }, body: '' });
  }
  if (!res.ok) {
    const status = res.status;
    throw Object.assign(
      new Error(status === 401 || status === 403 ? 'Cookie rejected — this account is signed out' : `Authentication ticket failed (${status})`),
      { status }
    );
  }
  const ticket = res.headers.get('rbx-authentication-ticket');
  if (!ticket) {
    throw Object.assign(new Error('Roblox returned no authentication ticket'), { status: 502 });
  }

  // Build the exact launch string the Roblox website uses.
  const browserTrackerId = (crypto.randomBytes(8).readBigUInt64BE() % 10n ** 18n).toString();
  const launchTime = Date.now();
  let request = 'RequestGame';
  let extra = '';
  if (jobId) {
    request = 'RequestGameJob';
    extra = `&gameId=${encodeURIComponent(jobId)}`;
  } else if (linkCode) {
    request = 'RequestPrivateGame';
    extra = `&linkCode=${encodeURIComponent(linkCode)}`;
    if (accessCode) extra += `&accessCode=${encodeURIComponent(accessCode)}`;
  }
  const placeLauncher =
    `https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=${request}` +
    `&browserTrackerId=${browserTrackerId}&placeId=${placeId}${extra}&isPlayTogetherGame=false`;
  const link =
    `roblox-player:1+launchmode:play+gameinfo:${encodeURIComponent(ticket)}` +
    `+launchtime:${launchTime}+placelauncherurl:${encodeURIComponent(placeLauncher)}` +
    `+browsertrackerid:${browserTrackerId}+robloxLocale:en_us+gameLocale=en_us+channel:`;
  return { link, placeId, jobId: jobId || null, expiresAt: launchTime + 60_000 };
}

/** Resolve a placeId → universe + game metadata + icon. */
async function apiPlace(placeId) {
  const key = `place:${placeId}`;
  const hit = cacheGet(key, 10 * 60_000);
  if (hit) return hit;

  const uni = await rjson(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`);
  const universeId = uni?.universeId;
  if (!universeId) {
    throw Object.assign(new Error('Place not found'), { status: 404 });
  }
  const [game, icons] = await Promise.all([
    rjson(`https://games.roblox.com/v1/games?universeIds=${universeId}`),
    rjson(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&size=256x256&format=Png&isCircular=false`).catch(() => null),
  ]);
  const g = game?.data?.[0];
  if (!g) {
    throw Object.assign(new Error('Game not found for this place'), { status: 404 });
  }
  const out = {
    placeId: String(placeId),
    universeId: String(universeId),
    name: g.name,
    description: (g.description || '').slice(0, 400),
    creatorName: g.creator?.name || '',
    creatorType: g.creator?.type || '',
    playing: g.playing ?? 0,
    maxPlayers: g.maxPlayers ?? 0,
    visits: g.visits ?? 0,
    iconUrl: icons?.data?.[0]?.imageUrl || null,
  };
  cacheSet(key, out);
  return out;
}

/** Public servers for a place. */
async function apiServers(placeId, { cursor = '', limit = 50, sortOrder = 'Asc' } = {}) {
  const lim = [10, 25, 50, 100].includes(Number(limit)) ? Number(limit) : 50;
  const order = sortOrder === 'Desc' ? 'Desc' : 'Asc';
  const key = `servers:${placeId}:${cursor}:${lim}:${order}`;
  const hit = cacheGet(key, 20_000);
  if (hit) return hit;
  let url = `https://games.roblox.com/v1/games/${placeId}/servers/Public?limit=${lim}&sortOrder=${order}`;
  if (cursor) url += `&cursor=${encodeURIComponent(cursor)}`;
  const data = await rjson(url);
  const out = {
    placeId,
    servers: (data?.data || []).map((s) => ({
      id: s.id,
      playing: s.playing,
      maxPlayers: s.maxPlayers,
      fps: s.fps ?? null,
      ping: s.ping ?? null,
    })),
    nextPageCursor: data?.nextPageCursor || null,
  };
  cacheSet(key, out);
  return out;
}

/** Batch avatar headshots. */
async function apiAvatars(userIds) {
  const ids = [...new Set(userIds.map(String))].slice(0, 100);
  if (!ids.length) return {};
  const key = `av:${ids.join(',')}`;
  const hit = cacheGet(key, 30 * 60_000);
  if (hit) return hit;
  const data = await rjson(
    `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${ids.join(',')}&size=150x150&format=Png&isCircular=false`
  );
  const out = {};
  for (const d of data?.data || []) out[String(d.targetId)] = d.imageUrl || null;
  cacheSet(key, out);
  return out;
}

/** Public user profile + avatar. */
async function apiUser(id) {
  const key = `user:${id}`;
  const hit = cacheGet(key, 10 * 60_000);
  if (hit) return hit;
  const profile = await rjson(`https://users.roblox.com/v1/users/${id}`);
  let avatarUrl = null;
  try {
    const av = await apiAvatars([id]);
    avatarUrl = av[String(id)] || null;
  } catch { /* optional */ }
  const out = {
    id: profile.id,
    name: profile.name,
    displayName: profile.displayName,
    about: profile.about || '',
    created: profile.created || null,
    isBanned: profile.isBanned || false,
    avatarUrl,
  };
  cacheSet(key, out);
  return out;
}

/** Username(s) → user ids. */
async function apiLookup(usernames) {
  const names = usernames.map((s) => String(s).trim()).filter(Boolean).slice(0, 50);
  if (!names.length) throw Object.assign(new Error('No usernames given'), { status: 400 });
  const data = await rjson('https://users.roblox.com/v1/usernames/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usernames: names, excludeBannedUsers: false }),
  });
  return (data?.data || []).map((u) => ({
    id: u.id,
    name: u.name,
    displayName: u.displayName,
    hasVerifiedBadge: u.hasVerifiedBadge || false,
  }));
}

/* ------------------------------------------------------------------ */
/* Router                                                               */
/* ------------------------------------------------------------------ */
async function handleApi(req, res, parsed) {
  // Origin must match the Host we were reached on (when a browser sends one).
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Bad origin' });
    } catch {
      return send(res, 403, { error: 'Bad origin' });
    }
  }
  const tok = req.headers['x-ram-token'];
  const expected = TOKEN;
  const ok =
    typeof tok === 'string' &&
    tok.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(expected));
  if (!ok) return send(res, 401, { error: 'Unauthorized — reload the app' });

  const method = req.method;
  const p = parsed.pathname;
  try {
    if (method === 'GET' && p === '/api/health') {
      return send(res, 200, { ok: true, version: VERSION });
    }

    /* Relay a security alert to the user's Discord webhook (v1.0.1).
     * The client passes the webhook URL from its stored settings; we verify
     * it really is a Discord webhook, throttle to ≤1 req/s, cap payload
     * size, and never follow redirects. Alerts must never contain secrets. */
    if (method === 'POST' && p === '/api/notify') {
      const body = await readBody(req);
      const url = String(body.url || '').trim();
      if (!DISCORD_WEBHOOK_RE.test(url)) {
        return send(res, 400, { error: 'URL must be a discord.com webhook link' });
      }
      const embedIn = body.embed && typeof body.embed === 'object' ? body.embed : null;
      const content = typeof body.content === 'string' ? body.content.slice(0, 1900) : '';
      if (!embedIn && !content) return send(res, 400, { error: 'Nothing to send' });

      // Throttle: Discord allows ~5 requests / 2 s per webhook.
      const wait = lastWebhookAt + 1100 - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastWebhookAt = Date.now();

      const payload = content
        ? { content }
        : {
            embeds: [
              {
                title: String(embedIn.title || '').slice(0, 256),
                description: String(embedIn.description || '').slice(0, 1000),
                color: Number(embedIn.color) || 0x4f8cff,
                ...(embedIn.timestamp ? { timestamp: String(embedIn.timestamp).slice(0, 40) } : {}),
                footer: { text: String(embedIn.footer?.text || 'RoVault').slice(0, 128) },
              },
            ],
          };

      let dr;
      try {
        dr = await rfetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          redirect: 'manual',
        });
      } catch {
        return send(res, 502, { error: 'Could not reach Discord' });
      }
      if (dr.ok || dr.status === 204) return send(res, 200, { ok: true });
      if (dr.status === 401 || dr.status === 404) {
        return send(res, 400, { error: 'Webhook not found — check the URL' });
      }
      if (dr.status === 429) {
        return send(res, 429, { error: 'Discord rate limit — try again shortly' });
      }
      return send(res, 502, { error: `Discord returned ${dr.status}` });
    }

    if (method === 'POST' && p === '/api/auth') {
      const body = await readBody(req);
      return send(res, 200, await apiAuthenticate(normalizeCookie(body.cookie)));
    }

    if (method === 'POST' && p === '/api/lookup') {
      const body = await readBody(req);
      return send(res, 200, { users: await apiLookup(body.usernames || []) });
    }

    if (method === 'POST' && p === '/api/presence') {
      const body = await readBody(req);
      const cookie = normalizeCookie(body.cookie);
      const ids = (body.userIds || []).map(String).slice(0, 50);
      if (!ids.length) throw Object.assign(new Error('No userIds'), { status: 400 });
      const data = await apiPresence(ids, cookie);
      return send(res, 200, data);
    }

    if (method === 'POST' && p === '/api/ticket') {
      const body = await readBody(req);
      const cookie = normalizeCookie(body.cookie);
      const placeId = requireDigits(body.placeId, 'placeId');
      const jobId = body.jobId ? requireDigits(body.jobId, 'jobId') : null;
      const linkCode = body.linkCode ? String(body.linkCode).slice(0, 128) : null;
      const accessCode = body.accessCode ? String(body.accessCode).slice(0, 128) : null;
      return send(res, 200, await apiTicket(cookie, { placeId, jobId, linkCode, accessCode }));
    }

    if (method === 'GET' && p.startsWith('/api/place/')) {
      const placeId = requireDigits(p.slice('/api/place/'.length), 'placeId');
      return send(res, 200, await apiPlace(placeId));
    }

    if (method === 'GET' && p === '/api/servers') {
      const q = parsed.searchParams;
      const placeId = requireDigits(q.get('placeId'), 'placeId');
      return send(
        res,
        200,
        await apiServers(placeId, {
          cursor: q.get('cursor') || '',
          limit: q.get('limit') || 50,
          sortOrder: q.get('sortOrder') || 'Asc',
        })
      );
    }

    if (method === 'GET' && p === '/api/avatars') {
      const q = parsed.searchParams;
      const ids = (q.get('userIds') || '').split(',').filter(Boolean);
      return send(res, 200, { avatars: await apiAvatars(ids) });
    }

    /* Account enrichment: Robux balance + Premium status (v1.1.0).
     * economy/currency and premiumfeatures/validate-membership both need
     * the account's own cookie; partial failures degrade gracefully. */
    if (method === 'POST' && p === '/api/account-info') {
      const body = await readBody(req);
      const cookie = normalizeCookie(body.cookie);
      const userId = requireDigits(body.userId, 'userId');
      const out = { userId, robux: null, premium: null };
      const [cur, prem] = await Promise.allSettled([
        rjson(`https://economy.roblox.com/v1/users/${userId}/currency`, { headers: { Cookie: cookie } }),
        rjson(`https://premiumfeatures.roblox.com/v1/users/${userId}/validate-membership`, { headers: { Cookie: cookie } }),
      ]);
      if (cur.status === 'fulfilled') {
        out.robux = cur.value?.robux ?? null;
      } else if (cur.reason?.status === 401 || cur.reason?.status === 403) {
        throw Object.assign(new Error('Cookie rejected — this account is signed out'), { status: 401 });
      }
      if (prem.status === 'fulfilled') {
        out.premium = typeof prem.value === 'boolean' ? prem.value : (prem.value?.isPremium ?? null);
      }
      return send(res, 200, out);
    }

    if (method === 'GET' && p.startsWith('/api/user/')) {
      const id = requireDigits(p.slice('/api/user/'.length), 'userId');
      return send(res, 200, await apiUser(id));
    }

    return send(res, 404, { error: 'Unknown API route' });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(`[api] ${p} failed:`, err.message);
    return send(res, status, { error: err.message || 'Server error' });
  }
}

async function serveStatic(res, urlPath) {
  let p = decodeURIComponent(urlPath.split('?')[0]);
  if (p === '/') p = '/index.html';
  const abs = path.normalize(path.join(PUBLIC_DIR, p));
  if (!abs.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'Forbidden' });
  try {
    let data = await fs.readFile(abs);
    if (abs.endsWith('index.html')) {
      data = data.toString('utf8').replaceAll('__RAM_TOKEN__', TOKEN);
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch {
    send(res, 404, { error: 'Not found' });
  }
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (parsed.pathname.startsWith('/api/')) {
      await handleApi(req, res, parsed);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, { error: 'Method not allowed' });
    }
    await serveStatic(res, parsed.pathname);
  } catch (err) {
    send(res, 500, { error: err.message || 'Server error' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RoVault v${VERSION} — Roblox Account Manager (Web Edition)`);
  console.log(`  Local:   http://localhost:${PORT}`);
  console.log(`  Network: http://0.0.0.0:${PORT}`);
});
