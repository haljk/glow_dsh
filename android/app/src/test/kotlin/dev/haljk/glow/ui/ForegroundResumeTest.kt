package dev.haljk.glow.ui

import android.app.Application
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.data.JobRequest
import dev.haljk.glow.data.PendingJob
import dev.haljk.glow.data.PendingJobStore
import dev.haljk.glow.service.GenerationService

/**
 * Coming back to the foreground asks the server once more about pending tasks.
 *
 * These checks pin two promises from the 2026-12-15 requirement: a task whose tracking was
 * lost starts being followed again on the next foreground return, and the task is not
 * started twice when the launch resume and the first ON_RESUME both run.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ForegroundResumeTest {

    private lateinit var app: Application
    private lateinit var pending: PendingJobStore

    @Before
    fun setUp() {
        app = RuntimeEnvironment.getApplication()
        pending = PendingJobStore(app.filesDir)
        // The registry and the pending directory are process/disk scoped: clear what an
        // earlier test may have left so the started-service count is about this case only.
        JobRegistry.jobs.value.forEach { JobRegistry.clear(it.id) }
        pending.clearAll()
        shadowOf(app).clearStartedServices()
    }

    @After
    fun tearDown() {
        JobRegistry.jobs.value.forEach { JobRegistry.clear(it.id) }
        pending.clearAll()
    }

    private fun seed(id: String, remoteId: String, provider: String = ImageProvider.H3, endpoint: String = "") {
        assertTrue(
            pending.save(
                PendingJob(
                    id = id,
                    remoteId = remoteId,
                    summary = "生成 · 海边日落…",
                    expected = 1,
                    startedAt = 1_700_000_000_000L,
                    prompt = "海边的日落",
                    note = "",
                    size = "1024x1024",
                    seed = 42L,
                    isEdit = false,
                    idempotencyKey = "glow-42-1",
                    provider = provider,
                    endpoint = endpoint,
                ),
            ),
        )
    }

    private fun startedRequests(): List<JobRequest> = shadowOf(app).allStartedServices
        .filter { it.component?.className == GenerationService::class.java.name }
        .mapNotNull { intent -> intent.getStringExtra("request")?.let(JobRequest::fromJson) }

    @Test
    fun `a waiting task is pulled again on the next foreground return`() {
        val vm = GlowViewModel(app)
        // The launch had nothing to resume.
        assertEquals(0, startedRequests().size)

        seed("t-new", "job-new", ImageProvider.QWEN, "http://10.0.0.5:9745")
        vm.resumeOnForeground()

        val started = startedRequests()
        assertEquals("the foreground return must ask the server once", 1, started.size)
        assertEquals("the same task id continues the same row", "t-new", started.single().resumeTaskId)
        assertEquals("the task id is what the queue is asked for", "job-new", started.single().resumeRemoteId)

        // Still waiting for the service to publish it: a second return in this window must
        // not launch a second poller for the same task.
        vm.resumeOnForeground()
        assertEquals("a second foreground return must not start it twice", 1, startedRequests().size)
    }

    @Test
    fun `the launch resume and the first foreground return do not start the same task twice`() {
        seed("t-boot", "job-boot")

        // ViewModel init performs the launch resume: exactly one start is recorded.
        val vm = GlowViewModel(app)
        val afterLaunch = startedRequests()
        assertEquals("the launch resume starts the waiting task once", 1, afterLaunch.size)

        // The first ON_RESUME happens immediately afterwards, before the service has
        // published anything into the registry. It must not launch a second poller.
        vm.resumeOnForeground()
        assertEquals("ON_RESUME must not duplicate the launch resume", 1, startedRequests().size)
        assertEquals("the recovered request still names the same task", "job-boot", afterLaunch.single().resumeRemoteId)
    }
}
