package me.medolingo.mohasba.android

import androidx.core.content.FileProvider

/**
 * Dedicated FileProvider subclass for sharing exported CSV/JSON files across BOTH
 * `github` and `play` flavors without colliding with `github`-only `apkupdate.fileprovider`.
 */
class ExportFileProvider : FileProvider()
