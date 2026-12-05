package dev.haljk.glow.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * The copies a 精修 takes at submit time.
 *
 * A retouch runs for minutes, so the process can die before the picture arrives. The picker
 * grant does not survive that, which is why the originals have to be copied while the job is
 * being submitted — otherwise the result is stored with no original and the comparison view
 * has nothing to show. These tests pin the two halves of that mechanism.
 */
class SubmitCopiesTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun record(id: String) = TaskRecord(
        id = id,
        createdAt = 1L,
        updatedAt = 1L,
        status = TaskRecord.STATUS_RUNNING,
        isEdit = true,
        scenario = "retouch",
    )

    @Test
    fun `copies taken at submit are readable back by task id`() {
        val dir = temp.newFolder("tasks")
        val store = TaskStore(dir)
        store.upsert(record("t-1"))

        val names = store.saveReferences("t-1", listOf(byteArrayOf(1, 2, 3)))
        store.update("t-1") { it.copy(referenceFiles = names) }

        val files = store.referenceFiles("t-1")
        assertEquals(1, files.size)
        assertTrue("the bytes are really on disk", File(dir, "t-1/ref-1.png").isFile)
        assertEquals(byteArrayOf(1, 2, 3).toList(), files.single().readBytes().toList())
    }

    @Test
    fun `a copy the record never learned about is still found by position`() {
        // The submit-time write and the record update are two steps. If the second one is
        // lost, the file is still there — and `referenceFile(id, 0)` is what the viewer
        // falls back to, so a lost bookkeeping line must not hide the picture.
        val dir = temp.newFolder("orphan")
        val store = TaskStore(dir)
        store.upsert(record("t-2"))
        store.saveReferences("t-2", listOf(byteArrayOf(9)))

        val byPosition = store.referenceFile("t-2", 0)
        assertTrue("position lookup ignores the record", byPosition.isFile)
    }

    @Test
    fun `the gallery copy carries the actual result name`() {
        // Same stem for image and copies: a result that stepped to `-2` must not leave its
        // original under the name the first one already owns.
        val dir = temp.newFolder("gallery")
        val store = GalleryStore(dir).also { it.ensureDir() }
        store.save("same", pngBytes(), "p", "n", 1L, 64, 64, 1.0, "", listOf(pngBytes()), keepReferenceCopies = true)
        val second = store.save("same", pngBytes(), "p", "n", 1L, 64, 64, 1.0, "", listOf(pngBytes()), keepReferenceCopies = true)

        assertEquals("same-2.png", second.name)
        assertEquals(listOf("same-2.ref-1.png"), second.refFiles)
        assertTrue(File(dir, "same-2.ref-1.png").isFile)
        assertTrue("the first result keeps its own copy", File(dir, "same.ref-1.png").isFile)
    }

    private fun pngBytes(): ByteArray = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
        0, 0, 0, 64, 0, 0, 0, 64, 8, 6, 0, 0, 0,
    )
}
