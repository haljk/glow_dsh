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
    /** Entries past the ten-item cap, dropped before validation. Zero when nothing was cut. */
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
 * Import is whole replacement: the nine settings and every saved prompt come from the file,
 * a field the file omits goes back to its default, and no `favorites` key means none. The one
 * exception is `outputDir`, which belongs to the machine that exported it and is ignored here.
 */
object ConfigExchange {
    const val FORMAT = "glow-config"
    const val VERSION = 1
    const val SOURCE = "android"

    private const val MAX_TEXT = 2000
    private const val IMAGE_MS_MIN = 60_000
    private const val IMAGE_MS_MAX = 7_200_000
    private const val LLM_MS_MIN = 10_000
    private const val LLM_MS_MAX = 600_000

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
                put("imageBaseUrl", settings.imageBaseUrl)
                put("imageSyncBaseUrl", settings.imageSyncBaseUrl)
                put("llmBaseUrl", settings.llmBaseUrl)
                put("llmModel", settings.llmModel)
                // Written for a human reading the file; a device that imports it keeps its own.
                put("outputDir", "")
                put("imageTimeoutMs", settings.imageTimeoutSeconds * 1000)
                put("llmTimeoutMs", settings.llmTimeoutSeconds * 1000)
                put("keepReferenceCopies", settings.keepReferenceCopies)
            },
        )
        put(
            "favorites",
            JSONArray().apply {
                favorites.take(FavoriteStore.MAX)
                    .map { favorite ->
                        val text = favorite.text.trim()
                        // The file's rule is "every prompt has a name". An entry saved
                        // before names existed still has to travel, so its own first words
                        // become the name — the wording itself is not touched.
                        val title = favorite.title.trim().ifEmpty { prefix(text, FavoriteStore.MAX_TITLE) }
                        Favorite(title, text, favorite.mode)
                    }
                    .filter { it.text.isNotEmpty() }
                    .forEach { favorite ->
                        put(
                            JSONObject()
                                .put("title", favorite.title)
                                .put("text", favorite.text)
                                .put("mode", favorite.mode),
                        )
                    }
            },
        )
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
            imageBaseUrl = readUrl(settingsNode, "imageBaseUrl", Settings.DEFAULT_IMAGE_URL),
            imageSyncBaseUrl = readUrl(settingsNode, "imageSyncBaseUrl", Settings.DEFAULT_SYNC_URL),
            llmBaseUrl = readUrl(settingsNode, "llmBaseUrl", Settings.DEFAULT_LLM_URL),
            llmModel = settingsNode.optString("llmModel", "").trim().ifEmpty { Settings.DEFAULT_LLM_MODEL },
            imageTimeoutSeconds = readMillis(settingsNode, "imageTimeoutMs", IMAGE_MS_MIN, IMAGE_MS_MAX, 1_800_000) / 1000,
            llmTimeoutSeconds = readMillis(settingsNode, "llmTimeoutMs", LLM_MS_MIN, LLM_MS_MAX, 180_000) / 1000,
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

        // Truncate before validating: an eleventh entry that is wrong must not sink the file.
        val kept = minOf(favoritesNode.length(), FavoriteStore.MAX)
        val truncated = favoritesNode.length() - kept
        val items = mutableListOf<Favorite>()
        for (index in 0 until kept) {
            val entry = favoritesNode.optJSONObject(index)
                ?: throw ConfigRejected("第 ${index + 1} 条常用提示词应为对象（收到 ${describe(favoritesNode.opt(index))}）")
            val text = entry.optString("text", "").trim()
            if (text.isEmpty()) throw ConfigRejected("第 ${index + 1} 条常用提示词是空的（text）")
            if (FavoriteStore.countChars(text) > MAX_TEXT) {
                throw ConfigRejected("第 ${index + 1} 条常用提示词的 text 最多 $MAX_TEXT 个字（收到 ${FavoriteStore.countChars(text)} 个字）")
            }
            val title = entry.optString("title", "").trim()
            if (title.isEmpty()) throw ConfigRejected("第 ${index + 1} 条常用提示词没有名字（title）")
            if (FavoriteStore.countChars(title) > FavoriteStore.MAX_TITLE) {
                throw ConfigRejected("第 ${index + 1} 条常用提示词的名字最多 ${FavoriteStore.MAX_TITLE} 个字")
            }
            val mode = entry.optString("mode", Favorite.MODE_TEXT).trim().ifEmpty { Favorite.MODE_TEXT }
            if (mode != Favorite.MODE_TEXT && mode != Favorite.MODE_EDIT) {
                throw ConfigRejected(
                    "第 ${index + 1} 条常用提示词的 mode 只能是 ${Favorite.MODE_TEXT} 或 ${Favorite.MODE_EDIT}（收到 \"$mode\"）",
                )
            }
            // The same words arriving twice are the same favourite; the first one wins.
            if (items.any { it.text == text }) continue
            items.add(Favorite(title = title, text = text, mode = mode))
        }

        return ImportedConfig(
            settings = settings,
            favorites = items,
            truncated = truncated,
            exportedAt = readString(root, "exportedAt"),
            source = readString(root, "source"),
        )
    }

    private fun readMode(node: JSONObject): String {
        val raw = node.opt("imageApiMode")
        if (raw == null || raw == JSONObject.NULL) return Settings.MODE_QUEUE
        val value = raw as? String
            ?: throw ConfigRejected("出图方式（imageApiMode）只能是 queue 或 sync（收到 ${describe(raw)}）")
        if (value != Settings.MODE_QUEUE && value != Settings.MODE_SYNC) {
            throw ConfigRejected("出图方式（imageApiMode）只能是 queue 或 sync（收到 \"$value\"）")
        }
        return value
    }

    private fun readUrl(node: JSONObject, key: String, fallback: String): String {
        val raw = node.opt(key)
        if (raw == null || raw == JSONObject.NULL) return fallback
        val value = (raw as? String)?.trim().orEmpty()
        if (value.isEmpty()) return fallback
        // Two different complaints: not an address at all, versus an address this end will
        // not talk to. Collapsing them would leave the user guessing which one it was.
        if (!value.contains("://")) throw ConfigRejected("$key 服务地址不合法（收到 \"$value\"）")
        val scheme = value.substringBefore("://").lowercase(Locale.US)
        if (scheme != "http" && scheme != "https") {
            throw ConfigRejected("$key 服务地址必须是 http 或 https（收到 \"$value\"）")
        }
        val host = value.substringAfter("://").substringBefore("/").substringBefore("?")
        if (host.isBlank()) throw ConfigRejected("$key 服务地址不合法（收到 \"$value\"）")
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
