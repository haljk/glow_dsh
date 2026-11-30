package dev.haljk.glow.ui

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The rectangle both 滑动 layers are drawn into.
 *
 * If this maths drifts, the comparison quietly stops being a comparison: the two images
 * are still shown, still sweep, and the face just sits a little higher on one side.
 * Nothing crashes, so only an assertion catches it.
 */
class CompareLayoutTest {

    private val delta = 0.01f

    @Test
    fun `a result shaped like the box fills it exactly`() {
        val rect = photoRect(boxWidth = 1080f, boxHeight = 1080f, imageWidth = 1024, imageHeight = 1024)
        assertEquals(1080f, rect.width, delta)
        assertEquals(1080f, rect.height, delta)
    }

    @Test
    fun `a wide result in a tall box is limited by the width`() {
        val rect = photoRect(boxWidth = 1080f, boxHeight = 2000f, imageWidth = 1920, imageHeight = 1080)
        assertEquals(1080f, rect.width, delta)
        assertEquals(607.5f, rect.height, delta)
    }

    @Test
    fun `a tall result in a wide box is limited by the height`() {
        val rect = photoRect(boxWidth = 2000f, boxHeight = 1000f, imageWidth = 1080, imageHeight = 1920)
        assertEquals(562.5f, rect.width, delta)
        assertEquals(1000f, rect.height, delta)
    }

    @Test
    fun `an unread bitmap falls back to the whole box so both layers still agree`() {
        val rect = photoRect(boxWidth = 800f, boxHeight = 600f, imageWidth = 0, imageHeight = 0)
        assertEquals(800f, rect.width, delta)
        assertEquals(600f, rect.height, delta)
    }

    @Test
    fun `an empty box stays empty instead of dividing by zero`() {
        val rect = photoRect(boxWidth = 0f, boxHeight = 0f, imageWidth = 1024, imageHeight = 768)
        assertEquals(0f, rect.width, delta)
        assertEquals(0f, rect.height, delta)
    }
}
