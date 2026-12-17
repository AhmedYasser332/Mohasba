# Delta Spec — `v2.4.1` Android Shell Polish, Safe-Area Insets & Widget Previews

## Delta Requirements

### 1. Zero-ActionBar Branded Android Window (`MainActivity.kt`, `styles.xml`, `colors.xml`)
- `AppTheme.NoActionBarLaunch` MUST inherit `Theme.AppCompat.DayNight.NoActionBar` with explicit `windowActionBar=false`, `windowNoTitle=true`, and `android:windowBackground="@color/mohasba_window_bg"` — NEVER `@drawable/splash` (Capacitor's default blue-wave splash).
- `AppTheme.NoActionBar` MUST set `android:windowBackground="@color/mohasba_window_bg"` (`#F3F5F6` Light / `#191919` Dark) so cold start and native system bar padding match *Al-Mizan Al-Ma'dani* with zero white bar or flash.
- `MainActivity.onCreate()` MUST call `setTheme(R.style.AppTheme_NoActionBar)` before `super.onCreate(savedInstanceState)` and MUST NOT call `enableEdgeToEdge()` ahead of `super.onCreate()`, preventing premature `PhoneWindow.installDecor()` with an ActionBar.

### 2. Native System Bars Inset Framing (`capacitor.config.ts`, `src/native-app/index.html`, `capacitor-runtime-bridge.tsx`)
- Remove `viewport-fit=cover` from `src/native-app/index.html` and `initialViewportFitValueHint: 'cover'` from `capacitor.config.ts`, setting `SystemBars: { insetsHandling: 'native' }` so Capacitor 8 `SystemBars` pads the `decorView` cleanly for status bar, display cutout, 3-button/gesture navigation bar, and IME keyboard across all Android 7–16 WebViews.
- On Capacitor Android, sync `SystemBars.setStyle()` whenever the user toggles Light/Dark theme (`data-theme`) so status bar and navigation bar icons stay crisp and legible.
- Keep `src/app/layout.tsx` and `src/app/globals.css` Web/iOS PWA safe-area behavior intact (zero regression on Web/Desktop/iOS).

### 3. Authentic Launcher Previews, Distinct Widget Identity (R8-Safe) & Arabic BiDi Polish
- Shorten widget picker labels in `values/strings.xml` to concise non-truncating names (`تسجيل سريع` and `حالة مختصرة`) since Android launchers already display the app name `جدول المحاسبة` as the group header.
- Add `android:previewImage="@drawable/widget_preview_quick_log"` and `android:previewLayout="@layout/widget_preview_quick_log"` (API 31+, `tools:targetApi="s"`) to `widget_quick_log_info.xml`.
- Add `android:previewImage="@drawable/widget_preview_compact_status"` and `android:previewLayout="@layout/widget_preview_compact_status"` (API 31+, `tools:targetApi="s"`) to `widget_compact_status_info.xml`.
- Generate pixel-perfect Arabic RTL PNG previews via `scripts/generate-android-widget-previews.mjs` matching the actual `QuickLogGlanceWidget.kt` (`4×2`) and `CompactStatusGlanceWidget.kt` (`2×2`) *Al-Mizan* designs (verified visually by a research subagent returning text-only findings).
- Ensure both XML preview layouts use strictly RemoteViews-compatible widgets (`LinearLayout`, `TextView`, shape drawables) so Android Lint passes with zero errors.
- Add explicit `-keep` rules in `android/app/proguard-rules.pro` for `GlanceAppWidget` and `GlanceAppWidgetReceiver` subclasses under `me.medolingo.mohasba.android.widgets.**` so R8 full mode (`minifyEnabled true`) preserves distinct widget provider classes and `updateAll` isolation.
- Wrap Arabic numeric/mixed labels (Hijri dates, deed targets, headers, pills) in `QuickLogGlanceWidget.kt` and `CompactStatusGlanceWidget.kt` with Unicode RTL Isolate (`\u2067...\u2069`) so text order stays natural Arabic even on English-locale Android devices.

### 4. Unified `v2.4.1` Release Parity
- Bump all 5 version manifests to `2.4.1` (`versionCode 20401`) and add Arabic patch changelog entry in `src/domain/changelog.ts`.
