package dev.haljk.glow.data

import java.io.File
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Keeping prompts by name.
 *
 * The rules all come from the plugin version, and they are mostly about the awkward case:
 * prompts saved before names existed. Those have to read back unchanged, show as 未命名,
 * and be able to gain a name later without turning into a second copy — while an entry
 * that already has a name must never be silently renamed.
 */
class FavoriteStoreTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun store() = FavoriteStore(temp.newFolder("files"))

    private fun legacy(dir: File, vararg texts: String) {
        File(dir, "favorites.json").writeText(JSONArray(texts.toList()).toString())
    }

    @Test
    fun `entries saved before names existed read back as they are`() {
        val dir = temp.newFolder("legacy")
        legacy(dir, "换成咖啡馆背景", "白底证件照")

        val items = FavoriteStore(dir).load()

        assertEquals(listOf("换成咖啡馆背景", "白底证件照"), items.map { it.text })
        assertEquals(listOf("", ""), items.map { it.title })
        assertEquals("未命名", items.first().displayTitle)
    }

    @Test
    fun `a saved prompt is stored under its name and read back with it`() {
        val store = store()
        val result = store.save("海边的日落，宽幅", "海边日落")

        assertEquals(FavoriteSave.ADDED, result.outcome)
        assertEquals(listOf(Favorite("海边日落", "海边的日落，宽幅")), store.load())
    }

    @Test
    fun `an old entry gains a name in place, without a second copy`() {
        val dir = temp.newFolder("rename")
        legacy(dir, "换成咖啡馆背景")

        val result = FavoriteStore(dir).save("换成咖啡馆背景", "咖啡馆")

        assertEquals(FavoriteSave.RENAMED, result.outcome)
        assertEquals("the text must not be duplicated", 1, result.items.size)
        assertEquals(Favorite("咖啡馆", "换成咖啡馆背景"), result.items.single())
        assertEquals("the name reaches the file", "咖啡馆", FavoriteStore(dir).load().single().title)
    }

    @Test
    fun `an entry that already has a name is never renamed behind the user's back`() {
        val dir = temp.newFolder("already")
        FavoriteStore(dir).save("海边的日落，宽幅", "海边日落")

        val result = FavoriteStore(dir).save("海边的日落，宽幅", "换个名字")

        assertEquals(FavoriteSave.ALREADY, result.outcome)
        assertEquals("海边日落", result.items.single().title)
    }

    @Test
    fun `one past the cap is refused instead of quietly replacing one`() {
        val store = store()
        repeat(FavoriteStore.MAX) { index -> store.save("第 $index 句", "名字 $index") }

        // MAX is inlined into this file, so this test is also the canary that the cap the
        // panel promises and the cap the store enforces are the same number.
        val result = store.save("多出来的一句", "多余")

        assertEquals(FavoriteSave.FULL, result.outcome)
        assertEquals(FavoriteStore.MAX, store.load().size)
    }

    @Test
    fun `a name is required and capped at forty characters`() {
        val store = store()

        assertEquals(FavoriteSave.NO_TITLE, store.save("一句描述", "   ").outcome)
        assertEquals("a refused save must not write anything", emptyList<Favorite>(), store.load())

        assertEquals(FavoriteSave.TITLE_TOO_LONG, store.save("一句描述", "名".repeat(41)).outcome)
        assertEquals(emptyList<Favorite>(), store.load())

        assertEquals(FavoriteSave.ADDED, store.save("一句描述", "名".repeat(40)).outcome)
        assertEquals(FavoriteStore.MAX_TITLE, store.load().single().title.length)
    }

    @Test
    fun `a prompt with no text cannot be saved at all`() {
        val store = store()

        assertEquals(FavoriteSave.EMPTY_TEXT, store.save("   ", "名字").outcome)
        assertEquals(emptyList<Favorite>(), store.load())
    }

    @Test
    fun `removing one prompt leaves the others alone`() {
        val store = store()
        store.save("第一句", "一")
        store.save("第二句", "二")

        assertEquals(listOf("第二句"), store.remove("第一句").map { it.text })
        assertEquals(listOf("第二句"), store.load().map { it.text })
    }

    @Test
    fun `names are counted in characters, not in UTF-16 units`() {
        // An emoji is two UTF-16 units; the limit is about what the user sees.
        assertEquals(1, FavoriteStore.countChars("\uD83D\uDE00"))
        assertTrue(FavoriteStore.countChars("名".repeat(40)) == 40)
    }
}
