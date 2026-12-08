package dev.haljk.glow.ui

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import dev.haljk.glow.data.Favorite
import dev.haljk.glow.data.FavoriteStore
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.ui.theme.GlowTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * The favourites manager: two versions per entry, order, and edits.
 *
 * Order is the file order — there is no separate ordering key to drift out of sync with what
 * the chips read, so the tests check the store on disk, not just the in-memory list.
 *
 * Since 2.3 an entry is one name with up to two versions. The manager is the one place that
 * edits them: it lists every entry whatever the selected service is (this is where a missing
 * version gets written), shows which versions exist, and edits one without touching the other.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class FavoriteManagerTest {

    @get:Rule
    val compose = createComposeRule()

    private fun dir() = RuntimeEnvironment.getApplication().filesDir

    private fun store() = FavoriteStore(dir())

    private fun vm(): GlowViewModel = GlowViewModel(RuntimeEnvironment.getApplication())

    /** Seeds the store first, then builds the ViewModel: that is how a real launch reads it. */
    private fun seed(): GlowViewModel {
        val store = store()
        store.replaceAll(emptyList())
        listOf("第一条" to "一句话", "第二条" to "两句话", "第三条" to "三句话").forEach { (name, text) ->
            store.save(title = name, text = text, provider = ImageProvider.H3)
        }
        return vm()
    }

    // --------------------------------------------------------------------- order

    @Test
    fun `moving a prompt keeps the new order on disk`() {
        val model = seed()
        assertEquals(listOf("第一条", "第二条", "第三条"), model.favorites.map { it.title })

        model.moveFavorite(2, 0)

        assertEquals(listOf("第三条", "第一条", "第二条"), model.favorites.map { it.title })
        assertEquals(
            "the file is the order: reopening must show what was arranged",
            listOf("第三条", "第一条", "第二条"),
            store().load().map { it.title },
        )
    }

    // ------------------------------------------------------------------ versions

    @Test
    fun `a missing version can be filled in without touching the other`() {
        val model = seed()
        assertNull("the Qwen version is not there yet", store().load().first().version(ImageProvider.QWEN))

        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "补上的那句", Favorite.MODE_EDIT)

        val entry = store().load().first()
        assertEquals("补上的那句", entry.version(ImageProvider.QWEN)?.text)
        assertEquals(Favorite.MODE_EDIT, entry.version(ImageProvider.QWEN)?.mode)
        assertEquals("the H3 wording is untouched", "一句话", entry.version(ImageProvider.H3)?.text)
        assertEquals("one entry, not two", 3, model.favorites.size)
        assertEquals("order is the file's", listOf("第一条", "第二条", "第三条"), model.favorites.map { it.title })
    }

    @Test
    fun `editing one version leaves the other alone`() {
        val model = seed()
        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "Qwen 那句", Favorite.MODE_TEXT)

        model.saveFavoriteVersion("第一条", ImageProvider.H3, "改过的 H3 那句", Favorite.MODE_TEXT)

        val entry = store().load().first()
        assertEquals("改过的 H3 那句", entry.version(ImageProvider.H3)?.text)
        assertEquals("Qwen 那句", entry.version(ImageProvider.QWEN)?.text)
    }

    @Test
    fun `removing one version keeps the entry and its other wording`() {
        val model = seed()
        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "Qwen 那句", Favorite.MODE_TEXT)

        model.removeFavoriteVersion("第一条", ImageProvider.QWEN)

        val entry = store().load().first()
        assertNull(entry.version(ImageProvider.QWEN))
        assertEquals("一句话", entry.version(ImageProvider.H3)?.text)
        assertEquals("已删掉 Qwen-Image-2.1 那一版", model.message)
    }

    @Test
    fun `the last version cannot be removed by half and says what to do instead`() {
        val model = seed()

        model.removeFavoriteVersion("第一条", ImageProvider.H3)

        assertEquals(
            "an entry with no wording is not an entry",
            "一句话",
            store().load().first().version(ImageProvider.H3)?.text,
        )
        assertEquals("只剩这一版了：要删就删整条", model.message)
    }

    @Test
    fun `a version that is not there cannot be removed`() {
        val model = seed()

        model.removeFavoriteVersion("第一条", ImageProvider.QWEN)

        assertEquals("这条没有 Qwen-Image-2.1 版，没东西可删", model.message)
        assertEquals(3, store().load().size)
    }

    @Test
    fun `an edit that breaks a rule changes nothing`() {
        val model = seed()

        model.saveFavoriteVersion("第一条", ImageProvider.H3, "   ", Favorite.MODE_TEXT)
        assertEquals("empty wording is refused", "一句话", store().load().first().version(ImageProvider.H3)?.text)

        model.saveFavoriteVersion("第一条", ImageProvider.H3, "字".repeat(FavoriteStore.MAX_TEXT + 1), Favorite.MODE_TEXT)
        assertEquals(
            "over the file's 2000 characters is refused",
            "一句话",
            store().load().first().version(ImageProvider.H3)?.text,
        )

        model.renameFavorite("第一条", "  ")
        assertEquals("an empty name is refused", "第一条", store().load().first().title)

        model.renameFavorite("第一条", "名".repeat(FavoriteStore.MAX_TITLE + 1))
        assertEquals("a name over 40 characters is refused", "第一条", store().load().first().title)
    }

    @Test
    fun `a rename is trimmed and written through`() {
        val model = seed()

        model.renameFavorite("第二条", "  新名字 ")

        assertEquals("新名字", store().load()[1].title)
        assertEquals("the wording did not move", "两句话", store().load()[1].version(ImageProvider.H3)?.text)
        assertEquals("已给这条补上名字", model.message)
    }

    // ------------------------------------------------------------------ the list

    @Test
    fun `each row says which of the two versions it has`() {
        val model = seed()
        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        // Three entries, all saved as H3: three ✓ and three 未设 — the list is not filtered by
        // the selected service, because this is where the missing version gets written.
        compose.onAllNodesWithText("H3 ✓").assertCountEquals(3)
        compose.onAllNodesWithText("Qwen 未设").assertCountEquals(3)

        // The selected row's two editors, in the order the file keeps them.
        compose.onNodeWithText("H3-Image 版").assertExists()
        compose.onNodeWithText("Qwen-Image-2.1 版").assertExists()
        // The version that is not there offers 补一份; the one that is offers 保存这一版.
        compose.onNodeWithText("补一份").assertExists()
        compose.onNodeWithText("保存这一版").assertExists()
        // One version left: deleting it by half is refused, and the note says why.
        compose.onNodeWithText("只剩这一版了：要删就删整条。").assertExists()
        compose.onNodeWithText("删这一版").assertIsNotEnabled()
    }

    @Test
    fun `a row with both versions shows two ticks`() {
        val model = seed()
        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "Qwen 那句", Favorite.MODE_TEXT)

        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        compose.onAllNodesWithText("Qwen ✓").assertCountEquals(1)
        compose.onAllNodesWithText("Qwen 未设").assertCountEquals(2)
        // Both editors now hold a version, so neither offers 补一份 any more.
        compose.onNodeWithText("补一份").assertDoesNotExist()
        compose.onNodeWithText("只剩这一版了：要删就删整条。").assertDoesNotExist()
    }
}
