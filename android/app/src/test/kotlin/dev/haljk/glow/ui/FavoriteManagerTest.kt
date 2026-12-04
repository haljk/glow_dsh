package dev.haljk.glow.ui

import dev.haljk.glow.data.FavoriteStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * The favourites manager: order and edits.
 *
 * Order is the file order — there is no separate ordering key to drift out of sync with what
 * the chips read, so the test checks the store on disk, not just the in-memory list.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FavoriteManagerTest {

    private fun vm(): GlowViewModel = GlowViewModel(RuntimeEnvironment.getApplication())

    /** Seeds the store first, then builds the ViewModel: that is how a real launch reads it. */
    private fun seed(): GlowViewModel {
        val store = FavoriteStore(RuntimeEnvironment.getApplication().filesDir)
        store.replaceAll(emptyList())
        listOf("第一条" to "一句话", "第二条" to "两句话", "第三条" to "三句话").forEach { (name, text) ->
            store.save(text, name)
        }
        return vm()
    }

    @Test
    fun `moving a prompt keeps the new order on disk`() {
        val model = seed()
        assertEquals(listOf("第一条", "第二条", "第三条"), model.favorites.map { it.title })

        model.moveFavorite(2, 0)

        assertEquals(listOf("第三条", "第一条", "第二条"), model.favorites.map { it.title })
        val reloaded = FavoriteStore(RuntimeEnvironment.getApplication().filesDir).load()
        assertEquals(
            "the file is the order: reopening must show what was arranged",
            listOf("第三条", "第一条", "第二条"),
            reloaded.map { it.title },
        )
    }

    @Test
    fun `an edit that breaks a rule changes nothing`() {
        val model = seed()

        assertNotNull("an empty name is refused", model.updateFavorite(0, "  ", "一句话"))
        assertNotNull(
            "a name over the cap is refused",
            model.updateFavorite(0, "名".repeat(FavoriteStore.MAX_TITLE + 1), "一句话"),
        )
        assertNotNull("empty wording is refused", model.updateFavorite(0, "第一条", "   "))

        assertEquals("第一条", model.favorites[0].title)
        assertEquals("一句话", model.favorites[0].text)
    }

    @Test
    fun `an edit is trimmed and written through`() {
        val model = seed()

        assertNull(model.updateFavorite(1, "  新名字 ", "  改过的原话  "))

        assertEquals("新名字", model.favorites[1].title)
        assertEquals("改过的原话", model.favorites[1].text)
        val reloaded = FavoriteStore(RuntimeEnvironment.getApplication().filesDir).load()
        assertEquals("新名字", reloaded[1].title)
        assertEquals("改过的原话", reloaded[1].text)
    }
}
