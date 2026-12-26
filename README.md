<div align="center">

<img src="public/icons/icon-192.png" alt="Mohasba Tracker Logo" width="88" height="88" />

# Mohasba Tracker · جدول المحاسبة

**Offline-first Islamic worship & habit accountability across Web, Desktop, and Android.**  
Built for `<3s` one-thumb logging after prayer and a high-density weekly ledger on desktop.

[![Latest Release](https://img.shields.io/github/v/release/AhmedYasser332/Mohasba?style=flat-square&color=0d6e6e&label=Release)](https://github.com/AhmedYasser332/Mohasba/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/AhmedYasser332/Mohasba/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/AhmedYasser332/Mohasba/actions/workflows/ci.yml)
[![Platforms](https://img.shields.io/badge/Platforms-Web%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20macOS%20%C2%B7%20Android-1f2937?style=flat-square)](#-download--install)
[![Nix Flake](https://img.shields.io/badge/Nix-Flake-5277C3?style=flat-square&logo=nixos&logoColor=white)](flake.nix)
[![License: MIT](https://img.shields.io/badge/License-MIT-0d6e6e?style=flat-square)](LICENSE)

**[العربية (README.ar.md)](README.ar.md)** · **[Download](#-download--install)** · **[Screenshots](#-screenshots)** · **[Self-Host](docs/SELF-HOSTING.md)** · **[Development](docs/DEVELOPMENT.md)**

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/desktop-weekly-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/desktop-weekly-light.png" />
  <img alt="Mohasba Tracker — Weekly One-Glance Accountability Ledger" src="docs/assets/screenshots/desktop-weekly-light.png" width="100%" />
</picture>

<sub><em>Weekly One-Glance Mode («نظرة واحدة») — automatically adapts to your GitHub Light or Dark theme.</em></sub>

</div>

---

## Why Mohasba?

Most habit trackers assume a midnight day reset, require a constant internet connection, and clutter daily worship with gamification noise. **Mohasba Tracker** is designed specifically around Islamic daily practice:

| | Core Capability | What You Get |
|---|---|---|
| ⚡ | **`<3s` Offline-First Logging** | Instant IndexedDB writes with 5-second undo, offline sync outbox, and real-time cross-device updates (SSE + optional silent Android FCM). Works seamlessly in Airplane Mode. |
| 🕌 | **Local Prayer Engine & Hijri Calendar** | Zero external prayer APIs (`adhan` local math). Supports **Fajr**, **Maghrib** (night-first Sharia day), and **Midnight** rollovers, DST transitions, Umm al-Qura Hijri dates, and White Days markers. |
| 📊 | **Weekly Ledger, Qadaa & Target Evolution** | Zero-scroll **One-Glance** desktop view, full keyboard navigation, automatic cross-week **Qadaa (`القضاء`)** tracking, and **Target Evolution** that raises daily goals without rewriting history. |
| 📈 | **Analytics v2 & Private Export Studio** | Week-over-week trends, `7/30/90`-day activity heatmap, unlimited **Weekly Muhasabah (`المراجعة الأسبوعية`)**, and a live **One-Glance PDF / CSV Export Studio** where you can hide private deeds with zero trace. |
| 🔔 | **Zero-Music Offline Alarms & Quiet Windows** | Up to 60 synced rules, 12 bundled CC0 natural sounds (strictly zero music), automatic prayer quiet windows, cross-device **Synced Dismiss**, and desktop idle detection. |
| 🔒 | **Self-Hostable & Privacy-First** | Run for yourself or an invite-only friend group. Server-only PostgreSQL 17 + PostgREST (or Supabase Cloud), default-deny RLS across all 25 tables, OS Keyring / Android Keystore tokens, and encrypted GFS backups. |

---

## Screenshots

### Analytics v2 & One-Glance PDF Export Studio

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/desktop-analytics-dark.png" alt="Analytics v2 — Heatmap & Overview" width="100%" />
      <br />
      <sub><strong>Analytics v2</strong> — 90-day intensity heatmap, WoW deltas, and Weekly Muhasabah</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/desktop-export-studio-light.png" alt="One-Glance Multi-Week PDF Export Studio" width="100%" />
      <br />
      <sub><strong>One-Glance Export Studio</strong> — Hide private deeds inline before printing multi-week A4 PDFs</sub>
    </td>
  </tr>
</table>

### Mobile & Narrow-Screen Experience (`360px+` RTL)

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/mobile-now-dark.png" alt="Mobile Now View — Fast Street Logging" width="290" />
      <br />
      <sub><strong>Now View («الآن»)</strong> — One-thumb logging, prayer horizon rail, and one-tap mosque completion</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/mobile-weekly-light.png" alt="Mobile Weekly Accountability Cards" width="290" />
      <br />
      <sub><strong>Weekly Cards</strong> — Touch-friendly 7-day accountability built for 360px+ phones</sub>
    </td>
  </tr>
</table>

---

## Download & Install

Pre-built signed binaries are published automatically on **[GitHub Releases](https://github.com/AhmedYasser332/Mohasba/releases/latest)**:

| Platform | Package | Highlights |
|---|---|---|
| **Web PWA** | Any modern browser | Installable offline PWA with Service Worker shell & Web Push |
| **Windows** | `.exe` (NSIS Installer) | Tauri v2, System Tray, 4 global hotkeys, Compact Floating overlay (`Ctrl+Alt+N`), Ed25519 auto-updates |
| **Linux** | `.AppImage` · `.deb` · **Nix Flake** | Native Tauri v2 + official source-built Nix package (`nix run github:AhmedYasser332/Mohasba`) |
| **macOS** | `.dmg` | Native Tauri v2 desktop shell + OS Keychain storage |
| **Android** | `.apk` (`github` & `play` flavours) | Capacitor 8, interactive **Jetpack Glance** home widgets (`4×2` & `2×2`), Direct-Boot offline alarms, SHA-256 self-updater |

<details>
<summary><strong>First-run notes (Windows SmartScreen, macOS Gatekeeper, Linux Nix)</strong></summary>

- **Windows:** Because this open-source project is distributed without a paid OS code-signing certificate, SmartScreen may prompt on first run — click **More info -> Run anyway**. In-app updates are cryptographically verified via Tauri Ed25519 signatures.
- **macOS:** If Gatekeeper blocks the first launch, run `xattr -cr /Applications/Mohasba.app` or right-click -> **Open**.
- **Linux:** Use `.AppImage` for automatic in-app updates, or run directly on Nix/NixOS with:
  ```bash
  nix run github:AhmedYasser332/Mohasba
  ```

</details>

---

## Quick Start (Self-Host in 3 Minutes)

Mohasba runs on a single lightweight **Docker (`node:22-alpine`)** target paired with **Self-Hosted PostgreSQL 17 + PostgREST** (recommended) or **Supabase Cloud**.

```bash
git clone https://github.com/AhmedYasser332/Mohasba.git
cd Mohasba
cp .env.example .env && chmod 600 .env
# Fill in secrets in .env, then start PostgreSQL + PostgREST + App:
docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml up -d --build
COMPOSE_PROJECT_NAME=mohasba-prod ./scripts/apply-migration.sh
```

- **Full Self-Hosting & Production Operations Guide** (PG17 + PostgREST, Supabase Cloud, 21 SQL migrations, environment variables, Cloudflare Tunnel / Caddy, encrypted GFS Google Drive backups, VPS watchdog): **[`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md)**
- **Local Development, Desktop/Android Builds & Fork Signing Guide**: **[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)**

---

## Architecture at a Glance

One pure TypeScript domain engine (`src/domain/*`) powers all three platforms with zero code duplication:

| Layer | Stack | Path |
|---|---|---|
| **Domain Engine** | 100% Pure TypeScript (`adhan`, Hijri, Qadaa, Analytics, Alarm Scheduler) | [`src/domain/`](src/domain) |
| **Web & API Server** | Next.js 16 App Router (`output: 'standalone'`), Node.js 22 Docker | [`src/server/`](src/server), [`src/app/api/`](src/app/api) |
| **Shared Client UI** | React 19 + Vite 7 static native bundle (`dist-native/`) | [`src/client/`](src/client), [`src/native-app/`](src/native-app) |
| **Desktop App** | Rust `1.82+` + Tauri v2 (`rodio` natural audio, OS Keyring, System Tray) | [`src-tauri/`](src-tauri), [`nix/`](nix) |
| **Android App** | Kotlin + Capacitor 8 + Jetpack Glance Widgets + `AndroidKeyStore` | [`android/`](android) |

Deep technical references: [`docs/baseline/system-map.md`](docs/baseline/system-map.md) · [`docs/baseline/invariants.md`](docs/baseline/invariants.md) · [`docs/baseline/adrs/`](docs/baseline/adrs)

---

## Roadmap

- ✅ **`v2.3` – `v2.4`**: Shared Native Foundation, Tauri v2 Desktop App (Compact Floating overlay, System Tray, hotkeys, Ed25519 updates), and Capacitor 8 Android App (`Jetpack Glance` widgets, Doze & Direct-Boot alarms, `Synced Dismiss`).
- ✅ **`v2.5`**: Real-Time Sync (SSE + silent FCM), Maghrib night-first rollover, Linux Nix packaging, Self-Hosted PG17 + PostgREST, Cloudflare Turnstile, encrypted GFS Google Drive backups, and VPS watchdog.
- ✅ **`v2.6`**: Analytics v2 & 90-day Heatmap, unlimited Weekly Muhasabah, **One-Glance Multi-Week PDF Export Studio**, 2-Step AI Smart Import, Two-Way In-App Feedback, Live Owner Controls, narrow-mobile ergonomics, and automated GitHub Release notes.
- 🔜 **`v2.7`**: Scoped Accountability Sharing (`المتابعة الخاصة للأوراد`) & Quiet Time-Boxed Friend Challenges (`تحديات الأصحاب الهادئة`).

---

## License

Released under the [MIT License](LICENSE).
