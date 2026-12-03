package dev.haljk.glow.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Minimal image loading.
 *
 * Every image this app shows is a local file or a local URI, so a full image
 * pipeline would be dead weight. Decoding is downsampled to the requested size
 * and the result is cached per (source, size).
 */
/**
 * Bounded on purpose.
 *
 * It used to be a plain map that only ever grew: thumbnails are small, but the viewer
 * decodes at 1800-2048 px, so a long session kept dozens of ~16 MB bitmaps alive and
 * ended in an OOM. Two limits, whichever is hit first: entry count for the many small
 * tiles, pixels for the few big ones. Keys carry the file's mtime, so a replaced file
 * misses instead of showing a stale picture — dropping an entry is always safe.
 */
private object BitmapCache {
    private const val MAX_ENTRIES = 16
    private const val MAX_PIXELS = 24_000_000

    private val entries = LinkedHashMap<String, ImageBitmap>(16, 0.75f, true)
    private var pixels = 0

    @Synchronized
    fun get(key: String): ImageBitmap? = entries[key]

    @Synchronized
    fun put(key: String, value: ImageBitmap) {
        entries.remove(key)?.let { pixels -= it.width * it.height }
        entries[key] = value
        pixels += value.width * value.height
        val iterator = entries.entries.iterator()
        while ((entries.size > MAX_ENTRIES || pixels > MAX_PIXELS) && iterator.hasNext()) {
            val eldest = iterator.next()
            pixels -= eldest.value.width * eldest.value.height
            iterator.remove()
        }
    }
}

@Composable
fun rememberUriBitmap(uri: String?, targetPx: Int = 320): ImageBitmap? {
    if (uri.isNullOrBlank()) return null
    val context = LocalContext.current
    val key = "uri:$uri@$targetPx"
    BitmapCache.get(key)?.let { return it }
    val state by produceState<ImageBitmap?>(initialValue = null, uri, targetPx) {
        val loaded = withContext(Dispatchers.IO) { decodeUri(context, Uri.parse(uri), targetPx) }
        if (loaded != null) BitmapCache.put(key, loaded)
        value = loaded
    }
    return state
}

@Composable
fun rememberFileBitmap(file: File?, targetPx: Int = 480): ImageBitmap? {
    if (file == null || !file.isFile) return null
    val key = "file:${file.absolutePath}@$targetPx@${file.lastModified()}"
    BitmapCache.get(key)?.let { return it }
    val state by produceState<ImageBitmap?>(initialValue = null, file.absolutePath, targetPx) {
        val loaded = withContext(Dispatchers.IO) { decodeFile(file, targetPx) }
        if (loaded != null) BitmapCache.put(key, loaded)
        value = loaded
    }
    return state
}

private fun decodeUri(context: Context, uri: Uri, targetPx: Int): ImageBitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val sample = sampleFor(bounds.outWidth, bounds.outHeight, targetPx)
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        ?.asImageBitmap()
}.getOrNull()

private fun decodeFile(file: File, targetPx: Int): ImageBitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    val sample = sampleFor(bounds.outWidth, bounds.outHeight, targetPx)
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    BitmapFactory.decodeFile(file.absolutePath, options)?.asImageBitmap()
}.getOrNull()

private fun sampleFor(width: Int, height: Int, targetPx: Int): Int {
    if (width <= 0 || height <= 0) return 1
    var sample = 1
    while (width / (sample * 2) >= targetPx && height / (sample * 2) >= targetPx) sample *= 2
    return sample
}

/** Full-size decode for the viewer; callers cap it to avoid decoding 2048² twice. */
fun decodeFull(bitmapFile: File, maxEdge: Int = 2048): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(bitmapFile.absolutePath, bounds)
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= maxEdge && bounds.outHeight / (sample * 2) >= maxEdge) sample *= 2
    BitmapFactory.decodeFile(bitmapFile.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
}.getOrNull()
