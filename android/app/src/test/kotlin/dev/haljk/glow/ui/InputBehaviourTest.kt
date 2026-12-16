package dev.haljk.glow.ui

import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import dev.haljk.glow.ui.theme.GlowTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * Input behaviour, verified without a device.
 *
 * The emulator was ambiguous here: a tap sometimes landed on the wrong control and
 * sometimes did nothing, which is also what a stale uiautomator dump looks like. These
 * tests answer the question directly — can the field be focused, take text, and does the
 * primary action light up once the page's one requirement is met.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class InputBehaviourTest {

    @get:Rule
    val compose = createComposeRule()

    private fun launch(): GlowViewModel {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        return vm
    }

    @Test
    fun `the prompt field takes focus and text`() {
        launch()
        val field = compose.onNode(hasSetTextAction())
        field.performClick()
        field.assertIsFocused()
        field.performTextInput("雨后的旧书店")
        compose.onNodeWithText("雨后的旧书店").assertExists()
    }

    @Test
    fun `typing enables the primary action on the write page`() {
        val vm = launch()
        // The home is the photo-retouch page: a sentence alone cannot be sent there.
        compose.onNodeWithText("没有照片？写一句话出图").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("写一句描述，再点「生成图片」").assertExists()

        compose.onNode(hasSetTextAction()).performTextInput("一盏暖光台灯")
        compose.waitForIdle()

        // The hint clears, which only happens when the action becomes available.
        compose.onNodeWithText("写一句描述，再点「生成图片」").assertDoesNotExist()
        org.junit.Assert.assertEquals("一盏暖光台灯", vm.prompt)
    }

    @Test
    fun `the home photo target is a real target and asks for one photo and one sentence`() {
        launch()
        compose.onNodeWithText("选一张照片").assertExists()
        compose.onNodeWithText("点一下，从相册里挑一张").assertExists()
        compose.onNodeWithText("想让这张图怎么变？").assertExists()
        compose.onNodeWithText("先选一张照片，再写一句想让这张图怎么变").assertExists()
        // One photo, one sentence, sent as written: nothing on this card offers treatments.
        compose.onNodeWithText("处理方式").assertDoesNotExist()
        compose.onNodeWithText("直发模式").assertDoesNotExist()
    }
}
