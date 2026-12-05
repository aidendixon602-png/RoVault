# RoVault

**Roblox Account Manager — Web Edition**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node ≥18](https://img.shields.io/badge/node-%E2%89%A518-brightgreen.svg)](https://nodejs.org)
[![CI](https://github.com/aidendixon602-png/RoVault/actions/workflows/ci.yml/badge.svg)](https://github.com/aidendixon602-png/RoVault/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v1.3.0-blue.svg)](https://github.com/aidendixon602-png/RoVault/releases)

A full-featured, **local-first Roblox account manager** that runs in your browser.
Inspired by [Roblox Account Manager](https://github.com/ic3w0lf22/Roblox-Account-Manager) (ic3w0lf22, archived) and
[Roblox MultiHub](https://github.com/Roblox-MultiHub/Roblox-MultiHub). Not affiliated with Roblox Corporation.

**Repo:** [`aidendixon602-png/RoVault`](https://github.com/aidendixon602-png/RoVault) · **License:** MIT

Your accounts are encrypted with **AES-256-GCM** (PBKDF2, 250 000 rounds) and stored only in this browser.
Cookies are sent only to Roblox itself, through the bundled local server.

## Features

| Area | What you get |
|---|---|
| **Vault** | Master-password encryption, lock/unlock, auto-lock, change password, encrypted backups, import/merge, plaintext export (double-confirmed) |
| **Accounts** | Add via `.ROBLOSECURITY` cookie (validated against Roblox), by username lookup, or bulk `user:pass` import · groups · aliases · notes · favorites · cards/list views · search · sorting · right-click menu (copy username/ID/password/combo/cookie, open profile, move to group, delete) |
| **Status** | Cookie validity check + live presence (Online / In game / Offline) per account, batch refresh with rate-limit protection, stale-account dots (20+ days) |
| **Launch** | Place ID with game resolution (name, icon, players) · Job ID · private-server links (`vip:CODE` supported) · **Shuffle Job ID** · recent + favorite games · per-account saved Place/Job · launch queue with configurable delay · confirm-before-launch · per-account login-ticket launches (joins **as each account**) · `roblox://` quick join · copy launch link (with share warning) |
| **Server browser** | Public server list with players / FPS / ping, pagination, smallest-first sorting, join smallest, one-click join with selected accounts |
| **Multi Roblox** | Setting stored for parity with desktop tools (needs a desktop multi-instance setup; may violate Roblox's terms — your risk) |
| **Settings** | Dark/light theme, card/list default, launch delay, confirm toggle, auto-lock, backups, demo-data cleanup, delete everything |
| **Discord security alerts** | Webhook relay (`/api/notify`) posts vault unlocks, **failed unlock attempts**, exports, password changes, account add/delete and sensitive cookie/launch-link copies to your Discord — validated to `discord.com` only, throttled, secrets never included |
| **v1.1 automation** | Cookie **auto-refresh** on an interval (30 min–24 h) with 🚨 newly-expired alerts · **drag-and-drop** manual card ordering · **💰 Robux / ⭐ Premium / account-age badges** via official economy + `validate-membership` APIs · **clipboard auto-clear** for sensitive copies (default 30 s) · in-app **activity log** |
| **v1.2 workspace** | **Import wizard** — RAM/MultiHub JSON, CSV, `user:pass`, cookie lists with preview + dedupe + optional cookie validation · **Command palette** (`Ctrl+K`) — jump to accounts, games, groups, actions · **PWA** — installable app + token-safe offline shell |
| **v1.3 parity** | **Startup signed-out check** after every unlock · **Launch all / ⏹ Stop all** · **🎲 Random server** · **bulk Details** (age/Robux/Premium) · **Follow-a-player** via presence · **Presets** (save/restore launch workspaces, optional offer after unlock) · **Auto-backups** (rotating encrypted snapshots) |
| **Local API** | The server exposes a small authenticated HTTP API (see below) |

## Run

```bash
node server.js        # or: npm start
# → http://localhost:3000
```

Requires **Node.js 18+** (uses global `fetch`). Zero *runtime* dependencies.
Set `PORT=4173 node server.js` to use another port.

## Develop & test

```bash
npm ci                # dev deps only (happy-dom for the smoke test)
npm run check         # syntax gate: server + every frontend module
npm test              # boots the real app in happy-dom — 25 checks,
                      # including the AES create → lock → unlock round-trip
npm start             # run it
```

GitHub Actions runs `check` + `test` on every push and pull request
([.github/workflows/ci.yml](.github/workflows/ci.yml)).

## Project structure

```
RoVault/
├── server.js               # node:http server: static files + Roblox API proxy
├── check.mjs               # cross-platform syntax gate (npm run check)
├── smoke.mjs               # happy-dom end-to-end smoke test (npm test)
├── public/
│   ├── index.html          # app shell + lock screen + PWA manifest link
│   ├── styles.css          # dark/light themes, cards, tables, modals, palette
│   ├── manifest.webmanifest# PWA manifest (standalone, brand icons)
│   ├── sw.js               # service worker (token-safe offline shell)
│   ├── icons/              # generated PNG app icons (192/512/maskable)
│   └── js/
│       ├── app.js          # views, modals, launch queue, palette, import, wiring
│       ├── store.js        # vault state + encrypted persistence
│       ├── crypto.js       # AES-256-GCM / PBKDF2 (WebCrypto)
│       ├── api.js          # client for the local server API
│       └── ui.js           # toasts, modals, context menu, helpers
├── tools/gen-icons.mjs     # regenerates public/icons from scratch
├── .github/workflows/ci.yml
├── ROADMAP.md              # future updates + big-impact epics
├── CHANGELOG.md
└── CONTRIBUTING.md
```

## Roadmap

Planned work lives in **[ROADMAP.md](ROADMAP.md)** — from quick wins
(drag-and-drop ordering, cookie auto-refresh, preset workspaces) to the big
epics (a Tauri desktop companion with real multi-instance + window-grid
layout, WebAuthn unlock, E2E cloud sync, API v2 with WebSocket events & CLI).

## How it launches accounts

1. You press **Launch** — the local server asks Roblox for a one-time **authentication ticket** using the account's cookie (the same `x-csrf-token` dance the website does).
2. It assembles the exact `roblox-player:1+launchmode:play+gameinfo:<ticket>+placelauncherurl:…` string the Roblox site builds (with `RequestGame`, `RequestGameJob` for a Job ID, or `RequestPrivateGame` for a private-server link).
3. The browser hands that link to the Roblox client, which joins **as that account**.

Fallback: **Open in Roblox app** uses the modern `roblox://experiences/start?placeId=…` deep link (joins as whoever is signed into the app).

> ⚠️ Launch links embed a short-lived, single-use login ticket. **Never generate one when someone asks you to.**

## Local HTTP API

Every request needs the `X-RAM-Token` header (injected into the page at boot) and must come from the app's own origin.

| Method | Route | Body / query | Purpose |
|---|---|---|---|
| GET | `/api/health` | – | liveness |
| POST | `/api/auth` | `{cookie}` | validate cookie → user |
| POST | `/api/lookup` | `{usernames:[]}` | username → user ids |
| GET | `/api/user/:id` | – | public profile + avatar |
| GET | `/api/avatars` | `?userIds=1,2` | batch headshots |
| GET | `/api/place/:placeId` | – | place → game metadata + icon |
| GET | `/api/servers` | `?placeId=&cursor=&limit=&sortOrder=` | public servers |
| POST | `/api/presence` | `{cookie,userIds}` | online / in-game status |
| POST | `/api/ticket` | `{cookie,placeId,jobId?,linkCode?}` | auth ticket → launch link |
| POST | `/api/notify` | `{url,embed}` | relay a security alert to your Discord webhook (discord.com URLs only, ≤1 req/s) |
| POST | `/api/account-info` | `{cookie,userId}` | Robux balance + Premium status (cookie-gated, partial-failure safe) |

## Security notes

- **Cookies are logins.** Never share yours; never paste them anywhere but this app. Only import cookies from accounts you own.
- **Never share launch links** — see the warning above (the original project's README says the same).
- Turn on **2-Step Verification** and a verified email for every stored account.
- Running multiple clients / automating input **may violate Roblox's terms** and can get accounts moderated. Use at your own risk.
- A decrypted export is a password list. Treat it accordingly.

## Contributing

PRs welcome — read [CONTRIBUTING.md](CONTRIBUTING.md) first (ground rules:
own accounts only, risky features off by default, zero runtime deps, both
`npm run check` and `npm test` must pass).

## Credits

- [Roblox Account Manager](https://github.com/ic3w0lf22/Roblox-Account-Manager) by ic3w0lf22 (GPL, archived Oct 2024)
- [Roblox MultiHub](https://github.com/Roblox-MultiHub/Roblox-MultiHub) (GPL-3.0)

This project reimplements the workflows of those tools for the web with original code, released under the MIT License.
