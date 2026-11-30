package dev.haljk.glow.ui

import android.app.Application
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * 查看 on a finished task.
 *
 * The button resolved its file name against the un-archived list only, so once a result
 * had been archived the tap did nothing whatsoever: no viewer, no message, no way to tell
 * whether the button was even wired. These three cases pin the ways in.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OpenResultTest {

    private fun app(): Application = RuntimeEnvironment.getApplication()

    /** A minimal result on disk: the viewer only needs the file to exist. */
    private fun seed(app: Application, name: String, archived: Boolean) {
        val dir = File(app.filesDir, "gallery").apply { mkdirs() }
        File(dir, name).writeBytes(ByteArray(24))
        File(dir, name.removeSuffix(".png") + ".json").writeText(
            """{"prompt":"一句描述","archived":$archived,"isEdit":false}""",
        )
    }

    @Test
    fun `a finished task opens its result even after the picture was archived`() {
        val app = app()
        seed(app, "20261130-101500-1.png", archived = true)
        val vm = GlowViewModel(app)
        vm.refreshGallery()

        assertEquals("an archived result is not in the workbench list", 0, vm.activeItems.size)
        assertEquals(1, vm.archivedItems.size)

        vm.openResult("20261130-101500-1.png")

        assertEquals("20261130-101500-1.png", vm.viewing?.name)
    }

    @Test
    fun `a result the screen has not listed yet still opens from disk`() {
        val app = app()
        seed(app, "20261130-101501-2.png", archived = false)
        val vm = GlowViewModel(app)
        // Deliberately no refreshGallery: a task record can outlive the list snapshot.

        vm.openResult("20261130-101501-2.png")

        assertEquals("20261130-101501-2.png", vm.viewing?.name)
    }

    @Test
    fun `a result that is gone says so instead of doing nothing`() {
        val app = app()
        val vm = GlowViewModel(app)

        vm.openResult("20261130-999999-9.png")

        assertNull(vm.viewing)
        assertEquals("这张图已经不在了", vm.message)
    }
}
