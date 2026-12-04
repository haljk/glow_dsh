package dev.haljk.glow.ui

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.haljk.glow.data.FavoriteStore
import dev.haljk.glow.ui.theme.GlowTheme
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
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class FavoritePanelTest {

    @get:Rule
    val compose = createComposeRule()

    private fun seed(count: Int) {
        val store = FavoriteStore(RuntimeEnvironment.getApplication().filesDir)
        store.replaceAll(emptyList())
        (1..count).forEach { store.save("第 $it 句原话", "名字$it") }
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
        assertTrue("sanity: the store still has both", FavoriteStore(RuntimeEnvironment.getApplication().filesDir).load().size == 2)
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
}
