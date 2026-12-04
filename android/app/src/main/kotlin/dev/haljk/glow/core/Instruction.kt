package dev.haljk.glow.core

/**
 * The instruction each of the two scenarios hands to the model.
 *
 * 精修 has no assembly at all. What the user wrote is the whole instruction and it is sent
 * byte for byte: no preset sentence, no per-photo role sentence, no keep clause, no head
 * count, no closing sentence — and not even 「图1」 rewritten to `<Picture 1>`, because that
 * is still a change to the user's own words. All that is left here are the two checks the
 * service itself makes: exactly one picture, and words to act on.
 *
 * 文生图 keeps its five boxes ([composeText]): there the composed sentence *is* the whole
 * instruction, and an empty box still gets an honest line instead of being dropped.
 */

/** The five boxes a non-technical user can fill for a brand-new picture. */
data class TextTemplate(
    val mood: String = "",
    val hero: String = "",
    val look: String = "",
    val scene: String = "",
    val text: String = "",
)

class InstructionRejected(message: String) : IllegalArgumentException(message)

object InstructionComposer {

    /** 精修 works on one picture. This is not a ceiling for "how many", it is the rule. */
    const val MAX_EDIT_REFERENCES = 1

    /** Always the last sentence: without it the service fills a clean frame with lettering. */
    const val CLOSING_SENTENCE = "画面不含任何文字、字母、数字与水印。"

    /**
     * The one instruction a 精修 sends.
     *
     * @param references how many pictures this request carries — must be exactly one.
     * @param prompt what the user wrote. `note` is the panel's older name for the same
     *        thing; it is read only when [prompt] is blank, and never merged with it.
     * @return the user's sentence, trimmed. Nothing is added, replaced or reworded.
     */
    fun composeEdit(references: Int, prompt: String = "", note: String = ""): String {
        // An edit needs something to edit. Saying "describe the picture instead" would
        // invite a path the service cannot take: there would be no picture to hand over.
        if (references <= 0) {
            throw InstructionRejected("至少要放一张要修的图；只想用文字描述，请改用「写一句话出图」")
        }
        if (references > MAX_EDIT_REFERENCES) {
            throw InstructionRejected(
                "精修一次只处理一张图：这次放了 $references 张，请只留一张再试",
            )
        }
        val own = prompt.trim().ifEmpty { note.trim() }
        if (own.isEmpty()) throw InstructionRejected("先写下想让这张图怎么变")
        return own
    }

    /**
     * A brand-new picture from five boxes. The frame, the subject, the material, the
     * light and the lettering rule are all spelled out here, because this service has
     * no prompt enhancer to fill the gaps later.
     *
     * An empty box gets a plain, honest description instead of being dropped: a
     * sentence that is missing is one the model writes for itself.
     *
     * @param ratioLabel how the frame reads in a sentence, e.g. "3:4 竖版" —
     *        see [ratioLabel].
     */
    fun composeText(ratioLabel: String, template: TextTemplate): String {
        val mood = tidy(template.mood)
        val hero = tidy(template.hero).ifEmpty {
            "一位自然真实的人物，正面朝向镜头，在画面中间完整呈现"
        }
        val look = tidy(template.look).ifEmpty {
            "外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然"
        }
        val scene = tidy(template.scene).ifEmpty {
            "简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来"
        }
        val words = template.text.trim()

        val parts = mutableListOf<String>()
        parts += "生成一张${ratioLabel}图片，用于${if (mood.isNotEmpty()) "${mood}风格的画面" else "日常分享"}。"
        parts += "画面主体：$hero。"
        parts += "外观：$look。"
        parts += "场景：$scene。${lightFor(mood)}。"
        if (mood.isNotEmpty()) parts += "风格：$mood。"
        if (words.isNotEmpty()) {
            parts += "画面文字逐字为：‘$words’，居中排布，字号为画面最大一级；" +
                "以上引号内为画面全部文字，逐字准确呈现，不增字、不减字、不改字、不重复，" +
                "不出现乱码与伪英文；除此以外画面不含任何文字、字母与数字。"
        } else {
            parts += CLOSING_SENTENCE
        }
        return parts.joinToString("")
    }

    /**
     * How a shape reads in a sentence: "3:4 竖版", not "896x1216". Picked by the
     * closest known ratio, never invented.
     */
    fun ratioLabel(width: Int, height: Int): String {
        if (width <= 0 || height <= 0) return RATIO_HINTS.first().third
        val want = width.toDouble() / height
        var best = RATIO_HINTS.first()
        var bestGap = Double.MAX_VALUE
        for (hint in RATIO_HINTS) {
            val gap = kotlin.math.abs(hint.first.toDouble() / hint.second - want)
            if (gap < bestGap) {
                best = hint
                bestGap = gap
            }
        }
        return best.third
    }

    /** A box the user filled ends however they typed it; the sentence owns the full stop. */
    private fun tidy(value: String): String =
        value.trim().trimEnd { it in TRAILING_PUNCTUATION || it.isWhitespace() }

    /** A mood word turned into something the model can act on. */
    private fun lightFor(mood: String): String {
        for ((pattern, sentence) in MOOD_LIGHT) {
            if (pattern.containsMatchIn(mood)) return sentence
        }
        return "光线自然，画面明亮"
    }

    private const val TRAILING_PUNCTUATION = "。；;，,"

    private val MOOD_LIGHT = listOf(
        Regex("(暖|温馨|温柔|黄昏|日落|阳光)") to "光线偏暖，画面明亮",
        Regex("(冷|清冷|夜|蓝调|安静)") to "光线偏冷，画面安静",
        Regex("(复古|怀旧|胶片|年代)") to "光线柔和，带一点年代感",
        Regex("(清新|自然|干净|简洁|简约)") to "光线明亮均匀，画面干净",
        Regex("(活力|明快|热闹|喜庆)") to "光线明亮，颜色饱满",
    )

    private val RATIO_HINTS = listOf(
        Triple(1, 1, "1:1 方形"),
        Triple(3, 4, "3:4 竖版"),
        Triple(4, 3, "4:3 横版"),
        Triple(2, 3, "2:3 竖版"),
        Triple(3, 2, "3:2 横版"),
        Triple(9, 16, "9:16 竖版"),
        Triple(16, 9, "16:9 横版"),
        Triple(21, 9, "21:9 横幅"),
    )
}
