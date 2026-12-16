package dev.haljk.glow.ui

import dev.haljk.glow.data.ResultScenario
import dev.haljk.glow.data.TaskRecord
import dev.haljk.glow.data.TaskStore
import dev.haljk.glow.core.Density
import dev.haljk.glow.core.Role
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * 填回面板: an old task's conditions go back onto the workbench.
 *
 * The point of the feature is that a failed task is not a dead end. The record is the only
 * thing that survives a restart, so what it can and cannot restore is the whole contract:
 * wording, mode, size and the photo copied with the task — but not the seed, and not a
 * resubmission of the original request.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class FillFromRecordTest {

    private fun app() = RuntimeEnvironment.getApplication()

    private fun record(
        scenario: String,
        note: String,
        size: String,
        roles: List<String>,
        files: List<String> = emptyList(),
    ) = TaskRecord(
        id = "t-1",
        createdAt = 1L,
        updatedAt = 2L,
        status = TaskRecord.STATUS_FAILED,
        note = note,
        prompt = "拼好的整段指令",
        size = size,
        scenario = scenario,
        isEdit = scenario != ResultScenario.TEXT,
        refRoles = roles,
        referenceFiles = files,
    )

    @Test
    fun `a failed edit comes back with its wording and its photo`() {
        val app = app()
        val tasks = TaskStore(File(app.filesDir, "tasks"))
        val dir = File(File(app.filesDir, "tasks"), "t-1").apply { mkdirs() }
        File(dir, "ref-1.png").writeBytes(ByteArray(24))
        tasks.upsert(
            record(
                ResultScenario.RETOUCH,
                "换成咖啡馆背景",
                "896x1216",
                listOf("subject"),
                files = listOf("ref-1.png"),
            ),
        )

        val vm = GlowViewModel(app)
        vm.fillFromRecord(requireNotNull(tasks.find("t-1")))

        assertEquals(Scenario.RETOUCH, vm.scenario)
        assertEquals("换成咖啡馆背景", vm.prompt)
        assertTrue("an edit keeps following its photo", vm.autoSize)
        assertEquals(Density.NORMAL, vm.quality)
        assertEquals(1, vm.refs.size)
        assertEquals(Role.SUBJECT, vm.refs[0].role)
        assertEquals("a redo never replays the seed", "", vm.seedText)
    }

    @Test
    fun `a text task comes back on its table row`() {
        val app = app()
        val tasks = TaskStore(File(app.filesDir, "tasks"))
        tasks.upsert(record(ResultScenario.TEXT, "雨后的旧书店", "1024x1024", emptyList()))

        val vm = GlowViewModel(app)
        vm.fillFromRecord(requireNotNull(tasks.find("t-1")))

        assertEquals(Scenario.TEXT, vm.scenario)
        assertEquals("雨后的旧书店", vm.prompt)
        assertEquals(Density.NORMAL, vm.quality)
        assertTrue("references do not belong to a text task", vm.refs.isEmpty())
    }

    @Test
    fun `a record with no copies left still restores the words`() {
        val app = app()
        val tasks = TaskStore(File(app.filesDir, "tasks"))
        tasks.upsert(record(ResultScenario.RETOUCH, "去掉右下角的日期", "1536x864", listOf("subject")))

        val vm = GlowViewModel(app)
        vm.fillFromRecord(requireNotNull(tasks.find("t-1")))

        assertEquals(Scenario.RETOUCH, vm.scenario)
        assertEquals("去掉右下角的日期", vm.prompt)
        assertTrue("nothing to restore, and nothing invented", vm.refs.isEmpty())
    }

    /**
     * A 合成 record kept several photos. 精修 takes one, so exactly one comes back and the
     * other is named in the notice instead of silently joined to the form.
     */
    @Test
    fun `a retired 合成 record comes back as one picture and says what was dropped`() {
        val app = app()
        val tasks = TaskStore(File(app.filesDir, "tasks"))
        val dir = File(File(app.filesDir, "tasks"), "t-1").apply { mkdirs() }
        File(dir, "ref-1.png").writeBytes(ByteArray(24))
        File(dir, "ref-2.png").writeBytes(ByteArray(24))
        tasks.upsert(
            record(
                "combine",
                "把图1的人放进图2的街道",
                "1536x864",
                listOf("subject", "background"),
                files = listOf("ref-1.png", "ref-2.png"),
            ),
        )

        val vm = GlowViewModel(app)
        vm.fillFromRecord(requireNotNull(tasks.find("t-1")))

        assertEquals(Scenario.RETOUCH, vm.scenario)
        assertEquals("把图1的人放进图2的街道", vm.prompt)
        assertEquals(1, vm.refs.size)
        assertEquals(Role.SUBJECT, vm.refs[0].role)
        assertEquals(
            "已把当时的要求填回创作首页；另外 1 张没填回来（精修只用一张图）",
            vm.message,
        )
    }
}
