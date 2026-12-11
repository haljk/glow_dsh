package dev.haljk.glow.data

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** A configuration file the user brought that this end cannot take. */
class ConfigRejected(message: String) : IllegalArgumentException(message)

/** What a file turned out to say, after truncation and de-duplication. */
data class ImportedConfig(
    val settings: Settings,
    val favorites: List<Favorite>,
    /** Entries past the ten-per-list cap, dropped before validation. Zero when nothing was cut. */
    val truncated: Int,
    val exportedAt: String,
    val source: String,
)

/**
 * The `.json` file both ends read and write; the contract is `dsh/docs/CONFIG-EXCHANGE.md`.
 *
 * A file is chosen over a QR code so a wrong address can be read and fixed by eye, and so a
 * phone and a desktop can hand it to each other through chat or a cable. The rules below are
 * the contract's, deliberately strict: addresses, the output mode and the saved prompts are
 * never guessed — a file that says something else is refused rather than silently downgraded.
 *
 * Import is whole replacement: the settings and every saved prompt come from the file,
 * a field the file omits goes back to its default, and no `favorites` key means none. The one
 * exception is `outputDir`, which belongs to the machine that exported it and is ignored here.
 *
 * Eight settings since 2.2: `imageProvider` (which of the two services) and `imageQwenBaseUrl`
 * (the second service's queue) joined the six. A file written before them still imports —
 * those keys are simply absent, and absence means H3-Image, the only service that existed
 * then. The three writing-assistant keys (`llmBaseUrl`, `llmModel`, `llmTimeoutMs`) were
 * dropped together with the assistant and are ignored, not validated, because `version`
 * stayed at 1.
 */
object ConfigExchange {
    const val FORMAT = "glow-config"
    const val VERSION = 1
    const val SOURCE = "android"

    private const val MAX_TEXT = 2000
    private const val IMAGE_MS_MIN = 60_000
    private const val IMAGE_MS_MAX = 7_200_000


    /** `glow-config-20261203-1905.json`: local time, plain ASCII, sortable. */
    fun fileName(now: Long = System.currentTimeMillis()): String {
        val stamp = SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(Date(now))
        return "glow-config-$stamp.json"
    }

    fun export(
        settings: Settings,
        favorites: List<Favorite>,
        now: Long = System.currentTimeMillis(),
    ): JSONObject = JSONObject().apply {
        put("format", FORMAT)
        put("version", VERSION)
        put("exportedAt", isoInstant(now))
        put("source", SOURCE)
        put(
            "settings",
            JSONObject().apply {
                put("imageApiMode", settings.imageApiMode)
                // Which of the two services, and the second one's queue. Both travel: a file
                // that named the service but not its address, or the other way round, would be
                // half a configuration and the other end would silently fall back to H3.
                put("imageProvider", settings.imageProvider)
                put("imageBaseUrl", settings.imageBaseUrl)
                put("imageQwenBaseUrl", settings.imageQwenBaseUrl)
                put("imageSyncBaseUrl", settings.imageSyncBaseUrl)

                // Written for a human reading the file; a device that imports it keeps its own.
                put("outputDir", "")
                put("imageTimeoutMs", settings.imageTimeoutSeconds * 1000)

                put("keepReferenceCopies", settings.keepReferenceCopies)
            },
        )
        put(
            "favorites",
            JSONArray().apply {
                // Ten per list, 文生图 and 改图 counted separately, each in file order.
                FavoriteStore.trimPerList(favorites.mapNotNull { exportFavorite(it) })
                    .forEach { favorite ->
                        put(
                            JSONObject()
                                .put("title", favorite.title)
                                // Which of the two lists this entry belongs to. Authoritative:
                                // the versions' own modes below are mirrors of it.
                                .put("mode", favorite.mode)
                                // The real content: one entry per service, each with its own
                                // wording.
                                .put(
                                    "texts",
                                    JSONObject().apply {
                                        for (provider in Favorite.PROVIDERS) {
                                            val version = favorite.texts[provider] ?: continue
                                            put(
                                                provider,
                                                JSONObject()
                                                    .put("text", version.text)
                                                    .put("mode", favorite.mode),
                                            )
                                        }
                                    },
                                )
                                // Mirror for readers that only know the flat fields: the h3
                                // version when there is one, otherwise the qwen version.
                                .put("text", favorite.text),
                        )
                    }
            },
        )
    }

