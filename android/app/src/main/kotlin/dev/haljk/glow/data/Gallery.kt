package dev.haljk.glow.data

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

/**
 * One finished image plus its sidecar metadata.
 *
 * A result is a PNG on disk next to a `.json` file with the same base name —
 * the same layout the desktop version uses, so a gallery can be copied between
 * the two without a migration step.
 */
/**
 * Which of the two scenarios produced a result.
 *
 * Kept on disk because 「按这张的参数重做」 has to put the user back in the same mode; guessing
 * it from the stored prompt would send a 精修 result back into 文生图.
 *
 * A third id, `combine` (多图合成), was written by older builds. It is not a scenario any
 * more, so it reads back through [effective] as 精修 — the closer of the two, and the one
 * that can still carry a picture.
 */
object ResultScenario {
    const val TEXT = "text"
    const val RETOUCH = "retouch"

    /**
     * The mode to record for a result, tolerating a record that never named one.
     *
     * An empty value means "unknown": sidecars written before this field existed, and the
     * pending file of a job that was resumed. Falling back to the job's own mode keeps a
     * recovered 精修 result from being remembered as 文生图 — which would make 按这张重做
     * drop the photo and re-send a composed instruction as a plain description.
     */
    fun effective(scenario: String, isEdit: Boolean): String = when (scenario) {
        TEXT, RETOUCH -> scenario
        // A record from before 2.0 can still say `combine`. It was an edit with a photo, so
        // it reads back as the only edit this build has — whatever the flag happens to say.
        "combine" -> RETOUCH
        else -> if (isEdit) RETOUCH else TEXT
    }
}

data class GalleryItem(
    val name: String,
    val prompt: String,
    val note: String,
    val seed: Long,
    val width: Int,
    val height: Int,
    val seconds: Double,
    val createdAt: Long,
    val archived: Boolean,
    val refFiles: List<String>,
    val revisedPrompt: String,
    /** The queue task this came from, so a result can be traced back upstream. */
    val queueJobId: String = "",
    /**
     * True when this result came from a reference photo.
     *
     * Without it the viewer cannot tell a 文生图 result (nothing to compare) from an
     * edit whose copy was deleted; both look like a missing feature.
     */
    val isEdit: Boolean = false,
    /** text / retouch; see [ResultScenario]. */
    val scenario: String = ResultScenario.TEXT,
    /**
     * How each reference copy was meant to be used, aligned with [refFiles].
     *
     * Older results list one role per photo. 精修 now carries a single picture, so a redo
     * only ever reads the first entry; the rest is kept so old results can still be read.
     */
    val refRoles: List<String> = emptyList(),
    /**
     * Which service produced this picture; see [ImageProvider].
     *
     * Travels with the result, not with the settings: 按这张重做 must go back to the service
     * that made it. Results stored before the choice existed read as H3, which is what they
     * were made with.
     */
    val provider: String = ImageProvider.H3,
    /**
     * The size the service says it actually produced, `WxH`, or empty when it did not say.
     *
     * Kept apart from [displaySize], which is measured from the PNG: the two agree on a normal
     * day, and when they do not, the user deserves to see the real number rather than the one
     * we asked for.
     */
    val actualSize: String = "",
) {
    val file: File? = null

    val displaySize: String get() = "${width}×$height"

    val ratio: Float get() = if (height == 0) 1f else width.toFloat() / height.toFloat()

    fun elapsedLabel(): String =
        if (seconds <= 0) "" else String.format(Locale.US, "%.0f 秒", seconds)
}

class GalleryStore(private val directory: File) {

    fun ensureDir() {
        directory.mkdirs()
    }

    fun fileOf(name: String): File = File(directory, name)

