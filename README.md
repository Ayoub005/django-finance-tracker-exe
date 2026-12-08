# Finance Tracker — Desktop & Android App

Offline-first app for Windows, Mac and Android phones for Finance Tracker, built with [Tauri v2](https://tauri.app)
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
- Android: the same app with a phone layout (bottom tabs, add button, bottom-sheet forms,
  back button closes forms first)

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

## Phone layout

`src/mobile.js` turns on the phone layout (`html.mobile-ui`) on Android/iPhone, or on
narrow screens when not running as the desktop app (the website demo). `src/mobile.css`
holds all the phone styles, so the desktop look is unchanged.

To build the Android app on your own computer you need Android Studio (SDK + NDK) and
Java 17, then:

```bash
npx tauri android init     # once
npx tauri android dev      # run on a connected phone or emulator
```

## Publishing a new version

1. On GitHub, open **Actions → Build desktop app → Run workflow**.
2. Type the new version (for example `1.0.1`) and click **Run workflow**.
3. About 15–25 minutes later a new **Release** appears with four files:
   `FinanceTracker-Windows-Setup.exe`, `FinanceTracker-macOS-AppleSilicon.dmg`,
   `FinanceTracker-macOS-Intel.dmg` and `FinanceTracker-Android.apk`.

The website's Download page always links to the newest release, so nothing else needs
changing. Every push to `main` also builds the installers (as workflow artifacts)
without publishing them.

### Android signing key

Phones only install signed APKs, and an update must be signed with the same key as the
version already installed. Without a key in the repository secrets, the build uses a new
temporary key each time (people then have to uninstall before updating).

To use one permanent key, make it once on your computer (Java's `keytool`):

```bash
keytool -genkeypair -keystore financetracker.keystore -alias financetracker -keyalg RSA -keysize 2048 -validity 10000
```

Keep that file and its password safe and private (never commit it). Then in
**Settings → Secrets and variables → Actions** add:
`ANDROID_KEYSTORE_BASE64` (the file as base64: `base64 -w0 financetracker.keystore`),
`ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_ALIAS` (`financetracker`).
