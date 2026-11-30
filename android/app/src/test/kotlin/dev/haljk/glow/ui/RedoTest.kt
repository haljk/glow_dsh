package dev.haljk.glow.ui

import android.app.Application
import dev.haljk.glow.core.AspectRatio
import dev.haljk.glow.core.Density
import dev.haljk.glow.core.Role
import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.data.GalleryStore
import dev.haljk.glow.data.ResultScenario
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * Bringing a finished result back into the next round.
 *
 * 按这张重做 has to restore every one of them at once — wording, size, seed, and the photos
 * with the jobs they were given — because a seed on its own reproduces nothing. 继续改这张
 * only has to put the picture in as material. Both are checked here against real files, so
 * the "copies are gone" branch is exercised too.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RedoTest {

    private fun app(): Application = RuntimeEnvironment.getApplication()

    private fun store(app: Application) = GalleryStore(File(app.filesDir, "gallery")).also { it.ensureDir() }

    /** A result written the way the service writes one. */
    private fun seedEdit(
        store: GalleryStore,
        name: String,
        keepCopies: Boolean = true,
    ): GalleryItem = store.save(
        baseName = name,
        pngBytes = ByteArray(24),
        prompt = "以 <Picture 1> 为主体……；另外，换成咖啡馆背景；除上述之外一切不变。",
        note = "换成咖啡馆背景",
        presetId = "bg-replace",
        seed = 12_345L,
        width = 896,
        height = 1216,
        seconds = 63.0,
        revisedPrompt = "",
        referenceBytes = listOf(ByteArray(24), ByteArray(24)),
        keepReferenceCopies = keepCopies,
        isEditResult = true,
        scenario = ResultScenario.RETOUCH,
        refRoles = listOf(Role.SUBJECT.id, Role.SCENE.id),
        verbatim = true,
    )

    private fun seedText(store: GalleryStore): GalleryItem = store.save(
        baseName = "b-1",
        pngBytes = ByteArray(24),
        prompt = "海边的日落，宽幅",
        note = "日落",
        presetId = "",
        seed = 777L,
        width = 1024,
        height = 1024,
        seconds = 40.0,
        revisedPrompt = "",
        referenceBytes = emptyList(),
        keepReferenceCopies = false,
        isEditResult = false,
        scenario = ResultScenario.TEXT,
    )

    @Test
    fun `redo puts back the wording, the size, the seed and the photos with their roles`() {
        val app = app()
        seedEdit(store(app), "a-1")
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "a-1.png" })

        vm.redoWith(item)

        assertEquals(Scenario.RETOUCH, vm.scenario)
        assertEquals("the user's own words, not the composed instruction", "换成咖啡馆背景", vm.prompt)
        assertEquals("12345", vm.seedText)
        assertEquals("bg-replace", vm.presetId)
        assertTrue("an edit result keeps following the photo", vm.autoSize)
        assertEquals(Density.NORMAL, vm.quality)
        assertTrue("the verbatim switch has to come back as it was", vm.settings.rawInstruction)
        assertEquals(2, vm.refs.size)
        assertEquals(Role.SUBJECT, vm.refs[0].role)
        assertEquals(Role.SCENE, vm.refs[1].role)
        assertTrue("the photos are handed back as local files", vm.refs.all { it.uri.startsWith("file://") })
        assertTrue("and they exist", vm.refs.all { File(java.net.URI(it.uri)).isFile })
    }

    @Test
    fun `redo of a text result restores the table row and the description`() {
        val app = app()
        seedText(store(app))
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "b-1.png" })

        vm.redoWith(item)

        assertEquals(Scenario.TEXT, vm.scenario)
        assertEquals("海边的日落，宽幅", vm.prompt)
        assertEquals("777", vm.seedText)
        assertEquals(AspectRatio.SQUARE, vm.ratio)
        assertEquals(Density.NORMAL, vm.quality)
        assertFalse("a text result does not follow a photo", vm.autoSize)
        assertTrue("nothing to restore as references", vm.refs.isEmpty())
    }

    @Test
    fun `redo with the copies gone says so and leaves the photos alone`() {
        val app = app()
        seedEdit(store(app), "c-1", keepCopies = false)
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "c-1.png" })

        vm.redoWith(item)

        assertTrue("no invented photos", vm.refs.isEmpty())
        assertTrue(
            "it has to say the photos need picking again, not pretend it worked",
            vm.message.orEmpty().contains("照片需要你重新选一次"),
        )
    }

    @Test
    fun `continue editing puts the picture in as the subject`() {
        val app = app()
        seedText(store(app))
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "b-1.png" })

        vm.continueEditing(item)

        assertEquals("using a result as material is an edit", Scenario.RETOUCH, vm.scenario)
        assertEquals(1, vm.refs.size)
        assertEquals(Role.SUBJECT, vm.refs.single().role)
        assertTrue(vm.refs.single().uri.startsWith("file://"))
        assertEquals("已作为素材加入，可以继续在这张图上改", vm.message)
    }
}
