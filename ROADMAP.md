# 🗺️ Roadmap

Where this project is going. Order is indicative, not a promise — PRs welcome
(see [CONTRIBUTING.md](CONTRIBUTING.md)). Feature requests → GitHub Issues.

Inspired-by parity refers to [Roblox Account Manager](https://github.com/ic3w0lf22/Roblox-Account-Manager)
(archived) and [Roblox MultiHub](https://github.com/Roblox-MultiHub/Roblox-MultiHub).

---

## ✅ v1.0 — Shipped

Encrypted vault · accounts (cookie / username / user:pass) · groups, aliases,
notes, favorites · status refresh with presence · Place/Job/private-server
launching with auth tickets · server browser · settings, backups, help ·
local HTTP API · CI + smoke tests.

**v1.0.1 (shipped):** 🔔 **Discord webhook security logging** — failed
unlocks, exports, password changes, account add/delete and sensitive copies
alerted to your Discord channel via a hardened `/api/notify` relay.

---

## 🔜 Next updates (smaller, high-value)

### v1.1 — "Vault UX" ✅ shipped (2026-12-05)
- ✅ **Drag-and-drop account ordering** + manual sort (RAM parity)
- ✅ **Cookie auto-refresh** — interval re-validation + 🚨 newly-expired alerts
- ✅ **Richer account cards**: account age, 💰 Robux / ⭐ Premium badges
- ✅ **Clipboard auto-clear** (sensitive copies, default 30 s)
- ✅ **In-app activity log** (mirrors Discord alerts, last 60 events)
- ✅ **Import wizard** — RAM/MultiHub JSON, CSV, `user:pass`, cookie lists with
  preview + dedupe + optional cookie validation *(shipped v1.2.0)*
- ⬜ Avatar/profile "refresh" button + batch avatar re-sync
- ✅ **Command palette (Ctrl+K)** — jump to accounts, games, groups, actions *(shipped v1.2.0)*
- ✅ **PWA** — installable app icon + offline shell, token-safe caching *(shipped v1.2.0)*

### v1.3 — MultiHub parity pack ✅ shipped (2026-12-05)
- ✅ **Startup signed-out check** — sweep every cookie after unlock, report sign-outs
- ✅ **Launch all / ⏹ Stop all** queue control
- ✅ **🎲 Random server** join from the server browser
- ✅ **Bulk Details** — age / Robux / Premium / status for the whole selection
- ✅ **Follow-a-player** — load the game a player is in via presence
- ✅ **Presets / workspaces** — save + one-click restore, optional offer after unlock
- ✅ **Auto-backups** — rotating encrypted snapshots (last 3, every 30 min)

### v1.4 — "Launch Lab" (remaining)
- **Scheduler** — staggered waves ("launch 10 accounts at 3:00, 5 s apart")
- Per-account launch preferences (default place, preferred server size)
- Saved shareable join-links vault with visible expiry countdown
- Multi-select game queue ("server-hop circuit" across N places)

### v1.5 — "Server Intelligence"
- Auto-refresh + filters (min players, max ping, full/empty)
- Region hints and ping sort; favorite servers; server history
- "Join my friends' server" helper via presence data
- Mass-join a chosen server with a whole group, one button (already partly
  there — add progress UI, retry, and per-account result tracking)

### v1.6 — "Security Hardening"
- **Passkey / WebAuthn unlock** (or password + keyfile second factor)
- Per-route auto-lock; lock on window blur (optional)
- Tamper-evident vault log (what changed, when — never stores secrets)
- Optional have-i-been-pwned style check for stored passwords (k-anonymity,
  fully offline-friendly design)
- Hardened CSP + subresource integrity once CDN use is eliminated

### v1.7 — "Sync & Backup"
- **User-owned cloud sync** — E2E-encrypted vault sync to *your* storage:
  Google Drive / Dropbox / WebDAV (bring your own OAuth app or app-password)
- Scheduled encrypted backups with rotation (keep last N)
- Multi-device merge (merge-by-userId with conflict report)
- QR / file-based device pairing

---

## 🚀 Bigger improvements (the epics)

### 🖥️ v2.0 — Desktop Companion (Tauri shell)
The single biggest leap: wrap this web app in a **Tauri** (or Electron) shell
and add what a browser fundamentally cannot do — the same leap MultiHub's
desktop tool makes:

- **Real multi-instance launcher** — start N Roblox clients, each signed in as
  its own account (per-account auth-ticket launch already exists; this adds
  process control)
- **Window layout engine** — automatic grid / rows×columns, gaps, scale,
  borderless, always-on-top, multi-monitor, pin-to-spot, hotkeys,
  live preview (MultiHub's killer feature)
- **Client settings overrides** — FPS cap, graphics level, volume, CPU
  priority per account
- **Process watcher** — auto-restart crashed clients, detect AFK kicks,
  memory/RAM cleaner, launch diagnostics (mutex conflicts)
- **Embedded login browser** — sign in through an embedded Chromium and capture
  the cookie automatically (no more copy-paste), CefSharp-style
- **Anti-AFK + macro recorder** — with prominent ToS warnings, off by default
- **Quick Login / 2SV helper** — enter the 6-digit code for an account from the
  app instead of digging for your authenticator
- **Account utilities** (RAM parity) — outfits viewer, group manager,
  friends manager, batch profile actions

### 🧩 v2.1 — Automation & API v2
- **WebSocket event stream** — live account status, launch results, server
  changes pushed to any client
- **OpenAPI spec + CLI** (`ramctl status`, `ramctl launch --group Main …`)
- Webhook callbacks (Discord webhook on cookie-expired / launch failed —
  MultiHub has Discord alerts)
- Scripting sandbox (local-only JS recipes: "check all cookies every 6 h")

### 🌍 v2.2 — Internationalization & reach
- i18n framework + community translations (es, pt-BR, tr, vi, id — the
  MultiHub audience is global)
- Accessible UI pass (ARIA, keyboard nav everywhere, contrast audit)
- Mobile-friendly layout for status checks on the go

### 🤝 Non-goals (won't build)
- Cookie grabbers, stealer integrations, or anything targeting accounts you
  don't own
- Account selling / sharing marketplaces
- Undocumented Roblox endpoints whose abuse gets accounts banned faster than
  documented ones — prefer robustness over stealth

---

## ⚖️ Reminder

Multi-instance launching, anti-AFK and macros can violate Roblox's Terms and
may get accounts moderated. Every risky feature ships **off by default** with
a clear warning, same as the tools this project is inspired by.
