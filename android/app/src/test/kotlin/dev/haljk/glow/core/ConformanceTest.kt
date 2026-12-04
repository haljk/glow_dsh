package dev.haljk.glow.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Proves the Android port reproduces the shipped implementation exactly.
 *
 * The vectors were recorded from the running plugin, not written by hand, so a green test
 * means "same behaviour", not "same as what I remember writing".
 *
 * Two shapes of instruction, two groups of vectors:
 *  - [ConformanceVectors.edit] — 精修 sends the user's sentence untouched, 「图1」 included;
 *  - [ConformanceVectors.text] — 文生图 turns five boxes into one sentence.
 * [ConformanceVectors.rejects] is the list of requests the service itself refuses, and
 * there is no exception list any more: every recorded one must be refused here too.
 */
class ConformanceTest {

    @Test
    fun `an edit is sent exactly as written`() {
        assertTrue("no edit vectors loaded", ConformanceVectors.edit.isNotEmpty())
        for (case in ConformanceVectors.edit) {
            val sent = InstructionComposer.composeEdit(case.references, prompt = case.prompt)
            assertEquals("prompt for '${case.name}'", case.expected, sent)
        }
    }

    @Test
    fun `a text template composes exactly as recorded`() {
        assertTrue("no text vectors loaded", ConformanceVectors.text.isNotEmpty())
        for (case in ConformanceVectors.text) {
            val (width, height) = dimensions(case.size, case.name)
            val sent = InstructionComposer.composeText(
                ratioLabel = InstructionComposer.ratioLabel(width, height),
                template = TextTemplate(
                    mood = case.mood,
                    hero = case.hero,
                    look = case.look,
                    scene = case.scene,
                    text = case.text,
                ),
            )
            assertEquals("prompt for '${case.name}'", case.expected, sent)
        }
    }

    /**
     * The vector's `size` is the frame the panel asked for, e.g. "1440x1920". Parsing it
     * here rather than storing a second ratio label keeps the file the only source.
     */
    private fun dimensions(size: String, caseName: String): Pair<Int, Int> {
        val parts = size.split("x").mapNotNull { it.trim().toIntOrNull() }
        assertEquals("size of '$caseName' must be WxH", 2, parts.size)
        return parts[0] to parts[1]
    }

    @Test
    fun `size fitting matches the recorded implementation`() {
        assertTrue("no fitting vectors loaded", ConformanceVectors.fitting.isNotEmpty())
        for (case in ConformanceVectors.fitting) {
            val size = SizeFit.fit(case.sourceWidth, case.sourceHeight, case.budget)
                ?: throw AssertionError("fit returned null for '${case.name}'")
            assertEquals("size text for '${case.name}'", case.expectedText, size.text)
            assertEquals("ratio for '${case.name}'", case.expectedRatio, size.ratio)
            assertEquals("pixels for '${case.name}'", case.expectedPixels, size.pixels)
        }
    }

    @Test
    fun `fitted sizes are always legal for the service`() {
        // Every edge must be a multiple of 32 inside 256..2048, whatever the source.
        val sources = listOf(
            1024 to 1024, 1920 to 1080, 6000 to 4000, 4000 to 3000,
            3024 to 4032, 1080 to 1920, 4000 to 800, 800 to 4000,
            100 to 9000, 9000 to 100, 1 to 1,
        )
        for ((width, height) in sources) {
            for (density in Density.entries) {
                val size = SizeFit.fit(width, height, density.budget)!!
                for (edge in listOf(size.width, size.height)) {
                    assertEquals("edge multiple of 32 for ${width}x$height/${density.id}", 0, edge % 32)
                    assertTrue("edge within range for ${width}x$height/${density.id}", edge in 256..2048)
                }
            }
        }
    }

    @Test
    fun `every recorded rejection is refused here too`() {
        assertTrue("no reject vectors loaded", ConformanceVectors.rejects.isNotEmpty())
        for (case in ConformanceVectors.rejects) {
            // The recorded outcome is a client error (400): the request is the user's
            // mistake, not a service failure, so it has to be refused before anything is
            // sent — and with a sentence the user can act on.
            assertEquals("recorded status for '${case.name}'", 400, case.status)
            val error = assertThrows(
                "expected rejection for '${case.name}'",
                InstructionRejected::class.java,
            ) {
                InstructionComposer.composeEdit(case.references, prompt = case.prompt)
            }
            assertTrue(
                "rejection for '${case.name}' must say why",
                !error.message.isNullOrBlank(),
            )
        }
    }

    @Test
    fun `an edit never carries more than one picture`() {
        // One picture is the rule, not a ceiling: the recorded two-picture case is refused
        // above, and the message has to name the count that was actually sent.
        val error = assertThrows(InstructionRejected::class.java) {
            InstructionComposer.composeEdit(references = 2, prompt = "把两张合起来")
        }
        assertTrue(
            "the refusal must say how many were sent",
            error.message.orEmpty().contains("2"),
        )
    }

    @Test
    fun `an edit adds nothing around the sentence`() {
        // Guards the whole point of the prune: no template, no keep clause, no closing
        // sentence, and no rewriting of 「图1」 either. The vectors say the same thing case
        // by case; this one says it in one place, from the other direction.
        val typed = "把图1的人放到左边，别加文字。"
        val sent = InstructionComposer.composeEdit(references = 1, prompt = typed)
        assertEquals(typed, sent)
        assertTrue("图1 must stay as the user typed it", sent.contains("图1"))
        assertTrue("no picture token may be invented", !sent.contains("<Picture"))
    }
}
