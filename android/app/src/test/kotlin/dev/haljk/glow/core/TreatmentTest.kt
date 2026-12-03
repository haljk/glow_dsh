package dev.haljk.glow.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The five treatments and the flavours they can take.
 *
 * This is the part the panel talks to: ids, labels, variants and retired names.
 * The exact wording is nailed by [ConformanceTest]; here the contract is that the
 * panel and the prompt builder can never disagree about what an id means.
 */
class TreatmentTest {

    @Test
    fun `the panel offers exactly the recorded treatments`() {
        assertEquals(
            listOf("bg-replace", "outfit-replace", "clean-up", "restore", "to-real"),
            Presets.ALL.map { it.id },
        )
        for (preset in Presets.ALL) {
            assertTrue("'${preset.id}' has no label", preset.label.isNotBlank())
            assertTrue("'${preset.id}' has no summary", preset.summary.isNotBlank())
            assertTrue("'${preset.id}' has no focus label", preset.focusLabel.isNotBlank())
            assertTrue("'${preset.id}' has no focus hint", preset.focusPlaceholder.isNotBlank())
            assertTrue("'${preset.id}' has no caution", preset.caution.isNotBlank())
            assertEquals("'${preset.id}' must need the person", listOf(Role.SUBJECT), preset.needs)
        }
        assertEquals(
            listOf("describe", "photo", "solid", "id-photo"),
            Presets.BG_CHOICES.map { it.id },
        )
        assertEquals(setOf("cutout-white", "id-photo"), Presets.LEGACY_PRESET_MAP.keys)
        // Everything the panel lists resolves; a stale entry is a dead button.
        for (preset in Presets.ALL) assertEquals(preset.id, Presets.byId(preset.id)?.id)
    }

    @Test
    fun `a retired id answers as today's treatment`() {
        val cutout = Presets.resolve("cutout-white")
        assertEquals("bg-replace", cutout.preset?.id)
        assertEquals("the retired id keeps its flavour", "solid", cutout.variant)

        val idPhoto = Presets.resolve("id-photo", "solid")
        assertEquals("bg-replace", idPhoto.preset?.id)
        assertEquals("a retired id wins over a stray variant", "id-photo", idPhoto.variant)

        assertEquals("bg-replace", Presets.byId("cutout-white")?.id)
    }

    @Test
    fun `an attached background photo is the photo flavour`() {
        // Asking the user to describe a background they already supplied would be a
        // second, conflicting answer.
        val withPhoto = Presets.resolve("bg-replace", "", listOf(Role.SUBJECT, Role.BACKGROUND))
        assertEquals("photo", withPhoto.variant)

        val asked = Presets.resolve("bg-replace", "solid", listOf(Role.SUBJECT, Role.BACKGROUND))
        assertEquals("an explicit choice wins", "solid", asked.variant)

        val plain = Presets.resolve("bg-replace", "", listOf(Role.SUBJECT))
        assertEquals("describe", plain.variant)

        assertEquals("a treatment without flavours has none", "", Presets.resolve("restore").variant)
    }

