package dev.haljk.glow.data

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.pdf.PdfDocument
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** What the export is for: a phone screen, or the size the service produced. */
enum class ExportQuality(val id: String, val label: String, val maxEdge: Int) {
    PHONE("phone", "手机看", 1600),
    FULL("full", "原始", 2560),
}

/** One result to export, with the reference that came with it, when there was one. */
data class ExportItem(
    val name: String,
    val image: File,
    val reference: File? = null,
)

data class ExportResult(
    val files: List<File>,
    val skipped: List<String>,
)

/**
 * The arithmetic of a batch export, kept away from the drawing code so it can be tested.
 *
 * A PDF is picked over a zip or one long image because it opens on a phone without being
 * unpacked or squinted at; 50 results per file because a hundred-page PDF is slow to open
 * and one failure would lose the whole batch.
 */
object ExportPlan {
    const val GROUP_SIZE = 50

    /** Halves of [total] indices, at most [groupSize] each. */
    fun batches(total: Int, groupSize: Int = GROUP_SIZE): List<IntRange> =
        if (total <= 0) emptyList() else (0 until total).chunked(groupSize).map { it.first()..it.last() }

    /**
     * `阁楼导出-20261203-1812-12张.pdf`, and with more than one file
     * `阁楼导出-20261203-1812-第1组共3组-50张.pdf`. One timestamp per batch keeps the
     * pieces sorted together in a download folder.
     */
    fun fileName(stamp: Long, count: Int, group: Int, groups: Int): String {
        val time = SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(Date(stamp))
        val part = if (groups > 1) "-第${group}组共${groups}组" else ""
        return "阁楼导出-$time$part-${count}张.pdf"
    }
}

/**
 * Draws results into one page each, with no margins and no wording.
 *
 * The whole page is given to the picture: A4, white, the image scaled to fit and centred.
 * A result that came from a reference photo gets two pages — the reference first, so the
 * PDF makes sense without the app to explain it.
 */
class PdfExporter(private val directory: File) {

    fun export(
        items: List<ExportItem>,
        quality: ExportQuality,
        stamp: Long = System.currentTimeMillis(),
    ): ExportResult {
        directory.mkdirs()
        val batches = ExportPlan.batches(items.size)
        val files = mutableListOf<File>()
        val skipped = mutableListOf<String>()
        var done = 0

        batches.forEachIndexed { index, range ->
            val target = File(
                directory,
                ExportPlan.fileName(stamp, range.count(), group = index + 1, groups = batches.size),
            )
            val document = PdfDocument()
            var pageNumber = 1
            try {
                for (position in range) {
                    val item = items[position]
                    val picture = decode(item.image, quality.maxEdge)
                    if (picture == null) {
                        skipped += item.name
                        continue
                    }
                    item.reference?.let { referenceFile ->
                        decode(referenceFile, quality.maxEdge)?.let { reference ->
                            drawPage(document, pageNumber++, reference)
                        }
                    }
                    drawPage(document, pageNumber++, picture)
                    done++
                }
                // A group whose files all vanished produces no document at all rather than
                // an empty PDF the user has to discover.
                if (pageNumber > 1) {
                    FileOutputStream(target).use { document.writeTo(it) }
                    files += target
                }
            } finally {
                document.close()
            }
        }
        return ExportResult(files = files, skipped = skipped)
    }

    private fun drawPage(document: PdfDocument, number: Int, bitmap: Bitmap) {
        val page = document.startPage(PdfDocument.PageInfo.Builder(PAGE_WIDTH, PAGE_HEIGHT, number).create())
        val canvas = page.canvas
        canvas.drawColor(Color.WHITE)
        // Fit, never crop: one page holds the whole picture, and the empty margin around a
        // taller or wider picture is the price of not cutting anything off.
        val scale = minOf(PAGE_WIDTH.toFloat() / bitmap.width, PAGE_HEIGHT.toFloat() / bitmap.height)
        val width = bitmap.width * scale
        val height = bitmap.height * scale
        val left = (PAGE_WIDTH - width) / 2f
        val top = (PAGE_HEIGHT - height) / 2f
        canvas.drawBitmap(
            bitmap,
            null,
            RectF(left, top, left + width, top + height),
            Paint(Paint.FILTER_BITMAP_FLAG),
        )
        document.finishPage(page)
        bitmap.recycle()
    }

    private fun decode(file: File, maxEdge: Int): Bitmap? {
        if (!file.isFile) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxEdge) sample *= 2
        return runCatching {
            BitmapFactory.decodeFile(
                file.absolutePath,
                BitmapFactory.Options().apply { inSampleSize = sample },
            )
        }.getOrNull()
    }

    private companion object {
        /** A4 at 72 dpi: the PDF unit is a point, so this is exactly one sheet. */
        const val PAGE_WIDTH = 595
        const val PAGE_HEIGHT = 842
    }
}
