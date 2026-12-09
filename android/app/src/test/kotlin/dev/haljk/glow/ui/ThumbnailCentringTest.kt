package dev.haljk.glow.ui

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The arithmetic that puts the current picture in the middle of the thumbnail strip.
 *
 * The strip used to start at the first result and stay there, so opening the 11th picture
 * showed a highlighted square that was nowhere near the picture on screen. The screen itself
 * can only be checked on a device or in a Robolectric composition; the answer to "is the
 * middle really the middle" is this subtraction, and it is checkable here.
 *
 * Reverse verification for each case: drop the corresponding term in
 * `centeringScrollDelta` (the half-size of the target, or the half-width of the viewport)
 * and that case goes red — either the sign flips or the result is off by half a square.
 */
class ThumbnailCentringTest {

    private val delta = 0.01f

    /**
     * A target sitting left of the middle asks for a negative scroll (content moves right).
     * Reverse check: removing `targetSize / 2f` makes it -400 instead of -350.
     */
    @Test
    fun `a target left of the middle scrolls back`() {
        assertEquals(
            -350f,
            centeringScrollDelta(
                targetOffset = 100f,
                targetSize = 100f,
                viewportStart = 0f,
                viewportEnd = 1000f,
            ),
            delta,
        )
    }

    /**
     * Reverse check: any constant added to the formula breaks this one.
     */
    @Test
    fun `a target already in the middle does not move`() {
        assertEquals(0f, centeringScrollDelta(450f, 100f, 0f, 1000f), delta)
    }

    /**
     * A target to the right of the middle asks for a positive scroll (content moves left).
     * Reverse check: swapping the two halves of the subtraction flips the sign to -450.
     */
    @Test
    fun `a target right of the middle scrolls forward`() {
        assertEquals(450f, centeringScrollDelta(900f, 100f, 0f, 1000f), delta)
    }

    /**
     * The first composition: the row is not laid out, so the viewport is 0..0. Scrolling by a
     * delta measured against nothing is how a strip ends up parked at an arbitrary square.
     * Reverse check: deleting the `viewportEnd <= viewportStart` guard returns +72 here.
     */
    @Test
    fun `an unmeasured viewport asks for no scroll`() {
        assertEquals(0f, centeringScrollDelta(0f, 144f, 0f, 0f), delta)
    }

    /**
     * A square larger than the strip still gets its own middle lined up with the strip's.
     * Reverse check: adding the usual "it fills the window already, leave it" early return for
     * `targetSize >= viewport` turns this into 0.
     */
    @Test
    fun `a target wider than the viewport is centred on its own middle`() {
        assertEquals(500f, centeringScrollDelta(0f, 2000f, 0f, 1000f), delta)
    }

    /**
     * The strip is given half a viewport of gutter at each end, which shifts the reported
     * viewport instead of the item offsets. Both sides of the subtraction have to be read from
     * the same layout info, or the centring is off by exactly that gutter.
     * Reverse check: using `0f` instead of `viewportStart` gives 50 instead of 150.
     */
    @Test
    fun `a padded viewport moves the centre with it`() {
        assertEquals(
            150f,
            centeringScrollDelta(
                targetOffset = 400f,
                targetSize = 100f,
                viewportStart = -200f,
                viewportEnd = 800f,
            ),
            delta,
        )
    }

    /**
     * Nothing measured yet on the item either.
     * Reverse check: deleting the `targetSize <= 0` guard returns -500 here.
     */
    @Test
    fun `a square without a size asks for no scroll`() {
        assertEquals(0f, centeringScrollDelta(0f, 0f, 0f, 1000f), delta)
    }
}
