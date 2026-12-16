package dev.haljk.glow.ui

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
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
 * The favourites manager: two shelves, two versions per entry, order, and edits.
 *
 * Order is the file order — there is no separate ordering key to drift out of sync with what
 * the chips read, so the tests check the store on disk, not just the in-memory list.
 *
 * Since 2.4 the prompts are **two lists**, 文生图 and 改图, and the manager's tabs switch
 * between them: only the current list is listed, a row moves inside its own list, and the
 * entry's list is never edited — the tab decided it. Inside one list an entry is one name
 * with up to two versions, one per service.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class FavoriteManagerTest {

    @get:Rule
    val compose = createComposeRule()

    private fun dir() = RuntimeEnvironment.getApplication().filesDir

    private fun store() = FavoriteStore(dir())

    private fun vm(): GlowViewModel = GlowViewModel(RuntimeEnvironment.getApplication())

    /** Seeds the 文生图 list first, then builds the ViewModel: that is how a real launch reads it. */
    private fun seed(): GlowViewModel {
        val store = store()
        store.replaceAll(emptyList())
        listOf("第一条" to "一句话", "第二条" to "两句话", "第三条" to "三句话").forEach { (name, text) ->
            store.save(title = name, text = text, provider = ImageProvider.H3)
        }
        return vm()
    }

    /**
     * Three 文生图 entries and two 改图 entries, in the order the file holds them.
     *
     * The 改图 ones are saved first on purpose: the shelves are interleaved in the file, so an
     * ordering rule that counted positions in the whole list would move them by accident.
     * Two 改图 entries rather than one, so a name can be looked for on a row that is *not* the
     * selected one — the selected entry's name also sits in the 名字 box.
     */
    private fun seedBoth(): GlowViewModel {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "改图那条", text = "改图那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        store.save(title = "改图第二条", text = "改图第二句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        listOf("第一条" to "一句话", "第二条" to "两句话", "第三条" to "三句话").forEach { (name, text) ->
            store.save(title = name, text = text, provider = ImageProvider.H3)
        }
        return vm()
    }

    /** Only 改图 entries: what the 文生图 tab looks like when that shelf is still empty. */
    private fun seedEditOnly(): GlowViewModel {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "改图那条", text = "改图那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        store.save(title = "改图第二条", text = "改图第二句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        return vm()
    }

    // --------------------------------------------------------------------- order

    @Test
    fun `moving a prompt keeps the new order on disk`() {
        val model = seed()
        assertEquals(listOf("第一条", "第二条", "第三条"), model.favorites.map { it.title })

        val shelf = model.favorites.filter { it.mode == Favorite.MODE_TEXT }
        model.reorderFavorites(Favorite.MODE_TEXT, listOf(shelf[2], shelf[0], shelf[1]))

        assertEquals(listOf("第三条", "第一条", "第二条"), model.favorites.map { it.title })
        assertEquals(
            "the file is the order: reopening must show what was arranged",
            listOf("第三条", "第一条", "第二条"),
            store().load().map { it.title },
        )
    }

    @Test
    fun `reordering one list leaves the other list's entries where they were`() {
        val model = seedBoth()
        assertEquals(
            listOf("改图那条", "改图第二条", "第一条", "第二条", "第三条"),
            model.favorites.map { it.title },
        )

        val shelf = model.favorites.filter { it.mode == Favorite.MODE_TEXT }
        model.reorderFavorites(Favorite.MODE_TEXT, listOf(shelf[2], shelf[0], shelf[1]))

        // The 改图 entries still sit first: the two lists are shelves, not one sequence, so a
        // row moving past the end of its own list must not drag the other list along.
        assertEquals(
            listOf("改图那条", "改图第二条", "第三条", "第一条", "第二条"),
            model.favorites.map { it.title },
        )
        assertEquals(
            listOf("改图那条", "改图第二条", "第三条", "第一条", "第二条"),
            store().load().map { it.title },
        )
    }

    // ------------------------------------------------------------------ versions

    @Test
    fun `a missing version can be filled in without touching the other`() {
        val model = seed()
        assertNull("the Qwen version is not there yet", store().load().first().version(ImageProvider.QWEN))

        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "补上的那句")

        val entry = store().load().first()
        assertEquals("补上的那句", entry.version(ImageProvider.QWEN)?.text)
        // A version has no list of its own any more: its mode is a mirror of the entry's, and
        // the entry was saved into the 文生图 list.
        assertEquals(Favorite.MODE_TEXT, entry.version(ImageProvider.QWEN)?.mode)
        assertEquals(Favorite.MODE_TEXT, entry.mode)
        assertEquals("the H3 wording is untouched", "一句话", entry.version(ImageProvider.H3)?.text)
        assertEquals("one entry, not two", 3, model.favorites.size)
        assertEquals("order is the file's", listOf("第一条", "第二条", "第三条"), model.favorites.map { it.title })
    }

    @Test
    fun `editing one version leaves the other alone`() {
        val model = seed()
        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "Qwen 那句")

        model.saveFavoriteVersion("第一条", ImageProvider.H3, "改过的 H3 那句")

        val entry = store().load().first()
        assertEquals("改过的 H3 那句", entry.version(ImageProvider.H3)?.text)
        assertEquals("Qwen 那句", entry.version(ImageProvider.QWEN)?.text)
    }

    @Test
    fun `removing one version keeps the entry and its other wording`() {
        val model = seed()
        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "Qwen 那句")

        model.removeFavoriteVersion("第一条", ImageProvider.QWEN, Favorite.MODE_TEXT)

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

        model.saveFavoriteVersion("第一条", ImageProvider.H3, "   ")
        assertEquals("empty wording is refused", "一句话", store().load().first().version(ImageProvider.H3)?.text)

        model.saveFavoriteVersion("第一条", ImageProvider.H3, "字".repeat(FavoriteStore.MAX_TEXT + 1))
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

    @Test
    fun `renaming onto another name in the same list is refused and says which`() {
        val model = seed()

        model.renameFavorite("第二条", "第一条", Favorite.MODE_TEXT)

        assertEquals("这份清单里已经有一条叫这个名字的了，换一个名字", model.message)
        assertEquals(
            "nothing is written: the list must stay scannable",
            listOf("第一条", "第二条", "第三条"),
            store().load().map { it.title },
        )
    }

    @Test
    fun `the same name on the other list is no conflict`() {
        val model = seedBoth()

        // 第一条 is a 文生图 entry; giving the 改图 one the same name is allowed, because the
        // two shelves are separate and each name only has to be unique inside its own list.
        model.renameFavorite("改图那条", "第一条", Favorite.MODE_EDIT)

        assertEquals("已给这条补上名字", model.message)
        assertEquals(2, model.favorites.count { it.title == "第一条" })
        assertEquals(1, model.favorites.count { it.mode == Favorite.MODE_EDIT && it.title == "第一条" })
    }

    // ----------------------------------------------------------------- the lists

    @Test
    fun `the manager opens on the session's list and counts each list apart`() {
        val model = seedBoth()
        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        // Each tab carries its own count, because each list has its own ten.
        compose.onNodeWithText("文生图 3/10").assertExists()
        compose.onNodeWithText("改图 2/10").assertExists()
        // The default session is 文生图, so only that shelf is on screen. 第二条 is checked
        // because it is a row and not the selected entry (whose name also sits in 名字).
        compose.onNodeWithText("第二条").assertExists()
        compose.onNodeWithText("改图那条").assertDoesNotExist()
        compose.onNodeWithText("改图第二条").assertDoesNotExist()
    }

    @Test
    fun `switching tabs lists that list only`() {
        val model = seedBoth()
        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        compose.onNodeWithText("改图 2/10").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("改图第二条").assertExists()
        // The other shelf's entries are not on screen at all — not greyed out, not hidden
        // behind a scroll: they belong to a list this tab is not showing.
        compose.onNodeWithText("第一条").assertDoesNotExist()
        compose.onNodeWithText("第二条").assertDoesNotExist()
        compose.onNodeWithText("第三条").assertDoesNotExist()
    }

    @Test
    fun `a 精修 session opens the manager on the 改图 list`() {
        val model = seedBoth()
        model.scenario = Scenario.RETOUCH
        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        compose.onNodeWithText("改图第二条").assertExists()
        compose.onNodeWithText("第一条").assertDoesNotExist()
        compose.onNodeWithText("文生图 3/10").assertExists()
    }

    @Test
    fun `an empty list says so and keeps the other tab one tap away`() {
        val model = seedEditOnly()
        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        compose.onNodeWithText(
            "「文生图」这份清单还没有条目。在「写一句话出图」页写好一句，点「存为常用」存下来，它就落在这份清单里。",
        ).assertExists()
        compose.onNodeWithText("文生图 0/10").assertExists()
        compose.onNodeWithText("改图第二条").assertDoesNotExist()

        compose.onNodeWithText("改图 2/10").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("改图第二条").assertExists()
        compose.onNodeWithText(
            "「文生图」这份清单还没有条目。在「写一句话出图」页写好一句，点「存为常用」存下来，它就落在这份清单里。",
        ).assertDoesNotExist()
    }

    @Test
    fun `each row says which of the two versions it has`() {
        val model = seed()
        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        // Three entries, all saved as H3: three ✓ and three 未设 — the rows are not filtered by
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
        // The version editor no longer asks 出图方式: the tab above decided which list the
        // entry is on, and a version cannot sit on a different shelf than its entry.
        compose.onNodeWithText("精修").assertDoesNotExist()
    }

    @Test
    fun `a row with both versions shows two ticks`() {
        val model = seed()
        model.saveFavoriteVersion("第一条", ImageProvider.QWEN, "Qwen 那句")

        compose.setContent { GlowTheme { FavoritesManagerContent(model, onDelete = {}) } }
        compose.waitForIdle()

        compose.onAllNodesWithText("Qwen ✓").assertCountEquals(1)
        compose.onAllNodesWithText("Qwen 未设").assertCountEquals(2)
        // Both editors now hold a version, so neither offers 补一份 any more.
        compose.onNodeWithText("补一份").assertDoesNotExist()
        compose.onNodeWithText("只剩这一版了：要删就删整条。").assertDoesNotExist()
    }
}
