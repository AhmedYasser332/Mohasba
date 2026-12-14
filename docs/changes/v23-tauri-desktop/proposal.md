# Change Proposal: v2.3 Tauri v2 Desktop App

- **Track ID:** `lane3-v23-tauri-desktop`
- **Lane:** `lane3` (Architectural Evolution)
- **Baseline:** `v2.2.0` (`beadfc3`, ADR-001)
- **Target Release:** `v2.3.0` (`APP_VERSION = '2.3.0'`, `MIN_CLIENT_VERSION = '2.2.0'` — backward compatible)
- **Capabilities:** `desktop-native-shell`, `auth-keyring-oauth`, `offline-alarm-daemon`, `system-tray-lifecycle`

---

## Problem & Goal

With the `v2.2.0` Shared Native Foundation shipped (`dist-native/` Vite 7 static bundle, Dual-Mode Bearer Auth, Server-Mediated Native PKCE Google OAuth, pure-TS 14-day `buildNativeSchedulerSnapshot`, and 12 bundled CC0 non-musical `.wav` sounds), users still rely on a browser tab + server `ntfy`/Web Push while sitting at their computer. Browser tabs throttle background timers, cannot play reliable offline alarms when closed, lack global hotkeys, and cannot coordinate presence with a user's phone.

**Goal:** Ship the native **Tauri v2 Desktop App (`v2.3.0`)** over the existing `dist-native/` React UI with:
1. **OS-Secured Auth:** Native OS Keyring (`keyring` v3) Bearer token storage scoped per `server_origin` (Fail-Closed on headless Linux) + local loopback (`127.0.0.1:<ephemeral>/oauth/callback`) Native PKCE Google OAuth matching the live `v2.2` server endpoints.
2. **Offline Rust Alarm Daemon & Non-Musical Audio (`rodio`):** Wall-clock UTC scheduler running independently of the WebView, sleep/wake 15-minute grace recovery, `gentle` (one-shot sound + non-focus-stealing OS Toast) vs `alarm` (Always-on-Top Mini Alarm Popup with **Open & Log Period** primary CTA, capped Snooze, optional post-dismiss accountability follow-up check, and 3-minute safety cap), optional local custom audio (`<= 5 MB`), volume/fade-in controls, and ephemeral Tray Quick Alarms.
3. **3-Layer Multi-Device Alarm Coordination:** Prevents annoying simultaneous ringing across Desktop, Mobile (`v2.4`), and Web by combining Desktop OS Presence Detection (default: fire only when active at PC `< 5m` idle & unlocked), optional Desktop `alarm -> gentle` downgrade, and an additive synced `target_devices` (`all | desktop | mobile`) field on `alarm_rules` alongside `max_snoozes` and `follow_up_check_min` via non-breaking Migration `0015`.
4. **Desktop Ergonomics (`< 3s` Logging Without Mouse):** System Tray background lifecycle, Single-Instance, optional Autostart (start hidden in Tray), 3 customizable OS Global Hotkeys (`Toggle`, `Open Now`, `Open One-Glance`), full keyboard-first navigation & bulk actions inside `NowView` (shared on Web + Desktop), and optional `Esc`-to-Tray hide.
5. **Silent Background In-App Updater & Multi-OS Packaging:** Signed Ed25519 `tauri-plugin-updater` via GitHub Releases (`latest.json`) with silent background download, calm top banner, passive per-user install on explicit restart click (and silent Quit install on macOS/Linux AppImage), wired directly into `426 CLIENT_UPDATE_REQUIRED`, plus local Windows NSIS build + GitHub Actions release matrix (`Windows NSIS`, `Linux AppImage/deb`, `macOS DMG` best-effort).

---

## Scope & Non-Goals

