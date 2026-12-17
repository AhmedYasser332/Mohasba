# Tasks — `v2.4.1` Android Shell Polish, Safe-Area Insets & Widget Previews

- [x] **1. Fix Android Window Theme, ActionBar Bug & Native SystemBars Insets**
  - Update `android/app/src/main/res/values/colors.xml`, `values-night/colors.xml`, `values/styles.xml`, and `MainActivity.kt` (remove premature `enableEdgeToEdge()` before `super.onCreate()`, ensure `windowActionBar=false` / `windowNoTitle=true` and *Al-Mizan* `mohasba_window_bg` on both launch and main themes, eliminate Capacitor's default `@drawable/splash`).
  - Update `src/native-app/index.html` and `capacitor.config.ts` so Capacitor 8 `SystemBars` applies native `decorView` padding for status bar, 3-button/gesture nav bar, and IME keyboard with zero overlap.
  - Sync `SystemBars.setStyle()` with app `data-theme` in `src/client/components/shell/capacitor-runtime-bridge.tsx` (optional safe guard).
- [x] **2. Add Authentic Previews, R8 Keep Rules & BiDi Fix for Both Glance Widgets (`4×2` & `2×2`)**
  - Shorten widget labels in `android/app/src/main/res/values/strings.xml` (`تسجيل سريع`, `حالة مختصرة`).
  - Add explicit scoped `-keep` rules for `GlanceAppWidget` and `GlanceAppWidgetReceiver` in `android/app/proguard-rules.pro`.
  - Apply Unicode RTL Isolate (`\u2067...\u2069`) to Arabic/numeric strings in `QuickLogGlanceWidget.kt` and `CompactStatusGlanceWidget.kt` so English-OS phones render Hijri dates and deed targets in natural Arabic order.
  - Create `scripts/generate-android-widget-previews.mjs` and generate high-res Arabic RTL PNGs in `android/app/src/main/res/drawable-nodpi/` (`widget_preview_quick_log.png`, `widget_preview_compact_status.png`); visually verify generated PNGs via research subagent.
  - Create RemoteViews-safe XML `previewLayout` files (`res/layout/widget_preview_quick_log.xml`, `res/layout/widget_preview_compact_status.xml`) + shape drawables and wire `android:previewImage` + `android:previewLayout` in `widget_quick_log_info.xml` and `widget_compact_status_info.xml`.
- [x] **3. Unified `v2.4.1` Version Parity, Verification, Deploy & Release**
  - Bump 5-way version to `2.4.1` (`versionCode 20401`) across `package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (+ `Cargo.lock`), and `android/app/build.gradle`; update `tests/domain/changelog.test.ts` and `docs/baseline/system-map.md`.
  - Run `tsc --noEmit`, `typecheck:native`, `eslint src`, `test:unit`, `next build`, `build:native` + `cap sync android`, `cargo test --lib` + `cargo clippy --all-targets -- -D warnings`, verify `ntfy-section.tsx` `0` diff.
  - Archive SFS track, promote baseline `2.4.1`, commit & merge to `main`, push `origin main`, verify green GitHub Actions `ci.yml` (`android-check`), deploy Staging & Production Docker containers, and push unified tag `v2.4.1`.
