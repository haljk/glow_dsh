package dev.haljk.glow.ui

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.printToString
import dev.haljk.glow.ui.theme.GlowTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Dumps the composed semantics tree of each screen.
 *
 * `captureToImage` needs a real draw pass, which Robolectric cannot provide, so
 * the evidence written here is the rendered node tree: every element that is
 * actually on screen, in order, with its label. It is what a human would read
 * off a screenshot, minus the pixels.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class UiTreeDumpTest {

    @get:Rule
    val compose = createComposeRule()

    private val outDir = File("build/ui-tree").also { it.mkdirs() }

    private fun dump(name: String) {
        compose.waitForIdle()
        val tree = compose.onRoot().printToString(maxDepth = 100)
        val file = File(outDir, "$name.txt")
        file.writeText(tree)
        assertTrue("empty tree for $name", tree.length > 200)
    }

    private fun launch(): GlowViewModel {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        return vm
    }

    @Test
    fun `text mode tree`() {
        launch()
        dump("01-workbench-text")
    }

    @Test
    fun `retouch tree asks for one picture and one sentence`() {
        launch()
        compose.onNodeWithText("拿一张图精修").performClick()
        compose.waitForIdle()
        // 精修 has no presets and no modes any more: one picture, one sentence, sent as written.
        compose.onNodeWithText("先选一张图").assertExists()
        compose.onNodeWithText("② 想让这张图怎么变").assertExists()
        dump("02-workbench-retouch")
    }

    @Test
    fun `text tree keeps the template switch`() {
        launch()
        compose.onNodeWithText("按模板填").assertExists()
        dump("03-workbench-template")
    }

    @Test
    fun `settings tree`() {
        launch()
        compose.onNodeWithContentDescription("设置").performClick()
        compose.waitForIdle()
        dump("04-settings")
    }
}
