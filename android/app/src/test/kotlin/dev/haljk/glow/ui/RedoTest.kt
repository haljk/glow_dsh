package dev.haljk.glow.ui

import android.app.Application
import dev.haljk.glow.core.AspectRatio
import dev.haljk.glow.core.Density
import dev.haljk.glow.core.Role
import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.data.GalleryStore
import dev.haljk.glow.data.JobRequest
import dev.haljk.glow.data.ResultScenario
import dev.haljk.glow.data.TaskRecord
import dev.haljk.glow.data.TaskStore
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
 * 按这张重做 restores the wording, the size and the picture. The seed deliberately stays
 * empty (DSH §9.2): carrying it would faithfully draw the rejected picture again.
 * 继续改这张 only has to put the picture in as material. Both are checked here against real
 * files, so the "copy is gone" branch is exercised too.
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
        prompt = "换成咖啡馆背景",
        note = "换成咖啡馆背景",
        seed = 12_345L,
        width = 896,
        height = 1216,
        seconds = 63.0,
        revisedPrompt = "",
        referenceBytes = listOf(ByteArray(24)),
        keepReferenceCopies = keepCopies,
        isEditResult = true,
        scenario = ResultScenario.RETOUCH,
        refRoles = listOf(Role.SUBJECT.id),
    )

    private fun seedText(store: GalleryStore): GalleryItem = store.save(
        baseName = "b-1",
        pngBytes = ByteArray(24),
        prompt = "海边的日落，宽幅",
        note = "日落",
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
    fun `redo puts back the wording, the size and the picture, but not the seed`() {
        val app = app()
        seedEdit(store(app), "a-1")
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "a-1.png" })

        vm.redoWith(item)

        assertEquals(Scenario.RETOUCH, vm.scenario)
        assertEquals("the user's own words, not a composed instruction", "换成咖啡馆背景", vm.prompt)
        assertEquals("a redo must not replay the rejected picture", "", vm.seedText)
        assertTrue("an edit result keeps following the photo", vm.autoSize)
        assertEquals(Density.NORMAL, vm.quality)
        assertEquals(1, vm.refs.size)
        assertEquals(Role.SUBJECT, vm.refs[0].role)
        assertTrue("the photo is handed back as a local file", vm.refs[0].uri.startsWith("file://"))
        assertTrue("and it exists", File(java.net.URI(vm.refs[0].uri)).isFile)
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
        assertEquals("", vm.seedText)
        assertEquals(AspectRatio.SQUARE, vm.ratio)
        assertEquals(Density.NORMAL, vm.quality)
        assertFalse("a text result does not follow a photo", vm.autoSize)
        assertTrue("nothing to restore as references", vm.refs.isEmpty())
    }

    @Test
    fun `redo with no copy in hand says so and leaves the attached photo alone`() {
        val app = app()
        seedEdit(store(app), "c-1", keepCopies = false)
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        vm.pickRef(listOf("content://what-the-user-picked"))
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "c-1.png" })

        vm.redoWith(item)

        assertEquals("the user's own photo must survive a failed restore", 1, vm.refs.size)
        assertEquals("content://what-the-user-picked", vm.refs.single().uri)
        assertTrue(
            "it has to say the photo needs picking again, not pretend it worked",
            vm.message.orEmpty().contains("照片需要你重新选一次"),
        )
    }

    @Test
    fun `redo reports a copy the new rule leaves out`() {
        val app = app()
        // An old 合成-style result: two copies on disk, but 精修 takes one.
        val store = store(app)
        store.save(
            baseName = "d-1",
            pngBytes = ByteArray(24),
            prompt = "把图1的人放进图2的街道",
            note = "把图1的人放进图2的街道",
            seed = 1L,
            width = 896,
            height = 1216,
            seconds = 1.0,
            revisedPrompt = "",
            referenceBytes = listOf(ByteArray(24), ByteArray(24)),
            keepReferenceCopies = true,
            isEditResult = true,
            scenario = "combine",
            refRoles = listOf(Role.SUBJECT.id, Role.SCENE.id),
        )
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "d-1.png" })
        assertEquals(2, item.refFiles.size)

        vm.redoWith(item)

        assertEquals("only one picture comes back", 1, vm.refs.size)
        assertEquals(Role.SUBJECT, vm.refs.single().role)
        assertEquals(
            "已把当时的要求、参考图、尺寸填回来（编号不沿用）；另外 1 张没填回来（精修只用一张图）",
            vm.message,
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
        assertEquals("已作为素材加入，可以在这张图上改", vm.message)
    }

    @Test
    fun `continue editing replaces the photo already in hand`() {
        val app = app()
        seedText(store(app))
        val vm = GlowViewModel(app)
        vm.refreshGallery()
        vm.pickRef(listOf("content://what-the-user-picked"))
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "b-1.png" })

        vm.continueEditing(item)

        assertEquals("still one picture", 1, vm.refs.size)
        assertTrue(vm.refs.single().uri.startsWith("file://"))
        assertEquals("已换成这张图，可以继续改", vm.message)
    }

    @Test
    fun `a missing copy falls back to the one kept with the task`() {
        val app = app()
        val item0 = seedEdit(store(app), "e-1")
        // The task that produced it, with its own copy taken at submit time.
        val tasks = TaskStore(File(app.filesDir, "tasks"))
        tasks.upsert(
            TaskRecord(
                id = "t-1",
                remoteId = "job-1",
                createdAt = 1L,
                updatedAt = 1L,
                status = TaskRecord.STATUS_DONE,
                resultNames = listOf(item0.name),
                isEdit = true,
                refRoles = listOf(Role.SUBJECT.id),
            ),
        )
        val taskDir = File(File(app.filesDir, "tasks"), "t-1").apply { mkdirs() }
        File(taskDir, "ref-1.png").writeBytes(ByteArray(24))

        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "e-1.png" })
        // The gallery copy is gone; the task kept the same photo by position.
        item.refFiles.forEach {
            val copy = File(File(app.filesDir, "gallery"), it)
            assertTrue("the copy should exist before we delete it: ${copy.path}", copy.isFile)
            assertTrue("could not delete ${copy.path}", copy.delete())
        }

        vm.redoWith(item)

        assertEquals(1, vm.refs.size)
        assertTrue(
            // Percent-encoded and backslash-separated on Windows: compare a normalised path
            // rather than the raw URI string.
            "the copy comes from the task directory, got ${vm.refs.map { it.uri }}",
            java.net.URI(vm.refs[0].uri).path.replace('\\', '/').contains("/tasks/t-1/"),
        )
        assertEquals(Role.SUBJECT, vm.refs[0].role)
    }

    @Test
    fun `the role comes back from the task record when the result kept no copy`() {
        val app = app()
        // A result whose copy was never kept (「保留参考图副本」 off).
        val item0 = store(app).save(
            baseName = "f-1",
            pngBytes = ByteArray(24),
            prompt = "p",
            note = "n",
            seed = 1L,
            width = 1024,
            height = 1024,
            seconds = 1.0,
            revisedPrompt = "",
            referenceBytes = listOf(ByteArray(24)),
            keepReferenceCopies = false,
            isEditResult = true,
            scenario = ResultScenario.RETOUCH,
            refRoles = listOf(Role.OUTFIT.id),
        )
        val tasks = TaskStore(File(app.filesDir, "tasks"))
        tasks.upsert(
            TaskRecord(
                id = "t-2",
                createdAt = 1L,
                updatedAt = 1L,
                status = TaskRecord.STATUS_DONE,
                resultNames = listOf(item0.name),
                isEdit = true,
                scenario = ResultScenario.RETOUCH,
                refRoles = listOf(Role.OUTFIT.id),
                referenceFiles = listOf("ref-1.png"),
            ),
        )
        val taskDir = File(File(app.filesDir, "tasks"), "t-2").apply { mkdirs() }
        File(taskDir, "ref-1.png").writeBytes(ByteArray(24))

        val vm = GlowViewModel(app)
        vm.refreshGallery()
        val item = requireNotNull(vm.activeItems.firstOrNull { it.name == "f-1.png" })

        vm.redoWith(item)

        assertEquals(Scenario.RETOUCH, vm.scenario)
        assertEquals(1, vm.refs.size)
        assertEquals("the role comes from the record, not from a default", Role.OUTFIT, vm.refs[0].role)
    }

    @Test
    fun `a request carries its round's conditions through the intent json`() {
        val request = JobRequest(
            mode = JobRequest.MODE_EDIT,
            prompt = "换成咖啡馆背景",
            note = "换成咖啡馆背景",
            size = "896x1216",
            seed = 12_345L,
            count = 1,
            referenceUris = listOf("file:///data/user/0/dev.haljk.glow/files/gallery/a-1.ref-1.png"),
            summary = "精修 · 1 张",
            scenario = ResultScenario.RETOUCH,
            refRoles = listOf(Role.SUBJECT.id),
        )

        assertEquals(request, JobRequest.fromJson(request.toJson()))
    }
}
