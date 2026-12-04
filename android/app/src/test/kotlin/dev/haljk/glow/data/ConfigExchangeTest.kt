package dev.haljk.glow.data

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The configuration file, as specified by `dsh/docs/CONFIG-EXCHANGE.md`.
 *
 * Both ends read the same file, so the tests here are the contract, not taste: the nine
 * settings, the truncate-before-validate rule for favourites, the two shapes of "bad
 * address", and a whole-replacement import that falls back to the default for anything the
 * file leaves out.
 */
class ConfigExchangeTest {

    private fun file(
        settings: String = DEFAULT_SETTINGS,
        favorites: String? = null,
        version: String = "1",
        format: String = "\"glow-config\"",
    ): JSONObject {
        val body = buildString {
            append("{\"format\":").append(format)
            if (version.isNotEmpty()) append(",\"version\":").append(version)
            append(",\"settings\":").append(settings)
            if (favorites != null) append(",\"favorites\":").append(favorites)
            append("}")
        }
        return JSONObject(body)
    }

    @Test
    fun `an export carries the nine settings and the favourites, with no output directory`() {
        val settings = Settings(
            imageApiMode = Settings.MODE_SYNC,
            imageBaseUrl = "http://100.99.63.62:9742",
            imageSyncBaseUrl = "http://100.99.63.62:9741",
            llmBaseUrl = "http://100.99.63.62:9730",
            llmModel = "minimax-h3-image",
            imageTimeoutSeconds = 600,
            llmTimeoutSeconds = 120,
            keepReferenceCopies = false,
        )
        val favorites = listOf(
            Favorite("换背景", "背景换成海边日落", Favorite.MODE_EDIT),
            Favorite("窗台猫", "一只橘猫坐在窗台上", Favorite.MODE_TEXT),
        )

        val exported = ConfigExchange.export(settings, favorites, now = 0L)

        assertEquals("glow-config", exported.getString("format"))
        assertEquals(1, exported.getInt("version"))
        assertEquals("android", exported.getString("source"))
        assertEquals(9, exported.getJSONObject("settings").length())
        assertEquals("", exported.getJSONObject("settings").getString("outputDir"))
        assertEquals(600_000, exported.getJSONObject("settings").getInt("imageTimeoutMs"))
        assertEquals(120_000, exported.getJSONObject("settings").getInt("llmTimeoutMs"))
        val saved = exported.getJSONArray("favorites")
        assertEquals(2, saved.length())
        assertEquals("image2image", saved.getJSONObject(0).getString("mode"))
        assertTrue("ids are per-device and never travel", !saved.getJSONObject(0).has("id"))
    }

    @Test
    fun `a file written by either end reads back as the same settings`() {
        val imported = ConfigExchange.parse(file())

        assertEquals(Settings.MODE_QUEUE, imported.settings.imageApiMode)
        assertEquals("http://100.99.63.62:9742", imported.settings.imageBaseUrl)
        assertEquals("http://100.99.63.62:9741", imported.settings.imageSyncBaseUrl)
        assertEquals("http://100.99.63.62:9730", imported.settings.llmBaseUrl)
        assertEquals("minimax-h3-image", imported.settings.llmModel)
        // Milliseconds in the file, seconds in the app.
        assertEquals(600, imported.settings.imageTimeoutSeconds)
        assertEquals(120, imported.settings.llmTimeoutSeconds)
        assertEquals(false, imported.settings.keepReferenceCopies)
        assertEquals(0, imported.truncated)
    }

    @Test
    fun `a field the file leaves out goes back to its default, not to what is on the device`() {
        val imported = ConfigExchange.parse(file(settings = "{}"))

        assertEquals(Settings.MODE_QUEUE, imported.settings.imageApiMode)
        assertEquals(Settings.DEFAULT_IMAGE_URL, imported.settings.imageBaseUrl)
        assertEquals(Settings.DEFAULT_LLM_MODEL, imported.settings.llmModel)
        // The contract's default for a missing timeout is 1800 s / 180 s.
        assertEquals(1800, imported.settings.imageTimeoutSeconds)
        assertEquals(180, imported.settings.llmTimeoutSeconds)
        assertTrue("no favourites key means none", imported.favorites.isEmpty())
    }

