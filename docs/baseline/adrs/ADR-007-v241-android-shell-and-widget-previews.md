# ADR-007: Android Shell Theme/Insets, R8 Glance Widget Isolation, BiDi & Widget Previews (`v2.4.1`)

- **Status:** Accepted (`2026-12-17`)
- **Track:** `lane3-v241-android-shell-and-widget-previews`
- **Target Version:** `v2.4.1` (`versionCode 20401`)

## Context
Real-device testing of the `v2.4.0` Android release APK on Xiaomi MIUI/HyperOS (English OS locale, 3-button navigation bar) revealed four native packaging/UX defects:
1. Calling `enableEdgeToEdge()` in `MainActivity.onCreate()` before `super.onCreate()` forced `PhoneWindow.installDecor()` under `@style/AppTheme.NoActionBarLaunch` (`Theme.SplashScreen` + `@drawable/splash`) before `BridgeActivity` applied `AppTheme.NoActionBar`, locking a white ActionBar with Capacitor's blue-wave splash drawable and truncated Arabic title at the top of the screen.
2. Combining `viewport-fit=cover` in `src/native-app/index.html` with Capacitor 8 `SystemBars` passthrough mode on WebView `>= 140` caused scrollable content (including the Login screen legal footer) to draw underneath Android's 3-button system navigation bar.
3. Missing `-keep` rules for `GlanceAppWidget` and `GlanceAppWidgetReceiver` subclasses in `android/app/proguard-rules.pro` allowed R8 full mode (`minifyEnabled true`) to obfuscate/cross-wire `QuickLogGlanceWidget` and `CompactStatusGlanceWidget` identities, while missing `previewImage`/`previewLayout` and long prefix-identical labels left both entries indistinguishable in Android widget pickers.
4. Arabic strings containing numbers (Hijri dates, deed targets) visually reversed in Glance widgets when the Android OS locale was English (LTR).

## Decision
1. **ActionBar-Free Branded Window:** Both `AppTheme.NoActionBarLaunch` and `AppTheme.NoActionBar` inherit `Theme.AppCompat.DayNight.NoActionBar` with `windowActionBar=false`, `windowNoTitle=true`, and `@color/mohasba_window_bg` (`#F3F5F6` light / `#191919` dark), removing `@drawable/splash`. `MainActivity.onCreate()` calls `setTheme(R.style.AppTheme_NoActionBar)` prior to `super.onCreate()` and delegates system bar insets cleanly to Capacitor 8's `SystemBars`.
2. **Native SystemBars Framing:** Switch `src/native-app/index.html` away from `viewport-fit=cover` and configure `SystemBars: { insetsHandling: 'native' }` in `capacitor.config.ts` so `decorView` pads status bar, cutout, 3-button/gesture navigation bar, and IME natively across Android 7–16, while `CapacitorRuntimeBridge` syncs `SystemBars.setStyle()` with `data-theme`. Web/iOS PWA safe-area CSS (`src/app/layout.tsx`, `src/app/globals.css`) remains untouched.
3. **Scoped R8 Glance Keep Rules + BiDi + Dual Previews:** Add narrow `-keep` rules in `android/app/proguard-rules.pro` for `GlanceAppWidget` and `GlanceAppWidgetReceiver` under `me.medolingo.mohasba.android.widgets.**`; wrap Arabic/numeric widget strings with Unicode RTL Isolate (`\u2067...\u2069`); shorten picker labels to `تسجيل سريع` and `حالة مختصرة`; and ship both Playwright-rendered Readex Pro PNG `previewImage` drawables (`drawable-nodpi/`) and API 31+ RemoteViews-safe XML `previewLayout` layouts.

## Consequences
- Zero white ActionBar/splash artifact and zero 3-button navigation bar overlap across all screens and Android OEMs.
- Both Glance widgets preserve distinct release identities, crisp Arabic RTL rendering on LTR phones, and authentic *Al-Mizan* previews in every Android launcher.
- Zero backend, database, auth, or `ntfy` changes.
