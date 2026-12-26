# Development, Building & Forking Guide — Mohasba Tracker

Technical guide for local development, running verification suites, building native Desktop (`Tauri v2` + Linux `Nix`) and Android (`Capacitor 8`) bundles, and configuring signed releases on forks.

> Back to [README.md](../README.md) · [العربية (README.ar.md)](../README.ar.md) · [Self-Hosting Guide](SELF-HOSTING.md)

---

## 1. Architecture & Module Boundaries

Mohasba Tracker is a layered modular monolith with strict one-way boundaries so one pure TypeScript domain engine drives Web, Desktop, and Android:

| Layer | Path | Responsibilities & Rules |
|---|---|---|
| **Domain** | `src/domain/*` | 100% pure TypeScript — **zero** imports from `react`, `next/*`, `@supabase/*`, DOM, or Node APIs. Covers prayer engine (`adhan`), Hijri calendar, 5-state lifecycle, sync conflict resolution, Qadaa, target evolution, Analytics v2, One-Glance export math, and 14-day alarm/quiet-window scheduling. |
| **Server** | `src/server/*`, `src/app/api/*` | Standard Node.js 22 Docker (`Next.js 16` App Router, `output: 'standalone'`). Server-only HTTP client to PostgreSQL 17 / PostgREST (`service_role` only). Zero Vercel or edge-runtime lock-in. |
| **Client & Native SPA** | `src/client/*`, `src/native-app/*` | Never imports `src/server/*` or `next/*` (ESLint-enforced). Served by Next.js for Web PWA and compiled by Vite 7 into `dist-native/` for Tauri v2 and Capacitor 8. |
| **Desktop Shell** | `src-tauri/*`, `nix/*` | Rust `1.82+` Tauri v2 shell: OS Keyring per-origin storage, loopback OAuth PKCE, offline UTC alarm daemon + `rodio` natural audio, System Tray, 4 global hotkeys, Compact Floating overlay, Ed25519 signed updater, and Nix flake packaging. |
| **Android Shell** | `android/*` | Capacitor 8 Kotlin shell (`minSdk 24`, `targetSdk 36`): hardware `AndroidKeyStore` AES-256-GCM token storage, `Jetpack Glance` widgets (`WidgetUiStateHub` + `WorkManager`), Direct-Boot offline alarms, cross-device `Synced Dismiss`, native `PrintManager`, and dual-flavour (`github` / `play`) builds. |

For the complete live inventory of tables, RPCs, invariants, and ADRs, see:
- [`docs/baseline/system-map.md`](baseline/system-map.md)
- [`docs/baseline/invariants.md`](baseline/invariants.md)
- [`docs/baseline/adrs/`](baseline/adrs/)

---

## 2. Local Development & Verification

```bash
cp .env.example .env.local
npm ci
npm run dev
```

### Verification Suite (Safe — Never Touches Live DBs)

```bash
npm run typecheck
npm run typecheck:native
npm run lint
npm run test:unit
npm run build
npm run build:native
```

### Rust Desktop Verification

Run sequentially inside `src-tauri/` to avoid Cargo build-dir lock contention:

```bash
cd src-tauri
cargo test
cargo clippy --all-targets -- -D warnings
```

> **Integration Tests Warning:** `npm run test:integration` requires a dedicated disposable staging database with `ALLOW_TEST_DB_RESET=true` and `TEST_SUPABASE_REF=<staging-ref>` in `.env.local`. Never point it at a production or friend-shared database.

---

## 3. Desktop App (`Tauri v2`) & Linux Nix

### Local Desktop Build

Local builds use `src-tauri/tauri.conf.json` (`createUpdaterArtifacts: false`), so you can run or build locally without signing keys:

```bash
npm ci
npm run tauri dev
npm run tauri build
```

### Nix / NixOS (Linux `x86_64-linux` & `aarch64-linux`)

```bash
# Run directly with Nix Flakes
nix run github:AhmedYasser332/Mohasba

# Build locally from a checkout
nix build .#mohasba-desktop

# Enter a complete Linux Tauri v2 development shell
nix develop
```

Non-flake users can run `nix-build` (via `default.nix`) or `nix-shell` (via `shell.nix`).

### Signed Auto-Updater Setup & Rollback (For Forks)

1. Generate an Ed25519 keypair outside the repository:
   ```bash
   npm run tauri -- signer generate -w "$HOME/.tauri/mohasba.key"
   ```
2. Paste `mohasba.key.pub` into `plugins.updater.pubkey` in [`src-tauri/tauri.conf.json`](../src-tauri/tauri.conf.json), update `endpoints` to point to your fork, and commit to `main`.
3. Add repository secrets under **Settings -> Secrets and variables -> Actions**:
   - `TAURI_SIGNING_PRIVATE_KEY` (full contents of `mohasba.key`)
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` *(optional, only if you set a password)*
4. Keep 5-way version parity across:
   - `package.json`
   - `src/domain/changelog.ts` (`APP_VERSION`)
   - `src-tauri/tauri.conf.json`
   - `src-tauri/Cargo.toml` (+ `Cargo.lock`)
   - `android/app/build.gradle` (`versionName` + `versionCode = major * 10000 + minor * 100 + patch`)
5. Add release notes in `docs/releases/vX.Y.Z.md`, then tag and push (`git tag vX.Y.Z && git push origin vX.Y.Z`) to trigger [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml).
6. **Rollback Note:** Tauri's updater only installs versions strictly newer than the installed build (`installed < latest`). Editing `latest.json` stops new clients from downloading a faulty release, while rolling back already-updated machines requires publishing a higher patch release (e.g. `v2.6.2`).

---

## 4. Android App (`Capacitor 8`) Signing Setup (For Forks)

To sign release APKs (`github` + `play` flavours, verified automatically via `aapt2 dump permissions` in CI):

1. Generate a permanent release keystore outside the repository once and back it up safely:
   ```bash
   keytool -genkeypair -v -keystore mohasba-release.jks -alias mohasba -keyalg RSA -keysize 4096 -validity 10000
   ```
2. Add repository secrets under **Settings -> Secrets and variables -> Actions**:
   - `ANDROID_KEYSTORE_BASE64` (base64-encoded `mohasba-release.jks`)
   - `ANDROID_KEYSTORE_PASSWORD`
   - `ANDROID_KEY_ALIAS`
   - `ANDROID_KEY_PASSWORD`
   - `ANDROID_GOOGLE_SERVICES_JSON_BASE64` *(optional — base64-encoded `google-services.json` for silent FCM wakeups; omit to build a pure FOSS APK without Firebase)*