    @Test
    fun `out of range timeouts are clamped to the documented bounds`() {
        val tiny = ConfigExchange.parse(
            file(settings = """{"imageTimeoutMs":1,"llmTimeoutMs":1}"""),
        )
        assertEquals(60, tiny.settings.imageTimeoutSeconds)
        assertEquals(10, tiny.settings.llmTimeoutSeconds)

        val huge = ConfigExchange.parse(
            file(settings = """{"imageTimeoutMs":999999999,"llmTimeoutMs":999999999}"""),
        )
        assertEquals(7200, huge.settings.imageTimeoutSeconds)
        assertEquals(600, huge.settings.llmTimeoutSeconds)
    }

    @Test
    fun `favourites are cut to ten before they are checked`() {
        val eleven = (1..12).joinToString(",") { index ->
            """{"title":"第 $index 条","text":"${if (index == 11) "" else "文字 $index"}","mode":"text2image"}"""
        }

        val imported = ConfigExchange.parse(file(favorites = "[$eleven]"))

        assertEquals("the eleventh and twelfth never enter", 10, imported.favorites.size)
        assertEquals(2, imported.truncated)
    }

    @Test
    fun `the same words are kept once`() {
        val imported = ConfigExchange.parse(
            file(
                favorites = """
                    [
                      {"title":"第一条","text":"同一句话","mode":"text2image"},
                      {"title":"第二条","text":"  同一句话  ","mode":"text2image"}
                    ]
                """.trimIndent(),
            ),
        )

        assertEquals(1, imported.favorites.size)
        assertEquals("第一条", imported.favorites.single().title)
        assertEquals(0, imported.truncated)
    }

