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

/**
 * One version of a saved prompt: the sentence, plus the list its entry belongs to.
 *
 * [mode] is a **mirror** of [Favorite.mode], kept because a config file written by the older
 * shapes carried a mode on each version and readers still look for it there. It is never a
 * second source of truth: every path that produces a version — [Favorite.withVersion],
 * [Favorite.withoutVersion], [Favorite.shaped] — overwrites it with the entry's own mode.
 */
data class FavoriteText(
    val text: String,
    /** A mirror of the entry's [Favorite.mode]; what a caller passes here is ignored. */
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
 * Since 2.4 the prompts live in **two separate lists** — 文生图 ([MODE_TEXT]) and 改图
 * ([MODE_EDIT]) — and an entry belongs to exactly one of them: [mode] is that belonging, and
 * it is the thing the cap, the merge key and the rename check all count by. Renaming an entry
 * or rewriting one of its versions never moves it to the other list; a sentence wanted on
 * both shelves is two entries.
 *
 * Within one entry there is one version per service — [ImageProvider.H3] and
 * [ImageProvider.QWEN] — with [texts] holding the real wording. Each version's
 * [FavoriteText.mode] and the flat [text] are the read-only mirrors older readers see: the
 * mode mirrors this entry's [mode], the text is the h3 version when there is one, otherwise
 * the qwen version.
 */
data class Favorite(
    val title: String,
    /**
     * Which list this entry belongs to: [MODE_TEXT] (文生图) or [MODE_EDIT] (改图).
     * Authoritative — the versions' own modes are mirrors of it.
     */
    val mode: String,
    /** Keys are the two providers only, h3 first. Never empty for a stored entry. */
    val texts: Map<String, FavoriteText>,
) {
    /** The sentence a reader that only knows the old flat fields sees: h3 first, then qwen. */
    val text: String get() = mirror?.text ?: ""

    private val mirror: FavoriteText? get() = texts[ImageProvider.H3] ?: texts[ImageProvider.QWEN]

    val displayTitle: String get() = title.ifBlank { UNNAMED }

    /** This entry's version for [provider], or null when that service has no wording. */
    fun version(provider: String): FavoriteText? = texts[ImageProvider.normalise(provider)]

    /**
     * The same entry with [provider]'s version replaced (or added), h3 still first.
     *
     * The version's own [FavoriteText.mode] is not taken from the caller: a version cannot be
     * in a different list than the entry it belongs to, so its mirror is this entry's [mode].
     */
    fun withVersion(provider: String, version: FavoriteText): Favorite {
        val id = ImageProvider.normalise(provider)
        val next = LinkedHashMap<String, FavoriteText>()
        for (key in PROVIDERS) {
            when {
                key == id -> next[key] = FavoriteText(version.text.trim(), mode)
                texts[key] != null -> next[key] = texts.getValue(key)
            }
        }
        return copy(texts = next)
    }

    /** The same entry without [provider]'s version; callers keep at least one. */
    fun withoutVersion(provider: String): Favorite {
        val id = ImageProvider.normalise(provider)
        val next = LinkedHashMap<String, FavoriteText>()
        for (key in PROVIDERS) {
            val version = texts[key] ?: continue
            if (key == id) continue
            next[key] = FavoriteText(version.text, mode)
        }
        return copy(texts = next)
    }

    /**
     * [title] in [mode]'s list, plus one version, for code that only has one sentence (a file,
     * or the panel before the user has written the second version). The version is stored as
     * h3, which is what a single-service entry always meant. [mode] defaults to 改图 because
     * that is where a bare one-sentence entry comes from: data written before the two lists.
     */
    constructor(title: String, text: String, mode: String = MODE_EDIT) : this(
        title = title,
        mode = normaliseMode(mode),
        texts = mapOf(ImageProvider.H3 to FavoriteText(text.trim(), normaliseMode(mode))),
    )

    companion object {
        const val UNNAMED = "未命名"

        /** The same two ids the config file uses, so a favourite can travel between ends. */
        const val MODE_TEXT = "text2image"
        const val MODE_EDIT = "image2image"

        /** The two lists, 文生图 first: the order the panel and the config file use. */
        val MODES: List<String> = listOf(MODE_TEXT, MODE_EDIT)

        /** The only two version keys, h3 first: disk, config file and screen all use this order. */
        val PROVIDERS: List<String> = listOf(ImageProvider.H3, ImageProvider.QWEN)

        /** Whether [raw] is one of the two documented list ids, exactly. */
        fun isMode(raw: String?): Boolean = raw?.trim() == MODE_TEXT || raw?.trim() == MODE_EDIT

        /** The list a freshly saved prompt goes into: anything that is not `image2image` is 文生图. */
        fun normaliseMode(raw: String?): String = if (raw?.trim() == MODE_EDIT) MODE_EDIT else MODE_TEXT

        /**
         * The list a **stored** entry belongs to, when the stored shape does not say clearly.
         *
         * Everything written before the two lists existed is 改图: that is the migration the
         * desktop applies to its own `favorites.json` (its `version: 2` mark, and a bare file
         * read as 改图), and both ends have to read the same old file the same way. So an
         * absent or unrecognised value lands here, never on 文生图.
         */
        fun storedMode(raw: String?): String = if (raw?.trim() == MODE_TEXT) MODE_TEXT else MODE_EDIT

        /**
         * Keep only the versions that can actually be sent: h3/qwen keys, non-blank wording,
         * h3 first. Their modes are overwritten with [mode] — the entry's own list. [mode]
         * defaults to 改图 only so a caller that just wants to know how many versions survive
         * need not name a list.
         */
        fun normalisedVersions(raw: Map<String, FavoriteText>, mode: String = MODE_EDIT): Map<String, FavoriteText> {
            val list = if (isMode(mode)) mode.trim() else MODE_EDIT
            val kept = LinkedHashMap<String, FavoriteText>()
            for (provider in PROVIDERS) {
                val version = raw[provider] ?: continue
                val body = version.text.trim()
                if (body.isEmpty()) continue
                kept[provider] = FavoriteText(body, list)
            }
            return kept
        }

        /**
         * [title], the list it belongs to and whatever versions survive; `null` when no
         * service has a usable wording.
         */
        fun shaped(title: String, mode: String, raw: Map<String, FavoriteText>): Favorite? {
            val list = if (isMode(mode)) mode.trim() else MODE_EDIT
            val texts = normalisedVersions(raw, list)
            return if (texts.isEmpty()) null else Favorite(title.trim(), list, texts)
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

    /**
     * Another entry in the **same** list already has this name.
     *
     * Not [ALREADY]: that one means "these words are already saved", and telling a user who
     * meant to rename something that they already saved it would send them looking for the
     * wrong thing. A name that only exists in the other list is no conflict.
     */
    TITLE_IN_USE,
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

/**
 * The saved prompts of one device: **[MAX] per list**, 文生图 and 改图 counted separately, so a
 * full 文生图 shelf never pushes a 改图 entry out. Ten per shelf matches the desktop version.
 *
 * The file holds `{"version": 2, "items": [...]}`. Reading is backwards compatible twice
 * over: a bare array from before the two lists existed, and inside it entries from before
 * names or before the second service. Everything in a bare array is 改图 — that is the
 * migration the desktop applies to the same old file, and both ends must read it alike.
 */
class FavoriteStore(private val directory: File) {
    private val file = File(directory, "favorites.json")

    /**
     * Read the file, normalising every shape it may hold: a bare array of strings (before
     * names existed), a bare array of `{title,text,mode}` / `{title,texts,...}` objects
     * (before the two lists existed), and the current `{"version":2,"items":[...]}`.
     *
     * A **bare array is old data**: every entry in it lands in the 改图 list, whatever mode
     * its versions carried. A versioned file is read entry by entry: its own `mode` wins, and
     * a missing or unrecognised one is 改图 as well. Versions take the entry's mode as their
     * mirror. An entry no service can send is dropped, duplicates keep the first (compared
     * inside one list — the same sentence in both lists is two entries), order is the file's,
     * and each list is cut to [MAX].
     */
    fun load(): List<Favorite> = runCatching {
        if (!file.isFile) return emptyList()
        val text = file.readText()
        val node = runCatching { JSONObject(text) }.getOrNull()
        val read = if (node != null && node.has("items")) {
            readAll(node.opt("items") as? JSONArray ?: return emptyList(), legacyList = null)
        } else {
            readAll(JSONArray(text), legacyList = Favorite.MODE_EDIT)
        }
        val unique = mutableListOf<Favorite>()
        for (entry in read) {
            if (unique.any { it.mode == entry.mode && it.text == entry.text }) continue
            unique.add(entry)
        }
        trimPerList(unique)
    }.getOrElse { emptyList() }

    /** [legacyList] is set only for a bare array: everything in it is that list. */
    private fun readAll(array: JSONArray, legacyList: String?): List<Favorite> {
        val items = mutableListOf<Favorite>()
        for (index in 0 until array.length()) {
            val entry = readEntry(array, index, legacyList) ?: continue
            items.add(entry)
        }
        return items
    }

    private fun readEntry(array: JSONArray, index: Int, legacyList: String?): Favorite? {
        val entry = array.optJSONObject(index)
        if (entry == null) {
            val body = array.optString(index, "").trim()
            if (body.isEmpty()) return null
            val mode = legacyList ?: Favorite.MODE_EDIT
            return Favorite("", mode, Favorite.PROVIDERS.associateWith { FavoriteText(body, mode) })
        }
        val mode = legacyList ?: Favorite.storedMode(entry.optString("mode", ""))
        val rawTexts = entry.opt("texts")
        if (rawTexts is JSONObject) {
            val versions = LinkedHashMap<String, FavoriteText>()
            for (provider in Favorite.PROVIDERS) {
                val node = rawTexts.optJSONObject(provider) ?: continue
                val body = node.optString("text", "").trim()
                if (body.isEmpty()) continue
                // The version's own mode is a mirror of the entry's, so it is not read:
                // 2.4.0 removed the shape where one entry spanned both lists.
                versions[provider] = FavoriteText(body, mode)
            }
            return Favorite.shaped(entry.optString("title", ""), mode, versions)
        }
        val body = entry.optString("text", "").trim()
        if (body.isEmpty()) return null
        return Favorite.shaped(
            entry.optString("title", ""),
            mode,
            Favorite.PROVIDERS.associateWith { FavoriteText(body, mode) },
        )
    }

    /** How many entries [mode]'s list holds: the number the panel shows and the cap enforces. */
    fun count(mode: String): Int {
        val list = Favorite.normaliseMode(mode)
        return load().count { it.mode == list }
    }

    /**
     * Save [text] for [provider] under [title], in the list [mode] names.
     *
     * The merge key is **(title, list)**: an existing title in the same list gains — or
     * replaces — [provider]'s version, so "the H3 wording, then the Qwen one" ends as one
     * entry with two versions rather than two half-prompts. The same name in the **other**
     * list is another entry with its own slot: the two lists are separate shelves.
     * Same wording for the same provider in the same list is a duplicate and adds nothing —
     * except when the stored entry has no name yet (saved before names existed), where
     * naming it is what the user asked for. The cap counts entries per list, not versions.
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
        val list = Favorite.normaliseMode(mode)
        val current = load()
        if (body.isEmpty()) return FavoriteResult(FavoriteSave.EMPTY_TEXT, current)
        if (name.isEmpty()) return FavoriteResult(FavoriteSave.NO_TITLE, current)
        if (countChars(name) > MAX_TITLE) return FavoriteResult(FavoriteSave.TITLE_TOO_LONG, current)
        // The config file this app writes is read by the desktop too, and the file's rule is
        // 2000 characters. Capping here means no saved prompt can produce a file the other
        // end has to refuse.
        if (countChars(body) > MAX_TEXT) return FavoriteResult(FavoriteSave.TEXT_TOO_LONG, current)

        val byTitle = current.firstOrNull { it.mode == list && it.title.isNotBlank() && it.title == name }
        if (byTitle != null) {
            val next = current.map { item ->
                if (item === byTitle) item.withVersion(service, FavoriteText(body, list)) else item
            }
            write(next)
            return FavoriteResult(FavoriteSave.UPDATED, next)
        }
        val same = current.firstOrNull { it.mode == list && it.texts[service]?.text == body }
        if (same != null) {
            if (same.title.isNotBlank()) return FavoriteResult(FavoriteSave.ALREADY, current)
            val named = current.map { if (it === same) it.copy(title = name) else it }
            write(named)
            return FavoriteResult(FavoriteSave.RENAMED, named)
        }
        if (countIn(current, list) >= MAX) return FavoriteResult(FavoriteSave.FULL, current)
        val next = current + Favorite(name, list, linkedMapOf(service to FavoriteText(body, list)))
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

    /**
     * Rename one entry; its list and its versions are untouched.
     *
     * Two entries of the same list may not share a name — that is what makes a list scannable —
     * so a rename that would collide is refused as [FavoriteSave.TITLE_IN_USE] and **nothing is
     * written**. The same name in the *other* list is no collision, so it is allowed.
     * [inMode] picks the list when the same title exists in both; without it the first match wins.
     */
    fun rename(title: String, newTitle: String, inMode: String? = null): FavoriteResult {
        val current = load()
        val target = find(current, title, inMode)
            ?: return FavoriteResult(FavoriteSave.MISSING, current)
        val name = newTitle.trim()
        if (name.isEmpty()) return FavoriteResult(FavoriteSave.NO_TITLE, current)
        if (countChars(name) > MAX_TITLE) return FavoriteResult(FavoriteSave.TITLE_TOO_LONG, current)
        val taken = current.any { it !== target && it.mode == target.mode && it.title.isNotBlank() && it.title == name }
        if (taken) return FavoriteResult(FavoriteSave.TITLE_IN_USE, current)
        val next = current.map { if (it === target) it.copy(title = name) else it }
        write(next)
        return FavoriteResult(FavoriteSave.RENAMED, next)
    }

    /**
     * Replace [provider]'s wording on one entry, leaving the other service's version alone.
     * Adding a version to an entry that only had the other one is the same call.
     *
     * A version does not carry a list of its own, so [mode] is accepted and ignored: the
     * entry's [Favorite.mode] is what the mirror is written from. [inMode] picks the entry
     * when the same title exists in both lists.
     */
    @Suppress("UNUSED_PARAMETER")
    fun updateVersion(
        title: String,
        provider: String,
        text: String,
        mode: String = Favorite.MODE_TEXT,
        inMode: String? = null,
    ): FavoriteResult {
        val current = load()
        val target = find(current, title, inMode)
            ?: return FavoriteResult(FavoriteSave.MISSING, current)
        val body = text.trim()
        if (body.isEmpty()) return FavoriteResult(FavoriteSave.EMPTY_TEXT, current)
        if (countChars(body) > MAX_TEXT) return FavoriteResult(FavoriteSave.TEXT_TOO_LONG, current)
        val next = current.map { item ->
            if (item === target) item.withVersion(provider, FavoriteText(body, target.mode)) else item
        }
        write(next)
        return FavoriteResult(FavoriteSave.UPDATED, next)
    }

    /**
     * Remove one service's wording from an entry. The last version cannot go: an entry with
     * no wording is not an entry, and deleting it by half is not something to do silently.
     */
    fun removeVersion(title: String, provider: String, inMode: String? = null): FavoriteResult {
        val current = load()
        val target = find(current, title, inMode)
            ?: return FavoriteResult(FavoriteSave.MISSING, current)
        val service = ImageProvider.normalise(provider)
        if (target.texts[service] == null) return FavoriteResult(FavoriteSave.VERSION_MISSING, current)
        if (Favorite.normalisedVersions(target.texts, target.mode).size <= 1) {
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

    /**
     * Delete a whole entry, both versions with it.
     *
     * Only the first match goes: the same sentence may sit in both lists as two entries, and
     * deleting two of them for one tap is not what was asked. [inMode] says which list.
     */
    fun remove(text: String, inMode: String? = null): List<Favorite> {
        val body = text.trim()
        val list = inMode?.let { Favorite.normaliseMode(it) }
        val current = load()
        val target = current.firstOrNull { it.text == body && (list == null || it.mode == list) }
        if (target == null) return current
        val next = current.filterNot { it === target }
        write(next)
        return next
    }

    /** The entry called [title], in [inMode]'s list when one is named, otherwise the first match. */
    private fun find(items: List<Favorite>, title: String, inMode: String?): Favorite? {
        val name = title.trim()
        val list = inMode?.let { Favorite.normaliseMode(it) }
        return items.firstOrNull { it.title == name && (list == null || it.mode == list) }
    }

    /** How many of [items] sit in [list]. */
    private fun countIn(items: List<Favorite>, list: String): Int = items.count { it.mode == list }

    private fun write(items: List<Favorite>) {
        directory.mkdirs()
        val shaped = trimPerList(items.mapNotNull { item -> Favorite.shaped(item.title, item.mode, item.texts) })
        val entries = JSONArray().apply {
            shaped.forEach { item ->
                put(
                    JSONObject()
                        .put("title", item.title)
                        // The authoritative list this entry belongs to; the versions' modes
                        // below are mirrors of it, written for readers that only know them.
                        .put("mode", item.mode)
                        .put(
                            "texts",
                            JSONObject().apply {
                                for (provider in Favorite.PROVIDERS) {
                                    val version = item.texts[provider] ?: continue
                                    put(
                                        provider,
                                        JSONObject().put("text", version.text).put("mode", item.mode),
                                    )
                                }
                            },
                        )
                        // Flat mirror of the h3 version, or of the qwen one when h3 is absent.
                        .put("text", item.text),
                )
            }
        }
        file.writeText(JSONObject().put("version", FILE_VERSION).put("items", entries).toString(2))
    }

    companion object {
        /** Ten per list: a full 文生图 shelf and a full 改图 shelf are twenty entries. */
        const val MAX = 10

        /**
         * The shape of `favorites.json`. Version 2 is the two-list, entry-level-`mode` shape;
         * a bare array (version 1) is read as 改图 only.
         */
        const val FILE_VERSION = 2

        /** 名字最多 40 字，按字符数算，不按 UTF-16 单元数。 */
        const val MAX_TITLE = 40

        /** 原话最多 2000 字，与配置文件契约同一条线。 */
        const val MAX_TEXT = 2000

        internal fun countChars(value: String): Int = value.codePointCount(0, value.length)

        /**
         * Keep the first [MAX] entries of **each** list, in file order.
         *
         * One place applies the per-list cap: the store on write and read, and the config
         * import when it decides which entries are past the cap. Order inside a list is kept.
         */
        fun trimPerList(items: List<Favorite>): List<Favorite> {
            val kept = mutableListOf<Favorite>()
            val used = HashMap<String, Int>()
            for (item in items) {
                val seen = used[item.mode] ?: 0
                if (seen >= MAX) continue
                used[item.mode] = seen + 1
                kept.add(item)
            }
            return kept
        }
    }
}
