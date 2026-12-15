package dev.haljk.glow.data

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * The bookkeeping that used to lose finished images — and the queue that has to hold more
 * than one job.
 *
 * All of it is files and JSON, so it is checked here without a device.
 */
class RecoveryTest {

    @get:Rule
    val temp = TemporaryFolder()

    @After
    fun detach() {
        // The registry is a process-wide singleton; leaving jobs in it would leak into
        // whatever test class runs next in the same JVM.
        JobRegistry.jobs.value.forEach { JobRegistry.clear(it.id) }
        JobRegistry.forgetAll()
        JobRegistry.attach(TaskStore(temp.newFolder("after-test")))
    }

    // ---- the task id has to survive the process

    @Test
    fun `pending jobs keep their task ids across a restart, one file each`() {
        val dir = temp.newFolder("pending")
        val first = pending(id = "t-1", remoteId = "job-9f3a", startedAt = 1_700_000_000_000L)
        val second = pending(id = "t-2", remoteId = "job-1b2c", startedAt = 1_700_000_100_000L)

        val store = PendingJobStore(dir)
        assertTrue(store.save(first))
        assertTrue(store.save(second))

        // A new store object stands in for the next process: only the files carry over.
        val reloaded = PendingJobStore(dir).list()
        assertEquals("both tasks are still there", 2, reloaded.size)
        assertEquals(listOf("t-2", "t-1"), reloaded.map { it.id })
        assertEquals(second, reloaded.first())

        store.clear("t-2")
        assertEquals(listOf("t-1"), PendingJobStore(dir).list().map { it.id })
        assertEquals("clearing one must not take the other", "t-1", PendingJobStore(dir).list().single().id)
    }

    @Test
    fun `a legacy single pending file is migrated rather than forgotten`() {
        val dir = temp.newFolder("legacy")
        // Written by a build that could only remember one job.
        File(dir, "pending-job.json").writeText(
            """{"remoteId":"job-legacy","summary":"生成 · 旧任务","expected":1,"startedAt":5,
               "prompt":"p","note":"n","size":"1024x1024","seed":1,"isEdit":false,
               "idempotencyKey":"k","referenceUris":[],"scenario":"text","refRoles":[]}""",
        )

        val listed = PendingJobStore(dir).list()

        assertEquals(1, listed.size)
        assertEquals("job-legacy", listed.single().remoteId)
        assertFalse("the old file must not be read twice", File(dir, "pending-job.json").isFile)
    }

    // ---- several jobs, one record each

    @Test
    fun `two submissions both stay in the registry`() {
        val store = TaskStore(temp.newFolder("two"))
        JobRegistry.attach(store)

        JobRegistry.start("t-a", "生成 · 海边日落…", 1)
        JobRegistry.start("t-b", "生成 · 旧书店…", 1)

        assertEquals("the queue exists, so the second submit is not refused", 2, JobRegistry.jobs.value.size)
        assertEquals(2, JobRegistry.activeCount)
        assertEquals("the newest one is what the strip speaks about", "t-b", JobRegistry.current.value?.id)
        assertEquals(2, store.list().size)

        // Finishing one leaves the other alone.
        JobRegistry.finish("t-b", 1, listOf("b.png"))
        assertEquals(1, JobRegistry.activeCount)
        assertEquals("t-a", JobRegistry.current.value?.id)
    }

    @Test
    fun `a task waiting for retrieval keeps the task id, service and address a foreground re-pull needs`() {
        val store = TaskStore(temp.newFolder("foreground-repull"))
        JobRegistry.attach(store)
        val remote = "job-foreground"
        val provider = ImageProvider.QWEN
        val endpoint = "http://10.0.0.5:9745"
        JobRegistry.start(
            "t-fg",
            "生成 · 海边日落…",
            1,
            remoteId = remote,
            provider = provider,
            endpoint = endpoint,
        )
        JobRegistry.submitted("t-fg", remote)
        JobRegistry.unretrieved("t-fg", "现在连不上服务，任务还在服务端")

        val record = requireNotNull(store.find("t-fg"))
        assertEquals("the task id is what a re-pull asks the queue for", remote, record.remoteId)
        assertEquals("the task's own service, not today's setting", provider, record.provider)
        assertEquals("the task's own address, not today's setting", endpoint, record.endpoint)
        assertFalse("it is no longer being followed, so foreground may restart it", JobRegistry.snapshot("t-fg")!!.isActive)

        // The pending file written at submit time is still what a foreground re-pull reads,
        // and it still names the same task, service and address.
        val dir = temp.newFolder("pending-fg")
        val pendingStore = PendingJobStore(dir)
        val pending = pending(id = "t-fg", remoteId = remote, startedAt = 1L)
            .copy(provider = provider, endpoint = endpoint)
        assertTrue(pendingStore.save(pending))

        val reloaded = requireNotNull(PendingJobStore(dir).find("t-fg"))
        assertEquals(remote, reloaded.remoteId)
        assertEquals(provider, reloaded.provider)
        assertEquals(endpoint, reloaded.endpoint)
    }

