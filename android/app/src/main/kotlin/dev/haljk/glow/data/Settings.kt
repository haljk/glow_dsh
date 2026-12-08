package dev.haljk.glow.data

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Which of the two image services a picture comes from.
 *
 * Two fixed services, not a general choice of models: H3-Image is the original one (queue on
 * `:9742`, a blocking endpoint on `:9741` kept as the rollback) and Qwen-Image-2.1 sits next
 * to it with its own copy of the same queue on `:9745`. The HTTP API is one implementation in
 * two deployments — same paths, same fields, same status words — so the only things that
 * differ are the address, how many pictures one request may ask for, how many reference
 * photos are accepted, and whether progress comes with a percentage.
 *
 * The choice belongs to a *task*, not to the app: it is resolved once when the job is
 * submitted and written onto the job, so switching services here never sends an already
 * queued task to the other queue's address.
 */
object ImageProvider {
    /** H3-Image: the original service, and the default. */
    const val H3 = "h3"

    /** Qwen-Image-2.1: queue only, one picture at a time. */
    const val QWEN = "qwen"

    /** Anything that is not exactly `qwen` is the original service — that is what old data meant. */
    fun normalise(raw: String?): String = if (raw?.trim()?.lowercase() == QWEN) QWEN else H3

    /** How many pictures one request may ask for: H3 up to two, Qwen exactly one. */
    fun maxCount(provider: String?): Int = if (normalise(provider) == QWEN) 1 else 2

    /** The count actually sent: a batch of 2 on Qwen would be a refused request. */
    fun clampCount(provider: String?, count: Int): Int = count.coerceIn(1, maxCount(provider))

    /** Qwen accepts exactly one reference photo; anything past the first is dropped, not rejected. */
    fun maxReferences(provider: String?): Int = if (normalise(provider) == QWEN) 1 else 16

    /**
     * Qwen has no blocking endpoint at all, so a job on it is always queued — even while the
     * settings say `sync`. That is not an error and the stored setting is left untouched.
     */
    fun alwaysQueue(provider: String?): Boolean = normalise(provider) == QWEN

