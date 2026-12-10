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
 * Keeping prompts by name, in two lists, with one wording per service.
 *
 * Since 2.4 the saved prompts are two separate lists — 文生图 (`text2image`) and 改图
 * (`image2image`) — and an entry belongs to exactly one of them. These tests pin the file
 * shapes that have to keep working: a bare array (before the two lists, read as 改图 only), a
 * bare array of objects from before the second service, and the current
 * `{"version":2,"items":[...]}`. The version modes and the flat `text` are mirrors; the entry's
 * own mode is what counts.
 */
class FavoriteStoreTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun store() = FavoriteStore(temp.newFolder("files"))

    /** A file from before the two lists: a bare array, which the store must read as 改图. */
    private fun legacy(dir: File, vararg texts: String) {
        File(dir, "favorites.json").writeText(JSONArray(texts.toList()).toString())
    }

    private fun savedFile(dir: File): JSONObject = JSONObject(File(dir, "favorites.json").readText())

    private fun savedJson(dir: File, index: Int = 0): JSONObject = savedFile(dir).getJSONArray("items").getJSONObject(index)

    @Test
    fun `entries saved before names existed read back in the edit list on both services`() {
        val dir = temp.newFolder("legacy")
        legacy(dir, "换成咖啡馆背景", "白底证件照")

        val items = FavoriteStore(dir).load()

        assertEquals(listOf("换成咖啡馆背景", "白底证件照"), items.map { it.text })
        assertEquals(listOf("", ""), items.map { it.title })
        assertEquals("未命名", items.first().displayTitle)
        // Such an entry predates the choice of service, so both can send it, word for word.
        assertEquals(Favorite.PROVIDERS, items.first().texts.keys.toList())
        assertEquals(
            FavoriteText("换成咖啡馆背景", Favorite.MODE_EDIT),
            items.first().texts.getValue(ImageProvider.QWEN),
        )
    }

    @Test
    fun `every entry of a bare array lands in the edit list, whatever mode it carried`() {
        val dir = temp.newFolder("legacy-modes")
        File(dir, "favorites.json").writeText(
            """
            [
              {"title":"说成改图","text":"背景换成海边日落","mode":"image2image"},
              {"title":"说成文生图","text":"一只橘猫","mode":"text2image"},
              {"title":"没有 mode","text":"一句话"}
            ]
            """.trimIndent(),
        )

        val items = FavoriteStore(dir).load()

        // Old data belongs to 改图 — that is the migration the desktop applies to the same file.
        assertEquals(
            listOf(Favorite.MODE_EDIT, Favorite.MODE_EDIT, Favorite.MODE_EDIT),
            items.map { it.mode },
        )
        // And each version's mirror says the same thing as its entry.
        assertTrue(items.all { item -> item.texts.values.all { it.mode == item.mode } })
        assertEquals(FavoriteText("背景换成海边日落", Favorite.MODE_EDIT), items.first().texts.getValue(ImageProvider.H3))
    }

    @Test
    fun `a version 2 file is read entry by entry, and an unknown mode is the edit list`() {
        val dir = temp.newFolder("v2")
        File(dir, "favorites.json").writeText(
            """
            {
              "version": 2,
              "items": [
                {"title":"文生图那条","mode":"text2image","texts":{"h3":{"text":"一只橘猫","mode":"image2image"}}},
                {"title":"改图那条","mode":"image2image","texts":{"h3":{"text":"换个背景","mode":"text2image"}}},
                {"title":"写错了那条","mode":"图片","texts":{"h3":{"text":"一句话"}}}
              ]
            }
            """.trimIndent(),
        )

        val items = FavoriteStore(dir).load()

        // The entry's own mode wins; a version's mode is only a mirror and is not read.
        assertEquals(
            listOf(Favorite.MODE_TEXT, Favorite.MODE_EDIT, Favorite.MODE_EDIT),
            items.map { it.mode },
        )
        assertEquals("一只橘猫", items[0].texts.getValue(ImageProvider.H3).text)
        // ... and every mirror is rewritten to the entry's list.
        assertEquals(Favorite.MODE_TEXT, items[0].texts.getValue(ImageProvider.H3).mode)
        assertEquals(Favorite.MODE_EDIT, items[1].texts.getValue(ImageProvider.H3).mode)
    }

    @Test
    fun `a saved prompt is stored under its name, with the list, the texts and the mirrors`() {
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
            Favorite(
                "海边日落",
                Favorite.MODE_EDIT,
                mapOf(ImageProvider.H3 to FavoriteText("海边的日落，宽幅", Favorite.MODE_EDIT)),
            ),
            store.load().single(),
        )
        val saved = savedJson(dir)
        assertEquals("海边的日落，宽幅", saved.getJSONObject("texts").getJSONObject("h3").getString("text"))
        // The list is on the entry, and both mirrors say the same thing.
        assertEquals("image2image", saved.getString("mode"))
        assertEquals("image2image", saved.getJSONObject("texts").getJSONObject("h3").getString("mode"))
        assertEquals("海边的日落，宽幅", saved.getString("text"))
    }

    @Test
    fun `writing turns an old array file into the version 2 shape`() {
        val dir = temp.newFolder("migrate")
        legacy(dir, "换成咖啡馆背景", "白底证件照")
        val store = FavoriteStore(dir)

        store.save(title = "咖啡馆", text = "新的那句", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)

        val file = savedFile(dir)
        assertEquals("the file is a versioned object, not a bare array", FavoriteStore.FILE_VERSION, file.getInt("version"))
        assertEquals("all three entries were written under items", 3, file.getJSONArray("items").length())
        // The two old entries were 改图 (and still unnamed: a bare string never had a name),
        // the one just saved is 文生图: the migration is kept.
        val reloaded = FavoriteStore(dir).load()
        assertEquals(
            listOf("换成咖啡馆背景" to Favorite.MODE_EDIT, "白底证件照" to Favorite.MODE_EDIT, "新的那句" to Favorite.MODE_TEXT),
            reloaded.map { it.text to it.mode },
        )
        assertEquals(listOf("", "", "咖啡馆"), reloaded.map { it.title })
    }

    @Test
    fun `saving the other version of an existing title in the same list does not add an entry`() {
        val store = store()
        store.save(title = "窗台猫", text = "窗台上的橘猫，午后侧光", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        val result = store.save(
            title = "窗台猫",
            text = "一只橘猫坐在窗台上，午后阳光",
            mode = Favorite.MODE_EDIT,
            provider = ImageProvider.QWEN,
        )

        assertEquals(FavoriteSave.UPDATED, result.outcome)
        val item = store.load().single()
        assertEquals("one title is one entry, however many versions it holds", 2, item.texts.size)
        assertEquals("窗台上的橘猫，午后侧光", item.texts.getValue(ImageProvider.H3).text)
        assertEquals("一只橘猫坐在窗台上，午后阳光", item.texts.getValue(ImageProvider.QWEN).text)
        // The wording mirror is the h3 version, so old readers see what H3 would send.
        assertEquals("窗台上的橘猫，午后侧光", item.text)
        assertEquals(Favorite.MODE_EDIT, item.mode)
    }

    @Test
    fun `the same title can sit in both lists, as two entries`() {
        val store = store()

        store.save(title = "窗台猫", text = "一只橘猫，文生图那句", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        store.save(title = "窗台猫", text = "把窗台上的猫换成狗", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        val items = store.load()
        assertEquals("the merge key is (title, list)", 2, items.size)
        assertEquals(listOf(Favorite.MODE_TEXT, Favorite.MODE_EDIT), items.map { it.mode })
        assertEquals(listOf("窗台猫", "窗台猫"), items.map { it.title })
        assertEquals("一只橘猫，文生图那句", items[0].text)
        assertEquals("把窗台上的猫换成狗", items[1].text)
        assertEquals(1, store.count(Favorite.MODE_TEXT))
        assertEquals(1, store.count(Favorite.MODE_EDIT))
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
    fun `the same sentence in the other list is a second entry, not a duplicate`() {
        val store = store()
        store.save(title = "海边日落", text = "同一句话", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)

        val result = store.save(title = "换个名字", text = "同一句话", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        // De-duplication is per list: 文生图 and 改图 are separate shelves.
        assertEquals(FavoriteSave.ADDED, result.outcome)
        assertEquals(2, store.load().size)
        assertEquals("同一句话", store.load().first { it.mode == Favorite.MODE_EDIT }.text)
    }

    @Test
    fun `an old entry gains a name in place, without a second copy`() {
        val dir = temp.newFolder("rename")
        legacy(dir, "换成咖啡馆背景")

        val result = FavoriteStore(dir).save(
            title = "咖啡馆",
            text = "换成咖啡馆背景",
            mode = Favorite.MODE_EDIT,
            provider = ImageProvider.H3,
        )

        assertEquals(FavoriteSave.RENAMED, result.outcome)
        assertEquals("the text must not be duplicated", 1, result.items.size)
        assertEquals("咖啡馆", result.items.single().title)
        // Naming it touches the name only: both versions are still the old sentences.
        assertEquals(2, result.items.single().texts.size)
        assertEquals(Favorite.MODE_EDIT, result.items.single().mode)
        assertEquals("the name reaches the file", "咖啡馆", FavoriteStore(dir).load().single().title)
    }

    @Test
    fun `editing one version leaves the other version alone`() {
        val store = store()
        store.save(title = "窗台猫", text = "H3 那版", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        store.save(title = "窗台猫", text = "Qwen 旧那版", mode = Favorite.MODE_EDIT, provider = ImageProvider.QWEN)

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
    fun `editing a version does not move the entry to another list`() {
        val store = store()
        store.save(title = "窗台猫", text = "改图那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        // The panel hands in whatever mode it is in; a version cannot change the shelf.
        store.updateVersion(
            title = "窗台猫",
            provider = ImageProvider.H3,
            text = "改过的句子",
            mode = Favorite.MODE_TEXT,
        )

        val item = store.load().single()
        assertEquals(Favorite.MODE_EDIT, item.mode)
        assertEquals(Favorite.MODE_EDIT, item.texts.getValue(ImageProvider.H3).mode)
        assertEquals("改过的句子", item.text)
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
    fun `the cap counts entries per list, not versions and not the other list`() {
        val store = store()
        repeat(FavoriteStore.MAX) { index ->
            store.save(title = "名字 $index", text = "第 $index 句", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
            store.save(title = "名字 $index", text = "第 $index 句（Qwen）", mode = Favorite.MODE_TEXT, provider = ImageProvider.QWEN)
        }

        assertEquals(FavoriteStore.MAX, store.count(Favorite.MODE_TEXT))
        assertEquals(FavoriteStore.MAX, store.load().size)
        assertTrue(store.load().all { it.texts.size == 2 })

        // MAX is inlined into this file, so this test is also the canary that the cap the
        // panel promises and the cap the store enforces are the same number.
        val full = store.save(title = "多出来的一句", text = "多余", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        assertEquals(FavoriteSave.FULL, full.outcome)
        assertEquals(FavoriteStore.MAX, store.count(Favorite.MODE_TEXT))

        // A full 文生图 shelf leaves the 改图 one free: the two caps are separate.
        val other = store.save(title = "改图那条", text = "换背景", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        assertEquals(FavoriteSave.ADDED, other.outcome)
        assertEquals(1, store.count(Favorite.MODE_EDIT))
        assertEquals(FavoriteStore.MAX, store.count(Favorite.MODE_TEXT))
        assertEquals(FavoriteStore.MAX + 1, store.load().size)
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
    fun `every version mirrors its entry's list, after withVersion and replaceAll`() {
        val dir = temp.newFolder("mirrors")
        val store = FavoriteStore(dir)
        store.save(title = "文生图那条", text = "一只橘猫", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        store.save(title = "改图那条", text = "换个背景", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        // A caller that hands in a disagreeing mode cannot make a version cross lists.
        val items = store.load().map { item ->
            if (item.mode == Favorite.MODE_EDIT) {
                item.withVersion(ImageProvider.QWEN, FavoriteText("另一版", Favorite.MODE_TEXT))
            } else {
                item
            }
        }
        store.replaceAll(items.reversed())

        val reloaded = store.load()
        assertEquals(listOf(Favorite.MODE_EDIT, Favorite.MODE_TEXT), reloaded.map { it.mode })
        assertTrue(
            "each version's mode is its entry's mode, nowhere else",
            reloaded.all { item -> item.texts.isNotEmpty() && item.texts.values.all { it.mode == item.mode } },
        )
        // The same invariant survives a round trip through the file.
        val onDisk = savedFile(dir).getJSONArray("items")
        for (index in 0 until onDisk.length()) {
            val entry = onDisk.getJSONObject(index)
            val list = entry.getString("mode")
            val texts = entry.getJSONObject("texts")
            texts.keys().forEach { provider -> assertEquals(list, texts.getJSONObject(provider).getString("mode")) }
        }
    }

    @Test
    fun `the wording mirror follows h3 first, and falls back to qwen when h3 is absent`() {
        val store = store()

        store.save(title = "窗台猫", text = "只有 Qwen 那版", mode = Favorite.MODE_EDIT, provider = ImageProvider.QWEN)
        assertEquals("只有 Qwen 那版", store.load().single().text)
        assertEquals(Favorite.MODE_EDIT, store.load().single().mode)

        // The other service's wording joins the same entry, so the mirror switches to h3.
        store.save(title = "窗台猫", text = "H3 那版", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        assertEquals("H3 那版", store.load().single().text)
        assertEquals("adding a version does not move the entry", Favorite.MODE_EDIT, store.load().single().mode)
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
        // A bare array is old data, so the list is 改图 and the version's odd mode is ignored.
        assertEquals(Favorite.MODE_EDIT, item.mode)
        assertEquals(FavoriteText("能发出去的这句", Favorite.MODE_EDIT), item.texts.getValue(ImageProvider.QWEN))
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
    fun `removing one of two same-worded entries leaves the other alone`() {
        val store = store()
        store.save(title = "两边都有", text = "同一句话", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        store.save(title = "两边都有", text = "同一句话", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        val left = store.remove("同一句话", inMode = Favorite.MODE_EDIT)

        assertEquals("only the named list is touched", listOf(Favorite.MODE_TEXT), left.map { it.mode })
        assertEquals(listOf(Favorite.MODE_TEXT), store.load().map { it.mode })
    }

    @Test
    fun `renaming refuses a name another entry of the same list already has`() {
        val dir = temp.newFolder("clash")
        val store = FavoriteStore(dir)
        store.save(title = "旧名字", text = "一句话", provider = ImageProvider.H3)
        store.save(title = "已经有人叫这个名字", text = "另一句", provider = ImageProvider.H3)
        val before = File(dir, "favorites.json").readText()

        val result = store.rename(title = "旧名字", newTitle = "已经有人叫这个名字")

        assertEquals("the same list may not hold two entries with one name", FavoriteSave.TITLE_IN_USE, result.outcome)
        assertEquals("nothing is written on a refused rename", before, File(dir, "favorites.json").readText())
        assertEquals(listOf("旧名字", "已经有人叫这个名字"), store.load().map { it.title })
    }

    @Test
    fun `renaming to a name the other list already uses is allowed`() {
        val store = store()
        store.save(title = "两边同名", text = "文生图那句", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        store.save(title = "改图那条", text = "改图那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)

        val result = store.rename(title = "改图那条", newTitle = "两边同名")

        assertEquals(FavoriteSave.RENAMED, result.outcome)
        assertEquals(
            listOf(Favorite.MODE_TEXT to "两边同名", Favorite.MODE_EDIT to "两边同名"),
            result.items.map { it.mode to it.title },
        )
        // The wordings were not swapped: each list still has its own sentence.
        assertEquals(listOf("文生图那句", "改图那句"), result.items.map { it.text })
        assertEquals(1, store.count(Favorite.MODE_TEXT))
        assertEquals(1, store.count(Favorite.MODE_EDIT))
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
