# Delta Specification: v2.3.2 Desktop Ergonomics, Quick-Now Overlay & Brand Icon

This delta amends the `v2.3.1` baseline (`docs/baseline/system-map.md`, `docs/baseline/invariants.md`, `ADR-002`). All unmodified invariants (zero `next/*` in `src/client/*`, strict `main` vs `alarm-popup` capability isolation, zero music/melodic audio, `ntfy` freeze until `v2.5`, 21-table default-deny RLS) remain in full force.

---

## 1. Brand Icon & Windows NSIS Discoverability

### 1.1 Unified App Icon (`Concept 1 — Al-Mizan Petrol`)
- **Source Asset:** User-selected `Al-Mizan Petrol` (`#0F5257` -> `#082A2E` with brushed platinum-ivory balance scale and warm brass `#D4A359` fulcrum), cropped symmetrically by `2%` to remove the faint top-edge artifact line and normalized to `1024×1024` lossless PNG.
- **Desktop Targets (`src-tauri/icons/`):**
  - Use Pillow only to perform the `2%` symmetric edge crop and generate a clean `1024×1024` squircle-masked transparent-background desktop master PNG (plus the 4 `public/icons/*.png` PWA files), then invoke `npx @tauri-apps/cli icon <desktop-master-1024.png> -o <temp-dir>` and copy **only the desktop targets** (`icon.ico` multi-res, macOS Retina `icon.icns`, `32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `icon.png`, `Square*Logo.png`, `StoreLogo.png`) into `src-tauri/icons/` (avoiding unused Tauri `android/`/`ios/` icon churn since `v2.4` uses Capacitor).
  - Set `bundle.windows.nsis.installerIcon` in `src-tauri/tauri.conf.json` to `"icons/icon.ico"`.
- **Web PWA Parity (`public/icons/`):**
  - Regenerate `public/icons/icon-512.png`, `public/icons/icon-192.png`, `public/icons/apple-touch-icon.png` (180×180), and `public/icons/icon-maskable-512.png` (full-bleed safe-zone `80%` centered emblem) from the same master asset.

### 1.2 Bilingual Windows Start Menu Shortcut (Zero Upgrade Breakage)
- `src-tauri/tauri.conf.json` MUST keep `productName: "Mohasba"` and `identifier: "me.medolingo.mohasba.desktop"` unchanged so `v2.3.0`/`v2.3.1` -> `v2.3.2` NSIS updates overwrite in-place cleanly.
- Configure `bundle.windows.nsis.installerHooks: "./nsis/installer-hooks.nsh"`.
- `src-tauri/nsis/installer-hooks.nsh` MUST be saved as **UTF-8 with BOM** (required by NSIS 3.x Unicode `makensis` for Arabic literals) and wrap both hooks in Tauri's mandatory `!macro ... !macroend` blocks using Tauri's built-in `${MAINBINARYNAME}.exe`, explicit `SetOutPath "$INSTDIR"`, and Tauri's built-in `utils.nsh` AUMID macro `!insertmacro SetLnkAppUserModelId` (which applies `${BUNDLEID}` internally with zero 3rd-party NSIS DLLs, keeping Windows 11 Taskbar grouping and toast notifications unified):
  - `!macro NSIS_HOOK_POSTINSTALL` -> `SetOutPath "$INSTDIR"`, `CreateShortCut "$SMPROGRAMS\جدول المحاسبة.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0`, `!insertmacro SetLnkAppUserModelId "$SMPROGRAMS\جدول المحاسبة.lnk"` -> `!macroend`
  - `!macro NSIS_HOOK_POSTUNINSTALL` -> `Delete "$SMPROGRAMS\جدول المحاسبة.lnk"` -> `!macroend`
- Searching either `"Mohasba"` OR `"محاسبة"` / `"جدول المحاسبة"` in Windows Start Menu resolves to the installed app; uninstalling removes both shortcuts with zero leftovers.

---

## 2. Persisted Desktop Zoom & Fullscreen

### 2.1 Zoom Controls (`70%`–`175%`, Default `100%`)
- `DesktopPrefs` adds `zoom_percent: u16` (camelCase `zoomPercent`, default `100`, sanitized/clamped `70..=175`).
- Supported desktop input triggers (active anywhere in the Tauri `main` window; all keydown handlers match physical `e.code` for Arabic-101 layout safety and call `e.preventDefault()` synchronously so WebView2's native zoom accelerator never double-zooms):
  - `Ctrl/Cmd + Equal` (including `Shift + Equal` i.e. `Ctrl++`, rejecting `Alt`/`AltGr`) / `Ctrl/Cmd + NumpadAdd` -> step `+10%` (clamped `175%` in `Full`, `120%` in `CompactNow`).
  - `Ctrl/Cmd + Minus` (rejecting `Alt`/`AltGr`) / `Ctrl/Cmd + NumpadSubtract` -> step `-10%` (clamped `70%`).
  - `Ctrl/Cmd + Digit0` (rejecting `Alt`/`AltGr`) / `Ctrl/Cmd + Numpad0` -> reset to `100%`.
  - `Ctrl/Cmd + Mouse Wheel` (non-passive listener calling `e.preventDefault()` synchronously) -> step `±10%`; Rust `window_set_zoom` applies `window.set_zoom()` immediately and runs an internal `180ms` seq-debounced atomic disk write to `desktop-prefs.json`.
- **Compact Mode Width-Aware Effective Zoom Cap & Zero-Overshoot Stepping:** While in `WindowMode::CompactNow`, effective WebView zoom is capped dynamically by `compact_max_zoom = min(120, floor(inner_logical_width * 100 / 360))` (re-applied on Compact entry and Compact resize) so the CSS viewport NEVER drops below the `360px` mobile no-overflow baseline (e.g., at default `440px` width -> `120%` yields `366px`; at `380px` min width -> `105%` yields `361px`). `DesktopWindowState` returns `zoomPercent`, `effectiveZoomPercent`, and `maxEffectiveZoomPercent`. Keyboard/wheel stepping in `CompactNow` clamps to `70..=maxEffectiveZoomPercent` and **skips IPC when `next === effectiveZoomPercent`** (and Rust preserves any persisted `prefs.zoom_percent > maxEffectiveZoomPercent` on at-cap requests) so pressing `Ctrl++` in Compact never clobbers a saved `150%` Full zoom. Exiting to `Full` restores the user's saved `zoom_percent`.
- **Cold-Boot & Reload Persistence:** Apply `loaded_prefs.zoom_percent` best-effort in `lib.rs` `.setup()` before `show()`, AND re-apply it deterministically in `Builder::on_page_load` (`PageLoadEvent::Finished` for `MAIN_WINDOW_LABEL`) so WebView2 initial navigation or `Ctrl+R`/`F5` reloads never reset zoom to `100%`.
- Desktop Settings (`DesktopAdvancedCard`) exposes a compact Zoom control (`-` / `100%` readout / `+` + Reset button) synced live via `mohasba://window-state-changed` (included in `countDesktopAdvancedModified`).

### 2.2 Fullscreen (`F11`) & Smart `Esc` Precedence
- Pressing `F11` inside the Tauri `main` window toggles OS fullscreen (`window_toggle_fullscreen`).
  - If currently in `CompactNow` mode, `F11` exits `CompactNow` cleanly first (`persist_pref = false`, preserving the user's `now_compact_mode` preference, restoring `alwaysOnTop = false` and full `min/max` size constraints), then enters fullscreen; exiting fullscreen returns to `Full` window bounds.
- While fullscreen (`window.is_fullscreen() == true`), `schedule_geometry_save` MUST be a no-op so normal window bounds in `window-state.json` are never overwritten.
- **Single Authoritative `Esc` Handler:** Remove the legacy `Esc` listener from `DesktopRuntimeBridge` so `useDesktopWindowControls` owns the sole `Esc` listener, invoking one authoritative Rust command `window_handle_escape` (only when no modal/dialog/popover/editable control is active and `!e.defaultPrevented`). Rust checks live OS state in strict order:
  1. If `window.is_fullscreen()` -> exit fullscreen (`set_fullscreen(false)`).
  2. Else if `window_mode == CompactNow` -> hide window to tray cleanly, keeping `now_compact_mode = true` intact for next `Ctrl+Alt+N`.
  3. Else if `prefs.esc_hides_to_tray == true` -> hide window to tray.

---

## 3. Stateful Compact Floating "Quick Now" Overlay Mode

### 3.1 Preferences & Stateful Memory Contract
- `DesktopPrefs` adds three backward-compatible serde-defaulted fields:
  - `now_compact_mode: bool` (`nowCompactMode`, default `true`) — remembers user's last explicit choice for `Now` (`Compact` vs `Full`).
  - `compact_always_on_top: bool` (`compactAlwaysOnTop`, default `true`) — pins Compact Now above other windows.
  - `compact_hide_on_blur: bool` (`compactHideOnBlur`, default `false`) — optional auto-hide to tray when clicking outside Compact Now.
- **Stateful Memory Rules (User-Locked):**
  1. `Ctrl+Alt+N` / Tray «فتح «الآن»» checks `prefs.now_compact_mode`:
     - If `true` -> opens/shows `main` in `WindowMode::CompactNow` and navigates to `'now'` with auto-focus.
     - If `false` -> opens/shows `main` in `WindowMode::Full` and navigates to `'now'` with auto-focus.
  2. Clicking **«توسيع للنافذة الكاملة»** inside Compact Now switches to `WindowMode::Full` **AND persists `now_compact_mode = false`**.
  3. Clicking **«وضع عائم مصغّر»** inside Full-mode `Now` switches to `WindowMode::CompactNow` **AND persists `now_compact_mode = true`**.
  4. `Ctrl+Alt+G` (One-Glance), `Ctrl+Alt+M` (Toggle Full App — when currently visible in `CompactNow`, expands directly to `Full` instead of hiding; when visible & focused in `Full`, hides to tray), Tray left-click, Tray «فتح جدول المحاسبة», Tray «فتح «نظرة واحدة»», single-instance relaunch, or explicit user navigation to any non-`now` view (`week`, `qadaa`, `analytics`, `settings`) ALWAYS transitions to `WindowMode::Full` via `open_full_main` **WITHOUT mutating `now_compact_mode`**, so the user's preferred `Now` mode is preserved.
  5. Clicking an alarm popup's «فتح في التطبيق» deep-link: if the target view is `'now'` (or root `/` with period), respects `now_compact_mode`; otherwise opens in `WindowMode::Full`.

### 3.2 Geometry Isolation & Window Constraints
- Normal window geometry persists in `window-state.json` (unchanged schema).
- Compact overlay geometry persists independently in `compact-window-state.json` (`x, y, width, height`; default `440×660` logical px, OS window min/max bounds dynamically set to `380×480` .. `640×960` logical px + `set_maximizable(false)` on `enter_compact_now`, and restored to `380×540` / unbounded max + `set_maximizable(true)` on `exit_compact_now`, with physical DPI-scaled validation against active monitors).
- First-time default placement (when `compact-window-state.json` does not exist): anchored to bottom-right of `monitor.work_area()` (respecting top/side/bottom/tall taskbars and DPI automatically, inset `16px` logical from work-area edges).
- Resizing or moving in `CompactNow` writes ONLY to `compact-window-state.json` via its own isolated `ModeGeometrySlot`; resizing or moving in `Full` writes ONLY to `window-state.json` via its own `ModeGeometrySlot`, and any `window.hide()` path synchronously flushes visible bounds first so drags within `<400ms` before `Esc` are never lost.
- A serialized `transition_lock: Mutex<()>` + timestamped suppression window (`transition_suppress_until_ms: AtomicI64`, set to `i64::MAX` while transitioning and `now_ms + 300` on guard drop) eliminates concurrent transition interleaving and absorbs asynchronous Win32 `WM_SIZE`/`WM_MOVE` events so transitions never cross-contaminate geometry files.

### 3.3 Compact Overlay UI Surface (`CompactNowHeader` + `.desktop-compact-now`)
- Active strictly when `isTauriDesktopRuntime() && windowMode === 'compact_now' && showWorkspaceViews`.
- Hides `DesktopSidebarRail` and `MobileBottomNav`; replaces full `TopBarHeader` with a streamlined `44px` `CompactNowHeader`:
  - Title `الآن` + live Sync status dot (clickable sync popover still accessible).
  - Theme toggle icon button (`44px`).
  - Expand-to-Full button (`توسيع للنافذة الكاملة`, `44px` tap target, clear icon + tooltip).
  - Hide button (`إخفاء للصينية`, `Esc`, `44px` tap target).
- In Full Mode on Desktop when `activeView === 'now'`, `TopBarHeader` adds a compact pop-out icon button (`الوضع العائم المصغّر`, `44px` tap target) next to the sync badge.
- `NowView` inside `420px` width keeps `0px` horizontal overflow and `>= 44px` tap targets (reuses existing mobile-parity layout cleanly).

---

## 4. `NowView` Keyboard Auto-Focus & Shortcut Discoverability

1. **Auto-Focus & Live-Period Reset on Open (`mohasba:now-focus-first-unlogged`):**
   - `DesktopRuntimeBridge` dispatches both live-date/period reset (`mohasba:now-reset-live`, ensuring repeated `Ctrl+Alt+N` returns to today's live active period instead of a previously browsed past day/period) and `requestNowFocusFirstUnlogged()` whenever `open_now` executes, plus `requestNowFocusFirstUnlogged()` when `windowMode` enters `'compact_now'`.
   - Because `NowView` may still be mounting or WebView focus may settle asynchronously after wake, a module-level timestamped request flag (`requestNowFocusFirstUnlogged()` with a `1500ms` expiry window) ensures `useNowKeyboard` consumes and resets (`pendingFocusUntilMs = 0`) the flag as soon as action rows are mounted — retrying once on `window` `focus` if `!document.hasFocus()` when the event arrives — zero dropped focus events.
2. **Arrow Entry From Anywhere in `NowView`:**
   - In `resolveNowRowKeyIntent` (`src/client/components/views/now-view/use-now-keyboard.ts`):
     - `ArrowDown` and `ArrowUp` (with zero modifiers, outside editable inputs, open dialogs, open popovers such as `#sync-popover-panel` / `[data-popover-open="true"]`, and menu/listbox/tablist/radiogroup widgets) MUST work **even when `isTargetInsideActionRow === false`**:
       - When outside a row: `ArrowDown` focuses the first unlogged row (or first row); `ArrowUp` focuses the last row.
       - When inside a row: moves sequentially `+1` / `-1` clamped to `[0, rows.length - 1]`.
     - Row mutation keys (`Space`, `Enter`, `1`–`4`, `X`) remain strictly gated on `hasFocusedRow && isTargetInsideActionRow` (and `!isTargetNestedInteractive` for `Space`/`Enter`) so buttons/filters outside rows are never hijacked.
   - Existing `use-now-navigation.ts` behavior (`←`/`→` periods, `Ctrl+←`/`Ctrl+→` days) remains 100% preserved.
3. **Shortcuts Help Dialog (`?`):**
   - Add a **"اختصارات تطبيق سطح المكتب"** section to `ShortcutsHelpDialog` (rendered when `isTauriDesktopRuntime()`), showing:
     - Live configured global hotkeys (`toggleWindow`, `openNow`, `openOneGlance` fetched cleanly or defaulted).
     - `F11` (ملء الشاشة), `Ctrl + / - / 0` (تكبير / تصغير / إعادة تعيين الحجم), `Esc` (الخروج من ملء الشاشة أو إخفاء النافذة العائمة).

---

## 5. Neutral Privacy-First Tray Tooltip (Anti-Riyaa, Unthrottled While Hidden)

- Add pure domain helper `computeNeutralTrayState(...)` in `src/domain/scheduler/native-runtime-helpers.ts` (returning structured neutral payload `{ state: 'locked' | 'idle' | 'complete' | 'pending', unloggedCount: number, periodEndMs: number | null }`) plus `formatNeutralTraySummary(payload, nowMs): string`:
  - Strict anti-riyaa guarantee: payload and formatted string contain **ZERO action titles, ZERO worship/deed names, and ZERO personal notes**.
  - Formatted outputs (`<= 80` chars):
    - `locked`: `"جدول المحاسبة"`
    - `pending` with `unloggedCount > 0` and `periodEndMs > nowMs`: `"جدول المحاسبة — متبقي ${N} مهام · باقي ${formattedTime}"` (e.g., `42 د` or `1 س 15 د`)
    - `complete`: `"جدول المحاسبة — الفترة مكتملة"`
    - `idle` (or once `nowMs >= periodEndMs`): `"جدول المحاسبة — جاهز"`
- **Unthrottled Hidden-Tray Countdown:** Because hidden WebView2 throttles JS `setInterval`, the client pushes the structured neutral payload via `tray_update_neutral_state` on `logs`/`periods`/`actions`/`authStatus` changes (and resets to `locked` on logout), while Rust's unthrottled background `scheduler` loop recomputes `format_neutral_tray_label(state, now_ms)` every `60s` and updates `tray.set_tooltip` + top tray status item whenever the formatted text changes (retaining backward-compatible `tray_update_summary` as well).
