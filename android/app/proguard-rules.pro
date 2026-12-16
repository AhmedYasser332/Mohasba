# Minimal R8 full-mode keep rules (r8-analyzer compliant — zero broad or subsumed keeps).
# Note: @capacitor/android's consumerProguardFiles already keeps Capacitor Plugin classes & @PluginMethod entries.

# Jetpack Glance ActionCallback reflective constructors
-keep class me.medolingo.mohasba.android.widgets.** implements androidx.glance.appwidget.action.ActionCallback {
    public <init>();
}

# Preserve line numbers for crash diagnostics
-keepattributes SourceFile,LineNumberTable
