package dev.haljk.glow.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import dev.haljk.glow.data.Favorite
import dev.haljk.glow.data.FavoriteStore
import dev.haljk.glow.data.GalleryStore
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.ImportedConfig
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.data.ResultScenario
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
 * Covers the creation home and its subpages as they were approved in the redesign, plus
 * the existing settings / task / library pages that the stream-lined home still links to.
 * The emulator gate repeats the on-device pass separately.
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

    private fun openMore() {
        compose.onNodeWithContentDescription("更多选项").performClick()
        compose.waitForIdle()
    }

    private fun openSettings() {
        openMore()
        compose.onNodeWithText("图像服务与地址").performClick()
        compose.waitForIdle()
    }

    private fun openTextPage() {
        compose.onNodeWithText("没有照片？写一句话出图").performClick()
        compose.waitForIdle()
    }

    private fun saveResult(
        baseName: String,
        provider: String = ImageProvider.H3,
        note: String = "傍晚的湖面木船",
        referenceBytes: List<ByteArray> = emptyList(),
        keepReferenceCopies: Boolean = false,
        isEdit: Boolean = false,
        scenario: String = ResultScenario.TEXT,
        width: Int = 1536,
        height: Int = 1024,
        actualSize: String = "1536x1024",
    ) = GalleryStore(File(RuntimeEnvironment.getApplication().filesDir, "gallery"))
        .also { it.ensureDir() }
        .save(
            baseName = baseName,
            pngBytes = ByteArray(24),
            prompt = "把城市天际线换成碧绿海滩",
            note = note,
            seed = 7L,
            width = width,
            height = height,
            seconds = 20.0,
            revisedPrompt = "",
            referenceBytes = referenceBytes,
            keepReferenceCopies = keepReferenceCopies,
            isEditResult = isEdit,
            scenario = scenario,
            provider = provider,
            actualSize = actualSize,
        )

    // ------------------------------------------------------------- the new home

    @Test
    fun `the home is the creation path and nothing else`() {
        launch()
        compose.onNodeWithText("阁楼").assertIsDisplayed()
        compose.onNodeWithText("选一张照片").assertIsDisplayed()
        compose.onNodeWithText("想让这张图怎么变？").assertIsDisplayed()
        compose.onNodeWithText("开始修图").assertIsDisplayed()
        compose.onNodeWithText("创作").assertIsDisplayed()
        compose.onNodeWithText("作品").assertIsDisplayed()
        compose.onNodeWithText("任务").assertIsDisplayed()

        // The old workbench's controls moved behind 更多选项 or to their own pages.
        listOf(
            "拿一张图精修",
            "写一句话出图",
            "按模板填",
            "图像服务",
            "处理方式",
            "直发模式",
            "全部作品",
        ).forEach { compose.onNodeWithText(it).assertDoesNotExist() }
    }

    @Test
    fun `the primary action says what is still missing`() {
        launch()
        // Retouch mode with no photo and no sentence: the reason is shown before the tap,
        // so the button is never a silent dead end.
        compose.onNodeWithText("先选一张照片，再写一句想让这张图怎么变").assertIsDisplayed()
        compose.onNodeWithText("开始修图").assertIsDisplayed().assertIsNotEnabled()
    }

    @Test
    fun `more carries the entries that used to crowd the home`() {
        launch()
        openMore()
        compose.onNodeWithText("更多选项").assertIsDisplayed()
        listOf(
            "输出设置 · 写一句话",
            "输出比例 · 精修",
            "图像服务与地址",
            "常用提示词",
            "把当前这句话存为常用",
            "看会发送什么",
            "按模板填",
            "加点风格",
        ).forEach { compose.onNodeWithText(it).assertExists() }

        // 更多 is a page with a way back, not a dead end.
        compose.onNodeWithContentDescription("返回").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("开始修图").assertIsDisplayed()
    }

    @Test
    fun `the write page carries the template, style and preview entries`() {
        launch()
        openTextPage()
        compose.onNodeWithText("写一句话出图").assertIsDisplayed()
        compose.onNodeWithText("想画什么？").assertIsDisplayed()
        compose.onNodeWithText("用模板填").assertIsDisplayed()
        compose.onNodeWithText("加点风格").assertIsDisplayed()
        compose.onNodeWithText("看会发送什么").assertIsDisplayed()
        compose.onNodeWithText("生成图片").assertIsDisplayed()
        // The template switch belongs to the write page, not the photo home.
        compose.onNodeWithText("按模板填").assertDoesNotExist()

        compose.onNodeWithText("用模板填").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("按模板填").assertIsDisplayed()
        compose.onNodeWithText("主角").assertExists()
        compose.onNodeWithText("生成图片").assertIsDisplayed()
    }

    // --------------------------------------------------------- progress and result

    @Test
    fun `a running job leaves the home usable so the next retouch can be prepared`() {
        val vm = model()
        vm.pickRef(listOf("content://next-photo"))
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()

        JobRegistry.start("t-run", "精修 · 1 张", 1)
        JobRegistry.submitted("t-run", "job-run")
        JobRegistry.stage("t-run", JobRegistry.Stage.RUNNING, percent = 65)
        compose.waitForIdle()

        // Progress is still visible, but it no longer replaces the button or locks the page:
        // the server queues jobs, so the next retouch must be preparable right away.
        compose.onNodeWithText("正在修图 · 65%").assertExists()
        compose.onNodeWithText("开始修图").assertExists().assertIsNotEnabled()
        compose.onNodeWithText("换一张").assertExists()
        compose.onNodeWithText("常用").assertExists()
        compose.onNodeWithText("没有照片？写一句话出图").assertExists()

        compose.onNode(hasSetTextAction()).assertIsEnabled().performTextInput("再改成海边")
        compose.waitForIdle()
        // With the photo and a sentence, the next retouch is ready to submit while the first runs.
        compose.onNodeWithText("开始修图").assertIsEnabled()
        compose.onNodeWithText("正在修图 · 65%").assertExists()
    }

    @Test
    fun `a running job leaves the write and template pages usable for the next picture`() {
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        openTextPage()
        compose.onNode(hasSetTextAction()).performTextInput("第一张的描述")
        compose.waitForIdle()

        JobRegistry.start("t-run-text", "生成 · 1 张", 1)
        JobRegistry.submitted("t-run-text", "job-run-text")
        JobRegistry.stage("t-run-text", JobRegistry.Stage.RUNNING, percent = 65)
        compose.waitForIdle()

        compose.onNodeWithText("正在生成 · 65%").assertExists()
        compose.onNodeWithText("生成图片").assertExists().assertIsEnabled()
        compose.onNodeWithText("用模板填").assertExists()
        compose.onNodeWithText("存为常用").assertExists()
        compose.onNode(hasSetTextAction()).assertIsEnabled().performTextInput("，再加一只船")
        compose.waitForIdle()
        compose.onNodeWithText("生成图片").assertIsEnabled()

        // A second running job is counted on the progress block, not hidden.
        JobRegistry.start("t-run-text-2", "生成 · 1 张", 1)
        JobRegistry.submitted("t-run-text-2", "job-run-text-2")
        compose.waitForIdle()
        compose.onNodeWithText("另有 1 个任务在排队或生成").assertExists()

        compose.onNodeWithText("用模板填").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("按模板填").assertExists()
        compose.onNodeWithText("生成图片").assertExists().assertIsEnabled()
    }

    @Test
    fun `a finished job does not take over while the next draft is being edited`() {
        val item = saveResult("done-while-composing")
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        openTextPage()
        compose.onNode(hasSetTextAction()).performTextInput("下一张：秋天的湖面")
        compose.waitForIdle()

        JobRegistry.start("t-next", "生成 · 1 张", 1)
        JobRegistry.submitted("t-next", "job-next")
        compose.waitForIdle()
        // The user keeps writing the next picture while the previous one is still running.
        compose.onNode(hasSetTextAction()).performTextInput("，再加一点薄雾")
        compose.waitForIdle()
        JobRegistry.finish("t-next", 1, listOf(item.name))
        compose.waitForIdle()

        // The result must not replace the draft that is being written.
        compose.onNodeWithText("写一句话出图").assertExists()
        compose.onNodeWithText("存到相册").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).assertIsEnabled()
    }

    @Test
    fun `a Qwen job that reports no percentage says how long it has worked`() {
        val vm = model()
        JobRegistry.start("t-qwen", "生成 · 1 张", 1, provider = ImageProvider.QWEN)
        JobRegistry.submitted("t-qwen", "job-qwen")
        JobRegistry.stage("t-qwen", JobRegistry.Stage.RUNNING, percent = null, modelSeconds = 105)
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()

        // Never "0%" for a service that does not report progress: elapsed time is the truth.
        compose.onNodeWithText("正在生成 · 已用 1 分 45 秒").assertExists()
    }

    @Test
    fun `a finished job shows a prompt whose 查看 action opens the works detail`() {
        val item = saveResult("done-text")
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()

        JobRegistry.start("t-done", "生成 · 1 张", 1)
        JobRegistry.submitted("t-done", "job-done")
        JobRegistry.finish("t-done", 1, listOf(item.name))
        compose.waitForIdle()

        // 不自动截图/打开任何结果页：只在底部提示条里给「刚才那张已经好了」+「查看」。
        compose.onNodeWithText("刚才那张已经好了").assertExists()
        compose.onNodeWithText("查看").assertExists()
        compose.onNodeWithText("按这张重做").assertDoesNotExist()
        compose.onNodeWithText("再改一张").assertDoesNotExist()
        compose.onNodeWithText("再写一张").assertDoesNotExist()
        compose.onNodeWithText("看这张大图").assertDoesNotExist()

        // 点提示里的「查看」→ 唯一作品详情（查看/对比）页。
        compose.onNodeWithText("查看").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("按这张重做").assertExists()
        compose.onNodeWithText("继续改这张").assertExists()
        compose.onNodeWithText("归档").assertExists()
        compose.onNodeWithText("删除").assertExists()
        compose.onNodeWithText("再改一张").assertDoesNotExist()
        compose.onNodeWithText("再写一张").assertDoesNotExist()
    }

    @Test
    fun `a finished edit job prompts 查看 and opens the works detail with compare controls`() {
        val item = saveResult(
            "done-edit",
            note = "把城市天际线换成碧绿海滩",
            referenceBytes = listOf(ByteArray(8)),
            keepReferenceCopies = true,
            isEdit = true,
            scenario = ResultScenario.RETOUCH,
        )
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()

        JobRegistry.start("t-edit", "精修 · 1 张", 1)
        JobRegistry.submitted("t-edit", "job-edit")
        JobRegistry.finish("t-edit", 1, listOf(item.name))
        compose.waitForIdle()

        // 先给提示、不自动打开；点「查看」才进唯一的作品详情。
        compose.onNodeWithText("刚才那张已经好了").assertExists()
        compose.onNodeWithText("按这张重做").assertDoesNotExist()
        compose.onNodeWithText("查看").performClick()
        compose.waitForIdle()

        // 保留的「作品详情」页：原图/结果切换 + 切换/并排/滑动 + 作品操作。
        compose.onAllNodesWithText("原图").onFirst().assertExists()
        compose.onAllNodesWithText("结果").onFirst().assertExists()
        listOf("切换", "并排", "滑动").forEach { compose.onNodeWithText(it).assertExists() }
        compose.onNodeWithText("按这张重做").assertExists()
        compose.onNodeWithText("继续改这张").assertExists()
        compose.onNodeWithText("存到相册").assertExists()
        compose.onNodeWithText("归档").assertExists()
        compose.onNodeWithText("删除").assertExists()
        // 被删掉的「结果」页上的两个动作不再出现。
        compose.onNodeWithText("再改一张").assertDoesNotExist()
        compose.onNodeWithText("看原图对比").assertDoesNotExist()

        compose.onNodeWithText("继续改这张").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("开始修图").assertExists()
        assertTrue("继续改这张 puts the result back on the photo home", vm.refs.isNotEmpty())
    }

    @Test
    fun `a finished job does not hijack another page`() {
        val item = saveResult("done-elsewhere")
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        openMore()

        JobRegistry.start("t-away", "生成 · 1 张", 1)
        JobRegistry.submitted("t-away", "job-away")
        JobRegistry.finish("t-away", 1, listOf(item.name))
        compose.waitForIdle()

        // The user was reading 更多选项: the result waits in 作品 instead of jumping the page.
        compose.onNodeWithText("更多选项").assertExists()
        compose.onNodeWithText("存到相册").assertDoesNotExist()
    }

    // ---------------------------------------------------- library and tasks tabs

    @Test
    fun `a task row says which service it belongs to`() {
        val vm = model()
        JobRegistry.start("t-done-row", "生成 · 1 张", 1, provider = ImageProvider.QWEN)
        JobRegistry.submitted("t-done-row", "job-done-row")
        JobRegistry.finish("t-done-row", 1, listOf("20261208-1.png"))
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
        saveResult("q-1", provider = ImageProvider.QWEN)
        launch()

        compose.onNodeWithText("作品").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("Qwen").assertExists()
        // The size the service said it produced, not a blank and not 0×0.
        compose.onNodeWithText("1536×1024", substring = true).assertExists()
    }

    @Test
    fun `the library flows as a two-column waterfall using each picture's own proportions`() {
        saveResult("masonry-wide", width = 1600, height = 800, actualSize = "1600x800")
        saveResult("masonry-square", width = 1024, height = 1024, actualSize = "1024x1024")
        saveResult("masonry-tall", width = 800, height = 1600, actualSize = "800x1600")
        val vm = launch()

        compose.onNodeWithText("作品").performClick()
        compose.waitForIdle()

        fun bounds(name: String) =
            compose.onNodeWithTag("gallery-tile-$name")
                .fetchSemanticsNode().boundsInRoot
        val wide = bounds("masonry-wide.png")
        val square = bounds("masonry-square.png")
        val tall = bounds("masonry-tall.png")
        val w = wide.width

        // 卡片高度跟着画面真实比例：2:1 横图是半个方卡高，1:1 是方卡，1:2 竖图是两倍高。
        // 旧实现恒用 1:1（窄图 0.72），三者高度会一样，这条断言就是专门拦它的。
        assertEquals("wide 2:1 card is half as tall as it is wide", w * 0.5f, wide.height, w * 0.04f)
        assertEquals("square 1:1 card is square", w, square.height, w * 0.04f)
        assertEquals("tall 1:2 card is twice as tall as it is wide", w * 2f, tall.height, w * 0.04f)
        assertTrue("all three heights differ", tall.height > square.height && square.height > wide.height)

        // 瀑布流而不是等行高网格：前两张并排起头，第三张接在较短那列下面，
        // 不会等较高那一列结束才出现（等行高网格的第三张 top 一定在 longBottom 之下）。
        val order = vm.activeItems.map { bounds(it.name) }
        assertEquals("the first two cards start on the same row", order[0].top, order[1].top, 2f)
        assertTrue("the first two cards sit in different columns", order[0].left != order[1].left)
        val shortBottom = minOf(order[0].bottom, order[1].bottom)
        val longBottom = maxOf(order[0].bottom, order[1].bottom)
        assertTrue("the third card waits for the shorter column", order[2].top > shortBottom)
        assertTrue("the third card does not wait for the taller column", order[2].top < longBottom)
    }

    // ------------------------------------------------------------- settings (2.3)

    @Test
    fun `the service switch is not on the creation home`() {
        launch()
        compose.onNodeWithText("图像服务").assertDoesNotExist()
        compose.onNodeWithText("一次最多 2 张，队列或同步都行。").assertDoesNotExist()

        openSettings()
        compose.onNodeWithText("图像服务").assertExists()
        compose.onNodeWithText("Qwen 队列地址").assertExists()
    }

    @Test
    fun `settings screen exposes the one service address`() {
        launch()
        openSettings()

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

    @Test
    fun `settings chooses the service and remembers its queue address`() {
        val vm = launch()
        openSettings()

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
        openSettings()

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
        assertEquals("the selected service still saves", ImageProvider.QWEN, vm.settings.provider)
    }

    @Test
    fun `the export card speaks about eight settings and two versions`() {
        launch()
        openSettings()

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

    // ------------------------------------------------- write-page favorites

    @Test
    fun `a write-page prompt can be saved into its own list from the page`() {
        val app = RuntimeEnvironment.getApplication()
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        openTextPage()

        compose.onNode(hasSetTextAction()).performTextInput("平静湖面上的木船和倒影")
        compose.waitForIdle()
        // 更多选项 hangs off the photo home; this link is how a 写一句话 sentence reaches
        // the 写一句话 shelf.
        compose.onNodeWithText("存为常用").performClick()
        compose.waitForIdle()

        compose.onNodeWithText("存进「写一句话」清单，现在 0/10 条。名字最多 40 字。").assertExists()
        compose.onNodeWithText("平静湖面上的木船和倒影").assertExists()
        compose.onNode(hasSetTextAction()).performTextInput("湖面木船")
        compose.waitForIdle()
        compose.onNodeWithText("保存").performClick()
        compose.waitForIdle()

        // Back on the write page, and the new name is now one of its chips.
        compose.onNodeWithText("写一句话出图").assertExists()
        compose.onNodeWithText("湖面木船").assertExists()
        val saved = FavoriteStore(app.filesDir).load().single()
        assertEquals(Favorite.MODE_TEXT, saved.mode)
        assertEquals("平静湖面上的木船和倒影", saved.version(ImageProvider.H3)?.text)
    }

    @Test
    fun `a rejected save stays on the form instead of leaving`() {
        val app = RuntimeEnvironment.getApplication()
        val store = FavoriteStore(app.filesDir)
        store.replaceAll(emptyList())
        (1..FavoriteStore.MAX).forEach {
            store.save(title = "已有$it", text = "旧句$it", mode = Favorite.MODE_TEXT, provider = ImageProvider.H3)
        }
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        openTextPage()

        compose.onNode(hasSetTextAction()).performTextInput("新的一句")
        compose.waitForIdle()
        compose.onNodeWithText("存为常用").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("存进「写一句话」清单，现在 10/10 条。名字最多 40 字。").assertExists()

        compose.onNode(hasSetTextAction()).performTextInput("新的名字")
        compose.waitForIdle()
        compose.onNodeWithText("保存").performClick()
        compose.waitForIdle()

        // The list is full and nothing was written: the page must not pretend it saved.
        compose.onNodeWithText("存进「写一句话」清单，现在 10/10 条。名字最多 40 字。").assertExists()
        assertEquals(10, store.load().size)
    }

    // ---------------------------------------------------- global failure snackbar

    @Test
    fun `a failed job shows its reason and retry on the tasks page`() {
        val vm = model()
        compose.setContent { GlowTheme { GlowApp(vm) } }
        compose.waitForIdle()
        compose.onNodeWithText("任务").performClick()
        compose.waitForIdle()

        JobRegistry.start("t-fail", "精修 · 1 张", 1)
        JobRegistry.submitted("t-fail", "job-fail")
        compose.waitForIdle()
        JobRegistry.fail("t-fail", "服务端 500")
        compose.waitForIdle()

        // The reason also sits on the task row; the snackbar adds the 重试 action, which is
        // the part that used to vanish on this page.
        compose.onAllNodesWithText("服务端 500").onFirst().assertExists()
        compose.onNodeWithText("重试").assertExists()
    }
}
