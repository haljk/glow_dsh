package dev.haljk.glow.data

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * A cancelled task is not a failed one.
 *
 * The queue reports a cancelled job in two ways: `status: canceled` (no error), or
 * `status: failed` with the service's own English wording ("Job was cancelled"). The app used
 * to turn both into 没成功 with that sentence on screen, which is why the phone showed four
 * red rows that looked like a broken app instead of four tasks the user stopped.
 */
class CancellationTest {

    @get:Rule
    val temp = TemporaryFolder()

    @After
    fun detach() {
        JobRegistry.jobs.value.forEach { JobRegistry.clear(it.id) }
        JobRegistry.forgetAll()
        JobRegistry.attach(TaskStore(temp.newFolder("after-test")))
    }

    // ---- the wording the queues actually use

    @Test
    fun `the service's English wording counts as a cancellation`() {
        assertTrue(CancellationText.isCanceled("Job was cancelled"))
        assertTrue(CancellationText.isCanceled("job canceled"))
        assertTrue(CancellationText.isCanceled("Upstream: request cancelled by client"))
    }

    @Test
    fun `a real failure is not mistaken for a cancellation`() {
        assertFalse(CancellationText.isCanceled("upstream transport error: [Errno 61] Connection refused"))
        assertFalse(CancellationText.isCanceled("这个组合等太久了"))
        assertFalse(CancellationText.isCanceled(""))
        assertFalse(CancellationText.isCanceled("   "))
    }

    // ---- the record the task page reads

    @Test
    fun `a cancelled job writes the cancelled status, not failed`() {
        val store = TaskStore(temp.newFolder("tasks"))
        JobRegistry.attach(store)
        JobRegistry.start("t-cancel", "精修 · 海边…", 1)

        JobRegistry.cancelled("t-cancel", "已取消")

        val record = store.find("t-cancel")
        assertEquals(TaskRecord.STATUS_CANCELLED, record?.status)
        assertEquals("已取消", record?.message)
        assertFalse(
            "a cancelled job is not running any more",
            JobRegistry.jobs.value.first { it.id == "t-cancel" }.isActive,
        )
    }

    @Test
    fun `a failed job still writes the failed status`() {
        val store = TaskStore(temp.newFolder("tasks-fail"))
        JobRegistry.attach(store)
        JobRegistry.start("t-fail", "生成 · 旧书店…", 1)

        JobRegistry.fail("t-fail", "这次没成功，换个描述再试一次")

        assertEquals(TaskRecord.STATUS_FAILED, store.find("t-fail")?.status)
    }
}
