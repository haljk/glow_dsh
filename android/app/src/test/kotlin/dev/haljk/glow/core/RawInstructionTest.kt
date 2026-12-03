package dev.haljk.glow.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 直发原文 must reach the service exactly as typed.
 *
 * The switch promises "send what I wrote", so an added `；`, a closing `。`, one
 * extra clause — or even a rewritten 「图1」 — silently breaks that promise and is
 * invisible in the interface.
 */
class RawInstructionTest {

    private val typed = "把背景换成落地窗，光线偏暖，人物不要动"

    @Test
    fun `raw mode sends the wording byte for byte`() {
        val result = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT), ReferenceSpec(Role.BACKGROUND)),
                presetId = "bg-replace",
                note = typed,
                raw = true,
            ),
        )

        assertEquals(typed, result.prompt)
        assertTrue("raw prompt gained a 分号", !result.prompt.contains("；"))
        assertTrue("raw prompt gained a 句号", !result.prompt.endsWith("。"))
        assertEquals("the preset sentence must not travel with a raw prompt", "", result.presetId)
        assertEquals("the variant must not travel with a raw prompt", "", result.variant)
        assertEquals(2, result.references)
        assertEquals(listOf(Role.SUBJECT, Role.BACKGROUND), result.roles)
        assertTrue("a raw send must be flagged as verbatim", result.verbatim)
    }

    @Test
    fun `raw mode leaves the picture numbering alone`() {
        // The service reads 「图1」 as well as `<Picture 1>` (measured on the plugin).
        // Rewriting the user's wording would be a change to 直发原文 all the same.
        val own = "把图1的人放到图2的街道上，人物占画面三分之一"
        val result = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT), ReferenceSpec(Role.BACKGROUND)),
                note = own,
                raw = true,
            ),
        )

        assertEquals(own, result.prompt)
        assertTrue("直发 must not rewrite 图1 into a token", !result.prompt.contains("<Picture"))
    }

    @Test
    fun `raw mode sends the typed instruction when both boxes carry text`() {
        // 直发 uses the instruction box; the note is the fallback for callers that
        // only fill one of them.
        val result = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT)),
                note = "备用的话",
                raw = true,
                prompt = "这段话原样发送",
            ),
        )
        assertEquals("这段话原样发送", result.prompt)
    }

    @Test
    fun `raw mode rejects a blank instruction`() {
        val error = assertThrows(InstructionRejected::class.java) {
            InstructionComposer.compose(
                EditInstructionRequest(
                    refs = listOf(ReferenceSpec(Role.SUBJECT)),
                    note = "   ",
                    raw = true,
                ),
            )
        }
        assertEquals("直接发送时要先写下完整指令", error.message)
    }

    @Test
    fun `raw mode still needs a reference image`() {
        assertThrows(InstructionRejected::class.java) {
            InstructionComposer.compose(EditInstructionRequest(emptyList(), note = typed, raw = true))
        }
    }

    @Test
    fun `raw mode refuses more references than the service takes`() {
        val tooMany = List(InstructionComposer.MAX_REFERENCES + 1) { ReferenceSpec(Role.SUBJECT) }
        assertThrows(InstructionRejected::class.java) {
            InstructionComposer.compose(EditInstructionRequest(tooMany, note = typed, raw = true))
        }
    }

    @Test
    fun `raw mode does not look up the preset`() {
        // The panel keeps the last chosen treatment after the switch is flipped; a raw
        // send must not fail because that leftover id is unknown.
        val result = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT)),
                presetId = "no-such-preset",
                note = typed,
                raw = true,
            ),
        )
        assertEquals(typed, result.prompt)
    }

    @Test
    fun `preset mode keeps composing the full instruction`() {
        val prompt = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT)),
                presetId = "outfit-replace",
                note = typed,
            ),
        ).prompt

        assertTrue(
            "the treatment's action is missing",
            prompt.contains(Presets.OUTFIT_REPLACE.action),
        )
        assertTrue("the note is missing", prompt.contains("另外，把背景换成落地窗，光线偏暖，人物不要动。"))
        assertTrue("the keep clause is missing", prompt.contains("除上述改动外，画面其余部分保持不变："))
        assertTrue("the head-count sentence is missing", prompt.contains(InstructionComposer.COUNT_SENTENCE))
        assertTrue("the no-lettering sentence is missing", prompt.endsWith(InstructionComposer.CLOSING_SENTENCE))
    }
}
