# Technical Design — `v2.4.1` Android Shell Polish, Safe-Area Insets & Widget Previews

## Root-Cause Evidence
1. **Top ActionBar + Capacitor Splash Artifact:**
   - `android/app/src/main/java/me/medolingo/mohasba/android/MainActivity.kt:25` calls `enableEdgeToEdge()` before `super.onCreate(savedInstanceState)`.
   - `android/app/src/main/AndroidManifest.xml:39` sets `MainActivity` theme to `@style/AppTheme.NoActionBarLaunch`.
   - `android/app/src/main/res/values/styles.xml:19-21` defines `AppTheme.NoActionBarLaunch` with `parent="Theme.SplashScreen"` and `<item name="android:background">@drawable/splash</item>` (Capacitor's white PNG with a blue wave) without `windowActionBar=false` / `windowNoTitle=true`.
   - `enableEdgeToEdge()` accesses `window.decorView`, forcing `PhoneWindow.installDecor()` before `BridgeActivity.java:26` calls `setTheme(R.style.AppTheme_NoActionBar)`. The resulting ActionBar persists permanently at the top of the screen with the squashed blue wave background and truncated title `"جده..."`.
2. **Bottom Navigation Bar Overlap:**
   - `node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/plugin/SystemBars.java:193-246`: when `hasViewportCover` is `true` on WebView `>= 140`, `SystemBars` passes insets through to CSS and sets `decorView.setPadding(0,0,0,0)`, allowing scrollable content (such as the Login screen legal footer) to render underneath Android's 3-button navigation bar.
   - When `hasViewportCover` is `false` (removing `viewport-fit=cover` from `src/native-app/index.html:7` and `initialViewportFitValueHint` from `capacitor.config.ts:24-26`), `SystemBars.java:226-231` applies exact native padding `(left, top, right, keyboardVisible ? imeInsets.bottom : systemBarsInsets.bottom)` on `decorView` and paints `decorView` with `android:windowBackground` (`SystemBars.java:318`).
3. **Widget Picker Previews:**
   - `android/app/src/main/res/xml/widget_quick_log_info.xml:1-12` and `widget_compact_status_info.xml:1-12` declare neither `android:previewImage` nor `android:previewLayout`.

## Concrete Implementation Design
- **Theme & `MainActivity`:**
  - `values/colors.xml`: add `mohasba_window_bg` (`#F3F5F6`), `widget_preview_bg` (`#FFFFFF`), `widget_preview_subtle` (`#E9EDF0`), `widget_preview_accent_soft` (`#E3F0F1`), `widget_preview_ink_primary` (`#11161A`), `widget_preview_ink_secondary` (`#526068`), `widget_preview_accent_ink` (`#0F5257`), `widget_preview_warn_ink` (`#9A5B13`).
  - `values-night/colors.xml`: dark counterparts (`#191919`, `#202020`, `#262626`, `#1B3437`, `#E3E3E3`, `#9E9E9E`, `#5BB5AB`, `#E5B567`).
  - `values/styles.xml`: `AppTheme.NoActionBar` and `AppTheme.NoActionBarLaunch` both extend `Theme.AppCompat.DayNight.NoActionBar` with `windowActionBar=false`, `windowNoTitle=true`, `android:windowBackground=@color/mohasba_window_bg`, and zero `@drawable/splash`.
  - `MainActivity.kt`: remove premature `enableEdgeToEdge()` before `super.onCreate()`; set `setTheme(R.style.AppTheme_NoActionBar)` before `super.onCreate(savedInstanceState)` so Capacitor's `BridgeActivity` + `SystemBars` own edge-to-edge/insets cleanly without ever instantiating an ActionBar.
  - Also update `SystemBars` style dynamically from `CapacitorRuntimeBridge` (via `Capacitor.Plugins.SystemBars.setStyle({ style })`) whenever `data-theme` changes so status/nav bar icons always stay legible even if the user overrides the OS theme inside Mohasba.
- **Widget Previews, R8 Keep Rules & BiDi Fix:**
  - Shorten `widget_quick_log_label` -> `تسجيل سريع` and `widget_compact_status_label` -> `حالة مختصرة` in `values/strings.xml`.
  - Add narrow R8 keep rules in `android/app/proguard-rules.pro` for `me.medolingo.mohasba.android.widgets.** extends androidx.glance.appwidget.GlanceAppWidget` and `GlanceAppWidgetReceiver` (strictly scoped to our widgets package per `r8-analyzer` best practices).
  - Add `rtlIsolate(text)` helper (`"\u2067$text\u2069"`) for Hijri dates, targets, and Arabic badges in `QuickLogGlanceWidget.kt` and `CompactStatusGlanceWidget.kt`.
  - Create `scripts/generate-android-widget-previews.mjs` using Playwright + bundled `@fontsource-variable/readex-pro` WOFF2 font to render:
    - `android/app/src/main/res/drawable-nodpi/widget_preview_quick_log.png` (`640×320`, `4×2` Quick-Log preview: RTL header `"فترة الصباح"` + `"02:15"`, pills `"🕌 تم المسجد"` & `"✓ تم الكل"`, sample rows `"أذكار الصباح ✓"`, `"ركعتا الضحى ✓"`, `"ورد القرآن %"`).
    - `android/app/src/main/res/drawable-nodpi/widget_preview_compact_status.png` (`360×360`, `2×2` Compact Privacy-First preview: Hijri date `"٥ رجب ١٤٤٨ هـ"`, `"الفترة الحالية"`, petrol pill `"متبقي ٣ أعمال"`, countdown `"02:15"`, subtle footer `"اضغط لفتح الآن"`).
  - Create RemoteViews-safe XML layouts `res/layout/widget_preview_quick_log.xml` and `res/layout/widget_preview_compact_status.xml` + rounded shape drawables (`widget_preview_card_bg.xml`, `widget_preview_row_bg.xml`, `widget_preview_pill_accent.xml`, `widget_preview_pill_soft.xml`) and wire BOTH `android:previewImage` + `android:previewLayout` (`tools:targetApi="s"`) in `widget_quick_log_info.xml` and `widget_compact_status_info.xml`.

## Risks & Edge Cases
- **RemoteViews XML Restrictions:** `previewLayout` is inflated as `RemoteViews` by the launcher; never use custom views, `ConstraintLayout`, or vector attributes unsupported by API 31 `RemoteViews`. Use strictly `LinearLayout`, `TextView`, and simple `<shape>` XML drawables.
- **No `drawable-nodpi` Scaling Distortion:** Placing PNG previews in `drawable-nodpi/` avoids Android pre-scaling bitmap bloat and preserves sharp aspect ratios across mdpi–xxxhdpi devices.
- **`AlarmRingingActivity.kt` Unaffected:** `AlarmRingingActivity` keeps its own `enableEdgeToEdge()` and `@style/AppTheme.NoActionBar` (`windowActionBar=false`) untouched.
