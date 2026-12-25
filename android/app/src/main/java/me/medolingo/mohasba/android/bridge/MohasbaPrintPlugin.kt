package me.medolingo.mohasba.android.bridge

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.print.PrintAttributes
import android.print.PrintManager
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

/**
 * Native Android PrintManager + Export File Sharing plugin for `v2.6.0`:
 * - `printCurrentWebView`: invokes Android native `PrintManager` directly on the Capacitor WebView
 *   so pure `@media print` RTL summaries save cleanly as PDF on Android.
 * - `shareTextFile`: writes strictly allowlisted `text/csv` or `application/json` exports into
 *   an immutable `cacheDir/exports/<uuid>/<safeName>` path served by `ExportFileProvider`
 *   with `ClipData.newRawUri` and `FLAG_GRANT_READ_URI_PERMISSION`.
 */
@CapacitorPlugin(name = "MohasbaPrint")
class MohasbaPrintPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun printCurrentWebView(call: PluginCall) {
        val rawJobName = call.getString("jobName")?.trim().orEmpty()
        val safeJobName = sanitizeJobName(rawJobName).ifEmpty { "Mohasba-Summary" }
        val act = activity?.takeUnless { it.isFinishing || it.isDestroyed }
        val webView = bridge?.webView
        if (act == null || webView == null) {
            call.reject("Activity or WebView is unavailable for printing", "PRINT_UNAVAILABLE")
            return
        }
        act.runOnUiThread {
            if (act.isFinishing || act.isDestroyed) {
                call.reject("Activity is closing", "PRINT_UNAVAILABLE")
                return@runOnUiThread
            }
            try {
                val printManager = act.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                if (printManager == null) {
                    call.reject("Android PrintManager service unavailable", "PRINT_UNAVAILABLE")
                    return@runOnUiThread
                }
                val adapter = webView.createPrintDocumentAdapter(safeJobName)
                val attrs = PrintAttributes.Builder()
                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                    .build()
                printManager.print(safeJobName, adapter, attrs)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed starting Android print job", "PRINT_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun shareTextFile(call: PluginCall) {
        val rawFilename = call.getString("filename")?.trim().orEmpty()
        val mimeType = call.getString("mimeType")?.trim()?.lowercase().orEmpty()
        val content = call.getString("content")
        if (mimeType !in ALLOWED_MIME_TYPES) {
            call.reject("Unsupported export MIME type", "INVALID_MIME_TYPE")
            return
        }
        if (content == null || content.length > MAX_EXPORT_CHARS) {
            call.reject("Missing or oversized export content", "INVALID_CONTENT")
            return
        }
        val safeName = sanitizeExportFilename(rawFilename, mimeType)
        val act = activity?.takeUnless { it.isFinishing || it.isDestroyed }
        if (act == null) {
            call.reject("Activity is unavailable for sharing", "SHARE_UNAVAILABLE")
            return
        }

        scope.launch {
            try {
                val appCtx = act.applicationContext
                purgeStaleExportDirs(appCtx)

                val exportsRoot = File(appCtx.cacheDir, EXPORTS_DIR_NAME)
                val uniqueDir = File(exportsRoot, UUID.randomUUID().toString())
                if (!uniqueDir.mkdirs() && !uniqueDir.isDirectory) {
                    call.reject("Failed creating export cache directory", "SHARE_IO_ERROR")
                    return@launch
                }
                val targetFile = File(uniqueDir, safeName)
                targetFile.writeText(content, Charsets.UTF_8)

                val authority = "${appCtx.packageName}.exports.fileprovider"
                val contentUri = FileProvider.getUriForFile(appCtx, authority, targetFile)

                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = mimeType
                    putExtra(Intent.EXTRA_STREAM, contentUri)
                    putExtra(Intent.EXTRA_SUBJECT, safeName)
                    clipData = ClipData.newRawUri(safeName, contentUri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                val chooser = Intent.createChooser(shareIntent, safeName).apply {
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }

                withContext(Dispatchers.Main) {
                    if (act.isFinishing || act.isDestroyed) {
                        call.reject("Activity closed before launching share sheet", "SHARE_UNAVAILABLE")
                    } else {
                        act.startActivity(chooser)
                        call.resolve(JSObject().apply { put("ok", true) })
                    }
                }
            } catch (e: Exception) {
                call.reject("Failed sharing export file", "SHARE_ERROR", e)
            }
        }
    }

    companion object {
        private const val EXPORTS_DIR_NAME = "exports"
        private const val STALE_EXPORT_MAX_AGE_MS = 3_600_000L
        private const val MAX_EXPORT_CHARS = 5 * 1024 * 1024
        private val ALLOWED_MIME_TYPES = setOf("text/csv", "application/json")

        internal fun sanitizeJobName(raw: String): String {
            return raw
                .replace(Regex("[\\r\\n\\t/\\\\:*?\"<>|]"), " ")
                .replace(Regex("\\s+"), " ")
                .trim()
                .take(80)
        }

        internal fun sanitizeExportFilename(raw: String, mimeType: String): String {
            val defaultExt = if (mimeType == "text/csv") ".csv" else ".json"
            val base = raw
                .substringAfterLast('/')
                .substringAfterLast('\\')
                .replace("..", "")
                .replace(Regex("[^a-zA-Z0-9._-]"), "-")
                .replace(Regex("-{2,}"), "-")
                .trim('-', '.')
                .take(96)
            if (base.isEmpty()) return "mohasba-export$defaultExt"
            return if (base.lowercase().endsWith(defaultExt)) base else "$base$defaultExt"
        }

        fun purgeStaleExportDirs(context: Context, maxAgeMs: Long = STALE_EXPORT_MAX_AGE_MS) {
            val exportsRoot = File(context.applicationContext.cacheDir, EXPORTS_DIR_NAME)
            if (!exportsRoot.exists() || !exportsRoot.isDirectory) return
            val cutoffMs = System.currentTimeMillis() - maxAgeMs
            exportsRoot.listFiles()?.forEach { child ->
                runCatching {
                    if (child.lastModified() < cutoffMs) {
                        child.deleteRecursively()
                    }
                }
            }
        }
    }
}
