package dev.haljk.glow.ui

import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import dev.haljk.glow.data.Favorite
import dev.haljk.glow.data.FavoriteStore
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.Settings
import dev.haljk.glow.data.SettingsStore
import dev.haljk.glow.ui.theme.GlowTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * The saved-prompt strip on the creation home, and the picker behind 「全部」.
 *
 * The home is the 改图 (retouch) page: its strip lists the first three entries of that
 * shelf that have a version for the selected service. The full shelf (at most ten) is on
 * the saved-prompt page, which has the same two shelves as tabs and the editing pencil.
 *
 * Two filters, and both are the point: the **scene** picks the shelf (文生图 / 改图) and the
 * **service** picks which wording of each entry. A 改图 prompt never shows up on the
 * 写一句话 page, and an entry with no version for the selected service is not offered on the
 * home strip at all.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class FavoritePanelTest {

    @get:Rule
    val compose = createComposeRule()

    private fun dir() = RuntimeEnvironment.getApplication().filesDir

    private fun store() = FavoriteStore(dir())

    /** The service the phone is set to. Written before the ViewModel reads the file. */
    private fun chooseService(provider: String) {
        SettingsStore(dir()).save(Settings(imageProvider = provider))
    }

    /** [count] entries on one shelf — 「改图」 by default, because the home is the 改图 page. */
    private fun seed(count: Int, mode: String = Favorite.MODE_EDIT) {
        val store = store()
        store.replaceAll(emptyList())
        (1..count).forEach {
            store.save(title = "名字$it", text = "第 $it 句原话", mode = mode, provider = ImageProvider.H3)
        }
    }

    /** One entry on each shelf, so a screen can be checked for the one it must not show. */
    private fun seedBoth() {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "文生图那条", text = "写一句话", provider = ImageProvider.H3)
        store.save(title = "改图那条", text = "改这张图", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
    }

    private fun launch(): GlowViewModel {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        return vm
    }

    private fun openTextPage() {
        compose.onNodeWithText("没有照片？写一句话出图").performClick()
        compose.waitForIdle()
    }

    private fun openAll() {
        compose.onNodeWithText("全部").performClick()
        compose.waitForIdle()
    }

    @Test
    fun `the strip has no delete control on a name`() {
        seed(2)
        launch()

        compose.onNodeWithText("名字1").assertExists()
        // Nothing on the creation page may delete a prompt: that lives behind the pencil.
        compose.onNodeWithText("×").assertDoesNotExist()
        assertTrue("sanity: the store still has both", store().load().size == 2)
    }

    @Test
    fun `the home strip shows three names and the rest are one tap away`() {
        seed(10)
        launch()

        compose.onNodeWithText("名字1").assertExists()
        compose.onNodeWithText("名字2").assertExists()
        compose.onNodeWithText("名字3").assertExists()
        compose.onNodeWithText("名字4").assertDoesNotExist()

        openAll()
        compose.onNodeWithText("常用提示词").assertExists()
        compose.onNodeWithText("改图 10/10").assertExists()
        (1..10).forEach { compose.onNodeWithText("名字$it").assertExists() }
        compose.onNodeWithText("写一句话 0/10").assertExists()
    }

    @Test
    fun `tapping a name puts its sentence in the box`() {
        seed(3)
        val vm = launch()

        compose.onNodeWithText("名字2").performClick()
        compose.waitForIdle()

        assertTrue("the saved words land in the editor", vm.prompt == "第 2 句原话")
    }

    @Test
    fun `picking a name on the saved page fills the box and returns to the 改图 page`() {
        seed(5)
        val vm = launch()
        openAll()
        compose.onNodeWithText("名字5").performClick()
        compose.waitForIdle()

        assertTrue(vm.prompt == "第 5 句原话")
        assertEquals(Scenario.RETOUCH, vm.scenario)
        compose.onNodeWithText("开始修图").assertExists()
    }

    // ---------------------------------------------------- the scene's own shelf

    @Test
    fun `改图 entries are not offered on the 写一句话 page and vice versa`() {
        seedBoth()
        launch()

        compose.onNodeWithText("改图那条").assertExists()
        // A prompt kept for the other scene has no business in this box: a 改图 sentence
        // needs a picture under it, and a 文生图 one would go out to a different model.
        compose.onNodeWithText("文生图那条").assertDoesNotExist()

        openTextPage()
        compose.onNodeWithText("文生图那条").assertExists()
        compose.onNodeWithText("改图那条").assertDoesNotExist()
    }

    @Test
    fun `存为常用 counts this list, not every saved prompt`() {
        seedBoth()
        launch()

        // Two entries on disk, one on this shelf: the cap is ten per list, so the number has
        // to be the shelf's or the 写一句话 list would look half full for no reason.
        compose.onNode(hasSetTextAction()).performTextInput("把背景换成海边日落")
        compose.waitForIdle()
        compose.onNodeWithContentDescription("更多选项").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("把当前这句话存为常用").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("存为常用").assertExists()
        compose.onNodeWithText("存进「改图」清单，现在 1/10 条。名字最多 40 字。").assertExists()
        compose.onNodeWithText("把背景换成海边日落").assertExists()
        assertTrue(store().load().size == 2)
    }

    // ------------------------------------------------- the version this service can send

    @Test
    fun `only entries with a version for this service are listed`() {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "两边都有", text = "H3 那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        store.save(title = "两边都有", text = "Qwen 那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.QWEN)
        store.save(title = "只有 H3", text = "只有 H3 的那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        chooseService(ImageProvider.QWEN)

        launch()

        compose.onNodeWithText("两边都有").assertExists()
        // Its other version was written for the other model: listing it here would offer a
        // sentence this service never saw.
        compose.onNodeWithText("只有 H3").assertDoesNotExist()
    }

    @Test
    fun `tapping a name fills that service's wording in its own scene`() {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "把背景换掉", text = "H3 那句换背景", mode = Favorite.MODE_EDIT, provider = ImageProvider.H3)
        store.save(title = "把背景换掉", text = "Qwen 那句换背景", mode = Favorite.MODE_EDIT, provider = ImageProvider.QWEN)
        chooseService(ImageProvider.QWEN)

        val vm = launch()

        compose.onNodeWithText("把背景换掉").performClick()
        compose.waitForIdle()

        // One entry, two wordings: the selected service's one goes into the box, and the
        // entry's own list keeps the 精修 scene — it is not re-derived from the version.
        assertEquals("Qwen 那句换背景", vm.prompt)
        assertEquals(Scenario.RETOUCH, vm.scenario)
    }

    @Test
    fun `a list with nothing for this service names the way out`() {
        seed(2)
        chooseService(ImageProvider.QWEN)
        launch()

        // An empty strip with no explanation reads as a broken feature.
        compose.onNodeWithText("这份清单还没有当前服务的版本").assertExists()
        compose.onNodeWithText("名字1").assertDoesNotExist()

        // The full page still lists them with their version badges, so the way out is visible.
        openAll()
        compose.onNodeWithText("名字1").assertExists()
        compose.onNodeWithText("名字2").assertExists()
        compose.onAllNodesWithText("H3 已写")[0].assertExists()
        compose.onAllNodesWithText("Qwen 未写")[0].assertExists()
    }

    // --------------------------------------------------------------- 存为常用

    @Test
    fun `存为常用 keeps the sentence as the current service's version`() {
        chooseService(ImageProvider.QWEN)
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        vm.prompt = "雨后的旧书店"

        vm.saveFavorite("书店")

        val saved = store().load().single()
        assertEquals("雨后的旧书店", saved.version(ImageProvider.QWEN)?.text)
        assertNull("the other service's version is not written as a side effect", saved.version(ImageProvider.H3))
        // The list follows the session; the version's mode is only its mirror.
        assertEquals(Favorite.MODE_TEXT, saved.mode)
        assertEquals(Favorite.MODE_TEXT, saved.version(ImageProvider.QWEN)?.mode)
    }

    @Test
    fun `存为常用 on a name that already has a version keeps one entry and says which`() {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "书店", text = "H3 那句", provider = ImageProvider.H3)
        chooseService(ImageProvider.QWEN)

        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        vm.prompt = "Qwen 那句"
        vm.saveFavorite("书店")

        assertEquals("same name is the same entry", 1, store().load().size)
        assertEquals(
            "同名条目已有了一版：这段存成了 Qwen-Image-2.1 那一版",
            vm.message,
        )
    }

    @Test
    fun `a 精修 sentence is saved into the 改图 list`() {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        vm.scenario = Scenario.RETOUCH
        vm.prompt = "把背景换成海边日落"

        vm.saveFavorite("海边")

        val saved = store().load().single()
        // Belonging lives on the entry now: putting the 改图 sentence on the 文生图 shelf
        // would file it where nobody would look for it.
        assertEquals(Favorite.MODE_EDIT, saved.mode)
        assertEquals(Favorite.MODE_EDIT, saved.version(ImageProvider.H3)?.mode)
        assertEquals(1, vm.favoriteCount(Favorite.MODE_EDIT))
        assertEquals(0, vm.favoriteCount(Favorite.MODE_TEXT))
    }
}