    /**
     * One saved prompt as the file keeps it.
     *
     * Only usable versions are written and every mirror is recomputed from them, so a file
     * this end exports can never disagree with itself. An entry saved before names existed
     * still has to travel: the file's rule is "every prompt has a name", so its own first
     * words become the name — the wording itself is not touched.
     */
    private fun exportFavorite(favorite: Favorite): Favorite? {
        val shaped = Favorite.shaped(favorite.title, favorite.mode, favorite.texts) ?: return null
        val title = shaped.title.ifEmpty { prefix(shaped.text, FavoriteStore.MAX_TITLE) }
        return Favorite(title, shaped.mode, shaped.texts)
    }

    /** First [limit] characters, counted the way the file counts them (one emoji is one). */
    private fun prefix(text: String, limit: Int): String {
        if (text.codePointCount(0, text.length) <= limit) return text
        val end = text.offsetByCodePoints(0, limit)
        return text.substring(0, end)
    }

    /**
     * Read a file, or refuse it with the sentence that tells the user what to fix.
     *
     * Everything is checked before anything is written: a refused file must not leave the
     * device half-converted.
     */
    fun parse(root: JSONObject): ImportedConfig {
        val format = root.opt("format")
        if (format !is String || format != FORMAT) {
            throw ConfigRejected("这份文件不是阁楼的配置（format 应为 \"$FORMAT\"，收到 ${describe(format)}）")
        }

        val version = root.opt("version")
        if (version == null || version == JSONObject.NULL) {
            throw ConfigRejected("这份文件没有写版本号（version）")
        }
        if (version !is Int) {
            throw ConfigRejected("version 必须是整数（收到 ${describe(version)}）")
        }
        if (version > VERSION) {
            throw ConfigRejected("这份文件来自更新的版本（文件里是 $version，本端最高支持 $VERSION）")
        }
        if (version < 1) {
            throw ConfigRejected("version 必须是整数（收到 $version）")
        }

        val settingsNode = root.opt("settings")
        if (settingsNode !is JSONObject) {
            throw ConfigRejected("没有设置项（settings 应为对象，收到 ${describe(settingsNode)}）")
        }

        val settings = Settings(
            imageApiMode = readMode(settingsNode),
            imageProvider = readProvider(settingsNode),
            // The label is the one the user sees in the settings screen, so a rejected file can
            // be fixed without knowing the key's name. There is no default: a complaint that
            // prints a key name is a complaint most users cannot act on.
            imageBaseUrl = readUrl(
                settingsNode,
                "imageBaseUrl",
                Settings.DEFAULT_IMAGE_URL,
                label = "队列地址",
            ),
            imageQwenBaseUrl = readUrl(
                settingsNode,
                "imageQwenBaseUrl",
                Settings.DEFAULT_QWEN_URL,
                label = "Qwen 队列地址",
            ),
            imageSyncBaseUrl = readUrl(
                settingsNode,
                "imageSyncBaseUrl",
                Settings.DEFAULT_SYNC_URL,
                label = "同步服务地址",
            ),

            imageTimeoutSeconds = readMillis(settingsNode, "imageTimeoutMs", IMAGE_MS_MIN, IMAGE_MS_MAX, 1_800_000) / 1000,

            keepReferenceCopies = settingsNode.opt("keepReferenceCopies") as? Boolean ?: true,
        )

        val favoritesNode = root.opt("favorites")
        if (favoritesNode == null) {
            // "No key" means none, not "keep what is there": import replaces, it does not merge.
            // An explicit null is a present-but-wrong value, so it is refused below instead.
            return ImportedConfig(settings, emptyList(), 0, readString(root, "exportedAt"), readString(root, "source"))
        }
        if (favoritesNode !is JSONArray) {
            throw ConfigRejected("常用提示词（favorites）应为列表（收到 ${describe(favoritesNode)}）")
        }

        // The cap is **per list**, so which entries survive has to be settled before anything
        // is validated: an eleventh 文生图 entry that is wrong must not sink the whole file.
        // A file that names neither a known list nor a known version mode is not counted as
        // "past the cap" — it goes straight to validation, where it is refused by position.
        val taken = BooleanArray(favoritesNode.length())
        val perList = HashMap<String, Int>()
        var truncated = 0
        for (index in 0 until favoritesNode.length()) {
            val entry = favoritesNode.optJSONObject(index)
            val list = entry?.let { tentativeMode(it) }
            if (list == null) {
                taken[index] = true
                continue
            }
            val used = perList[list] ?: 0
            if (used >= FavoriteStore.MAX) {
                truncated += 1
            } else {
                perList[list] = used + 1
                taken[index] = true
            }
        }

        val items = mutableListOf<Favorite>()
        for (index in 0 until favoritesNode.length()) {
            if (!taken[index]) continue
            val entry = favoritesNode.optJSONObject(index)
                ?: throw ConfigRejected("第 ${index + 1} 条常用提示词应为对象（收到 ${describe(favoritesNode.opt(index))}）")
            val where = "第 ${index + 1} 条常用提示词"
            val favorite = readFavorite(entry, where)
            // The same words arriving twice are the same favourite, but **only inside one
            // list**: the same sentence in 文生图 and in 改图 is two entries, not one.
            // The words compared are the mirror — the sentence the user actually sees.
            if (items.any { it.mode == favorite.mode && it.text == favorite.text }) continue
            items.add(favorite)
        }

        return ImportedConfig(
            settings = settings,
            favorites = items,
            truncated = truncated,
            exportedAt = readString(root, "exportedAt"),
            source = readString(root, "source"),
        )
    }

