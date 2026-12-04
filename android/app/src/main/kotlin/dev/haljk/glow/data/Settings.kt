package dev.haljk.glow.data

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Where the two model services live and how long to wait.
 *
 * Defaults are loopback so a fresh install never carries anyone's private
 * address; the user points it at their own machine in the settings screen.
 *
 * Since the queue service exists, the image side has two shapes: [MODE_QUEUE]
 * submits a task and polls, [MODE_SYNC] blocks on the old endpoint. The queue is
 * the default because it is the only one that survives a long edit or a second
 * device asking at the same time.
 */
data class Settings(
    /** `queue` talks to the job service, `sync` blocks on the old endpoint. */
    val imageApiMode: String = MODE_QUEUE,
    /** Queue base. In sync mode this is unused but kept, so switching back is one field. */
    val imageBaseUrl: String = DEFAULT_IMAGE_URL,
    /** The blocking service, kept as the rollback target. */
    val imageSyncBaseUrl: String = DEFAULT_SYNC_URL,
    val llmBaseUrl: String = DEFAULT_LLM_URL,
    val llmModel: String = DEFAULT_LLM_MODEL,
    /**
     * Read timeout for one request, and the whole budget of a 同步模式 job.
     *
     * 排队模式 does not use it as a deadline: the client polls until the service reports
     * success, failure or cancellation, however long that takes. Polling is cheap, so
     * this is the only long number left; it has to outlast one queued 2K edit.
     */
    val imageTimeoutSeconds: Int = 900,
    val llmTimeoutSeconds: Int = 180,
    /** Keep the reference-image copies used by the comparison view. */
    val keepReferenceCopies: Boolean = true,
    /**
     * Send the user's own wording alone: no preset sentence, no per-photo role sentence
     * and no protection clause. Off by default, since the assembled instruction is what
     * a user who does not write model instructions needs.
     */
    val rawInstruction: Boolean = true,
) {
    val isQueueMode: Boolean get() = imageApiMode == MODE_QUEUE

    /** The image service this mode actually talks to. */
    val imageEndpoint: String
        get() = (if (isQueueMode) imageBaseUrl else imageSyncBaseUrl).trimEnd('/')

    val llmEndpoint: String get() = llmBaseUrl.trimEnd('/')

    fun normalised(): Settings = copy(
        imageApiMode = if (imageApiMode == MODE_SYNC) MODE_SYNC else MODE_QUEUE,
        imageBaseUrl = normaliseUrl(imageBaseUrl) ?: DEFAULT_IMAGE_URL,
        imageSyncBaseUrl = normaliseUrl(imageSyncBaseUrl) ?: DEFAULT_SYNC_URL,
        llmBaseUrl = normaliseUrl(llmBaseUrl) ?: DEFAULT_LLM_URL,
        llmModel = llmModel.trim().ifEmpty { DEFAULT_LLM_MODEL },
        // A queued 2K edit can sit in the queue before it even starts.
        imageTimeoutSeconds = imageTimeoutSeconds.coerceIn(60, 7200),
        llmTimeoutSeconds = llmTimeoutSeconds.coerceIn(10, 600),
    )

    fun toJson(): JSONObject = JSONObject().apply {
        put("imageApiMode", imageApiMode)
        put("imageBaseUrl", imageBaseUrl)
        put("imageSyncBaseUrl", imageSyncBaseUrl)
        put("llmBaseUrl", llmBaseUrl)
        put("llmModel", llmModel)
        put("imageTimeoutSeconds", imageTimeoutSeconds)
        put("llmTimeoutSeconds", llmTimeoutSeconds)
        put("keepReferenceCopies", keepReferenceCopies)
        put("rawInstruction", rawInstruction)
    }

    companion object {
        const val MODE_QUEUE = "queue"
        const val MODE_SYNC = "sync"

        /** The queue: submit, poll, fetch. */
        const val DEFAULT_IMAGE_URL = "http://127.0.0.1:9742"

        /** The blocking service, still online and the rollback target. */
        const val DEFAULT_SYNC_URL = "http://127.0.0.1:9741"

        const val DEFAULT_LLM_URL = "http://127.0.0.1:9739"
        const val DEFAULT_LLM_MODEL = "default_model"

        /** Returns null when the text is not a usable http(s) URL. */
        fun normaliseUrl(raw: String): String? {
            val text = raw.trim().trimEnd('/')
            if (text.isEmpty()) return null
            if (!text.startsWith("http://") && !text.startsWith("https://")) return null
            val host = text.removePrefix("http://").removePrefix("https://")
            if (host.isEmpty() || host.startsWith(":")) return null
            if (host.contains(' ')) return null
            return text
        }

        fun fromJson(json: JSONObject): Settings {
            val migrated = migrate(json)
            return Settings(
                imageApiMode = migrated.optString("imageApiMode", MODE_QUEUE),
                imageBaseUrl = migrated.optString("imageBaseUrl", DEFAULT_IMAGE_URL),
                imageSyncBaseUrl = migrated.optString("imageSyncBaseUrl", DEFAULT_SYNC_URL),
                llmBaseUrl = migrated.optString("llmBaseUrl", DEFAULT_LLM_URL),
                llmModel = migrated.optString("llmModel", DEFAULT_LLM_MODEL),
                imageTimeoutSeconds = migrated.optInt("imageTimeoutSeconds", 900),
                llmTimeoutSeconds = migrated.optInt("llmTimeoutSeconds", 180),
                keepReferenceCopies = migrated.optBoolean("keepReferenceCopies", true),
                rawInstruction = migrated.optBoolean("rawInstruction", true),
            ).normalised()
        }

        /**
         * Settings written before the queue existed point at :9741 and carry no
         * mode. Port 9741 is unambiguously the blocking service, so the value is
         * moved to :9742 and the old address is kept as the rollback target.
         */
        fun migrate(json: JSONObject): JSONObject {
            if (json.has("imageApiMode")) return json
            val next = JSONObject(json.toString())
            next.put("imageApiMode", MODE_QUEUE)
            val url = json.optString("imageBaseUrl", "").trim()
            if (url.isEmpty()) return next
            if (!next.has("imageSyncBaseUrl")) next.put("imageSyncBaseUrl", url)
            if (url.contains(":9741")) {
                next.put("imageBaseUrl", url.replace(":9741", ":9742"))
            }
            return next
        }
    }
}

