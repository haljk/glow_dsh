package dev.haljk.glow.ui

import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.ui.theme.GlowTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The thumbnail strip following the picture on screen.
 *
 * Reported defect: the 11th picture fills the viewer while the strip sits on the first one, so
 * the user cannot tell where they are in the list and has no obvious way back. The strip had a
 * `LazyRow` with no state at all, which starts at the first square and never moves.
 *
 * These cases compose the real component. A 300dp strip keeps the numbers meaningful: on a
 * full-width phone strip, six or seven squares are visible at once, so "the 11th is in the
 * middle" cannot be told apart from "the strip is roughly near the end".
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ThumbnailStripTest {

    @get:Rule
    val compose = createComposeRule()

    private val stripWidth = 300.dp

    private fun pictures(count: Int): List<GalleryItem> = (1..count).map { index ->
        GalleryItem(
            name = "img-$index.png",
            prompt = "p",
            note = "n",
            seed = 1L,
            width = 64,
            height = 64,
            seconds = 1.0,
            createdAt = 1L,
            archived = false,
            refFiles = emptyList(),
            revisedPrompt = "",
        )
    }

    /**
     * Composes the strip the way the viewer does: the current picture is an input, not a
     * side effect the component decides on. `fileOf` answers `null` on purpose — these cases
     * are about position and naming, and decoding a thumbnail is covered elsewhere.
     */
    private fun show(
        state: LazyListState,
        strip: List<GalleryItem>,
        current: () -> String,
        onPick: (GalleryItem) -> Unit = {},
    ) {
        compose.setContent {
            GlowTheme {
                ThumbnailStrip(
                    strip = strip,
                    currentName = current(),
                    onPick = onPick,
                    fileOf = { null },
                    modifier = Modifier.width(stripWidth),
                    state = state,
                )
            }
        }
        settle()
    }

    /**
     * Idling alone can return before the strip has finished: the first pass has to wait for a
     * frame before the row is measured, and `animateScrollToItem` is an animation. Both run on
     * the test clock, so it is advanced here as well.
     */
    private fun settle() {
        repeat(4) {
            compose.waitForIdle()
            compose.mainClock.advanceTimeBy(500L)
        }
        compose.waitForIdle()
    }

    /**
     * Where the middle of the given square sits on screen, in pixels.
     *
     * Deliberately not "compare the two numbers `centeringScrollDelta` itself uses": what the
     * user needs is the square under the middle of the strip, whatever arithmetic got it there.
     */
    private fun LazyListState.squareCentreOnScreen(index: Int): Float {
        val info = layoutInfo
        val item = info.visibleItemsInfo.firstOrNull { it.index == index }
            ?: throw AssertionError("第 ${index + 1} 张不在带子的可视范围里：带子没有滚到这张")
        return (item.offset - info.viewportStartOffset) + item.size / 2f
    }

    /** Half the strip's own viewport — the line the current square has to be centred on. */
    private fun LazyListState.middleOfStrip(): Float {
        val info = layoutInfo
        return (info.viewportEndOffset - info.viewportStartOffset) / 2f
    }

    /**
     * The reported case: 12 pictures, the 11th on screen.
     *
     * Reverse checks — the strip has three parts that each have to be there:
     * - drop the `LaunchedEffect` and the strip never leaves index 0, so both assertions fail
     *   (the square is not even visible, so `squareCentreOnScreen` throws);
     * - drop the half-viewport gutters and the strip simply clamps at its end:
     *   `firstVisibleItemIndex` becomes 7 and the square stops about 58dp past the middle;
     * - drop the `scrollBy` centring and `animateScrollToItem` alone leaves the square flush
     *   with the start of the strip, 24dp (72px) left of centre.
     */
    @Test
    fun `the picture being viewed opens in the middle of the strip`() {
        val state = LazyListState()
        show(state = state, strip = pictures(12), current = { "img-11.png" })

        assertTrue(
            "带子应该停在当前这张附近，实际 firstVisibleItemIndex=${state.firstVisibleItemIndex}",
            state.firstVisibleItemIndex in 8..10,
        )
        assertEquals(state.middleOfStrip(), state.squareCentreOnScreen(10), 2f)
    }

    /**
     * Swiping to another picture takes the strip with it.
     *
     * Reverse check: key the effect on anything that does not change with the picture (`Unit`)
     * and the strip stays where it was — `firstVisibleItemIndex` stays at 8 instead of coming
     * back to the front.
     */
    @Test
    fun `moving to an earlier picture takes the strip back with it`() {
        val state = LazyListState()
        var current by mutableStateOf("img-11.png")
        show(state = state, strip = pictures(12), current = { current })
        assertEquals(
            "opening on the 11th should already centre it",
            state.middleOfStrip(),
            state.squareCentreOnScreen(10),
            2f,
        )

        current = "img-3.png"
        settle()

        assertTrue(
            "切到第 3 张后带子应该回到前面，实际 firstVisibleItemIndex=${state.firstVisibleItemIndex}",
            state.firstVisibleItemIndex <= 3,
        )
        assertEquals(state.middleOfStrip(), state.squareCentreOnScreen(2), 2f)
    }

    /**
     * Tapping a square asks the viewer for that picture; the strip follows on its next pass.
     *
     * Reverse check: drop the `onPick` call and the list stays empty.
     */
    @Test
    fun `tapping a square tells the caller which picture to show`() {
        val state = LazyListState()
        val picked = mutableListOf<String>()
        show(
            state = state,
            strip = pictures(12),
            current = { "img-11.png" },
            onPick = { picked += it.name },
        )

        compose.onNodeWithContentDescription("查看 img-12.png").performClick()
        compose.waitForIdle()

        assertEquals(listOf("img-12.png"), picked)
    }

    /**
     * Which square is current is said in words as well as drawn with a border — the border is
     * invisible to a screen reader, and the square that cannot decode has no picture to name.
     *
     * Reverse check: hard-code `isCurrent = false` and the first assertion fails.
     */
    @Test
    fun `the current square names itself and the others are named after their picture`() {
        val state = LazyListState()
        show(state = state, strip = pictures(12), current = { "img-11.png" })

        compose.onNodeWithContentDescription("当前这张").assertExists()
        compose.onNodeWithContentDescription("查看 img-12.png").assertExists()
        compose.onNodeWithContentDescription("查看 img-11.png").assertDoesNotExist()
    }

    /**
     * One picture is the picture already filling the screen; the band would only take room.
     *
     * Reverse check: delete the `strip.size <= 1` early return and totalItemsCount becomes 1.
     */
    @Test
    fun `a strip of one picture is not drawn`() {
        val state = LazyListState()
        show(state = state, strip = pictures(1), current = { "img-1.png" })

        assertEquals(0, state.layoutInfo.totalItemsCount)
        compose.onNodeWithContentDescription("当前这张").assertDoesNotExist()
    }
}
