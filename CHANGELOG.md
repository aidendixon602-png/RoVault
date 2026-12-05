# Changelog

All notable changes to this project will be documented in this file.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.1.0] — 2026-12-05

### Added
- **Cookie auto-refresh** — Settings → Automation: re-validate every cookie
  on an interval (off / 30 min / 1 h / 6 h / 12 h / 24 h), update badges and
  presence, and fire a 🚨 security alert the moment a cookie *newly* expires.
- **Manual sort with drag-and-drop** — Sort → "Manual order (drag)" rearranges
  cards by dragging; order persists in the vault.
- **Account badges** — 💰 Robux balance, ⭐ Premium status (official
  `economy` + `premiumfeatures/validate-membership` endpoints) and account
  age from the profile `created` date; plus a total-Robux stat chip.
  New `POST /api/account-info` endpoint (per-failure graceful).
- **In-app activity log** — Settings → Activity log: the last 60 security
  events (same events as Discord alerts), titles only, clearable.
- **Clipboard auto-clear** — sensitive copies (cookies, passwords, combos,
  launch links) wipe themselves after 15/30/60 s (default 30) — only if the
  clipboard still holds what we copied.

### Changed
- Status refresh now also stores each account's creation date (for age) and
  Robux/Premium enrichment.

## [1.0.1] — 2026-12-05

### Added
- **Discord security alerts** — Settings → *Discord security alerts*:
  paste a Discord webhook URL and RoVault posts security events to your
  channel so you know the moment something happens:
  - 🔐 **Security** — vault created / unlocked, **failed unlock attempts**,
    master-password change, vault imported/merged, backups exported,
    ⚠ plaintext export, vault deleted (including from the lock screen)
  - 👥 **Accounts** — account added (cookie / username / bulk) or deleted
  - ⚠️ **Sensitive** — cookie copied, launch link created
- Local relay `POST /api/notify` — accepts **only** `discord.com` webhook URLs
  (no SSRF), never follows redirects, caps payload size, throttles to ≤1
  request/second (Discord-safe), passes through rate-limit/404 errors
  clearly. Alerts never contain cookies, passwords, or the webhook URL.
- Webhook config stored in browser prefs (not the vault) deliberately, so
  lock-screen events still fire; cleared by *Delete everything*.
- Test-alert button with validation feedback.
- New smoke checks (settings panel present, `notify()` no-ops without a URL).

### Changed
- Backup filenames now use the `rovault-` prefix.

## [1.0.0] — 2026-12-05

Initial release — the full web edition feature set.

### Added
- **Encrypted vault** — AES-256-GCM with PBKDF2 (250k rounds), master-password
  create/unlock/lock, wrong-password handling, auto-lock (5/15/30/60 min),
  change password, encrypted export/import with merge, double-confirmed
  plaintext export, delete-everything.
- **Accounts** — add via validated `.ROBLOSECURITY` cookie, username lookup, or
  bulk `user:pass` import; groups (create/rename/delete), aliases, notes,
  favorites, cards + list views, search, five sort modes, right-click menu
  (copy username/ID/password/combo/cookie, open profile, move to group,
  launch link), bulk select actions, 20-day stale-account dots.
- **Status** — batch cookie validation + live presence (Online / In game /
  Offline) with rate-limit protection and expired-cookie flags.
- **Launch** — Place ID resolution (name/icon/players via Roblox API), Job ID,
  private-server links (`vip:CODE`), Shuffle Job ID, recent + favorite games,
  per-account saved Place/Job, confirm-before-launch, launch queue with
  configurable delay, per-account authentication-ticket launches
  (`roblox-player:` deep links built exactly like the website), `roblox://`
  quick join, copy-launch-link with share warning.
- **Server browser** — public servers with players/FPS/ping, pagination,
  smallest-first sorting, join smallest, join with selected accounts.
- **Settings** — dark/light theme, card/list default, launch delay, Multi Roblox
  toggle, confirm toggle, auto-lock, backups, demo-data cleanup.
- **Help** — getting started, security rules, fair-use warning, feature
  reference, FAQ, credits.
- **Local HTTP API** — `/api/auth`, `/api/lookup`, `/api/user/:id`,
  `/api/avatars`, `/api/place/:placeId`, `/api/servers`, `/api/presence`,
  `/api/ticket`, all gated by a per-boot token + origin check.
- **Tooling** — zero runtime dependencies, `npm run check` (syntax gate),
  `npm test` (25-check happy-dom smoke test incl. encryption round-trip),
  GitHub Actions CI.

[1.1.0]: https://github.com/aidendixon602-png/RoVault/releases/tag/v1.1.0
[1.0.1]: https://github.com/aidendixon602-png/RoVault/releases/tag/v1.0.1
[1.0.0]: https://github.com/aidendixon602-png/RoVault/releases/tag/v1.0.0