### In Scope
- `src-tauri/` Rust Tauri v2 shell, least-privilege per-window capabilities (`main` + `alarm-popup`), strict CSP, and brand icons generated from `public/icons/icon-512.png`.
- `src/native-app/` Tauri boot wiring (`main.tsx` + `alarm-popup.html` / `alarm-popup-main.tsx`) and dedicated runtime bridges under `src/client/runtime/tauri/` without growing `src/client/components/app-shell.tsx` (`841` LOC).
- Rust modules (`keyring_store.rs`, `oauth_loopback.rs`, `scheduler/{types,presence,audio,engine}.rs`, `tray.rs`, `hotkeys.rs`, `window_state.rs`, `updater.rs`), each modular and bounded (`<= 450` LOC target).
- Additive, backward-compatible SQL Migration `supabase/migrations/0015_v23_alarm_controls.sql` adding `target_devices`, `max_snoozes`, and `follow_up_check_min` to `public.alarm_rules` and updating `create_alarm_rule_atomic` and `upsert_import_entities_atomic` (preserving 1 overload per RPC, `SECURITY INVOKER`, `SET search_path = ''`, `service_role`-only `EXECUTE`).
- Domain + API + UI updates for the 3 additive `alarm_rules` fields (`src/domain/scheduler/*`, `src/server/services/crud/alarm-rules-crud.ts`, `export-service.ts`, `import-service.ts`, `src/client/components/settings/alarms/*`).
- Keyboard-first `NowView` navigation (`use-now-keyboard.ts`) and 2 customizable shortcuts (`now_bulk_mosque`, `now_bulk_period`) in `src/domain/shortcuts.ts`, working on both Web and Desktop.
- Dedicated Desktop Settings section (`src/client/components/settings/desktop-section.tsx`, rendered only when `detectClientRuntime() === 'tauri'`), calm top update banner (`desktop-update-banner.tsx`), and `ClientUpdateModal` native updater hook.
- GitHub Actions release workflow (`.github/workflows/desktop-release.yml`) and `README.md` Desktop installation / SmartScreen / macOS Gatekeeper documentation.
- Dual-environment Web + Migration `0015` deployment (Staging `test.medolingo.me` → Production `mohasba.medolingo.me`) and local Windows NSIS `.exe` verification.

