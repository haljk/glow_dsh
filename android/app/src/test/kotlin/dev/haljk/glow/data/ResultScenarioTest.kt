package dev.haljk.glow.data

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Which mode a result is remembered as.
 *
 * Records written before this field existed say nothing, and so does the pending file of a
 * job that was resumed. Treating silence as 文生图 would send a recovered 精修 result's
 * 按这张重做 to the text screen — dropping its photo and re-sending a composed instruction
 * as if it were a plain description.
 */
class ResultScenarioTest {

    @Test
    fun `a named scenario is kept as it is`() {
        assertEquals(ResultScenario.RETOUCH, ResultScenario.effective(ResultScenario.RETOUCH, true))
        assertEquals(ResultScenario.TEXT, ResultScenario.effective(ResultScenario.TEXT, false))
    }

    @Test
    fun `an unnamed edit is remembered as 精修`() {
        assertEquals(ResultScenario.RETOUCH, ResultScenario.effective("", isEdit = true))
        assertEquals(ResultScenario.RETOUCH, ResultScenario.effective("garbage", isEdit = true))
    }

    /**
     * 多图合成 is not a scenario any more. A record that still says `combine` is a picture
     * with words around it, so it reads back as 精修 — the only edit this build has.
     */
    @Test
    fun `a retired 合成 record reads back as 精修`() {
        assertEquals(ResultScenario.RETOUCH, ResultScenario.effective("combine", isEdit = true))
        assertEquals(ResultScenario.RETOUCH, ResultScenario.effective("combine", isEdit = false))
    }

    @Test
    fun `an unnamed plain generation is remembered as 文生图`() {
        assertEquals(ResultScenario.TEXT, ResultScenario.effective("", isEdit = false))
    }
}
