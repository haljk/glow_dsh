package dev.haljk.glow.data

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * How many task records survive, and which ones.
 *
 * The directory used to grow with every generation, each record dragging its reference
 * copies along. The plugin version caps the same list; the two halves should stop growing
 * for the same reason. The one thing that must never be dropped is a task that has not
 * finished — its record and its originals are still being written.
 */
class TaskStoreLimitsTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun record(id: String, at: Long, status: String = TaskRecord.STATUS_DONE) = TaskRecord(
        id = id,
        createdAt = at,
        updatedAt = at,
        status = status,
    )

    @Test
    fun `the store keeps at most the newest records`() {
        val dir = temp.newFolder("tasks")
        val store = TaskStore(dir)
        val total = TaskStore.MAX_RECORDS + 5
        repeat(total) { index -> store.upsert(record("t-$index", at = 1_000L + index)) }

        val kept = store.list(limit = 1_000)
        assertEquals(TaskStore.MAX_RECORDS, kept.size)
        assertFalse("the oldest record has to be the one that goes", kept.any { it.id == "t-0" })
        assertTrue("the newest record has to still be there", kept.any { it.id == "t-${total - 1}" })
    }

    @Test
    fun `a record whose task is still running is never pruned`() {
        val dir = temp.newFolder("tasks-live")
        val store = TaskStore(dir)
        // The oldest slot belongs to a task that has not finished yet.
        store.upsert(record("t-live", at = 1L, status = TaskRecord.STATUS_RUNNING))
        repeat(TaskStore.MAX_RECORDS + 1) { index ->
            store.upsert(record("t-$index", at = 1_000L + index))
        }

        assertTrue("a running task is not history yet", store.find("t-live") != null)
    }

    @Test
    fun `clearing keeps the task that is still running`() {
        val dir = temp.newFolder("clear")
        val store = TaskStore(dir)
        store.upsert(record("t-old", at = 10L))
        store.upsert(record("t-live", at = 20L, status = TaskRecord.STATUS_QUEUED))
        val oldDir = File(dir, "t-old").apply { mkdirs() }
        File(oldDir, "ref-1.png").writeBytes(byteArrayOf(1, 2, 3))

        store.clear(keepId = "t-live")

        assertEquals(
            "only the record of the running task survives",
            listOf("t-live"),
            store.list(limit = 10).map { it.id },
        )
        assertFalse("its originals go with it", oldDir.exists())
    }

    @Test
    fun `a record keeps the round's roles, including ones an older build wrote`() {
        val dir = temp.newFolder("roles")
        // 2.0 dropped multi-picture edits, so a record can no longer be written with a second
        // role — but records written before that still say so, and they must not lose it.
        TaskStore(dir).upsert(
            record("t-1", at = 1L).copy(
                isEdit = true,
                scenario = "combine",
                refRoles = listOf("subject", "scene"),
            ),
        )

        val reloaded = requireNotNull(TaskStore(dir).find("t-1"))
        assertEquals("an old record must not come back as the wrong scenario", "combine", reloaded.scenario)
        assertEquals(listOf("subject", "scene"), reloaded.refRoles)
    }

    @Test
    fun `clearing task records never reaches into the gallery`() {
        // 归档的图通常还没导出到系统相册，应用里那份就是唯一的一份。任务记录的清理只准
        // 动 tasks 目录，碰一次 gallery 就等于把作品删了。
        val root = temp.newFolder("root")
        val tasks = File(root, "tasks").apply { mkdirs() }
        val gallery = File(root, "gallery").apply { mkdirs() }
        val result = File(gallery, "20261130-1.png").apply { writeBytes(byteArrayOf(1, 2, 3)) }
        val sidecar = File(gallery, "20261130-1.json").apply { writeText("{}") }
        val store = TaskStore(tasks)
        store.upsert(record("t-1", at = 1L))

        store.clear()

        assertTrue("清空记录 must not reach the gallery", result.isFile)
        assertTrue("nor its sidecar", sidecar.isFile)
    }
}