    /**
     * Persist one generated image and its metadata.
     *
     * @param referenceBytes the reference images for this edit, copied so the
     *        comparison view keeps working after the originals change.
     */
    fun save(
        baseName: String,
        pngBytes: ByteArray,
        prompt: String,
        note: String,
        seed: Long,
        width: Int,
        height: Int,
        seconds: Double,
        revisedPrompt: String,
        referenceBytes: List<ByteArray>,
        keepReferenceCopies: Boolean,
        queueJobId: String = "",
        isEditResult: Boolean = referenceBytes.isNotEmpty(),
        scenario: String = ResultScenario.TEXT,
        refRoles: List<String> = emptyList(),
        provider: String = ImageProvider.H3,
        actualSize: String = "",
    ): GalleryItem {
        directory.mkdirs()
        // Two results finishing in the same second used to pick the same name, and the later
        // one overwrote the earlier image *and* its record. Claiming the name exclusively
        // means the second one steps to `-2` instead of destroying the first.
        val stem = claimStem(baseName)
        val imageName = "$stem.png"
        File(directory, imageName).writeBytes(pngBytes)

        val refNames = mutableListOf<String>()
        if (keepReferenceCopies) {
            referenceBytes.forEachIndexed { index, bytes ->
                val refName = "$stem.ref-${index + 1}.png"
                File(directory, refName).writeBytes(bytes)
                refNames.add(refName)
            }
        }

        val item = GalleryItem(
            name = imageName,
            prompt = prompt,
            note = note,
            seed = seed,
            width = width,
            height = height,
            seconds = seconds,
            createdAt = System.currentTimeMillis(),
            archived = false,
            refFiles = refNames,
            isEdit = isEditResult,
            revisedPrompt = revisedPrompt,
            queueJobId = queueJobId,
            scenario = scenario,
            refRoles = refRoles,
            provider = ImageProvider.normalise(provider),
            actualSize = actualSize,
        )
        writeSidecar(item)
        return item
    }

    /**
     * A stem no other result holds, claimed by exclusive create.
     *
     * `createNewFile` is the only lock this needs: it is atomic on the filesystem, so two
     * results racing for the same name cannot both win.
     */
    private fun claimStem(baseName: String): String {
        for (attempt in 1 until 500) {
            val candidate = if (attempt == 1) baseName else "$baseName-$attempt"
            if (File(directory, "$candidate.png").createNewFile()) return candidate
        }
        return "$baseName-${System.currentTimeMillis()}"
    }

    fun writeSidecar(item: GalleryItem) {
        val json = JSONObject().apply {
            put("prompt", item.prompt)
            put("note", item.note)
            put("seed", item.seed)
            put("width", item.width)
            put("height", item.height)
            put("seconds", item.seconds)
            put("createdAt", item.createdAt)
            put("archived", item.archived)
            put("revisedPrompt", item.revisedPrompt)
            put("refFiles", JSONArray(item.refFiles))
        put("isEdit", item.isEdit)
        put("scenario", item.scenario)
        put("refRoles", JSONArray(item.refRoles))
            put("queueJobId", item.queueJobId)
            put("provider", item.provider)
            put("actualSize", item.actualSize)
        }
        File(directory, sidecarName(item.name)).writeText(json.toString(2))
    }

    /** Directory scan, newest first — no database to fall out of sync with the files. */
    fun list(archived: Boolean): List<GalleryItem> {
        if (!directory.isDirectory) return emptyList()
        val files = directory.listFiles { f -> f.isFile && f.name.endsWith(".png") && !f.name.contains(".ref-") }
            ?: return emptyList()
        return files.mapNotNull { read(it) }
            .filter { it.archived == archived }
            .sortedByDescending { it.createdAt }
    }

    fun counts(): Pair<Int, Int> {
        if (!directory.isDirectory) return 0 to 0
        val items = directory.listFiles { f -> f.isFile && f.name.endsWith(".png") && !f.name.contains(".ref-") }
            ?.mapNotNull { read(it) } ?: return 0 to 0
        return items.count { !it.archived } to items.count { it.archived }
    }

    fun find(name: String): GalleryItem? {
        val file = File(directory, name)
        return if (file.isFile) read(file) else null
    }

    fun setArchived(name: String, archived: Boolean): GalleryItem? {
        val item = find(name) ?: return null
        val next = item.copy(archived = archived)
        writeSidecar(next)
        return next
    }

    fun delete(name: String): Boolean {
        val item = find(name)
        val target = File(directory, name)
        var removed = target.delete()
        item?.refFiles?.forEach { ref ->
            File(directory, ref).delete()
        }
        File(directory, sidecarName(name)).delete()
        return removed
    }