    /**
     * Which list an entry belongs to, read without validating anything.
     *
     * Enough to count how many entries each list would take, so entries past the cap can be
     * dropped before validation. `null` means "cannot tell, so it must be validated": the
     * entry is not a JSON object, or it states a `mode` this end does not know — that one is
     * refused by position rather than quietly counted as truncated.
     *
     * Order, matching the contract: the entry's own `mode`, then the first version that
     * carries one, then 改图 (where everything written before the two lists belongs).
     */
    private fun tentativeMode(entry: JSONObject): String? {
        if (entry.has("mode") && entry.opt("mode") != null) {
            val raw = entry.opt("mode") as? String ?: return null
            return raw.trim().takeIf { Favorite.isMode(it) }
        }
        val texts = entry.opt("texts") as? JSONObject ?: return Favorite.MODE_EDIT
        for (provider in Favorite.PROVIDERS) {
            val node = texts.optJSONObject(provider) ?: continue
            val raw = node.opt("mode") as? String ?: continue
            val value = raw.trim()
            if (Favorite.isMode(value)) return value
        }
        return Favorite.MODE_EDIT
    }

    /**
     * One entry, validated: name, wording, and the list it belongs to.
     *
     * The entry's `mode` is the authority. When it is absent, the first version's mode stands
     * in — only so old files are recognised — and when neither says anything it is 改图. Both
     * versions then carry that one list as their mirror, because a single prompt cannot be on
     * two shelves even if the file it came from used to say so.
     */
    private fun readFavorite(entry: JSONObject, where: String): Favorite {
        val title = entry.optString("title", "").trim()
        if (title.isEmpty()) throw ConfigRejected("$where 没有名字（title）")
        if (FavoriteStore.countChars(title) > FavoriteStore.MAX_TITLE) {
            throw ConfigRejected("$where 的名字最多 ${FavoriteStore.MAX_TITLE} 个字")
        }
        val versions = readVersions(entry, where)
        val mode = readList(entry, where, versions)
        return Favorite(title, mode, versions.mapValues { FavoriteText(it.value.text, mode) })
    }

