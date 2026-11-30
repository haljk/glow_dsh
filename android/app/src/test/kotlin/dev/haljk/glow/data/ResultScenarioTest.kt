package dev.haljk.glow.data

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Which mode a result is remembered as.
 *
 * Records written before this field existed say nothing, and so does the pending file of a
 * job that was resumed. Treating silence as 文生图 would send a recovered 精修 result's
 * 按这张重做 to the text screen — dropping its photos and re-sending a composed instruction
 * as if it were a plain description.
 */
class ResultScenarioTest {

    @Test
    fun `a named scenario is kept as it is`() {
        assertEquals(ResultScenario.COMBINE, ResultScenario.effective(ResultScenario.COMBINE, true))
        assertEquals(ResultScenario.TEXT, ResultScenario.effective(ResultScenario.TEXT, false))
    }

    @Test
    fun `an unnamed edit is remembered as 精修, the closer of the two edit modes`() {
        assertEquals(ResultScenario.RETOUCH, ResultScenario.effective("", isEdit = true))
        assertEquals(ResultScenario.RETOUCH, ResultScenario.effective("garbage", isEdit = true))
    }

    @Test
    fun `an unnamed plain generation is remembered as 文生图`() {
        assertEquals(ResultScenario.TEXT, ResultScenario.effective("", isEdit = false))
    }
}
