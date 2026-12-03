package dev.haljk.glow.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How a batch export is split and named.
 *
 * The drawing itself needs a device; this is the part that decides how many files come out
 * and what they are called, and it is the part a user notices when it is wrong — a hundred
 * pictures in one PDF, or three files that do not sort together in a download folder.
 */
class ExportPlanTest {

    @Test
    fun `nothing selected means no file`() {
        assertTrue(ExportPlan.batches(0).isEmpty())
    }

    @Test
    fun `a short batch is one file`() {
        assertEquals(listOf(0..11), ExportPlan.batches(12))
    }

    @Test
    fun `a long batch is split at fifty`() {
        val batches = ExportPlan.batches(120)

        assertEquals(3, batches.size)
        assertEquals(0..49, batches[0])
        assertEquals(50..99, batches[1])
        assertEquals(100..119, batches[2])
    }

    @Test
    fun `a single file carries the count and no group number`() {
        val name = ExportPlan.fileName(stamp = 1_767_400_000_000L, count = 12, group = 1, groups = 1)

        assertTrue(name, name.startsWith("阁楼导出-"))
        assertTrue(name, name.endsWith("-12张.pdf"))
        assertTrue("one file must not mention a group: $name", !name.contains("组"))
    }

    @Test
    fun `several files carry the group so they sort together`() {
        val first = ExportPlan.fileName(stamp = 1_767_400_000_000L, count = 50, group = 1, groups = 3)
        val last = ExportPlan.fileName(stamp = 1_767_400_000_000L, count = 20, group = 3, groups = 3)

        assertTrue(first, first.contains("-第1组共3组-50张.pdf"))
        assertTrue(last, last.contains("-第3组共3组-20张.pdf"))
        // Same batch, same timestamp prefix: the pieces stay next to each other when sorted.
        assertEquals(first.substringBefore("-第1组"), last.substringBefore("-第3组"))
    }
}