/** Settings live in a plain file so they survive reinstall-free upgrades and stay inspectable. */
class SettingsStore(private val directory: File) {
    private val file = File(directory, "settings.json")

    fun load(): Settings = runCatching {
        if (file.isFile) Settings.fromJson(JSONObject(file.readText())) else Settings()
    }.getOrElse { Settings() }

    fun save(settings: Settings): Settings {
        val normalised = settings.normalised()
        directory.mkdirs()
        file.writeText(normalised.toJson().toString(2))
        return normalised
    }
}

/**
 * A prompt kept for reuse, under the name it is listed by.
 *
 * The name is the only thing the list shows. Five saved prompts used to be five strips of
 * prose sliding sideways, and picking one meant reading all of them; a name is what you
 * actually choose from. Entries saved before names existed keep a blank title and are
 * shown as 未命名 — read back exactly as they are, never rewritten and never dropped.
 */
data class Favorite(
    val title: String,
    val text: String,
    /** What the prompt was written for: words alone, or with a reference photo. */
    val mode: String = MODE_TEXT,
) {
    val displayTitle: String get() = title.ifBlank { UNNAMED }

    companion object {
        const val UNNAMED = "未命名"

        /** The same two ids the config file uses, so a favourite can travel between ends. */
        const val MODE_TEXT = "text2image"
        const val MODE_EDIT = "image2image"
    }
}

