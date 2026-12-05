# Contributing

Thanks for helping improve **RoVault** (Roblox Account Manager — Web Edition)!

## Ground rules

1. **Own accounts only.** PRs that add cookie-stealing, account-takeover, or
   "works on other people's accounts" functionality will be rejected.
2. **Risky features off by default.** Anything that touches multi-instance,
   automation, or ToS-sensitive behavior must ship disabled with a clear
   warning (see ROADMAP.md → Non-goals).
3. **Zero runtime dependencies** unless there's a strong, discussed reason.
   The browser platform + one small Node server should stay enough.
4. **No secrets in the repo.** Never commit vault files, cookies, or
   plaintext exports (`.gitignore` blocks the common ones — keep it that way).

## Dev setup

```bash
git clone https://github.com/aidendixon602-png/RoVault.git
cd RoVault
npm ci            # dev deps only (happy-dom for tests)
npm start         # http://localhost:3000
```

## Before you open a PR

```bash
npm run check     # syntax gate: server + all frontend modules
npm test          # happy-dom smoke test (25 checks, includes AES round-trip)
```

Both must pass; CI runs the same two commands on every push/PR.

## Style

- **ES modules**, vanilla JS, no framework, no build step.
- Frontend lives in `public/` (`index.html`, `styles.css`, `js/*`).
  Keep modules small: `store` = state, `api` = server calls, `ui` = primitives,
  `app` = views + wiring.
- Server: plain `node:http`, explicit routes in `server.js`, all Roblox calls
  go through the proxy (the browser must never talk to roblox.com directly).
- Use the existing helpers (`esc()`, `toast()`, `openModal()`, `copyText()`)
  instead of re-implementing — especially `esc()` for anything user-supplied.
- CSS: add styles under the existing section banners; both themes must look
  right (check `html[data-theme="light"]`).

## Pull requests

- One logical change per PR; describe *what* and *why*.
- New features need: Help-page entry + a line in `CHANGELOG.md`.
- Bug reports → GitHub Issues with repro steps and browser/OS.

## Security

Please **don't** open public issues for vulnerabilities that expose other
users' vaults or cookies — report privately to the maintainer first.