    @Test
    fun `a file that is not a config is refused with what was found`() {
        val error = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(format = "\"something-else\""))
        }
        assertTrue(error.message!!.contains("不是阁楼的配置"))
        assertTrue(error.message!!.contains("something-else"))
    }

    @Test
    fun `the version must be an integer this end understands`() {
        assertTrue(
            assertThrows(ConfigRejected::class.java) {
                ConfigExchange.parse(file(version = ""))
            }.message!!.contains("没有写版本号"),
        )
        listOf("\"1\"", "true", "1.5", "0").forEach { bad ->
            val error = assertThrows(ConfigRejected::class.java) { ConfigExchange.parse(file(version = bad)) }
            assertTrue("$bad -> ${error.message}", error.message!!.contains("version 必须是整数"))
        }
        val newer = assertThrows(ConfigRejected::class.java) { ConfigExchange.parse(file(version = "2")) }
        assertTrue(newer.message!!.contains("更新的版本"))
    }

    @Test
    fun `a broken url says whether it is not an address or the wrong protocol`() {
        val notAnAddress = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(settings = """{"llmBaseUrl":"nope"}"""))
        }
        assertTrue(notAnAddress.message!!.contains("不合法"))

        val wrongProtocol = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(settings = """{"llmBaseUrl":"ftp://192.168.1.2:9739"}"""))
        }
        assertTrue(wrongProtocol.message!!.contains("http 或 https"))
        assertTrue("the key is named", wrongProtocol.message!!.contains("llmBaseUrl"))
    }

    @Test
    fun `a favourite that breaks a rule is named by position`() {
        fun reject(favorites: String): String =
            assertThrows(ConfigRejected::class.java) { ConfigExchange.parse(file(favorites = favorites)) }
                .message!!

        assertTrue(reject("""[{"title":"","text":"有字","mode":"text2image"}]""").contains("第 1 条"))
        assertTrue(
            reject("""[{"title":"名字","text":"","mode":"text2image"}]""").contains("是空的"),
        )
        assertTrue(
            reject("""[{"title":"名字","text":"有字","mode":"图片"}]""").contains("mode 只能是"),
        )
        val longTitle = "名".repeat(41)
        assertTrue(
            reject("""[{"title":"$longTitle","text":"有字","mode":"text2image"}]""").contains("最多 40"),
        )
        val longText = "字".repeat(2001)
        assertTrue(
            reject("""[{"title":"名字","text":"$longText","mode":"text2image"}]""").contains("最多 2000"),
        )
    }

    @Test
    fun `a file name is sortable and plain ascii`() {
        val name = ConfigExchange.fileName(now = 1_767_400_000_000L)

        assertTrue(name, name.startsWith("glow-config-"))
        assertTrue(name, name.endsWith(".json"))
        assertTrue(name, name.drop("glow-config-".length).dropLast(".json".length).matches(Regex("""\d{8}-\d{4}""")))
    }

    @Test
    fun `an unnamed favourite travels under its own first words`() {
        val exported = ConfigExchange.export(
            settings = Settings(),
            favorites = listOf(Favorite(title = "", text = "换成咖啡馆背景", mode = Favorite.MODE_EDIT)),
            now = 0L,
        )

        val saved = exported.getJSONArray("favorites").getJSONObject(0)
        assertEquals("换成咖啡馆背景", saved.getString("title"))
        assertEquals("image2image", saved.getString("mode"))
    }

    @Test
    fun `a favourite with no text never enters the file`() {
        val exported = ConfigExchange.export(
            settings = Settings(),
            favorites = listOf(Favorite(title = "空", text = "   ")),
            now = 0L,
        )

        assertEquals(0, exported.getJSONArray("favorites").length())
    }

    @Test
    fun `an explicit null favourites value is refused, not read as none`() {
        val file = JSONObject("""{"format":"glow-config","version":1,"settings":{},"favorites":null}""")

        val error = assertThrows(ConfigRejected::class.java) { ConfigExchange.parse(file) }
        assertTrue(error.message!!.contains("应为列表"))
    }
    @Test
    fun `a file the plugin actually wrote is accepted as it stands`() {
        // Recorded from `dsh/index.js` buildConfigExport, not hand-written: the point is
        // that the desktop's own output parses here without a translation step.
        val text = javaClass.classLoader!!
            .getResourceAsStream("config/dsh-export.json")!!
            .bufferedReader()
            .use { it.readText() }

        val imported = ConfigExchange.parse(JSONObject(text))

        assertEquals("queue", imported.settings.imageApiMode)
        assertEquals("http://100.99.63.62:9742", imported.settings.imageBaseUrl)
        assertEquals("minimax-h3-image", imported.settings.llmModel)
        assertEquals(600, imported.settings.imageTimeoutSeconds)
        assertEquals("dsh", imported.source)
        assertEquals("2026-12-03T19:05:00.000Z", imported.exportedAt)
        // The unnamed entry arrives under its own first words; the wording is untouched.
        assertEquals(2, imported.favorites.size)
        assertEquals("旧条目没有名字，靠自己的前几个字进去", imported.favorites[0].title)
        assertEquals(Favorite.MODE_EDIT, imported.favorites[0].mode)
        assertEquals(Favorite.MODE_TEXT, imported.favorites[1].mode)
    }
    private companion object {
        const val DEFAULT_SETTINGS = """
            {
              "imageApiMode": "queue",
              "imageBaseUrl": "http://100.99.63.62:9742",
              "imageSyncBaseUrl": "http://100.99.63.62:9741",
              "llmBaseUrl": "http://100.99.63.62:9730",
              "llmModel": "minimax-h3-image",
              "outputDir": "D:\\\\图片\\\\glow",
              "imageTimeoutMs": 600000,
              "llmTimeoutMs": 120000,
              "keepReferenceCopies": false
            }
        """
    }
}
