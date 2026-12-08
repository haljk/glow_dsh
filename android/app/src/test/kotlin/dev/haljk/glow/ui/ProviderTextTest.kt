package dev.haljk.glow.ui

import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.JobRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * The words the second service forced onto the screen.
 *
 * Three things are pure and worth pinning without a device: the short service tag every card
 * and task row carries, the size a result claims, and what to say about a job that reports no
 * percentage. The last one is the defect this file exists for — Qwen-Image-2.1 answers
 * `progress.percent: null` on purpose, and the old code printed a bar filled to 0 % (or the
 * word "null") because it treated the missing number as a number.
 */
class ProviderTextTest {

    // ------------------------------------------------------------------ the tag

    @Test
    fun `the two services have two short names`() {
        assertEquals("H3", providerShortLabel(ImageProvider.H3))
        assertEquals("Qwen", providerShortLabel(ImageProvider.QWEN))
        assertEquals("H3-Image", providerLongLabel(ImageProvider.H3))
        assertEquals("Qwen-Image-2.1", providerLongLabel(ImageProvider.QWEN))
    }

    @Test
    fun `a result from before the choice reads as the original service`() {
        // Old sidecars and task records carry no provider at all. H3-Image was the only
        // service then, so that is what they were made with — not a guess.
        assertEquals("H3", providerShortLabel(""))
        assertEquals("H3", providerShortLabel("midjourney"))
        assertEquals("Qwen", providerShortLabel("QWEN"))
    }

    // ----------------------------------------------------------------- the size

    @Test
    fun `the size shown is the one the service said it produced`() {
        // The service writes `WxH`; the screen writes `W×H`.
        assertEquals("1536×1024", shownSize("1536x1024", 1024, 1024))
    }

    @Test
    fun `with nothing from the service the measurement is used`() {
        assertEquals("1024×768", shownSize("", 1024, 768))
        assertEquals("1024×768", shownSize("   ", 1024, 768))
    }

    @Test
    fun `no size at all is an empty line, never zero by zero`() {
        assertEquals("", shownSize("", 0, 0))
        assertEquals("", shownSize("", 1024, 0))
    }

    // ------------------------------------------------------------- the progress

    @Test
    fun `a reported percentage is printed as a percentage`() {
        assertEquals("37%", progressDetail(percent = 37))
    }

    @Test
    fun `a reported zero adds nothing at all`() {
        // The stage word alone is the truth at 0 %; the bar keeps moving on its own.
        assertEquals("", progressDetail(percent = 0))
    }

    @Test
    fun `no percentage falls back to the seconds the service reports`() {
        assertEquals("已用 1 分 45 秒", progressDetail(percent = null, modelSeconds = 105))
    }

    @Test
    fun `with no service clock either, our own elapsed time stands in`() {
        assertEquals("已用 43 秒", progressDetail(percent = null, elapsedSeconds = 43))
        // The service's clock wins when both exist: ours starts before the submit.
        assertEquals("已用 1 分 45 秒", progressDetail(percent = null, modelSeconds = 105, elapsedSeconds = 3))
    }

    @Test
    fun `a job with nothing to say still says something true`() {
        val line = progressDetail(percent = null)
        assertEquals("已用 0 秒", line)
        assertFalse("the old defect: the word null on screen", line.contains("null"))
        assertFalse("the other old defect: a percentage nobody reported", line.contains("%"))
    }

    @Test
    fun `the queue position rides along when there is one`() {
        assertEquals(
            "已用 1 分 45 秒 · 本队列第 2 位",
            progressDetail(percent = null, modelSeconds = 105, queuePosition = 2),
        )
    }

    @Test
    fun `a queued job says its place rather than a percentage`() {
        assertEquals("排队中 · 第 3 位", runningTitle(snapshot(JobRegistry.Stage.QUEUED, percent = null, queuePosition = 3), 5))
        assertEquals("排队中", runningTitle(snapshot(JobRegistry.Stage.QUEUED, percent = null), 5))
    }

    @Test
    fun `a running job without a percentage says how long it has been working`() {
        assertEquals(
            "正在生成 · 已用 1 分 45 秒",
            runningTitle(snapshot(JobRegistry.Stage.RUNNING, percent = null, modelSeconds = 105), 0),
        )
        assertEquals("正在生成 · 37%", runningTitle(snapshot(JobRegistry.Stage.RUNNING, percent = 37), 0))
        assertEquals("正在生成", runningTitle(snapshot(JobRegistry.Stage.RUNNING, percent = 0), 0))
    }

    private fun snapshot(
        stage: JobRegistry.Stage,
        percent: Int?,
        modelSeconds: Int = 0,
        queuePosition: Int = 0,
    ) = JobRegistry.Snapshot(
        id = "t-1",
        summary = "生成 · 1 张",
        stage = stage,
        startedAt = 0L,
        expected = 1,
        produced = 0,
        message = "",
        percent = percent,
        modelSeconds = modelSeconds,
        queuePosition = queuePosition,
    )
}
