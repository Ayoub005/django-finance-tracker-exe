# Finance Tracker — Desktop App

Offline-first desktop app for Finance Tracker, built with [Tauri v2](https://tauri.app)
(plain HTML/JS front end in `src/`, Rust shell in `src-tauri/`). It keeps a local SQLite
database (`finance.db`) and syncs with the Django server
([django-finance-tracker](https://github.com/Ayoub005/django-finance-tracker)).

## Features
- Expenses dashboard, multi-currency with live rates, custom categories and currencies
- Trust Vault (money lent/borrowed), settlements, due dates
- Recycle bin, recurring bills, monthly budget and spending insights
- Export to styled PDF, Excel, CSV and JSON
- Works offline; changes are queued and synced when the connection is back
- 4-digit app lock, stealth mode, command palette (Ctrl + K)
- Languages: English, French, Chinese, Arabic, Darija

## How sync works
- Every local row has a `sync_status` (`synced`, `pending_create`, `pending_delete`,
  `pending_restore`, `pending_permanent_delete`).
- Every 15 seconds, when the window gets focus, and when the connection comes back,
  pending changes are pushed to `/api/…`, then the full list is pulled with
  `?include_deleted=1`.
- Rows that were permanently deleted on the server are removed locally. Rows with
  unsynced local changes are never overwritten.
- Settings (categories, currencies, budget, recurring bills, language) sync through
  `/api/preferences/`.

The server address is set once, as `API_BASE` at the top of `src/main.js`.

## Develop

```bash
npm install
npm run tauri dev      # run the app
npm run tauri build    # build an installer for this OS
```

Requires Node 20+ and Rust (stable).

## Publishing a new version

1. On GitHub, open **Actions → Build desktop app → Run workflow**.
2. Type the new version (for example `1.0.1`) and click **Run workflow**.
3. About 15 minutes later a new **Release** appears with three installers:
   `FinanceTracker-Windows-Setup.exe`, `FinanceTracker-macOS-AppleSilicon.dmg` and
   `FinanceTracker-macOS-Intel.dmg`.

The website's Download page always links to the newest release, so nothing else needs
changing. Every push to `main` also builds the installers (as workflow artifacts)
without publishing them.
