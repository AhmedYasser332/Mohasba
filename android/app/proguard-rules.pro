# Minimal R8 full-mode keep rules (r8-analyzer compliant — zero broad or subsumed keeps).
# Note: @capacitor/android's consumerProguardFiles already keeps Capacitor Plugin classes & @PluginMethod entries.

# Jetpack Glance AppWidgets, Receivers, and ActionCallbacks
# Keep exact distinct class identities under R8 full mode so GlanceAppWidgetManager
# never obfuscates or cross-wires QuickLogGlanceWidget vs CompactStatusGlanceWidget.
-keep public class me.medolingo.mohasba.android.widgets.** extends androidx.glance.appwidget.GlanceAppWidget {
    public <init>();
}
-keep public class me.medolingo.mohasba.android.widgets.** extends androidx.glance.appwidget.GlanceAppWidgetReceiver {
    public <init>();
}
-keep class me.medolingo.mohasba.android.widgets.** implements androidx.glance.appwidget.action.ActionCallback {
    public <init>();
}

# Preserve line numbers for crash diagnostics
-keepattributes SourceFile,LineNumberTable
