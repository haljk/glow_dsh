package dev.haljk.glow.ui

import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.data.ResultScenario
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * What the viewer's thumbnail strip may walk through.
 *
 * It used to be "everything, active and archived": on a fresh result, swiping right walked
 * straight into 归档箱 items the user had deliberately put away.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ViewerStripTest {

    private fun item(name: String, archived: Boolean) = GalleryItem(
        name = name,
        prompt = "p",
        note = "n",
        seed = 1L,
        width = 64,
        height = 64,
        seconds = 1.0,
        createdAt = 1L,
        archived = archived,
        refFiles = emptyList(),
        revisedPrompt = "",
        isEdit = true,
        scenario = ResultScenario.RETOUCH,
    )

    @Test
    fun `an active result only walks through active results`() {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        val active = item("a.png", archived = false)

        val strip = vm.viewerStrip(
            active,
            active = listOf(active, item("b.png", false)),
            archived = listOf(item("z.png", true)),
        )

        assertEquals(listOf("a.png", "b.png"), strip.map { it.name })
        assertFalse("归档箱 must stay out of it", strip.any { it.archived })
    }

    @Test
    fun `an archived result only walks through the archive`() {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        val archived = item("z.png", archived = true)

        val strip = vm.viewerStrip(archived, active = listOf(item("a.png", false)), archived = listOf(archived))

        assertEquals(listOf("z.png"), strip.map { it.name })
    }

    @Test
    fun `a result opened from 任务 still has itself in the strip`() {
        val vm = GlowViewModel(RuntimeEnvironment.getApplication())
        val lone = item("task.png", archived = false)

        assertEquals(listOf("task.png"), vm.viewerStrip(lone, active = emptyList(), archived = emptyList()).map { it.name })
    }
}