    @Test
    fun `one service's history does not push the other service's task out of the list`() {
        JobRegistry.attach(TaskStore(temp.newFolder("per-service")))

        // A task waiting to be picked back up on the second queue, and it is the oldest entry
        // in the list — which is exactly the one a shared cap drops first.
        JobRegistry.start("qwen-1", "生成 · 一只橘猫…", 1, provider = ImageProvider.QWEN)
        JobRegistry.submitted("qwen-1", "job-qwen")
        JobRegistry.unretrieved("qwen-1", "现在连不上服务，任务还在服务端")

        // Two queues' worth of finished H3 jobs on top of it.
        repeat(16) { index ->
            JobRegistry.start("h3-$index", "生成 · H3 第 $index 个…", 1, provider = ImageProvider.H3)
            JobRegistry.finish("h3-$index", 1)
        }

        assertTrue(
            "losing this row loses the only way back to a result the server still holds",
            JobRegistry.jobs.value.any { it.id == "qwen-1" },
        )
        // One still running on H3, so the counting can be checked as well.
        JobRegistry.start("h3-live", "生成 · H3 正在跑…", 1, provider = ImageProvider.H3)
        // The in-memory history is capped per service: H3 fills its own quota and nothing more.
        assertEquals(12, JobRegistry.jobsFor(ImageProvider.H3).size)
        assertEquals(1, JobRegistry.activeCountFor(ImageProvider.H3))
        assertEquals("a job on the other queue must not be counted here", 0, JobRegistry.activeCountFor(ImageProvider.QWEN))
        assertEquals(1, JobRegistry.activeCount)
    }

    @Test
    fun `find by remote id returns the newest record and nothing for an empty id`() {
        val store = TaskStore(temp.newFolder("tasks"))
        store.upsert(TaskRecord(id = "old", remoteId = "job-1", createdAt = 100L, updatedAt = 100L, status = TaskRecord.STATUS_RUNNING))
        store.upsert(TaskRecord(id = "new", remoteId = "job-1", createdAt = 200L, updatedAt = 200L, status = TaskRecord.STATUS_UNRETRIEVED))
        store.upsert(TaskRecord(id = "other", remoteId = "job-2", createdAt = 300L, updatedAt = 300L, status = TaskRecord.STATUS_QUEUED))

        assertEquals("new", store.findByRemote("job-1")?.id)
        assertEquals("other", store.findByRemote("job-2")?.id)
        assertNull(store.findByRemote("job-missing"))
        assertNull("an empty id must not match the first record with no task yet", store.findByRemote(""))
    }

    @Test
    fun `submitting writes the task id onto the record on disk`() {
        val store = TaskStore(temp.newFolder("submit"))
        JobRegistry.attach(store)

        JobRegistry.start("t-42-1", "生成 · 海边日落…", 1, prompt = "海边的日落")
        JobRegistry.submitted("t-42-1", "job-abc")

        assertEquals("job-abc", JobRegistry.snapshot("t-42-1")?.remoteId)
        // The disk copy is the one that survives; the in-memory snapshot is not enough.
        assertEquals("a restart can only resume what the record knows", "job-abc", store.find("t-42-1")?.remoteId)
    }

    @Test
    fun `resuming a job continues its record instead of adding a second one`() {
        val store = TaskStore(temp.newFolder("resume"))
        JobRegistry.attach(store)

        // First run: the record is created, then learns the server's task id.
        JobRegistry.start("t-1-1", "生成 · 海边日落…", 1)
        JobRegistry.submitted("t-1-1", "job-11")
        JobRegistry.clear("t-1-1")

        val existing = requireNotNull(store.findByRemote("job-11")) { "the first run must leave a record" }

        // Second run, after the process died: the service looks the record up by task id and
        // starts the job under that same id, so one task cannot appear twice in 任务.
        JobRegistry.start(
            id = existing.id,
            summary = "生成 · 海边日落…",
            expected = 1,
            remoteId = "job-11",
        )

        assertEquals(existing.id, JobRegistry.current.value?.id)
        assertEquals("job-11", JobRegistry.snapshot(existing.id)?.remoteId)
        assertEquals("the same job must not get a second row", 1, store.list().size)
        assertEquals("job-11", store.find(existing.id)?.remoteId)
    }

    // ---- losing the connection is not losing the job

    @Test
    fun `an unretrievable task ends as neither done nor failed`() {
        val store = TaskStore(temp.newFolder("unretrieved"))
        JobRegistry.attach(store)
        JobRegistry.start("t-7-1", "生成 · 海边日落…", 1)
        JobRegistry.submitted("t-7-1", "job-7")
        JobRegistry.stage("t-7-1", JobRegistry.Stage.RUNNING, percent = 40)

        val message = "现在连不上服务，任务还在服务端（任务号 job-7）。回到应用点『继续取回』"
        JobRegistry.unretrieved("t-7-1", message)

        val snapshot = requireNotNull(JobRegistry.snapshot("t-7-1"))
        assertEquals(JobRegistry.Stage.UNRETRIEVED, snapshot.stage)
        assertEquals("the last known progress is kept", 40, snapshot.percent)
        assertFalse("no bar may keep spinning for a job we stopped reading", snapshot.isActive)
        assertTrue(snapshot.finishedAt > 0)

        val record = requireNotNull(store.find("t-7-1"))
        assertEquals(TaskRecord.STATUS_UNRETRIEVED, record.status)
        assertTrue("the record has to explain itself", record.message.contains("job-7"))
        assertEquals(
            "the task must still be listed",
            1,
            JobRegistry.jobs.value.count { it.id == "t-7-1" },
        )
    }

    private fun pending(id: String, remoteId: String, startedAt: Long) = PendingJob(
        id = id,
        remoteId = remoteId,
        summary = "生成 · 海边日落…",
        expected = 2,
        startedAt = startedAt,
        prompt = "海边的日落，宽幅",
        note = "日落",
        size = "1024x1024",
        seed = 42L,
        isEdit = true,
        idempotencyKey = "glow-42-1",
        referenceUris = listOf("content://media/1"),
        scenario = ResultScenario.RETOUCH,
        refRoles = listOf("subject"),
    )
}