    @Test
    fun `an unknown id is a plain edit, not an error`() {
        // Old work or a hand-written caller must not get a red box for an id that no
        // treatment answers; the request still carries the user's own words.
        assertNull(Presets.resolve("nope").preset)

        val withUnknown = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.SUBJECT)), presetId = "nope", note = "换个背景"),
        )
        val plainEdit = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.SUBJECT)), note = "换个背景"),
        )
        assertEquals(plainEdit.prompt, withUnknown.prompt)
        assertEquals("", withUnknown.presetId)
    }

    @Test
    fun `removing things does not count heads`() {
        // A head-count sentence next to "remove the two passers-by" contradicts it.
        val cleanUp = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.SUBJECT)), presetId = "clean-up"),
        ).prompt
        assertTrue("clean-up must not count heads", !cleanUp.contains(InstructionComposer.COUNT_SENTENCE))
        assertTrue("clean-up must not freeze the objects it removes", !cleanUp.contains("画面中的物体数量与位置保持不变"))

        val restore = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.SUBJECT)), presetId = "restore"),
        ).prompt
        assertTrue("every other treatment counts heads", restore.contains(InstructionComposer.COUNT_SENTENCE))
    }

    @Test
    fun `a photo the user did not attach can be spoken instead`() {
        val place = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT)),
                missing = Missing(place = "老城区的街道"),
            ),
        ).prompt
        assertTrue(place.contains("场景按文字描述：老城区的街道；人物受光方向随该场景统一。"))

        // A background photo already answers "where"; the words would be a second one.
        // (A scene reference does not: it only lends framing, see the recorded
        // `missing-place` vector, where the place sentence is still added.)
        val withBackground = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT), ReferenceSpec(Role.BACKGROUND)),
                missing = Missing(place = "老城区的街道"),
            ),
        ).prompt
        assertTrue("the words must not repeat an attached background", !withBackground.contains("场景按文字描述："))

        val action = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT)),
                missing = Missing(action = "坐在窗边"),
            ),
        ).prompt
        assertTrue(action.contains("姿态按文字描述：坐在窗边；手脚数量按上面的计数句执行。"))

        val withSceneRef = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.SUBJECT), ReferenceSpec(Role.SCENE)),
                missing = Missing(action = "坐在窗边"),
            ),
        ).prompt
        assertTrue("the words must not repeat an attached pose", !withSceneRef.contains("姿态按文字描述："))
    }

    @Test
    fun `a described person replaces the subject photo`() {
        val prompt = InstructionComposer.compose(
            EditInstructionRequest(
                refs = listOf(ReferenceSpec(Role.BACKGROUND)),
                missing = Missing(person = "三十岁左右、短发的女性"),
            ),
        ).prompt
        assertTrue("there is no picture to edit", !prompt.contains(InstructionComposer.BASE_SENTENCE))
        assertTrue(
            prompt.contains(
                "人物按文字描述：三十岁左右、短发的女性；其余参考图只提供外观与环境，" +
                    "人物脸部与体型以文字为准，不把参考图里的人带进画面。",
            ),
        )
        assertTrue("a described person still gets the head count", prompt.contains(InstructionComposer.COUNT_SENTENCE))
    }

    @Test
    fun `with neither a subject photo nor words the request is refused`() {
        val error = assertThrows(InstructionRejected::class.java) {
            InstructionComposer.compose(EditInstructionRequest(listOf(ReferenceSpec(Role.BACKGROUND))))
        }
        assertEquals("至少给一张要改的图，或用一句话描述人物", error.message)
    }

    @Test
    fun `the subject sentence says what not to take from the photo`() {
        // Without this half the reference's own background and lettering leak in.
        val plain = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.SUBJECT))),
        ).prompt
        assertTrue(plain.contains("只取这些，不取该图的背景杂物与画面文字。"))

        val outfit = InstructionComposer.compose(
            EditInstructionRequest(listOf(ReferenceSpec(Role.SUBJECT)), presetId = "outfit-replace"),
        ).prompt
        assertTrue(outfit.contains("只取这些，不取该图的旧衣服与画面文字。"))
    }

    @Test
    fun `role ids stay stable while the panel shows business words`() {
        assertEquals(
            listOf("subject", "background", "outfit", "style", "scene", "detail"),
            Role.entries.map { it.id },
        )
        assertEquals(listOf("人物", "背景", "衣服", "样子", "构图与机位", "局部细节"), Role.entries.map { it.label })
        // An unknown role is read as "composition and camera", never as fine detail.
        assertEquals(Role.SCENE, Role.fromId("nope"))
        assertEquals(Role.SCENE, Role.fromId(null))
        assertEquals(Role.SUBJECT, Role.fromId("subject"))
    }
}