    /** H3 fills `progress.percent` with 0–100; Qwen sends `null` and reports seconds instead. */
    fun reportsPercent(provider: String?): Boolean = normalise(provider) != QWEN
}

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
    /**
     * Which service generates the picture; see [ImageProvider].
     *
     * Only decides where a *new* job is sent. A task already submitted keeps the service it
     * was submitted to, recorded on that task, so flipping this never redraws a running job.
     */
    val imageProvider: String = ImageProvider.H3,
    /** Queue base. In sync mode this is unused but kept, so switching back is one field. */
    val imageBaseUrl: String = DEFAULT_IMAGE_URL,
    /** Qwen-Image-2.1's queue. Read only while [imageProvider] is [ImageProvider.QWEN]. */
    val imageQwenBaseUrl: String = DEFAULT_QWEN_URL,
    /** The blocking service, kept as the rollback target. */
    val imageSyncBaseUrl: String = DEFAULT_SYNC_URL,

    /**
     * Read timeout for one request, and the whole budget of a 同步模式 job.
     *
     * 排队模式 does not use it as a deadline: the client polls until the service reports
     * success, failure or cancellation, however long that takes. Polling is cheap, so
     * this is the only long number left; it has to outlast one queued 2K edit.
     */
    val imageTimeoutSeconds: Int = 900,

    /** Keep the reference-image copies used by the comparison view. */
    val keepReferenceCopies: Boolean = true,

) {
    val isQueueMode: Boolean get() = imageApiMode == MODE_QUEUE

    /** Which service this device is set to use, normalised so an unknown value reads as H3. */
    val provider: String get() = ImageProvider.normalise(imageProvider)

    /**
     * Whether a job on [provider] goes through a queue.
     *
     * Qwen has no blocking endpoint, so `sync` in the settings cannot park it there: it is
     * queued as usual, and the stored setting still says whatever the user chose.
     */
    fun runsQueued(provider: String = this.provider): Boolean =
        ImageProvider.alwaysQueue(provider) || isQueueMode

    /** H3's address for the mode in force: the queue base, or the blocking rollback target. */
    val h3Endpoint: String
        get() = (if (isQueueMode) imageBaseUrl else imageSyncBaseUrl).trimEnd('/')

    /** The queue base of [provider]. Qwen has no other address. */
    fun queueEndpoint(provider: String = this.provider): String =
        when (ImageProvider.normalise(provider)) {
            ImageProvider.QWEN -> imageQwenBaseUrl.trimEnd('/')
            else -> imageBaseUrl.trimEnd('/')
        }

    /**
     * Where [provider] is actually talked to.
     *
     * Qwen is always its queue; H3 follows [imageApiMode], so `sync` still means the blocking
     * endpoint on :9741. Jobs record this value when they are submitted, which is why a
     * setting changed later cannot redirect a task that is already on a queue.
     */
    fun endpointFor(provider: String = this.provider): String =
        when (ImageProvider.normalise(provider)) {
            ImageProvider.QWEN -> queueEndpoint(ImageProvider.QWEN)
            else -> h3Endpoint
        }

    /** The address the service this device is set to use actually talks to. */
    val imageEndpoint: String get() = endpointFor(provider)


    fun normalised(): Settings = copy(
        imageApiMode = if (imageApiMode == MODE_SYNC) MODE_SYNC else MODE_QUEUE,
        imageProvider = ImageProvider.normalise(imageProvider),
        imageBaseUrl = normaliseUrl(imageBaseUrl) ?: DEFAULT_IMAGE_URL,
        imageQwenBaseUrl = normaliseUrl(imageQwenBaseUrl) ?: DEFAULT_QWEN_URL,
        imageSyncBaseUrl = normaliseUrl(imageSyncBaseUrl) ?: DEFAULT_SYNC_URL,

        // A queued 2K edit can sit in the queue before it even starts.
        imageTimeoutSeconds = imageTimeoutSeconds.coerceIn(60, 7200),

    )

    fun toJson(): JSONObject = JSONObject().apply {
        put("imageApiMode", imageApiMode)
        put("imageProvider", imageProvider)
        put("imageBaseUrl", imageBaseUrl)
        put("imageQwenBaseUrl", imageQwenBaseUrl)
        put("imageSyncBaseUrl", imageSyncBaseUrl)

        put("imageTimeoutSeconds", imageTimeoutSeconds)

        put("keepReferenceCopies", keepReferenceCopies)

    }

    companion object {
        const val MODE_QUEUE = "queue"
        const val MODE_SYNC = "sync"

        /** The queue: submit, poll, fetch. */
        const val DEFAULT_IMAGE_URL = "http://127.0.0.1:9742"

        /** Qwen-Image-2.1's own queue: same API, separate deployment, no blocking endpoint. */
        const val DEFAULT_QWEN_URL = "http://127.0.0.1:9745"

        /** The blocking service, still online and the rollback target. */
        const val DEFAULT_SYNC_URL = "http://127.0.0.1:9741"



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
                imageProvider = migrated.optString("imageProvider", ImageProvider.H3),
                imageBaseUrl = migrated.optString("imageBaseUrl", DEFAULT_IMAGE_URL),
                imageQwenBaseUrl = migrated.optString("imageQwenBaseUrl", DEFAULT_QWEN_URL),
                imageSyncBaseUrl = migrated.optString("imageSyncBaseUrl", DEFAULT_SYNC_URL),

                imageTimeoutSeconds = migrated.optInt("imageTimeoutSeconds", 900),

                keepReferenceCopies = migrated.optBoolean("keepReferenceCopies", true),

            ).normalised()
        }

        /**
         * Settings written before the queue existed point at :9741 and carry no
         * mode. Port 9741 is unambiguously the blocking service, so the value is
         * moved to :9742 and the old address is kept as the rollback target.
         *
         * Neither of those files names a service: H3-Image was the only one back then, so
         * that is what they were using. Filling it in as H3 is reading the file, not guessing.
         */
        fun migrate(json: JSONObject): JSONObject {
            val next = JSONObject(json.toString())
            if (!next.has("imageProvider")) next.put("imageProvider", ImageProvider.H3)
            if (next.has("imageApiMode")) return next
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

/** One version of a saved prompt: the sentence, and what it was written for. */
data class FavoriteText(
    val text: String,
    /** [Favorite.MODE_TEXT] (words alone) or [Favorite.MODE_EDIT] (with a reference photo). */
    val mode: String = Favorite.MODE_TEXT,
)

/**
 * A prompt kept for reuse, under the name it is listed by.
 *
 * The name is the only thing the list shows. Five saved prompts used to be five strips of
 * prose sliding sideways, and picking one meant reading all of them; a name is what you
 * actually choose from. Entries saved before names existed keep a blank title and are
 * shown as 未命名 — read back exactly as they are, never rewritten and never dropped.
 *
 * Since 2.3 an entry carries one version per service — [ImageProvider.H3] and
 * [ImageProvider.QWEN] — each with its own wording and its own mode. [texts] is the real
 * content; [text] and [mode] are the read-only mirror older readers see, always the h3
 * version when there is one, otherwise the qwen version.
 */
data class Favorite(
    val title: String,
    /** Keys are the two providers only, h3 first. Never empty for a stored entry. */
    val texts: Map<String, FavoriteText>,
) {
    /** The sentence a reader that only knows the old flat fields sees: h3 first, then qwen. */
    val text: String get() = mirror?.text ?: ""

    /** The mode that goes with [text]; a mirror, never a second source of truth. */
    val mode: String get() = mirror?.mode ?: MODE_TEXT

    private val mirror: FavoriteText? get() = texts[ImageProvider.H3] ?: texts[ImageProvider.QWEN]

    val displayTitle: String get() = title.ifBlank { UNNAMED }

    /** This entry's version for [provider], or null when that service has no wording. */
    fun version(provider: String): FavoriteText? = texts[ImageProvider.normalise(provider)]

    /** The same entry with [provider]'s version replaced (or added), h3 still first. */
    fun withVersion(provider: String, version: FavoriteText): Favorite {
        val id = ImageProvider.normalise(provider)
        val next = LinkedHashMap<String, FavoriteText>()
        for (key in PROVIDERS) {
            when {
                key == id -> next[key] = FavoriteText(version.text.trim(), normaliseMode(version.mode))
                texts[key] != null -> next[key] = texts.getValue(key)
            }
        }
        return copy(texts = next)
    }

    /** The same entry without [provider]'s version; callers keep at least one. */
    fun withoutVersion(provider: String): Favorite =
        copy(texts = texts - ImageProvider.normalise(provider))

    /**
     * [title] plus one version, for code that only has one sentence (a file, or the panel
     * before the user has written the second version). The version is stored as h3, which
     * is what a single-service entry always meant.
     */
    constructor(title: String, text: String, mode: String = MODE_TEXT) : this(
        title = title,
        texts = mapOf(ImageProvider.H3 to FavoriteText(text.trim(), normaliseMode(mode))),
    )

    companion object {
        const val UNNAMED = "未命名"

        /** The same two ids the config file uses, so a favourite can travel between ends. */
        const val MODE_TEXT = "text2image"
        const val MODE_EDIT = "image2image"

        /** The only two version keys, h3 first: disk, config file and screen all use this order. */
        val PROVIDERS: List<String> = listOf(ImageProvider.H3, ImageProvider.QWEN)

        /** Anything that is not exactly `image2image` is a text prompt — that is what old data meant. */
        fun normaliseMode(raw: String?): String = if (raw?.trim() == MODE_EDIT) MODE_EDIT else MODE_TEXT

        /**
         * Keep only the versions that can actually be sent: h3/qwen keys, non-blank wording,
         * a mode from the two documented values, h3 first. Everything else is dropped.
         */
        fun normalisedVersions(raw: Map<String, FavoriteText>): Map<String, FavoriteText> {
            val kept = LinkedHashMap<String, FavoriteText>()
            for (provider in PROVIDERS) {
                val version = raw[provider] ?: continue
                val body = version.text.trim()
                if (body.isEmpty()) continue
                kept[provider] = FavoriteText(body, normaliseMode(version.mode))
            }
            return kept
        }

        /** [title] and whatever versions survive; `null` when no service has a usable wording. */
        fun shaped(title: String, raw: Map<String, FavoriteText>): Favorite? {
            val texts = normalisedVersions(raw)
            return if (texts.isEmpty()) null else Favorite(title.trim(), texts)
        }
    }
}

/** What a save did, so the screen can say it in words instead of guessing. */
enum class FavoriteSave {
    ADDED,
    UPDATED,
    RENAMED,
    REMOVED,
    ALREADY,
    FULL,
    NO_TITLE,
    TITLE_TOO_LONG,
    TEXT_TOO_LONG,
    EMPTY_TEXT,

    /** The entry being edited is no longer on disk. */
    MISSING,

    /** The entry has no wording for that service, so there is nothing to remove. */
    VERSION_MISSING,

    /** Removing it would leave the entry with no wording at all; delete the whole entry instead. */
    LAST_VERSION,
}

data class FavoriteResult(val outcome: FavoriteSave, val items: List<Favorite>)

/** At most [MAX] saved prompts, matching the desktop version (ten since the panel moved them into a dropdown). */
class FavoriteStore(private val directory: File) {
    private val file = File(directory, "favorites.json")

    /**
     * Read the file, normalising every shape it may hold: a bare string (before names
     * existed), `{title,text,mode}` (before the two services), and `{title,texts,...}`
     * (now). A flat entry becomes the same wording on both services — that is what an
     * entry written while H3 was the only service meant. An entry no service can send is
     * dropped, duplicates keep the first one, and order is the file's.
     */
    fun load(): List<Favorite> = runCatching {
        if (!file.isFile) return emptyList()
        val array = JSONArray(file.readText())
        val items = mutableListOf<Favorite>()
        for (index in 0 until array.length()) {
            val favorite = readEntry(array, index) ?: continue
            if (items.any { it.text == favorite.text }) continue
            items.add(favorite)
        }
        items.take(MAX)
    }.getOrElse { emptyList() }

    private fun readEntry(array: JSONArray, index: Int): Favorite? {
        val entry = array.optJSONObject(index)
        if (entry == null) {
            val body = array.optString(index, "").trim()
            if (body.isEmpty()) return null
            return Favorite("", Favorite.PROVIDERS.associateWith { FavoriteText(body, Favorite.MODE_TEXT) })
        }
        val rawTexts = entry.opt("texts")
        if (rawTexts is JSONObject) {
            val versions = LinkedHashMap<String, FavoriteText>()
            for (provider in Favorite.PROVIDERS) {
                val node = rawTexts.optJSONObject(provider) ?: continue
                val body = node.optString("text", "").trim()
                if (body.isEmpty()) continue
                versions[provider] = FavoriteText(body, Favorite.normaliseMode(node.optString("mode", "")))
            }
            return Favorite.shaped(entry.optString("title", ""), versions)
        }
        val body = entry.optString("text", "").trim()
        if (body.isEmpty()) return null
        val mode = Favorite.normaliseMode(entry.optString("mode", Favorite.MODE_TEXT))
        return Favorite(
            entry.optString("title", "").trim(),
            Favorite.PROVIDERS.associateWith { FavoriteText(body, mode) },
        )
    }

    /**
     * Save [text] for [provider] under [title].
     *
     * Same title means the same entry: the version for [provider] is replaced in place, so
     * "saved the H3 wording, now the Qwen one" ends as one entry with two versions rather
     * than two entries with half a prompt each. Same wording for the same provider on a
     * *different* title is a duplicate and adds nothing — except when the stored entry has
     * no name yet (saved before names existed), where naming it is what the user asked for.
     * The cap counts entries, not versions.
     */
    fun save(
        title: String,
        text: String,
        mode: String = Favorite.MODE_TEXT,
        provider: String = ImageProvider.H3,
    ): FavoriteResult {
        val name = title.trim()
        val body = text.trim()
        val service = ImageProvider.normalise(provider)
        val current = load()
        if (body.isEmpty()) return FavoriteResult(FavoriteSave.EMPTY_TEXT, current)
        if (name.isEmpty()) return FavoriteResult(FavoriteSave.NO_TITLE, current)
        if (countChars(name) > MAX_TITLE) return FavoriteResult(FavoriteSave.TITLE_TOO_LONG, current)
        // The config file this app writes is read by the desktop too, and the file's rule is
        // 2000 characters. Capping here means no saved prompt can produce a file the other
        // end has to refuse.
        if (countChars(body) > MAX_TEXT) return FavoriteResult(FavoriteSave.TEXT_TOO_LONG, current)

        val byTitle = current.firstOrNull { it.title.isNotBlank() && it.title == name }
        if (byTitle != null) {
            val next = current.map { item ->
                if (item === byTitle) item.withVersion(service, FavoriteText(body, mode)) else item
            }
            write(next)
            return FavoriteResult(FavoriteSave.UPDATED, next)
        }
        val same = current.firstOrNull { it.texts[service]?.text == body }
        if (same != null) {
            if (same.title.isNotBlank()) return FavoriteResult(FavoriteSave.ALREADY, current)
            val named = current.map { if (it === same) it.copy(title = name) else it }
            write(named)
            return FavoriteResult(FavoriteSave.RENAMED, named)
        }
        if (current.size >= MAX) return FavoriteResult(FavoriteSave.FULL, current)
        val next = current + Favorite(name, linkedMapOf(service to FavoriteText(body, Favorite.normaliseMode(mode))))
        write(next)
        return FavoriteResult(FavoriteSave.ADDED, next)
    }

    /**
     * The pre-2.3 call: one sentence, stored as the h3 version.
     *
     * Kept so a caller that has not learned about services yet still compiles and behaves
     * as it did; new code passes the provider instead.
     */
    @Deprecated("Use save(title, text, mode, provider) so the wording lands on the right service")
    fun save(text: String, title: String): FavoriteResult =
        save(title = title, text = text, mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)

    /** Rename one entry; its versions are untouched. */
    fun rename(title: String, newTitle: String): FavoriteResult {
        val current = load()
        val target = current.firstOrNull { it.title == title.trim() }
            ?: return FavoriteResult(FavoriteSave.MISSING, current)
        val name = newTitle.trim()
        if (name.isEmpty()) return FavoriteResult(FavoriteSave.NO_TITLE, current)
        if (countChars(name) > MAX_TITLE) return FavoriteResult(FavoriteSave.TITLE_TOO_LONG, current)
        val next = current.map { if (it === target) it.copy(title = name) else it }
        write(next)
        return FavoriteResult(FavoriteSave.RENAMED, next)
    }

    /**
     * Replace [provider]'s wording on one entry, leaving the other service's version alone.
     * Adding a version to an entry that only had the other one is the same call.
     */
    fun updateVersion(
        title: String,
        provider: String,
        text: String,
        mode: String = Favorite.MODE_TEXT,
    ): FavoriteResult {
        val current = load()
        val target = current.firstOrNull { it.title == title.trim() }
            ?: return FavoriteResult(FavoriteSave.MISSING, current)
        val body = text.trim()
        if (body.isEmpty()) return FavoriteResult(FavoriteSave.EMPTY_TEXT, current)
        if (countChars(body) > MAX_TEXT) return FavoriteResult(FavoriteSave.TEXT_TOO_LONG, current)
        val next = current.map { item ->
            if (item === target) item.withVersion(provider, FavoriteText(body, mode)) else item
        }
        write(next)
        return FavoriteResult(FavoriteSave.UPDATED, next)
    }

    /**
     * Remove one service's wording from an entry. The last version cannot go: an entry with
     * no wording is not an entry, and deleting it by half is not something to do silently.
     */
    fun removeVersion(title: String, provider: String): FavoriteResult {
        val current = load()
        val target = current.firstOrNull { it.title == title.trim() }
            ?: return FavoriteResult(FavoriteSave.MISSING, current)
        val service = ImageProvider.normalise(provider)
        if (target.texts[service] == null) return FavoriteResult(FavoriteSave.VERSION_MISSING, current)
        if (Favorite.normalisedVersions(target.texts).size <= 1) {
            return FavoriteResult(FavoriteSave.LAST_VERSION, current)
        }
        val next = current.map { if (it === target) it.withoutVersion(service) else it }
        write(next)
        return FavoriteResult(FavoriteSave.REMOVED, next)
    }

    /** Whole-file replacement, used by the config import and by list reordering: the list wins, not a merge. */
    fun replaceAll(items: List<Favorite>) {
        write(items)
    }

    /** Delete a whole entry, both versions with it. */
    fun remove(text: String): List<Favorite> {
        val target = text.trim()
        val next = load().filterNot { it.text == target }
        write(next)
        return next
    }

    private fun write(items: List<Favorite>) {
        directory.mkdirs()
        val shaped = items.mapNotNull { item -> Favorite.shaped(item.title, item.texts) }.take(MAX)
        file.writeText(
            JSONArray().apply {
                shaped.forEach { item ->
                    put(
                        JSONObject()
                            .put("title", item.title)
                            .put(
                                "texts",
                                JSONObject().apply {
                                    for (provider in Favorite.PROVIDERS) {
                                        val version = item.texts[provider] ?: continue
                                        put(
                                            provider,
                                            JSONObject().put("text", version.text).put("mode", version.mode),
                                        )
                                    }
                                },
                            )
                            // Mirrors, written for readers that only know the flat fields:
                            // always the h3 version when it exists, otherwise qwen's.
                            .put("text", item.text)
                            .put("mode", item.mode),
                    )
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
