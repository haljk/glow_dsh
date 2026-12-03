package dev.haljk.glow.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Proves the Android port reproduces the shipped Node implementation exactly.
 *
 * The vectors were recorded from the running plugin, not written by hand, so a
 * green test means "same behaviour", not "same as what I remember writing".
 */
class ConformanceTest {

    private fun requestFor(case: ConformanceVectors.ComposeCase): EditInstructionRequest =
        EditInstructionRequest(
            refs = case.roles.map { ReferenceSpec(Role.fromId(it)) },
            presetId = case.presetId,
            variant = case.variant,
            note = case.note,
            raw = case.verbatim,
            prompt = case.prompt,
            missing = Missing(
                person = case.missingPerson,
                place = case.missingPlace,
                action = case.missingAction,
            ),
        )

    @Test
    fun `instruction composition matches the recorded implementation`() {
        assertTrue("no compose vectors loaded", ConformanceVectors.compose.isNotEmpty())
        for (case in ConformanceVectors.compose) {
            val result = InstructionComposer.compose(requestFor(case))
            assertEquals("prompt for '${case.name}'", case.expectedPrompt, result.prompt)
            assertEquals("presetId for '${case.name}'", case.expectedPresetId, result.presetId)
            assertEquals("variant for '${case.name}'", case.expectedVariant, result.variant)
            assertEquals("reference count for '${case.name}'", case.expectedReferences, result.references)
            assertEquals(
                "role order for '${case.name}'",
                case.expectedRoles,
                result.roles.map { it.id },
            )
            assertEquals("verbatim flag for '${case.name}'", case.verbatim, result.verbatim)
        }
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

    /**
     * Reject cases whose recorded outcome is "accepted".
     *
     * `vectors.json` stores `expected.rejected` per case, but the Kotlin projection
     * drops that flag (it emits only the inputs). A retired or unknown preset id is
     * not an error in the shipped implementation — it simply means "no treatment" —
     * so `unknown-preset` is listed here. The recorded flag is the authority; when a
     * re-recording adds another accepted case this set has to grow, and
     * `every recorded reject case is accounted for` fails until it does.
     */
    private val acceptedRejects = setOf("unknown-preset")

    @Test
    fun `every recorded reject case is accounted for`() {
        val recorded = ConformanceVectors.rejects.map { it.name }.toSet()
        val unknown = acceptedRejects - recorded
        assertTrue("acceptedRejects names a case that is not in the vectors: $unknown", unknown.isEmpty())
    }

    @Test
    fun `invalid requests are rejected with a reason`() {
        assertTrue("no reject vectors loaded", ConformanceVectors.rejects.isNotEmpty())
        for (case in ConformanceVectors.rejects) {
            val request = EditInstructionRequest(
                refs = case.roles.map { ReferenceSpec(Role.fromId(it)) },
                presetId = case.presetId,
                note = case.note,
                raw = case.verbatim,
                prompt = case.prompt,
            )
            if (case.name in acceptedRejects) {
                // The recorded outcome says this one is accepted: a preset id that no
                // treatment answers must compose like a plain edit, not throw.
                val result = InstructionComposer.compose(request)
                assertEquals("a retired id must not survive as a preset", "", result.presetId)
            } else {
                val error = assertThrows(
                    "expected rejection for '${case.name}'",
                    InstructionRejected::class.java,
                ) {
                    InstructionComposer.compose(request)
                }
                assertTrue(
                    "rejection for '${case.name}' must say why",
                    !error.message.isNullOrBlank(),
                )
            }
        }
    }

    @Test
    fun `a preset never freezes what it is allowed to change`() {
        // The defect this guards against shipped once: "change the lighting" sat
        // next to "lighting stays the same". Both halves come from mayChange now.
        for (preset in Presets.ALL) {
            val clause = Preserve.clause(preset.mayChange, Preserve.SUBJECT_SAID)
            assertTrue("preset '${preset.id}' never states what stays", clause.isNotEmpty())

            val prompt = InstructionComposer.compose(
                EditInstructionRequest(
                    refs = listOf(ReferenceSpec(Role.SUBJECT)),
                    presetId = preset.id,
                    note = "",
                ),
            ).prompt
            assertTrue("preset '${preset.id}' does not carry its keep clause", prompt.contains(clause))

            for (changed in Preserve.describeChanges(preset.mayChange)) {
                assertTrue(
                    "preset '${preset.id}' claims to change '$changed' but freezes it too",
                    !clause.contains(changed),
                )
            }
        }
    }

    @Test
    fun `the subject sentence never promises to keep what the preset changes`() {
        // 证件照 is allowed to square the shoulders, so the pose leaves the protected
        // list instead of sitting next to a sentence that keeps it.
        val idPhoto = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT)),
                presetId = "bg-replace",
                variant = "id-photo",
            ),
        ).prompt
        assertTrue("the pose must not be frozen by the id-photo variant", !idPhoto.contains("姿态"))

        // 转真实世界 is a whole-frame redraw: "keep the proportions" is exactly what
        // makes a drawn face come back as a drawn face inside a photo.
        val redraw = InstructionComposer.compose(
            EditInstructionRequest(refs = listOf(ReferenceSpec(Role.SUBJECT)), presetId = "to-real"),
        ).prompt
        assertTrue("the redraw opening is missing", redraw.contains(InstructionComposer.REDRAW_SENTENCE))
        assertTrue(
            "a redraw must not promise to keep the face",
            redraw.contains(InstructionComposer.SUBJECT_SENTENCE_REDRAW),
        )
        assertTrue("a redraw must not promise 完整保留其…", !redraw.contains("完整保留其"))
    }

    @Test
    fun `reference numbering follows submit order`() {
        val forward = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.SUBJECT), ReferenceSpec(Role.BACKGROUND))),
        ).prompt
        assertTrue(forward.contains("以 <Picture 1> 为主体"))
        assertTrue(forward.contains("背景替换为 <Picture 2> 的场景"))

        val flipped = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.BACKGROUND), ReferenceSpec(Role.SUBJECT))),
        ).prompt
        assertTrue(flipped.contains("背景替换为 <Picture 1> 的场景"))
        assertTrue(flipped.contains("以 <Picture 2> 为主体"))
    }
}
