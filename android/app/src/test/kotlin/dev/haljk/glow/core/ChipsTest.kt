package dev.haljk.glow.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 「加点风格」 only decorates the sentence; it never becomes a second source of truth.
 *
 * The rule that matters: after a tap, the box holds exactly what will be sent — the user's
 * words plus the appended one, with nothing inserted that they cannot edit.
 */
class ChipsTest {

    @Test
    fun `an empty box becomes just the word`() {
        assertEquals("电影感", Chips.append("", "电影感"))
        assertEquals("电影感", Chips.append("   ", "电影感"))
    }

    @Test
    fun `a written sentence keeps its words and gains one comma`() {
        assertEquals("雨后的旧书店，电影感", Chips.append("雨后的旧书店", "电影感"))
    }

    @Test
    fun `trailing spaces do not pile up between words`() {
        val once = Chips.append("海边的日落   ", "黄金时刻")
        assertEquals("海边的日落，黄金时刻", once)
        assertEquals("海边的日落，黄金时刻，广角环境", Chips.append(once, "广角环境"))
    }

    @Test
    fun `the three rows hold the plugin's words`() {
        // Same words as dsh/client.js: the two ends should read the same even though these
        // lists never travel in a config file.
        assertEquals(
            listOf("电影感", "日系清新", "产品摄影", "水墨国风", "3D 渲染", "胶片颗粒"),
            Chips.style,
        )
        assertEquals(6, Chips.light.size)
        assertEquals(7, Chips.shot.size)
        assertTrue(Chips.shot.contains("浅景深"))
    }
}