    /**
     * The list this entry goes into: its own `mode` → a version's `mode` → 改图.
     *
     * An unknown value is refused and named, not read as 改图: the user would find the prompt
     * on the wrong shelf and only notice from the panel. Absence is different — that file
     * predates the two lists, and 改图 is where the desktop puts it too.
     */
    private fun readList(entry: JSONObject, where: String, versions: Map<String, FavoriteText>): String {
        if (entry.has("mode") && entry.opt("mode") != null) {
            val raw = entry.opt("mode")
            val value = (raw as? String)?.trim()
            if (value == null || !Favorite.isMode(value)) {
                throw ConfigRejected(
                    "$where 的 mode 只能是 ${Favorite.MODE_TEXT} 或 ${Favorite.MODE_EDIT}（收到 ${describe(raw)}）",
                )
            }
            return value
        }
        return versions.values.firstNotNullOfOrNull { it.mode.takeIf(Favorite::isMode) } ?: Favorite.MODE_EDIT
    }

    /**
     * One entry's wording: one version per service.
     *
     * `texts` is the real content since 2.3. Its keys are checked by name — an unknown key
     * is refused rather than dropped, or the user would be missing a version they believed
     * had travelled — and every version goes through the same rules as the old flat fields.
     * A file with no `texts` predates the second service: its one sentence becomes both
     * versions, exactly as written.
     */
    private fun readVersions(entry: JSONObject, where: String): Map<String, FavoriteText> {
        val rawTexts = entry.opt("texts")
        if (rawTexts == null || rawTexts == JSONObject.NULL) {
            val version = readVersion(entry.optString("text", ""), entry.optString("mode", ""), where, "")
            return Favorite.PROVIDERS.associateWith { version }
        }
        if (rawTexts !is JSONObject) {
            throw ConfigRejected("$where 的 texts 应为对象，里面放 h3 / qwen 两套文案（收到 ${describe(rawTexts)}）")
        }
        val keys = rawTexts.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (key != ImageProvider.H3 && key != ImageProvider.QWEN) {
                throw ConfigRejected(
                    "$where 的 texts 里只认 h3 和 qwen 两个版本（收到 \"$key\"）：h3 是 H3-Image、qwen 是 Qwen-Image-2.1",
                )
            }
        }
        val versions = LinkedHashMap<String, FavoriteText>()
        for (provider in Favorite.PROVIDERS) {
            if (!rawTexts.has(provider)) continue
            val node = rawTexts.opt(provider) as? JSONObject
            val text = node?.optString("text", "") ?: ""
            val mode = node?.optString("mode", "") ?: ""
            versions[provider] = readVersion(text, mode, where, versionLabel(provider))
        }
        if (versions.isEmpty()) {
            throw ConfigRejected("$where 的 texts 里至少要有一套文案（h3 或 qwen）")
        }
        return versions
    }

    /** `h3` / `qwen` said in words, so a rejected file names the version a person can find. */
    private fun versionLabel(provider: String): String =
        if (provider == ImageProvider.QWEN) "Qwen-Image-2.1" else "H3-Image"

    /** One version's wording, checked. [label] names the service, empty for a pre-2.3 flat entry. */
    private fun readVersion(text: String, mode: String, where: String, label: String): FavoriteText {
        val body = text.trim()
        val who = if (label.isEmpty()) where else "${where}的 $label 文案"
        if (body.isEmpty()) throw ConfigRejected("${who}是空的")
        if (FavoriteStore.countChars(body) > MAX_TEXT) {
            throw ConfigRejected("${who}最多 $MAX_TEXT 个字（收到 ${FavoriteStore.countChars(body)} 个字）")
        }
        val chosen = mode.trim()
        if (chosen.isNotEmpty() && chosen != Favorite.MODE_TEXT && chosen != Favorite.MODE_EDIT) {
            val what = if (label.isEmpty()) "$where 的 mode" else "$where 的 $label 文案的 mode"
            throw ConfigRejected("$what 只能是 ${Favorite.MODE_TEXT} 或 ${Favorite.MODE_EDIT}（收到 \"$chosen\"）")
        }
        // No mode stated stays empty rather than defaulting here: the entry's list is
        // resolved afterwards, and "not stated" is what lets an old version's mode stand in.
        return FavoriteText(body, chosen)
    }

    private fun readMode(node: JSONObject): String {
        val raw = node.opt("imageApiMode")
        if (raw == null || raw == JSONObject.NULL) return Settings.MODE_QUEUE
        val value = raw as? String
            ?: throw ConfigRejected("出图方式只能是「队列」或「同步」（收到 ${describe(raw)}）")
        if (value != Settings.MODE_QUEUE && value != Settings.MODE_SYNC) {
            throw ConfigRejected("出图方式只能是「队列」或「同步」（收到 \"$value\"）")
        }
        return value
    }

    /**
     * Which service the file asks for.
     *
     * An unknown value is refused rather than read as H3: quietly substituting the other
     * service would replace the user's choice with ours, and they would find out by looking at
     * pictures made by a different model. A missing key is different — that file predates the
     * choice, and H3-Image was the only service it could have meant.
     */
    private fun readProvider(node: JSONObject): String {
        val raw = node.opt("imageProvider")
        if (raw == null || raw == JSONObject.NULL) return ImageProvider.H3
        val value = raw as? String
            ?: throw ConfigRejected("出图服务只能选 H3-Image 或 Qwen-Image-2.1（收到 ${describe(raw)}）")
        if (value != ImageProvider.H3 && value != ImageProvider.QWEN) {
            throw ConfigRejected("出图服务只能选 H3-Image 或 Qwen-Image-2.1（收到 \"$value\"）")
        }
        return value
    }

    private fun readUrl(node: JSONObject, key: String, fallback: String, label: String): String {
        val raw = node.opt(key)
        if (raw == null || raw == JSONObject.NULL) return fallback
        val value = (raw as? String)?.trim().orEmpty()
        if (value.isEmpty()) return fallback
        // Two different complaints: not an address at all, versus an address this end will
        // not talk to. Collapsing them would leave the user guessing which one it was.
        if (!value.contains("://")) throw ConfigRejected("${label}不合法（收到 \"$value\"）")
        val scheme = value.substringBefore("://").lowercase(Locale.US)
        if (scheme != "http" && scheme != "https") {
            throw ConfigRejected("${label}必须是 http 或 https（收到 \"$value\"）")
        }
        val host = value.substringAfter("://").substringBefore("/").substringBefore("?")
        if (host.isBlank()) throw ConfigRejected("${label}不合法（收到 \"$value\"）")
        return value.trimEnd('/')
    }

    private fun readMillis(node: JSONObject, key: String, min: Int, max: Int, fallback: Int): Int {
        // A hand-edited file sometimes writes "1800000". The panel writes numbers, but
        // reading the quoted form costs nothing and the contract documents it as readable.
        val raw = when (val value = node.opt(key)) {
            is Number -> value.toDouble()
            is String -> value.trim().toDoubleOrNull()
            else -> null
        } ?: return fallback
        return raw.toInt().coerceIn(min, max)
    }

    private fun readString(node: JSONObject, key: String): String = node.optString(key, "").trim()

    private fun describe(value: Any?): String = when (value) {
        null -> "缺失"
        JSONObject.NULL -> "null"
        is String -> "\"$value\""
        is Boolean -> value.toString()
        is Number -> value.toString()
        is JSONObject -> "对象"
        is JSONArray -> "列表"
        else -> value.toString()
    }

    private fun isoInstant(at: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
            .apply { timeZone = TimeZone.getTimeZone("UTC") }
            .format(Date(at))
}
