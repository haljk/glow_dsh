package dev.haljk.glow.data

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Keeping prompts by name, with one wording per service.
 *
 * An entry is one title and up to two versions — H3-Image's and Qwen-Image-2.1's — each with
 * its own mode. These tests pin the shapes the file must keep working with: bare strings and
 * `{title,text,mode}` from before the second service (both read as the same wording on both
 * services), and `texts` from now on. The mirror `text`/`mode` always follows h3 first.
 */
class FavoriteStoreTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun store() = FavoriteStore(temp.newFolder("files"))

    private fun legacy(dir: File, vararg texts: String) {
        File(dir, "favorites.json").writeText(JSONArray(texts.toList()).toString())
    }

    private fun savedJson(dir: File, index: Int = 0): JSONObject =
        JSONArray(File(dir, "favorites.json").readText()).getJSONObject(index)

    @Test
    fun `entries saved before names existed read back on both services`() {
        val dir = temp.newFolder("legacy")
        legacy(dir, "换成咖啡馆背景", "白底证件照")

        val items = FavoriteStore(dir).load()

        assertEquals(listOf("换成咖啡馆背景", "白底证件照"), items.map { it.text })
        assertEquals(listOf("", ""), items.map { it.title })
        assertEquals("未命名", items.first().displayTitle)
        // Such an entry predates the choice of service, so both can send it, word for word.
        assertEquals(Favorite.PROVIDERS, items.first().texts.keys.toList())
        assertEquals(
            FavoriteText("换成咖啡馆背景", Favorite.MODE_TEXT),
            items.first().texts.getValue(ImageProvider.QWEN),
        )
    }

    @Test
    fun `an old object entry reads back with the same wording and mode on both services`() {
        val dir = temp.newFolder("legacy-object")
        File(dir, "favorites.json").writeText(
            """[{"title":"换背景","text":"背景换成海边日落","mode":"image2image"}]""",
        )

        val item = FavoriteStore(dir).load().single()

        assertEquals("背景换成海边日落", item.text)
        assertEquals("image2image", item.mode)
        assertEquals(2, item.texts.size)
        assertEquals(FavoriteText("背景换成海边日落", Favorite.MODE_EDIT), item.texts.getValue(ImageProvider.H3))
        assertEquals(FavoriteText("背景换成海边日落", Favorite.MODE_EDIT), item.texts.getValue(ImageProvider.QWEN))
    }

    @Test
    fun `a saved prompt is stored under its name with texts and both mirrors`() {
        val dir = temp.newFolder("save")
        val store = FavoriteStore(dir)

        val result = store.save(
            title = "海边日落",
            text = "海边的日落，宽幅",
            mode = Favorite.MODE_EDIT,
            provider = ImageProvider.H3,
        )

        assertEquals(FavoriteSave.ADDED, result.outcome)
        assertEquals(
            Favorite("海边日落", mapOf(ImageProvider.H3 to FavoriteText("海边的日落，宽幅", Favorite.MODE_EDIT))),
            store.load().single(),
        )
        val saved = savedJson(dir)
        assertEquals("海边的日落，宽幅", saved.getJSONObject("texts").getJSONObject("h3").getString("text"))
        // The flat fields are mirrors, written for readers that only know them.
        assertEquals("海边的日落，宽幅", saved.getString("text"))
        assertEquals("image2image", saved.getString("mode"))
    }

    @Test
    fun `saving the other version of an existing title does not add an entry`() {
        val store = store()
        store.save(title = "窗台猫", text = "窗台上的橘猫，午后侧光", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        val result = store.save(
            title = "窗台猫",
            text = "一只橘猫坐在窗台上，午后阳光",
            mode = Favorite.MODE_TEXT,
            provider = ImageProvider.QWEN,
        )

        assertEquals(FavoriteSave.UPDATED, result.outcome)
        val item = store.load().single()
        assertEquals("one title is one entry, however many versions it holds", 2, item.texts.size)
        assertEquals("窗台上的橘猫，午后侧光", item.texts.getValue(ImageProvider.H3).text)
        assertEquals("一只橘猫坐在窗台上，午后阳光", item.texts.getValue(ImageProvider.QWEN).text)
        // The mirror is the h3 version, so old readers see the wording H3 would send.
        assertEquals("窗台上的橘猫，午后侧光", item.text)
        assertEquals("image2image", item.mode)
    }

    @Test
    fun `the same wording on the same service is a duplicate, not a second entry`() {
        val store = store()
        store.save(title = "海边日落", text = "同一句话", provider = ImageProvider.H3)

        val result = store.save(title = "换个名字", text = "同一句话", provider = ImageProvider.H3)

        assertEquals(FavoriteSave.ALREADY, result.outcome)
        assertEquals(1, store.load().size)
        assertEquals("海边日落", store.load().single().title)
    }

    @Test
    fun `an old entry gains a name in place, without a second copy`() {
        val dir = temp.newFolder("rename")
        legacy(dir, "换成咖啡馆背景")

        val result = FavoriteStore(dir).save(
            title = "咖啡馆",
            text = "换成咖啡馆背景",
            provider = ImageProvider.H3,
        )

        assertEquals(FavoriteSave.RENAMED, result.outcome)
        assertEquals("the text must not be duplicated", 1, result.items.size)
        assertEquals("咖啡馆", result.items.single().title)
        // Naming it touches the name only: both versions are still the old sentences.
        assertEquals(2, result.items.single().texts.size)
        assertEquals("the name reaches the file", "咖啡馆", FavoriteStore(dir).load().single().title)
    }

    @Test
    fun `editing one version leaves the other version alone`() {
        val store = store()
        store.save(title = "窗台猫", text = "H3 那版", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        store.save(title = "窗台猫", text = "Qwen 旧那版", mode = Favorite.MODE_TEXT, provider = ImageProvider.QWEN)

        val result = store.updateVersion(
            title = "窗台猫",
            provider = ImageProvider.QWEN,
            text = "Qwen 新那版",
            mode = Favorite.MODE_EDIT,
        )

        assertEquals(FavoriteSave.UPDATED, result.outcome)
        val item = store.load().single()
        assertEquals(FavoriteText("H3 那版", Favorite.MODE_EDIT), item.texts.getValue(ImageProvider.H3))
        assertEquals(FavoriteText("Qwen 新那版", Favorite.MODE_EDIT), item.texts.getValue(ImageProvider.QWEN))
        assertEquals("the entry keeps its place in the list", 1, store.load().size)
    }

    @Test
    fun `removing one version keeps the entry and the other wording`() {
        val store = store()
        store.save(title = "窗台猫", text = "H3 那版", provider = ImageProvider.H3)
        store.save(title = "窗台猫", text = "Qwen 那版", provider = ImageProvider.QWEN)

        val result = store.removeVersion(title = "窗台猫", provider = ImageProvider.QWEN)

        assertEquals(FavoriteSave.REMOVED, result.outcome)
        val item = store.load().single()
        assertEquals(listOf(ImageProvider.H3), item.texts.keys.toList())
        assertEquals("H3 那版", item.text)
    }

    @Test
    fun `the last version cannot be removed`() {
        val store = store()
        store.save(title = "窗台猫", text = "只剩这一版", provider = ImageProvider.QWEN)

        assertEquals(
            FavoriteSave.LAST_VERSION,
            store.removeVersion(title = "窗台猫", provider = ImageProvider.QWEN).outcome,
        )
        assertEquals("nothing was removed", 1, store.load().single().texts.size)

        assertEquals(
            "a version that is not there is not silently deleted either",
            FavoriteSave.VERSION_MISSING,
            store.removeVersion(title = "窗台猫", provider = ImageProvider.H3).outcome,
        )
    }

    @Test
    fun `the cap counts entries, not versions`() {
        val store = store()
        repeat(FavoriteStore.MAX) { index ->
            store.save(title = "名字 $index", text = "第 $index 句", provider = ImageProvider.H3)
            store.save(title = "名字 $index", text = "第 $index 句（Qwen）", provider = ImageProvider.QWEN)
        }

        assertEquals(FavoriteStore.MAX, store.load().size)
        assertTrue(store.load().all { it.texts.size == 2 })

        // MAX is inlined into this file, so this test is also the canary that the cap the
        // panel promises and the cap the store enforces are the same number.
        val result = store.save(title = "多出来的一句", text = "多余", provider = ImageProvider.H3)

        assertEquals(FavoriteSave.FULL, result.outcome)
        assertEquals(FavoriteStore.MAX, store.load().size)
    }

    @Test
    fun `order is the file order, and an edit does not move an entry`() {
        val store = store()
        store.save(title = "第一条", text = "一", provider = ImageProvider.H3)
        store.save(title = "第二条", text = "二", provider = ImageProvider.H3)
        store.save(title = "第三条", text = "三", provider = ImageProvider.H3)

        store.updateVersion(title = "第一条", provider = ImageProvider.QWEN, text = "一号的 Qwen 版")

        assertEquals(listOf("第一条", "第二条", "第三条"), store.load().map { it.title })

        store.replaceAll(store.load().reversed())

        assertEquals(listOf("第三条", "第二条", "第一条"), store.load().map { it.title })
    }

    @Test
    fun `the mirror follows h3 first, and falls back to qwen when h3 is absent`() {
        val store = store()

        store.save(title = "窗台猫", text = "只有 Qwen 那版", mode = Favorite.MODE_EDIT, provider = ImageProvider.QWEN)
        assertEquals("只有 Qwen 那版", store.load().single().text)
        assertEquals("image2image", store.load().single().mode)

        store.save(title = "窗台猫", text = "H3 那版", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        assertEquals("H3 那版", store.load().single().text)
        assertEquals("text2image", store.load().single().mode)
    }

    @Test
    fun `load drops versions no service can send and ignores unknown version keys`() {
        val dir = temp.newFolder("normalise")
        File(dir, "favorites.json").writeText(
            """
            [
              {"title":"一条","texts":{
                 "h3":{"text":"   ","mode":"image2image"},
                 "qwen":{"text":"能发出去的这句","mode":"图片"},
                 "gpt":{"text":"别的服务的"}
              },"text":"扁平镜像","mode":"image2image"},
              {"title":"文本全是空的","texts":{"h3":{"text":""}},"text":"扁平那句"}
            ]
            """.trimIndent(),
        )

        val items = FavoriteStore(dir).load()

        assertEquals("the entry with no usable version is dropped", 1, items.size)
        val item = items.single()
        assertEquals(listOf(ImageProvider.QWEN), item.texts.keys.toList())
        assertEquals("能发出去的这句", item.text)
        assertEquals("an unknown mode reads as a text prompt", Favorite.MODE_TEXT, item.mode)
    }

    @Test
    fun `a name is required and capped at forty characters`() {
        val store = store()

        assertEquals(FavoriteSave.NO_TITLE, store.save(title = "   ", text = "一句描述", provider = ImageProvider.H3).outcome)
        assertEquals("a refused save must not write anything", emptyList<Favorite>(), store.load())

        assertEquals(
            FavoriteSave.TITLE_TOO_LONG,
            store.save(title = "名".repeat(41), text = "一句描述", provider = ImageProvider.H3).outcome,
        )
        assertEquals(emptyList<Favorite>(), store.load())

        assertEquals(
            FavoriteSave.ADDED,
            store.save(title = "名".repeat(40), text = "一句描述", provider = ImageProvider.H3).outcome,
        )
        assertEquals(FavoriteStore.MAX_TITLE, store.load().single().title.length)
    }

    @Test
    fun `a prompt with no text cannot be saved at all`() {
        val store = store()

        assertEquals(FavoriteSave.EMPTY_TEXT, store.save(title = "名字", text = "   ", provider = ImageProvider.QWEN).outcome)
        assertEquals(emptyList<Favorite>(), store.load())
        assertEquals(
            FavoriteSave.TEXT_TOO_LONG,
            store.save(title = "名字", text = "字".repeat(FavoriteStore.MAX_TEXT + 1), provider = ImageProvider.H3).outcome,
        )
        assertEquals(emptyList<Favorite>(), store.load())
    }

    @Test
    fun `removing an entry takes both versions with it`() {
        val store = store()
        store.save(title = "第一条", text = "一", provider = ImageProvider.H3)
        store.save(title = "第一条", text = "一号的 Qwen 版", provider = ImageProvider.QWEN)
        store.save(title = "第二条", text = "二", provider = ImageProvider.H3)

        assertEquals(listOf("第二条"), store.remove("一").map { it.title })
        assertEquals(listOf("第二条"), store.load().map { it.title })
    }

    @Test
    fun `renaming touches the name only`() {
        val store = store()
        store.save(title = "旧名字", text = "一句话", provider = ImageProvider.H3)

        val result = store.rename(title = "旧名字", newTitle = "  新名字  ")

        assertEquals(FavoriteSave.RENAMED, result.outcome)
        assertEquals("新名字", store.load().single().title)
        assertEquals("一句话", store.load().single().text)
        assertEquals(FavoriteSave.MISSING, store.rename(title = "不在了", newTitle = "别的").outcome)
    }

    @Test
    fun `names are counted in characters, not in UTF-16 units`() {
        // An emoji is two UTF-16 units; the limit is about what the user sees.
        assertEquals(1, FavoriteStore.countChars("\uD83D\uDE00"))
        assertTrue(FavoriteStore.countChars("名".repeat(40)) == 40)
    }
}
