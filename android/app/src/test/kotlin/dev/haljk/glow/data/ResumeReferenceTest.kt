package dev.haljk.glow.data

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * What a resumed job is allowed to arrive without.
 *
 * A submit that cannot read its reference images must stop — the model would edit the
 * wrong picture. A resume is a different request: the server already owns the task and
 * has likely finished it, so the reference images are only there to keep an original
 * copy beside the result. Judging both by the same rule cost a paid generation: the
 * resumed edit threw "没能读取参考图" before it ever asked the server, and the image
 * expired on the server unseen.
 */
class ResumeReferenceTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun edit(resumeRemoteId: String = "") = JobRequest(
        mode = JobRequest.MODE_EDIT,
        prompt = "把<Picture 1>的背景换成咖啡馆",
        note = "换个背景",
        presetId = "bg-replace",
        size = "1024x1024",
        seed = 42L,
        count = 1,
        referenceUris = listOf("content://media/1", "content://media/2"),
        summary = "精修 · 1 张",
        resumeRemoteId = resumeRemoteId,
    )

    @Test
    fun `a fresh edit cannot go out without its references`() {
        assertTrue(edit().requiresReferences)
    }

    @Test
    fun `a resumed edit may arrive with no references at all`() {
        assertFalse(
            "the task is already on the server; a missing grant is not a failed generation",
            edit(resumeRemoteId = "job-9f3a").requiresReferences,
        )
    }

    @Test
    fun `text to image never needs references`() {
        val text = JobRequest(
            mode = JobRequest.MODE_TEXT,
            prompt = "海边的日落，宽幅",
            note = "日落",
            presetId = "",
            size = "1024x1024",
            seed = 7L,
            count = 2,
            referenceUris = emptyList(),
            summary = "生成 · 2 张",
        )
        assertFalse(text.requiresReferences)
    }

    @Test
    fun `the reference uris and the resume id survive the intent json`() {
        // The service is started by an Intent, so a resume is only as good as this round
        // trip: losing the uris here would silently drop the original copy.
        val original = edit(resumeRemoteId = "job-9f3a").copy(resumeTaskId = "t-42-1")
        assertEquals(original, JobRequest.fromJson(original.toJson()))
    }

    // ---- the record has to say what kind of task it was

    @Test
    fun `a task record remembers that it was an edit`() {
        val dir = temp.newFolder("tasks")
        TaskStore(dir).upsert(
            TaskRecord(
                id = "t-1-1",
                remoteId = "job-11",
                createdAt = 100L,
                updatedAt = 100L,
                status = TaskRecord.STATUS_UNRETRIEVED,
                isEdit = true,
            ),
        )

        // A new store object stands in for the next process: only the file carries over.
        val reloaded = requireNotNull(TaskStore(dir).find("t-1-1"))
        assertTrue("继续取回 must not turn an edit into a text-to-image job", reloaded.isEdit)
    }

    @Test
    fun `a record written before the flag existed reads as a text job`() {
        val dir = temp.newFolder("legacy")
        File(dir, "t-old.json").writeText(
            JSONObject()
                .put("id", "t-old")
                .put("createdAt", 1L)
                .put("updatedAt", 1L)
                .put("status", TaskRecord.STATUS_DONE)
                .toString(),
        )

        val legacy = requireNotNull(TaskStore(dir).find("t-old"))
        assertFalse("an unknown record must not claim an original it never had", legacy.isEdit)
    }
}
