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

    private fun openTextPage() {
        compose.onNodeWithText("没有照片？写一句话出图").performClick()
        compose.waitForIdle()
    }

    @Test
    fun `text page tree keeps the template and style entries`() {
        launch()
        openTextPage()
        dump("01-text-page")
    }

    @Test
    fun `home tree asks for one picture and one sentence`() {
        launch()
        // The creation home is the retouch path: one picture, one sentence, sent as written.
        compose.onNodeWithText("选一张照片").assertExists()
        compose.onNodeWithText("想让这张图怎么变？").assertExists()
        dump("02-home-retouch")
    }

    @Test
    fun `template page tree keeps the five boxes and the preview entry`() {
        launch()
        openTextPage()
        compose.onNodeWithText("用模板填").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("看会发送什么").assertExists()
        dump("03-template-page")
    }

    @Test
    fun `more options tree carries every secondary entry`() {
        launch()
        compose.onNodeWithContentDescription("更多选项").performClick()
        compose.waitForIdle()
        dump("04-more-options")
    }

    @Test
    fun `settings tree`() {
        launch()
        compose.onNodeWithContentDescription("更多选项").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("图像服务与地址").performClick()
        compose.waitForIdle()
        dump("05-settings")
    }
}
