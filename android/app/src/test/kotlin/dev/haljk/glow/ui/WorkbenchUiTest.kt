package dev.haljk.glow.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.haljk.glow.data.GalleryStore
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.ImportedConfig
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.data.Settings
import dev.haljk.glow.data.SettingsStore
import dev.haljk.glow.ui.theme.GlowTheme
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Renders the real Compose interface on the JVM.
 *
 * The emulator needs a hypervisor driver that requires administrator rights, so
 * the screens are verified here instead: the tree is actually composed, measured
 * and laid out, and taps are dispatched through the same input pipeline the
 * device uses. This does not replace a device run, but it does prove the screens
 * build, that the copy is present, and that the interaction logic behaves.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WorkbenchUiTest {

    @get:Rule
    val compose = createComposeRule()

    private fun model(): GlowViewModel = GlowViewModel(RuntimeEnvironment.getApplication())

    private fun launch(): GlowViewModel {
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        return vm
    }

    @After
    fun clearRegistry() {
        // The registry is process-wide; a finished job left behind would leak into the
        // next test's screen.
        JobRegistry.jobs.value.forEach { JobRegistry.clear(it.id) }
    }

    private fun seedFinishedJob() {
        JobRegistry.start("t-1", "生成 · 1 张", 1)
        JobRegistry.submitted("t-1", "job-1")
        JobRegistry.finish("t-1", 1, listOf("20261130-1.png"))
    }

    /**
     * 已生成 belongs at the top.
     *
     * It used to sit in the bottom bar, which is the strip the keyboard fights over: the
     * bar grew by a keyboard's height and left a solid band over the instruction box, and
     * the primary action disappeared for as long as the message stayed.
     */
    @Test
    fun `a finished job reports at the top and leaves the primary action at the bottom`() {
        seedFinishedJob()
        launch()

        compose.onNodeWithText("已生成").assertIsDisplayed()
        compose.onNodeWithText("查看").assertIsDisplayed()
        compose.onNodeWithText("生成图片").assertIsDisplayed()
    }

    @Test
    fun `the finished strip withdraws by itself`() {
        seedFinishedJob()
        launch()
        compose.onNodeWithText("已生成").assertIsDisplayed()

        // No 关闭 to hunt for: it goes away on its own.
        compose.mainClock.advanceTimeBy(11_000)
        compose.waitForIdle()

        compose.onNodeWithText("已生成").assertDoesNotExist()
    }

    @Test
    fun `only the two scenarios are offered`() {
        launch()
        compose.onNodeWithText("写一句话出图").assertIsDisplayed()
        compose.onNodeWithText("拿一张图精修").assertIsDisplayed()
        compose.onNodeWithText("多图合成").assertDoesNotExist()
    }

    @Test
    fun `the primary action says what is still missing`() {
        launch()
        // Text mode with an empty description: the reason is shown before the tap,
        // so the button is never a silent dead end.
        compose.onNodeWithText("先写一句描述").assertIsDisplayed()
        compose.onNodeWithText("生成图片").assertIsDisplayed()
    }

    @Test
    fun `switching to retouch asks for one photo and one sentence`() {
        launch()
        compose.onNodeWithText("拿一张图精修").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("① 要修改的这张图").assertIsDisplayed()
        compose.onNodeWithText("先选一张图").assertIsDisplayed()
        compose.onNodeWithText("② 想让这张图怎么变").assertIsDisplayed()
        // The bottom bar clips this line at one row, so it says the one thing it can: what is
        // missing. The way to the other scene is what the workbench's own switch is for.
        compose.onNodeWithText("还差一张图").assertIsDisplayed()
        compose.onNodeWithText("开始精修").assertIsDisplayed()
    }

    @Test
    fun `retouch has no treatment sheet and no direct-mode switch`() {
        launch()
        compose.onNodeWithText("拿一张图精修").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("要做什么").assertDoesNotExist()
        compose.onNodeWithText("直发模式").assertDoesNotExist()
        // 文生图's template switch belongs to the other card.
        compose.onNodeWithText("按模板填").assertDoesNotExist()
    }

    @Test
    fun `the text card still offers the template switch`() {
        launch()
        compose.onNodeWithText("按模板填").assertIsDisplayed()
        compose.onNodeWithText("写一句描述").assertIsDisplayed()
    }

    @Test
    fun `settings screen exposes the one service address`() {
        launch()
        compose.onNodeWithContentDescription("设置").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("模型服务").assertIsDisplayed()
        // The configuration file both ends read lives on this screen too, next to the QR
        // pairing that only carries addresses.
        compose.onNodeWithText("配置导出 / 导入").assertIsDisplayed()
        compose.onNodeWithText("导出配置文件").assertIsDisplayed()
        compose.onNodeWithText("从文件导入").assertIsDisplayed()
        // The main area asks for one 电脑地址 now; the per-service addresses and the
        // mode switch live behind 高级, so the assertion has to open it first. Both are
        // scrolled to: the service card above them pushed the page down.
        compose.onNodeWithText("电脑地址").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("高级").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("队列地址").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("同步").assertExists()
        // The prompt assistant is gone, and its address/model fields went with it.
        compose.onNodeWithText("提示词服务地址").assertDoesNotExist()
        compose.onNodeWithText("模型名（一般不用改）").assertDoesNotExist()
        compose.onNodeWithText("保存并生效").performScrollTo().assertIsDisplayed()
    }

    // ------------------------------------------------------- the two services (2.3)

    /**
     * The switch belongs on the workbench, because it changes what the button will produce.
     * One label and two capsules on a single line, and the choice is written through — there
     * is no 保存 on this page, so a switch that only lived in the screen would look like it
     * worked and then be gone.
     */
    @Test
    fun `the workbench offers the two services and writes the choice down`() {
        val vm = launch()

        compose.onNodeWithText("图像服务").assertIsDisplayed()
        // One capsule per service, short name only: the full model name lives on the settings
        // page, where the status row has room for it.
        compose.onNodeWithText("H3").assertExists()
        compose.onNodeWithText("Qwen").assertExists()
        // One sentence, not a feature list: the difference that shows up at submit time.
        compose.onNodeWithText("一次最多 2 张，队列或同步都行。").assertExists()

        compose.onNodeWithText("Qwen").performClick()
        compose.waitForIdle()

        assertEquals("written straight through", ImageProvider.QWEN, vm.settings.provider)
        compose.onNodeWithText("一次只出 1 张，只走队列（Qwen 没有同步）。").assertExists()
        assertEquals("one picture per request on Qwen", 1, vm.maxBatchCount())
    }

    /**
     * Qwen-Image-2.1 answers `progress.percent: null` on purpose and reports how long the
     * model has been working. Printing "约 0%" — or "约 null%" — was the interface inventing a
     * number it never had.
     */
    @Test
    fun `a running job that reports no percentage says how long it has been working`() {
        val vm = model()
        JobRegistry.start("t-run", "生成 · 1 张", 1, provider = ImageProvider.QWEN)
        JobRegistry.submitted("t-run", "job-run")
        JobRegistry.stage("t-run", JobRegistry.Stage.RUNNING, percent = null, modelSeconds = 105)
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()

        // One progress line, not two: while the strip under the bar is up it carries the
        // numbers, and the chip in the title bar only says what state the job is in.
        compose.onNodeWithText("生成中").assertExists()
        compose.onNodeWithText("正在生成 · 已用 1 分 45 秒").assertExists()

        // 后台 folds the strip away; the chip takes the numbers over rather than losing them.
        compose.onNodeWithText("后台").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("正在生成 · 已用 1 分 45 秒").assertDoesNotExist()
        compose.onNodeWithText("生成中 已用 1 分 45 秒").assertExists()

        compose.onNodeWithText("生成中 已用 1 分 45 秒").performClick()
        compose.waitForIdle()

        // 任务 repeats the same line for the same job.
        compose.onNodeWithText("正在生成 · 已用 1 分 45 秒").assertExists()
    }

    @Test
    fun `a task row says which service it belongs to`() {
        val vm = model()
        JobRegistry.start("t-done", "生成 · 1 张", 1, provider = ImageProvider.QWEN)
        JobRegistry.submitted("t-done", "job-done")
        JobRegistry.finish("t-done", 1, listOf("20261208-1.png"))
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()

        compose.onNodeWithText("任务").performClick()
        compose.waitForIdle()

        // The service travels with the record, not with today's setting.
        compose.onNodeWithText("已完成").assertExists()
        compose.onNodeWithText("Qwen").assertExists()
    }

    @Test
    fun `a result card carries its service and the size the service reported`() {
        val gallery = GalleryStore(File(RuntimeEnvironment.getApplication().filesDir, "gallery"))
            .also { it.ensureDir() }
        gallery.save(
            baseName = "q-1",
            pngBytes = ByteArray(24),
            prompt = "海边的日落",
            note = "日落",
            seed = 7L,
            width = 1024,
            height = 768,
            seconds = 30.0,
            revisedPrompt = "",
            referenceBytes = emptyList(),
            keepReferenceCopies = false,
            provider = ImageProvider.QWEN,
            actualSize = "1024x768",
        )
        launch()

        compose.onNodeWithText("全部 ›").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("Qwen").assertExists()
        // The size the service said it produced, not a blank and not 0×0.
        compose.onNodeWithText("1024×768", substring = true).assertExists()
    }

    // ------------------------------------------------------------- settings (2.3)

    @Test
    fun `settings chooses the service and remembers its queue address`() {
        val vm = launch()
        compose.onNodeWithContentDescription("设置").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("图像服务").assertExists()
        compose.onNodeWithText("Qwen 队列地址").assertExists()
        // The second queue's own default, so a fresh install shows what it will talk to.
        compose.onNodeWithText("http://127.0.0.1:9745").assertExists()

        compose.onNodeWithText("Qwen").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("保存并生效").performScrollTo().performClick()
        compose.waitForIdle()

        assertEquals(ImageProvider.QWEN, vm.settings.provider)
        assertEquals(Settings.DEFAULT_QWEN_URL, vm.settings.imageQwenBaseUrl)
    }

    @Test
    fun `with Qwen selected the queue and direct modes are greyed out`() {
        SettingsStore(RuntimeEnvironment.getApplication().filesDir)
            .save(Settings(imageProvider = ImageProvider.QWEN))
        val vm = launch()
        compose.onNodeWithContentDescription("设置").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("高级").performScrollTo().performClick()
        compose.waitForIdle()

        // Not an error and not a refusal: the note says why the two capsules cannot apply.
        compose.onNodeWithText("Qwen 只走队列：这两个选项对 Qwen 不起作用，出图一律排队；你原来的设置不会被改。")
            .performScrollTo()
            .assertIsDisplayed()

        // Greyed means inert: a tap writes nothing and does not become the choice.
        compose.onNodeWithText("同步").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("保存并生效").performScrollTo().performClick()
        compose.waitForIdle()

        assertEquals("the stored mode is left exactly as it was", Settings.MODE_QUEUE, vm.settings.imageApiMode)
        assertEquals(ImageProvider.QWEN, vm.settings.provider)
    }

    @Test
    fun `the export card speaks about eight settings and two versions`() {
        launch()
        compose.onNodeWithContentDescription("设置").performClick()
        compose.waitForIdle()

        compose.onNodeWithText(
            "导入是整体替换：本机这 8 项出图设置与常用提示词（每条最多两版）会被文件里的顶掉，换完不能撤回。",
        ).assertExists()
    }

    /**
     * The import preview, as lines. The dialog itself needs a picked file, which a JVM test
     * cannot open, so the list it renders is checked on its own: every fact the user is
     * asked to accept before the whole configuration is replaced.
     */
    @Test
    fun `the import preview names the service and the second queue`() {
        val preview = ImportedConfig(
            settings = Settings(
                imageProvider = ImageProvider.QWEN,
                imageQwenBaseUrl = "http://10.0.0.9:9745",
            ),
            favorites = emptyList(),
            truncated = 2,
            exportedAt = "2026-12-08T12:00:00.000Z",
            source = "dsh",
        )

        val lines = configPreviewLines(preview)

        assertTrue(lines.contains("图像服务：Qwen-Image-2.1"))
        assertTrue(lines.contains("Qwen 队列地址：http://10.0.0.9:9745"))
        assertTrue("the count is entries, not versions", lines.any { it.startsWith("常用提示词：0 条") })
        assertTrue("a cut list says so", lines.any { it.contains("其余 2 条超过上限") })
        assertEquals("one line per fact, and the second queue is one of them", 6, lines.size)
    }
}
