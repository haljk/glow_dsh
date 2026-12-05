package dev.haljk.glow.ui

import androidx.lifecycle.SavedStateHandle
import dev.haljk.glow.core.AspectRatio
import dev.haljk.glow.core.Density
import dev.haljk.glow.core.Role
import dev.haljk.glow.data.JobRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * Regression test for the defect seen on a real device.
 *
 * Android destroys a backgrounded Activity while the foreground service keeps the
 * process alive. The job banner kept counting up, but the page had reset to the
 * default tab because the ViewModel — unlike the process-scoped job registry — was
 * rebuilt from nothing. Everything the user had typed or picked must survive that.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StateRestorationTest {

    private fun app() = RuntimeEnvironment.getApplication()

    @Test
    fun `workbench state survives an Activity recreation`() {
        val handle = SavedStateHandle()

        // First instance: the user sets up a retouch.
        val first = GlowViewModel(app(), handle)
        first.scenario = Scenario.RETOUCH
        first.prompt = "把背景换成浅灰 studio"
        first.quality = Density.SHARP
        first.ratio = AspectRatio.WIDE
        first.autoSize = false
        first.seedText = "12345"
        first.batchCount = 2
        first.pickRef(listOf("content://media/external/images/media/25"))

        // The Activity is destroyed and rebuilt with the saved state; the process
        // (and therefore JobRegistry) never died.
        val second = GlowViewModel(app(), handle)

        assertEquals(Scenario.RETOUCH, second.scenario)
        assertEquals("把背景换成浅灰 studio", second.prompt)
        assertEquals(Density.SHARP, second.quality)
        assertEquals(AspectRatio.WIDE, second.ratio)
        assertEquals(false, second.autoSize)
        assertEquals("12345", second.seedText)
        assertEquals(2, second.batchCount)
        assertEquals(1, second.refs.size)
        assertEquals("content://media/external/images/media/25", second.refs[0].uri)
        assertEquals(Role.SUBJECT, second.refs[0].role)
    }

    @Test
    fun `an empty handle starts from the documented defaults`() {
        val vm = GlowViewModel(app(), SavedStateHandle())
        assertEquals(Scenario.TEXT, vm.scenario)
        assertEquals("", vm.prompt)
        // 高清 is the documented default tier: the panel does not remember the last choice.
        assertEquals(Density.SHARP, vm.quality)
        assertTrue(vm.autoSize)
        assertEquals(1, vm.batchCount)
        assertTrue(vm.refs.isEmpty())
    }

    /**
     * 精修 only ever has one picture: picking again replaces the one in hand and says so,
     * because appending would build a request the service refuses.
     */
    @Test
    fun `picking a second photo replaces the first instead of appending`() {
        val handle = SavedStateHandle()
        val first = GlowViewModel(app(), handle)
        first.pickRef(listOf("content://media/external/images/media/25"))
        assertEquals("已选好这张图", first.message)

        first.pickRef(listOf("content://media/external/images/media/26"))
        assertEquals("已替换为这张图", first.message)
        assertEquals(1, first.refs.size)
        assertEquals("content://media/external/images/media/26", first.refs[0].uri)

        val second = GlowViewModel(app(), handle)
        assertEquals(1, second.refs.size)
        assertEquals("content://media/external/images/media/26", second.refs[0].uri)
        assertEquals(Role.SUBJECT, second.refs[0].role)
    }

    @Test
    fun `a recreated view model does not forget that a job is running`() {
        // The exact device report: banner alive, page reset, and the submit button
        // wrongly available again.
        val handle = SavedStateHandle()
        val first = GlowViewModel(app(), handle)
        first.scenario = Scenario.RETOUCH
        first.prompt = "把海边换成黄昏"

        JobRegistry.start("job-1", "生成 · 测试", 1)
        try {
            val second = GlowViewModel(app(), handle)
            assertEquals(Scenario.RETOUCH, second.scenario)
            assertEquals("把海边换成黄昏", second.prompt)
            assertTrue("must not report idle while a job is running", second.submitting)
        } finally {
            JobRegistry.jobs.value.forEach { JobRegistry.clear(it.id) }
        }
    }
}