### Explicit Non-Goals (Out of Scope for `v2.3`)
- **Zero edits to `ntfy`:** `src/client/components/settings/ntfy-section.tsx` and `/api/cron/tick` `ntfy` dispatch remain 100% untouched until `v2.5`.
- **No gimmicky wake-up missions:** Math equations, typing challenges, camera/QR/step missions are explicitly rejected as misaligned with Mohasba's accountability-logging vision.
- **No Android / Capacitor work:** Deferred strictly to `v2.4` (which will cleanly inherit `target_devices`, `max_snoozes`, and `follow_up_check_min`).
- **No paid Authenticode / Apple Developer ID code signing:** Unsigned OS installers use documented SmartScreen/Gatekeeper guidance while Tauri's Ed25519 updater signing provides cryptographic update integrity at zero cost.
- **No OS motherboard wake-from-S3/Hibernate daemons:** Alarms run whenever the OS is awake; sleep/wake gaps are handled cleanly by the 15-minute grace window.
- **No music or melodic audio:** Strictly non-musical bundled natural `.wav` files (or user's own local file).

---

## Risks & Edge Cases

1. **WebView Throttling / Suspension When Minimized to Tray:**
   - *Risk:* Running timers or `AudioContext` inside WebView2/WebKitGTK causes missed or delayed alarms when hidden.
   - *Mitigation:* Entire alarm clock, persistence, presence check, and `rodio` audio engine execute in dedicated Rust threads outside the WebView lifecycle.
2. **Sleep / Hibernate Wake Alarm Flood:**
   - *Risk:* Waking a laptop in the morning after overnight sleep triggers 4–5 overdue alarms loudly in sequence.
   - *Mitigation:* Wall-clock UTC checks with a strict **15-minute grace window** (and `windowEndInstantMs` check). Alarms older than 15 minutes (or past their period end) are silently marked fired in `fired-ledger.json` and collapsed into at most one silent summary OS notification.
3. **Multi-Device Simultaneous Ringing (Phone + PC + Browser):**
   - *Risk:* Same prayer alarm rings simultaneously on laptop and phone.
   - *Mitigation:* 3-layer coordination: (a) Desktop defaults to OS Presence Mode (`active_only`: fires only when idle `< 5m` & screen unlocked), (b) optional Desktop `alarm -> gentle` downgrade, (c) synced per-rule `target_devices` (`all | desktop | mobile`), plus automatic cancellation of `only_if_unlogged` & follow-up reminders upon sync/log.
4. **Headless Linux Missing D-Bus Secret Service (`keyring` Failure):**
   - *Risk:* Minimal Linux WMs (i3, Hyprland) without GNOME Keyring / KWallet fail `keyring::Entry::set_password`.
   - *Mitigation:* Strict **Fail-Closed** behavior — Rust reports `{ available: false }`, client retains the Bearer token strictly in process RAM for the current session with a clear Arabic warning banner, and NEVER writes plaintext tokens to disk, `localStorage`, or IndexedDB.
5. **Windows Updater Killing Unsaved Offline Outbox or Active Input:**
   - *Risk:* Silent installer restarts the `.exe` mid-typing or while `OutboxEngine` has pending offline mutations.
   - *Mitigation:* Background download + signature verification only; never force-restart mid-session. Show a calm top banner; run a bounded `1.5s` `prepare-quit` flush confirming zero in-flight IDB writes (while allowing durable paused outbox items so `426` upgrades never deadlock), and on Windows NSIS install only on explicit restart click (macOS/Linux AppImage also support silent install on Quit).
6. **Global Hotkey Collisions & Linux Wayland Limitations:**
   - *Risk:* Another app (AutoHotkey, IDE, GPU overlay) already owns a shortcut on Windows, or pure Wayland blocks global key grabs.
   - *Mitigation:* Never crash on registration error; surface per-hotkey status (`مفعّل` / `متعارض مع تطبيق آخر` / `غير مدعوم على Wayland`) in Desktop Settings, allow disabling/rebinding every hotkey, and call `unregister_all()` on clean exit.
7. **Corrupt or Unsupported `custom_local` Audio File / Path Traversal:**
   - *Risk:* User selects a malformed file, huge binary, or WebView sends a forged path to Rust audio playback.
   - *Mitigation:* Bundled sounds resolve strictly via static allowlist ID inside `resource_dir()`. `custom_local` is imported via native OS file dialog, size-capped (`<= 5 MiB`), magic-byte checked (`WAV`/`OGG`/`MP3`), test-decoded with `rodio::Decoder` before atomic copy into `app_data_dir`, and falls back safely to `water_drop.wav` on any runtime decode error.
8. **External Monitor Unplugged (Off-Screen Saved Window Position):**
   - *Risk:* Restoring saved `(x, y)` coordinates places the window off-screen on a single-laptop setup.
   - *Mitigation:* Validate saved rect intersection against `app.available_monitors()` before applying; fall back to centered `1280×820` if out of bounds.
9. **Multi-Account / Multi-Server Local Persistence Leakage:**
   - *Risk:* Switching from `test.medolingo.me` to `mohasba.medolingo.me` (or logging out) leaves stale Rust alarm snapshots, quick alarms, or keyring tokens from the prior server/account.
   - *Mitigation:* Scope OS Keyring entries by `sha256(normalized_server_origin)`; bump a monotonic `session_epoch` inside `clear_scheduler_state` (cancelling pending debounced snapshot pushes first and rejecting stale epochs/origins in `sync_scheduler_snapshot`), wipe `scheduler-snapshot.json`, `fired-ledger.json`, snooze queue, follow-up queue, active `alarm-popup` queue, stop active `rodio` playback, and hide `alarm-popup` on logout or `server_origin` switch.
10. **Monolith Creep in `app-shell.tsx` (`841` LOC):**
    - *Risk:* Adding Tauri listeners, updater state, hotkey handlers, and scheduler snapshot pushes directly to `app-shell.tsx` breaches the `900` LOC hard cap.
    - *Mitigation:* All Desktop runtime integration lives in isolated modules under `src/client/runtime/tauri/*` and `src/client/components/shell/desktop-runtime-bridge.tsx` (headless mount component), leaving `app-shell.tsx` net-neutral or smaller.

---

## Decisions & User Input

Confirmed across 3 interactive `/grilling` rounds (`Q1`–`Q13`) on `2026-12-13`:
- **Q1 (Target OS & Distribution):** Build and test locally on **Windows (NSIS `.exe` per-user)**; run GitHub Actions release matrix for **Windows + Linux (`.AppImage`, `.deb`) + macOS (`.dmg` best-effort)** with README notes for SmartScreen and macOS `xattr`.
- **Q2 (Alarm Firing UX & Engine):** Rust `rodio` (`0.20`) audio (lazy `OutputStream` per playback so sleep/wake and headphone switches never break audio) for both styles; `gentle` plays once + non-focus-stealing OS Toast (opening the app via Tray left-click or `Ctrl+Alt+N`); `alarm` loops (3-minute safety cap, keeping popup visible silently with `+N` queued badge) + opens a **non-activating** Always-on-Top **Mini Alarm Popup** (`focused: false`, no button autofocus, `750ms` key-press guard so typing never accidentally dismisses an alarm) with **«فتح وتسجيل الفترة الآن»** as primary CTA, **غفوة (Snooze)** (authoritatively capped in Rust), and **إيقاف (Dismiss)**.
- **Q3 (Tray, Single-Instance & Autostart):** Window `X` hides to System Tray by default (configurable); smart Tray menu with live status, Open, Open Now, Quick Alarm, Mute 1h, and Quit; Single-Instance focus handoff; Autostart OFF by default with optional **"Start hidden in Tray"**.
- **Q4 (Sleep/Wake Recovery):** **15-minute grace window** (fire if `< 15m` overdue and period still open; older alarms marked fired silently and collapsed into at most one silent summary notification).
- **Q5 & Q9 (Silent Background Updater):** Signed Ed25519 `tauri-plugin-updater` via GitHub Releases (`latest.json`); silent background download & verification → calm top banner (*«تحديث جاهز — أعد التشغيل الآن»*) + passive per-user install on click (and silent install-on-Quit on macOS/Linux AppImage; on Windows NSIS installs on explicit banner click so Quit never unexpectedly relaunches the window) + toggle for notify-only mode + wired into `426 ClientUpdateModal`.
- **Q6 (Custom Local Audio):** Included in `v2.3` (`<= 5 MB` `.wav`/`.mp3`/`.ogg`, magic-byte + decode verified, copied to `app_data_dir`, local-only, fallback to `water_drop`).
- **Q7 (Multi-Device Coordination):** 3-layer design — Desktop OS Presence Mode (default `active_only` `< 5m` idle & unlocked, plus `always` and `off`) + optional Desktop `alarm -> gentle` downgrade + synced `target_devices` (`all | desktop | mobile`) on `alarm_rules` + `only_if_unlogged` sync cancellation.
- **Q8 (Global Hotkeys & `NowView` Keyboard Ergonomics):** 3 customizable OS Global Hotkeys (`Ctrl+Alt+M` Toggle, `Ctrl+Alt+N` Open Now, `Ctrl+Alt+G` Open One-Glance) + full keyboard-first `NowView` (arrows + `1/2/3/4/X/Space/Enter` + customizable `Alt+M` "تم في المسجد" & `Alt+A` "تم الفترة كلها") + optional `Esc`-to-Tray hide.
- **Q10 (Keyring & Window State):** OS Keyring scoped per `server_origin` (`me.medolingo.mohasba.desktop`), Fail-Closed session-only RAM fallback on headless Linux; saved window geometry with monitor-bounds validation.
- **Q11 (Audio Polish & Branding):** Alarm volume slider (`10%–100%`), configurable gradual fade-in (`0–30s`), real Rust Test Alarm buttons (`gentle` & `alarm`), and brand-aligned Tauri icons.
- **Q12 (Accountability-Aligned Alarm Controls — Vision Filter Applied):** Explicitly **excluded** gimmicky `dismiss_challenge` (math/typing missions); **included** `max_snoozes` (`0–10` or unlimited, default `3`), accountability-focused `follow_up_check_min` (auto-cancelled when the period is logged), and local Tray `Quick Alarm`.
- **Q13 (Additive Migration & Versioning):** Ship additive non-breaking `0015_v23_alarm_controls.sql`, bump `APP_VERSION = '2.3.0'`, keep `MIN_CLIENT_VERSION = '2.2.0'`, and deploy Web + `0015` sequentially to Staging then Production alongside the Desktop release.
