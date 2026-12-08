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
 * Both ends read the same file, so the tests here are the contract, not taste: the settings
 * this build still has, the truncate-before-validate rule for favourites, the two shapes of
 * "bad address", and a whole-replacement import that falls back to the default for anything
 * the file leaves out.
 *
 * The three prompt-assistant keys (`llmBaseUrl`, `llmModel`, `llmTimeoutMs`) are gone from
 * this end. A file that still carries them stays readable: unknown keys are ignored, exactly
 * as the contract says.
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
    fun `an export carries this end's settings and the favourites, with no output directory`() {
        val settings = Settings(
            imageApiMode = Settings.MODE_SYNC,
            imageProvider = ImageProvider.QWEN,
            imageBaseUrl = "http://100.99.63.62:9742",
            imageQwenBaseUrl = "http://100.99.63.62:9745",
            imageSyncBaseUrl = "http://100.99.63.62:9741",
            imageTimeoutSeconds = 600,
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
        assertEquals(8, exported.getJSONObject("settings").length())
        assertEquals("", exported.getJSONObject("settings").getString("outputDir"))
        assertEquals(600_000, exported.getJSONObject("settings").getInt("imageTimeoutMs"))
        // Which service, and the second one's queue: both travel, or the other end would
        // import a file that names a service it has no address for.
        assertEquals("qwen", exported.getJSONObject("settings").getString("imageProvider"))
        assertEquals(
            "http://100.99.63.62:9745",
            exported.getJSONObject("settings").getString("imageQwenBaseUrl"),
        )
        val saved = exported.getJSONArray("favorites")
        assertEquals(2, saved.length())
        assertEquals("image2image", saved.getJSONObject(0).getString("mode"))
        // Each entry carries its versions, and the flat fields mirror the h3 one.
        assertEquals(
            "背景换成海边日落",
            saved.getJSONObject(0).getJSONObject("texts").getJSONObject("h3").getString("text"),
        )
        assertEquals("image2image", saved.getJSONObject(0).getJSONObject("texts").getJSONObject("h3").getString("mode"))
        assertEquals("背景换成海边日落", saved.getJSONObject(0).getString("text"))
        assertTrue("ids are per-device and never travel", !saved.getJSONObject(0).has("id"))
    }

    @Test
    fun `an export writes both versions and mirrors the h3 one`() {
        val favorite = Favorite(
            "窗台猫",
            linkedMapOf(
                ImageProvider.H3 to FavoriteText("窗台上的橘猫，午后侧光", Favorite.MODE_EDIT),
                ImageProvider.QWEN to FavoriteText("一只橘猫坐在窗台上，午后阳光", Favorite.MODE_TEXT),
            ),
        )

        val exported = ConfigExchange.export(Settings(), listOf(favorite), now = 0L)

        val saved = exported.getJSONArray("favorites").getJSONObject(0)
        assertEquals(2, saved.getJSONObject("texts").length())
        assertEquals(
            "一只橘猫坐在窗台上，午后阳光",
            saved.getJSONObject("texts").getJSONObject("qwen").getString("text"),
        )
        assertEquals("窗台上的橘猫，午后侧光", saved.getString("text"))
        assertEquals("image2image", saved.getString("mode"))
    }

    @Test
    fun `an export mirrors the qwen wording when that is the only version`() {
        val exported = ConfigExchange.export(
            Settings(),
            listOf(
                Favorite(
                    "窗台猫",
                    mapOf(ImageProvider.QWEN to FavoriteText("一只橘猫", Favorite.MODE_EDIT)),
                ),
            ),
            now = 0L,
        )

        val saved = exported.getJSONArray("favorites").getJSONObject(0)
        assertEquals("一只橘猫", saved.getString("text"))
        assertEquals("image2image", saved.getString("mode"))
        assertTrue("no h3 version was invented", !saved.getJSONObject("texts").has("h3"))
    }

    @Test
    fun `a file with texts imports every version it carries`() {
        val imported = ConfigExchange.parse(
            file(
                favorites = """
                    [{"title":"窗台猫","texts":{
                        "h3":{"text":"窗台上的橘猫，午后侧光","mode":"image2image"},
                        "qwen":{"text":"一只橘猫坐在窗台上，午后阳光","mode":"text2image"}
                    },"text":"随便写的镜像","mode":"text2image"}]
                """.trimIndent(),
            ),
        )

        val item = imported.favorites.single()
        assertEquals(2, item.texts.size)
        assertEquals("窗台上的橘猫，午后侧光", item.texts.getValue(ImageProvider.H3).text)
        assertEquals("image2image", item.texts.getValue(ImageProvider.H3).mode)
        assertEquals("一只橘猫坐在窗台上，午后阳光", item.texts.getValue(ImageProvider.QWEN).text)
        // texts is the real content: the flat mirror in the file does not override it.
        assertEquals("窗台上的橘猫，午后侧光", item.text)
        assertEquals("image2image", item.mode)
    }

    @Test
    fun `an old file without texts gives both versions the same wording`() {
        val imported = ConfigExchange.parse(
            file(favorites = """[{"title":"换背景","text":"背景换成海边日落","mode":"image2image"}]"""),
        )

        val item = imported.favorites.single()
        assertEquals(2, item.texts.size)
        assertEquals(FavoriteText("背景换成海边日落", Favorite.MODE_EDIT), item.texts.getValue(ImageProvider.H3))
        assertEquals(FavoriteText("背景换成海边日落", Favorite.MODE_EDIT), item.texts.getValue(ImageProvider.QWEN))
    }

    @Test
    fun `texts wins over a disagreeing flat mirror, and an export recomputes the mirror`() {
        val imported = ConfigExchange.parse(
            file(
                favorites = """[{"title":"名","texts":{"h3":{"text":"真相","mode":"image2image"}},"text":"旧镜像","mode":"text2image"}]""",
            ),
        )

        assertEquals("真相", imported.favorites.single().text)
        assertEquals("image2image", imported.favorites.single().mode)

        val exported = ConfigExchange.export(Settings(), imported.favorites, now = 0L)
        assertEquals("真相", exported.getJSONArray("favorites").getJSONObject(0).getString("text"))
        assertEquals("image2image", exported.getJSONArray("favorites").getJSONObject(0).getString("mode"))
    }

    @Test
    fun `a version key this end does not know is refused and named`() {
        val error = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(
                file(
                    favorites = """[{"title":"名","texts":{"gpt":{"text":"有字","mode":"text2image"}}}]""",
                ),
            )
        }

        assertTrue(error.message!!, error.message!!.contains("第 1 条"))
        assertTrue(error.message!!, error.message!!.contains("gpt"))
        assertTrue(error.message!!, error.message!!.contains("h3 和 qwen"))
    }

    @Test
    fun `an empty version is refused and names which service`() {
        val error = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(
                file(
                    favorites = """
                        [{"title":"名","texts":{
                            "h3":{"text":"   ","mode":"text2image"},
                            "qwen":{"text":"有字","mode":"text2image"}
                        }}]
                    """.trimIndent(),
                ),
            )
        }

        assertTrue(error.message!!, error.message!!.contains("第 1 条"))
        assertTrue(error.message!!, error.message!!.contains("H3-Image"))
        assertTrue(error.message!!, error.message!!.contains("是空的"))
    }

    @Test
    fun `a bad mode inside a version is refused and names the version`() {
        val error = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(
                file(favorites = """[{"title":"名","texts":{"qwen":{"text":"有字","mode":"图片"}}}]"""),
            )
        }

        assertTrue(error.message!!, error.message!!.contains("Qwen-Image-2.1"))
        assertTrue(error.message!!, error.message!!.contains("mode 只能是"))
    }

    @Test
    fun `texts that is not an object is refused`() {
        listOf("\"两句话\"", "[]", "3").forEach { bad ->
            val error = assertThrows("$bad -> ${bad}", ConfigRejected::class.java) {
                ConfigExchange.parse(file(favorites = """[{"title":"名","texts":$bad}]"""))
            }
            assertTrue(error.message!!, error.message!!.contains("texts 应为对象"))
            assertTrue(error.message!!, error.message!!.contains("第 1 条"))
        }
    }

    @Test
    fun `a texts object with no version at all is refused`() {
        val error = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(favorites = """[{"title":"名","texts":{}}]"""))
        }

        assertTrue(error.message!!, error.message!!.contains("至少要有一套文案"))
        assertTrue(error.message!!, error.message!!.contains("第 1 条"))
    }

    @Test
    fun `de-duplication still compares the wording a reader would see`() {
        val imported = ConfigExchange.parse(
            file(
                favorites = """
                    [
                      {"title":"只有 Qwen","texts":{"qwen":{"text":"同一句话","mode":"text2image"}}},
                      {"title":"两条都写","text":"同一句话","mode":"text2image"}
                    ]
                """.trimIndent(),
            ),
        )

        assertEquals(1, imported.favorites.size)
        assertEquals("只有 Qwen", imported.favorites.single().title)
    }

    @Test
    fun `a file written by either end reads back as the same settings`() {
        val imported = ConfigExchange.parse(file())

        assertEquals(Settings.MODE_QUEUE, imported.settings.imageApiMode)
        assertEquals(ImageProvider.H3, imported.settings.imageProvider)
        assertEquals("http://100.99.63.62:9742", imported.settings.imageBaseUrl)
        assertEquals("http://100.99.63.62:9745", imported.settings.imageQwenBaseUrl)
        assertEquals("http://100.99.63.62:9741", imported.settings.imageSyncBaseUrl)
        // Milliseconds in the file, seconds in the app.
        assertEquals(600, imported.settings.imageTimeoutSeconds)
        assertEquals(false, imported.settings.keepReferenceCopies)
        assertEquals(0, imported.truncated)
    }

    @Test
    fun `a field the file leaves out goes back to its default, not to what is on the device`() {
        val imported = ConfigExchange.parse(file(settings = "{}"))

        assertEquals(Settings.MODE_QUEUE, imported.settings.imageApiMode)
        assertEquals("with no service named, the choice is the original one", ImageProvider.H3, imported.settings.imageProvider)
        assertEquals(Settings.DEFAULT_IMAGE_URL, imported.settings.imageBaseUrl)
        assertEquals(Settings.DEFAULT_QWEN_URL, imported.settings.imageQwenBaseUrl)
        assertEquals(Settings.DEFAULT_SYNC_URL, imported.settings.imageSyncBaseUrl)
        // The contract's default for a missing timeout is 1800 s.
        assertEquals(1800, imported.settings.imageTimeoutSeconds)
        assertTrue("no favourites key means none", imported.favorites.isEmpty())
    }

    @Test
    fun `a file that names the second service brings its address along`() {
        val imported = ConfigExchange.parse(
            file(
                settings = """
                    {"imageProvider":"qwen","imageQwenBaseUrl":"http://10.0.0.9:9745/"}
                """.trimIndent(),
            ),
        )

        assertEquals(ImageProvider.QWEN, imported.settings.imageProvider)
        assertEquals("the trailing slash is not part of an address", "http://10.0.0.9:9745", imported.settings.imageQwenBaseUrl)
        // Qwen is queue-only, so the address a job would actually use is its queue.
        assertEquals("http://10.0.0.9:9745", imported.settings.endpointFor(ImageProvider.QWEN))
    }

    @Test
    fun `a service this end does not know is refused instead of silently read as H3`() {
        val error = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(settings = """{"imageProvider":"dall-e"}"""))
        }
        // Refusing is the point: reading an unknown value as H3 would replace the user's
        // choice with ours and they would only notice from the pictures.
        assertTrue(error.message!!, error.message!!.contains("H3-Image 或 Qwen-Image-2.1"))
        assertTrue(error.message!!, error.message!!.contains("dall-e"))
    }

    @Test
    fun `the second service's address is held to the same rule as the first`() {
        val notAnAddress = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(settings = """{"imageQwenBaseUrl":"nope"}"""))
        }
        assertTrue(notAnAddress.message!!, notAnAddress.message!!.contains("不合法"))

        val wrongProtocol = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(settings = """{"imageQwenBaseUrl":"ftp://10.0.0.9:9745"}"""))
        }
        assertTrue(wrongProtocol.message!!, wrongProtocol.message!!.contains("Qwen-Image-2.1 队列地址"))
        assertTrue(wrongProtocol.message!!, wrongProtocol.message!!.contains("http 或 https"))
    }

    @Test
    fun `out of range timeouts are clamped to the documented bounds`() {
        val tiny = ConfigExchange.parse(file(settings = """{"imageTimeoutMs":1}"""))
        assertEquals(60, tiny.settings.imageTimeoutSeconds)

        val huge = ConfigExchange.parse(file(settings = """{"imageTimeoutMs":999999999}"""))
        assertEquals(7200, huge.settings.imageTimeoutSeconds)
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
            ConfigExchange.parse(file(settings = """{"imageBaseUrl":"nope"}"""))
        }
        assertTrue(notAnAddress.message!!.contains("不合法"))

        val wrongProtocol = assertThrows(ConfigRejected::class.java) {
            ConfigExchange.parse(file(settings = """{"imageBaseUrl":"ftp://192.168.1.2:9742"}"""))
        }
        assertTrue(wrongProtocol.message!!.contains("http 或 https"))
        assertTrue("the key is named", wrongProtocol.message!!.contains("imageBaseUrl"))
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
        // The file was recorded before the second service existed: no `imageProvider`, no
        // `imageQwenBaseUrl`. It therefore lands on H3 with the documented default queue — the
        // one service that file could have meant — and is not refused for the missing keys.
        assertEquals(ImageProvider.H3, imported.settings.imageProvider)
        assertEquals(Settings.DEFAULT_QWEN_URL, imported.settings.imageQwenBaseUrl)
        assertEquals("http://100.99.63.62:9742", imported.settings.imageBaseUrl)
        assertEquals("http://100.99.63.62:9741", imported.settings.imageSyncBaseUrl)
        assertEquals(600, imported.settings.imageTimeoutSeconds)
        assertTrue("the copy setting travels", imported.settings.keepReferenceCopies)
        assertEquals("dsh", imported.source)
        assertEquals("2026-12-03T19:05:00.000Z", imported.exportedAt)
        // The unnamed entry arrives under its own first words; the wording is untouched.
        assertEquals(2, imported.favorites.size)
        assertEquals("旧条目没有名字，靠自己的前几个字进去", imported.favorites[0].title)
        assertEquals(Favorite.MODE_EDIT, imported.favorites[0].mode)
        assertEquals(Favorite.MODE_TEXT, imported.favorites[1].mode)
        // That file predates the second service, so its one sentence became both versions.
        assertEquals(2, imported.favorites[0].texts.size)
        assertEquals(
            FavoriteText("旧条目没有名字，靠自己的前几个字进去", Favorite.MODE_EDIT),
            imported.favorites[0].texts.getValue(ImageProvider.QWEN),
        )
    }

    private companion object {
        // What the desktop writes today: all eight settings, the two service keys included.
        const val DEFAULT_SETTINGS = """
            {
              "imageApiMode": "queue",
              "imageProvider": "h3",
              "imageBaseUrl": "http://100.99.63.62:9742",
              "imageQwenBaseUrl": "http://100.99.63.62:9745",
              "imageSyncBaseUrl": "http://100.99.63.62:9741",
              "outputDir": "D:\\\\图片\\\\glow",
              "imageTimeoutMs": 600000,
              "keepReferenceCopies": false
            }
        """
    }
}