    private fun read(imageFile: File): GalleryItem? {
        val name = imageFile.name
        val sidecar = File(directory, sidecarName(name))
        val json = runCatching { if (sidecar.isFile) JSONObject(sidecar.readText()) else null }.getOrNull()
        val (width, height) = readPngSize(imageFile)
        val promptText = json?.optString("prompt", "") ?: ""
        // Sidecars written before the flag existed have no isEdit; an edit payload always
        // opens with the reference placeholder, so that inference is safe.
        val inferredEdit = if (json?.has("isEdit") == true) {
            json.optBoolean("isEdit")
        } else {
            promptText.contains("<Picture 1>")
        }
        val recorded = json?.optJSONArray("refFiles")?.let { array ->
            buildList { for (i in 0 until array.length()) add(array.optString(i)) }
        } ?: emptyList()
        // Self-healing for edits only: an older build could write the copy without
        // recording it, leaving a ref file nothing points at. A text generation has no
        // business adopting stray files, so the prompt prefix gates this.
        val refs = when {
            recorded.isNotEmpty() -> recorded
            inferredEdit -> {
                val base = name.removeSuffix(".png")
                (1..8).map { "$base.ref-$it.png" }.filter { File(directory, it).isFile }
            }
            else -> emptyList()
        }

        return GalleryItem(
            name = name,
            prompt = promptText,
            note = json?.optString("note", "") ?: "",
            seed = json?.optLong("seed", 0L) ?: 0L,
            width = json?.optInt("width", width) ?: width,
            height = json?.optInt("height", height) ?: height,
            seconds = json?.optDouble("seconds", 0.0) ?: 0.0,
            createdAt = json?.optLong("createdAt", imageFile.lastModified()) ?: imageFile.lastModified(),
            archived = json?.optBoolean("archived", false) ?: false,
            refFiles = refs,
            isEdit = inferredEdit,
            // Old sidecars name no scenario: an edit is recorded as 精修, a plain generation
            // as 文生图. Nothing is rewritten on disk — 重做 just needs a usable mode.
            scenario = ResultScenario.effective(
                json?.optString("scenario", "").orEmpty(),
                inferredEdit,
            ),
            refRoles = json?.optJSONArray("refRoles")?.let { array ->
                buildList { for (i in 0 until array.length()) add(array.optString(i)) }
            } ?: emptyList(),
            revisedPrompt = json?.optString("revisedPrompt", "") ?: "",
            queueJobId = json?.optString("queueJobId", "") ?: "",
            // Results stored before the second service existed were all H3-Image's: reading
            // them that way is what they are, not a substitute for a missing answer.
            provider = ImageProvider.normalise(json?.optString("provider", "")),
            actualSize = json?.optString("actualSize", "") ?: "",
        )
    }

    private fun sidecarName(pngName: String): String =
        if (pngName.endsWith(".png")) pngName.dropLast(4) + ".json" else "$pngName.json"

    /** Reads the PNG IHDR header so the UI can lay out the card without decoding pixels. */
    private fun readPngSize(file: File): Pair<Int, Int> = runCatching {
        file.inputStream().use { stream ->
            val header = ByteArray(24)
            var read = 0
            while (read < header.size) {
                val count = stream.read(header, read, header.size - read)
                if (count <= 0) break
                read += count
            }
            val width = ((header[16].toInt() and 0xFF) shl 24) or
                ((header[17].toInt() and 0xFF) shl 16) or
                ((header[18].toInt() and 0xFF) shl 8) or
                (header[19].toInt() and 0xFF)
            val height = ((header[20].toInt() and 0xFF) shl 24) or
                ((header[21].toInt() and 0xFF) shl 16) or
                ((header[22].toInt() and 0xFF) shl 8) or
                (header[23].toInt() and 0xFF)
            width to height
        }
    }.getOrElse { 0 to 0 }

    companion object {
        fun baseName(seed: Long): String {
            val now = java.time.LocalDateTime.now()
            return String.format(
                Locale.US,
                "%04d%02d%02d-%02d%02d%02d-%d",
                now.year, now.monthValue, now.dayOfMonth, now.hour, now.minute, now.second, seed,
            )
        }

        /** Reads width/height straight out of the PNG header, without decoding pixels. */
        fun pngSize(bytes: ByteArray): Pair<Int, Int> {
            if (bytes.size < 24) return 0 to 0
            fun intAt(offset: Int): Int =
                ((bytes[offset].toInt() and 0xFF) shl 24) or
                    ((bytes[offset + 1].toInt() and 0xFF) shl 16) or
                    ((bytes[offset + 2].toInt() and 0xFF) shl 8) or
                    (bytes[offset + 3].toInt() and 0xFF)
            return intAt(16) to intAt(20)
        }
    }
}
