package dev.haljk.glow.ui

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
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
 * The saved-prompt block on the workbench panel.
 *
 * Deletion lives in 管理 now. The ✕ that used to sit next to every chip was a mis-tap waiting
 * to happen — it was the smaller of two targets, four dp from the one people actually want —
 * so the panel is a plain "put this sentence in the box" list.
 *
 * Since 2.3 an entry is one name with a version per service. The panel lists only the versions
 * the selected service can send, fills that version's wording, and takes the 出图方式 from the
 * same version: a sentence written for 精修 needs a picture under it.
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

    private fun seed(count: Int) {
        val store = store()
        store.replaceAll(emptyList())
        (1..count).forEach {
            store.save(title = "名字$it", text = "第 $it 句原话", provider = ImageProvider.H3)
        }
    }

    private fun launch(): GlowViewModel {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        return vm
    }

    @Test
    fun `the panel has no delete control at all`() {
        seed(2)
        launch()

        compose.onNodeWithText("名字1").assertExists()
        // The old chip carried a "×" button. Nothing on this panel may delete a prompt now.
        compose.onNodeWithText("×").assertDoesNotExist()
        assertTrue("sanity: the store still has both", store().load().size == 2)
    }

    @Test
    fun `ten prompts are reachable — six now, the rest behind one tap`() {
        seed(10)
        launch()

        compose.onNodeWithText("名字6").assertExists()
        compose.onNodeWithText("名字7").assertDoesNotExist()
        compose.onNodeWithText("还有 4 条").assertExists()

        compose.onNodeWithText("还有 4 条").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("名字10").assertExists()
        compose.onNodeWithText("收起常用").assertExists()
    }

    @Test
    fun `tapping a name puts its sentence in the box`() {
        seed(3)
        val vm = launch()

        compose.onNodeWithText("名字2").performClick()
        compose.waitForIdle()

        assertTrue("the saved words land in the editor", vm.prompt == "第 2 句原话")
    }

    // ------------------------------------------------- the version this service can send

    @Test
    fun `only entries with a version for this service are listed`() {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "两边都有", text = "H3 那句", provider = ImageProvider.H3)
        store.save(title = "两边都有", text = "Qwen 那句", provider = ImageProvider.QWEN)
        store.save(title = "只有 H3", text = "只有 H3 的那句", provider = ImageProvider.H3)
        chooseService(ImageProvider.QWEN)

        launch()

        compose.onNodeWithText("两边都有").assertExists()
        // Its other version was written for the other model: listing it here would offer a
        // sentence this service never saw.
        compose.onNodeWithText("只有 H3").assertDoesNotExist()
    }

    @Test
    fun `tapping a name fills that service's wording and switches to its mode`() {
        val store = store()
        store.replaceAll(emptyList())
        store.save(title = "窗台猫", text = "H3 那句", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        store.save(title = "窗台猫", text = "Qwen 那句", mode = Favorite.MODE_EDIT, provider = ImageProvider.QWEN)
        chooseService(ImageProvider.QWEN)

        val vm = launch()
        compose.onNodeWithText("窗台猫").performClick()
        compose.waitForIdle()

        assertEquals("Qwen 那句", vm.prompt)
        // The mode travels with the version, or a 精修 sentence would land in a 文生图 box.
        assertEquals(Scenario.RETOUCH, vm.scenario)
    }

    @Test
    fun `a list with nothing for this service names the way out`() {
        seed(2)
        chooseService(ImageProvider.QWEN)
        launch()

        // An empty row with no explanation reads as a broken feature.
        compose.onNodeWithText(
            "这些条目还没有 Qwen-Image-2.1 版：切到另一个服务用，或在管理里补一份。",
        ).assertExists()
        compose.onNodeWithText("名字1").assertDoesNotExist()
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
        assertEquals("出图方式 follows the panel", Favorite.MODE_TEXT, saved.version(ImageProvider.QWEN)?.mode)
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
    fun `a 精修 sentence is saved with the 精修 mode`() {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        vm.scenario = Scenario.RETOUCH
        vm.prompt = "把背景换成海边日落"

        vm.saveFavorite("海边")

        val saved = store().load().single()
        assertEquals(Favorite.MODE_EDIT, saved.version(ImageProvider.H3)?.mode)
    }
}
