package dev.haljk.glow.core

/**
 * How one reference image was meant to be used, as older records wrote it down.
 *
 * The panel no longer offers a choice: 精修 takes exactly one picture and that picture is
 * the subject, so nothing here reaches an instruction any more. The enum survives because
 * finished results and task records carry a role id per photo, and 按这张重做 / 填回面板
 * have to read those back (an unknown id means "composition and camera", as it always did).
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
         * Unknown ids fall back to "composition and camera": a reference that is read
         * as scene keeps the picture recognisable, while "detail" would invite the
         * model to redraw fine detail nobody asked for. This matches the host, which
         * maps an unknown role to `scene`.
         */
        fun fromId(id: String?): Role = entries.firstOrNull { it.id == id } ?: SCENE
    }
}
