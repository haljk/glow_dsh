package dev.haljk.glow.core

/**
 * How one reference image is meant to be used.
 *
 * The wire id must stay identical to the DSH implementation: the conformance
 * vectors in `app/src/test/resources/conformance/vectors.json` were recorded
 * against those exact strings. The panel shows [label], which is business
 * language; `scene` and `detail` survive only because old records and the
 * composed prompt still need them, the panel no longer offers them.
 */
enum class Role(val id: String, val label: String) {
    SUBJECT("subject", "人物"),
    BACKGROUND("background", "背景"),
    OUTFIT("outfit", "衣服"),
    STYLE("style", "样子"),
    SCENE("scene", "构图与机位"),
    DETAIL("detail", "局部细节"),
    ;

    companion object {
        /**
         * What the panel offers: four business words, the same four the plugin shows.
         *
         * scene and detail stay in the enum because finished results and task records carry
         * them; they are read back fine, just no longer chosen.
         */
        val uiChoices: List<Role> = listOf(SUBJECT, BACKGROUND, OUTFIT, STYLE)

        /**
         * Unknown ids fall back to "composition and camera": a reference that is read
         * as scene keeps the picture recognisable, while "detail" would invite the
         * model to redraw fine detail nobody asked for. This matches the host, which
         * maps an unknown role to `scene` before composing.
         */
        fun fromId(id: String?): Role = entries.firstOrNull { it.id == id } ?: SCENE
    }
}
