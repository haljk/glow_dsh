package dev.haljk.glow.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Reading a result's size back as the named choice that produced it.
 *
 * 按这张重做 must restore the table row, not just the pixels: putting back the same numbers
 * under a different label would make the next result a surprise.
 */
class OutputTableMatchTest {

    @Test
    fun `a table size comes back as its ratio and quality`() {
        assertEquals(AspectRatio.SQUARE to Density.NORMAL, OutputTable.match(1024, 1024))
        assertEquals(AspectRatio.PORTRAIT to Density.NORMAL, OutputTable.match(896, 1216))
        // 3:4 高清 is a fixed delivery size, larger than the sharp budget would give.
        assertEquals(AspectRatio.PORTRAIT to Density.SHARP, OutputTable.match(1440, 1920))
        assertEquals(AspectRatio.WIDE to Density.SHARP, OutputTable.match(2048, 1152))
    }

    @Test
    fun `a size the table never produces matches nothing`() {
        // What 跟随原图 yields for a 4:5 photo: a real size, but no table row.
        assertNull(OutputTable.match(1000, 1000))
        assertNull(OutputTable.match(1200, 1500))
    }
}