/** What a save did, so the screen can say it in words instead of guessing. */
enum class FavoriteSave { ADDED, RENAMED, ALREADY, FULL, NO_TITLE, TITLE_TOO_LONG, TEXT_TOO_LONG, EMPTY_TEXT }

data class FavoriteResult(val outcome: FavoriteSave, val items: List<Favorite>)

/** At most [MAX] saved prompts, matching the desktop version (ten since the panel moved them into a dropdown). */
class FavoriteStore(private val directory: File) {
    private val file = File(directory, "favorites.json")

    fun load(): List<Favorite> = runCatching {
        if (!file.isFile) return emptyList()
        val array = JSONArray(file.readText())
        val items = mutableListOf<Favorite>()
        for (index in 0 until array.length()) {
            // Two shapes on disk: {"title","text"} from now on, and a bare string from
            // before names existed. Both have to keep working.
            val entry = array.optJSONObject(index)
            val text = (
                if (entry != null) entry.optString("text", "") else array.optString(index, "")
                ).trim()
            if (text.isEmpty() || items.any { it.text == text }) continue
            val title = entry?.optString("title", "").orEmpty().trim()
            val mode = entry?.optString("mode", Favorite.MODE_TEXT).orEmpty()
                .takeIf { it == Favorite.MODE_EDIT } ?: Favorite.MODE_TEXT
            items.add(Favorite(title = title, text = text, mode = mode))
        }
        items.take(MAX)
    }.getOrElse { emptyList() }

    /**
     * Save [text] under [title].
     *
     * The awkward case is the old entry with no name: the same text arriving with a name
     * fills that name in place. It must not add a second entry, must not renumber anything,
     * and must not rename an entry that already has a name — that last one would be a
     * silent edit of something the user chose.
     */
    fun save(text: String, title: String): FavoriteResult {
        val body = text.trim()
        val name = title.trim()
        val current = load()
        if (body.isEmpty()) return FavoriteResult(FavoriteSave.EMPTY_TEXT, current)
        if (name.isEmpty()) return FavoriteResult(FavoriteSave.NO_TITLE, current)
        if (countChars(name) > MAX_TITLE) return FavoriteResult(FavoriteSave.TITLE_TOO_LONG, current)
        // The config file this app writes is read by the desktop too, and the file's rule is
        // 2000 characters. Capping here means no saved prompt can produce a file the other
        // end has to refuse.
        if (countChars(body) > MAX_TEXT) return FavoriteResult(FavoriteSave.TEXT_TOO_LONG, current)

        val existing = current.firstOrNull { it.text == body }
        if (existing != null) {
            if (existing.title.isNotBlank()) return FavoriteResult(FavoriteSave.ALREADY, current)
            val renamed = current.map { if (it.text == body) it.copy(title = name) else it }
            write(renamed)
            return FavoriteResult(FavoriteSave.RENAMED, renamed)
        }
        if (current.size >= MAX) return FavoriteResult(FavoriteSave.FULL, current)
        val next = current + Favorite(title = name, text = body)
        write(next)
        return FavoriteResult(FavoriteSave.ADDED, next)
    }

    /** Whole-file replacement, used by the config import: the file wins, not a merge. */
    fun replaceAll(items: List<Favorite>) {
        write(items.take(MAX))
    }

    fun remove(text: String): List<Favorite> {
        val next = load().filterNot { it.text == text }
        write(next)
        return next
    }

    private fun write(items: List<Favorite>) {
        directory.mkdirs()
        file.writeText(
            JSONArray().apply {
                items.forEach { item ->
                    put(JSONObject().put("title", item.title).put("text", item.text).put("mode", item.mode))
                }
            }.toString(2),
        )
    }

    companion object {
        const val MAX = 10

        /** 名字最多 40 字，按字符数算，不按 UTF-16 单元数。 */
        const val MAX_TITLE = 40

        /** 原话最多 2000 字，与配置文件契约同一条线。 */
        const val MAX_TEXT = 2000

        internal fun countChars(value: String): Int = value.codePointCount(0, value.length)
    }
}
