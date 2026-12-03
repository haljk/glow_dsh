package dev.haljk.glow.core

/**
 * The single instruction builder.
 *
 * The order of assembly is the one the local service was measured to follow:
 *   1. the picture to edit (or the redraw opening)
 *   2. the treatment's own action
 *   3. one narrow duty per reference image, numbered by submit order
 *   4. what the words describe that no photo covers
 *   5. the user's own wording, when present
 *   6. the treatment's fallback lines
 *   7. the keep clause, generated from what the treatment may not change
 *   8. the head count
 *   9. the no-lettering sentence, always last
 *
 * [EditInstructionRequest.raw] is the way out of that assembly: a user who already
 * wrote the whole instruction gets it sent as written — byte for byte, including
 * 「图1」, which this service understands as well as `<Picture 1>`.
 */
data class ReferenceSpec(val role: Role)

/**
 * What the user described in their own words because no photo covers it. Each one
 * replaces exactly the job that reference would have had.
 */
data class Missing(val person: String = "", val place: String = "", val action: String = "")

data class EditInstructionRequest(
    val refs: List<ReferenceSpec>,
    val presetId: String? = null,
    val variant: String = "",
    val note: String = "",
    /** 直发: send [prompt] as written, adding and rewriting nothing. */
    val raw: Boolean = false,
    val prompt: String = "",
    val missing: Missing = Missing(),
)

data class ComposedInstruction(
    val prompt: String,
    val presetId: String,
    val variant: String = "",
    val references: Int,
    val roles: List<Role>,
    val verbatim: Boolean = false,
)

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
    const val MAX_REFERENCES = 16

    /** The base picture sentence: an edit keeps the frame, the camera, the body. */
    const val BASE_SENTENCE =
        "以 <Picture 1> 为底图做局部编辑，保持原画幅与原机位，输出与原图同比例的完整画面，主体完整不裁切，四周留约 5% 安全边。"

    /**
     * 重绘类预设的开头。这里刻意不说「底图」「局部编辑」：那两句会把模型推向
     * "照着像素描一遍"，而动画的像素本身在真实世界里是不成立的。
     */
    const val REDRAW_SENTENCE =
        "以 <Picture 1> 为参考，在真实世界用数码单反直出拍一张照片：场景内容、取景、画幅、镜头视角、人物的站位与朝向、每个人在画面中的大小都照原图，其余按真实世界重画，不做描摹上色。"

    /** 重绘类的主体重绘句：比例按真人来，不再沿用原图的五官比例。 */
    const val SUBJECT_SENTENCE_REDRAW =
        "只取 <Picture 1> 里可辨识的身份特征（发型轮廓、脸型气质、服饰款式），不取它的画风、五官比例与人体比例。"

    /** Counting in numbers, not adjectives: this service has no CFG to lean on. */
    const val COUNT_SENTENCE =
        "画面中人物数量与原图一致，头 1、躯干 1、手臂 2 条、手 2 只、每手 5 指、腿 2 条、脚 2 只对应完整，不多不少。"

    /** Always the last sentence: without it the service fills a clean frame with lettering. */
    const val CLOSING_SENTENCE = "画面不含任何文字、字母、数字与水印。"

    /**
     * Build the instruction sent to the model from friendly inputs: what each
     * reference is for, which treatment was picked, and the user's own note.
     */
    fun compose(request: EditInstructionRequest): ComposedInstruction {
        val refs = request.refs
        val note = request.note.trim()
        val missing = readMissing(request.missing)

        // An edit needs something to edit. Saying "describe the person instead" here
        // would invite a path the service cannot take: there would be no picture to
        // hand over, so the same request would come back with the same error.
        if (refs.isEmpty()) {
            throw InstructionRejected("至少要放一张要改的图；只想用文字描述，请改用「写一句话出图」")
        }
        if (refs.size > MAX_REFERENCES) throw InstructionRejected("参考图最多 $MAX_REFERENCES 张")

        val roles = refs.map { it.role }
        val resolved = Presets.resolve(request.presetId, request.variant, roles)
        val preset = resolved.preset
        val variant = resolved.variant

        // Verbatim: the user wrote the whole instruction and asked us to send it as
        // written. Nothing is added and nothing is rewritten here — not the preset
        // line, not the role sentences, and not the picture numbering either:
        // 「图1」是本机模型认识的写法之一（实测有效），把它改成 <Picture 1> 也算改了原文。
        if (request.raw) {
            val source = if (request.prompt.isEmpty()) note else request.prompt
            val own = source.trim()
            if (own.isEmpty()) throw InstructionRejected("直接发送时要先写下完整指令")
            return ComposedInstruction(
                prompt = own,
                presetId = "",
                variant = "",
                references = refs.size,
                roles = roles,
                verbatim = true,
            )
        }

        val hasSubject = Role.SUBJECT in roles
        // No photo of the person is fine as long as the words describe them; with
        // neither there is nothing to edit and nothing to draw.
        if (!hasSubject && missing.person.isEmpty()) {
            throw InstructionRejected("至少给一张要改的图，或用一句话描述人物")
        }

        val shape = Presets.shape(preset, variant)
        val parts = mutableListOf<String>()
        if (hasSubject) parts += if (shape.redraw) REDRAW_SENTENCE else BASE_SENTENCE
        if (shape.action.isNotEmpty()) parts += shape.action
        roles.forEachIndexed { index, role ->
            val avoid = if (role == Role.SUBJECT) shape.avoid else ""
            // 重绘类预设不能再说「完整保留五官比例」——动画的比例搬进真实照片就是
            // 那句「很丑」的根源。这里只保留可辨识特征，比例交给下面的重绘句。
            parts += if (role == Role.SUBJECT && shape.redraw) {
                SUBJECT_SENTENCE_REDRAW
            } else {
                Preserve.roleSentence(role, index + 1, shape.mayChange, avoid)
            }
        }
        if (missing.place.isNotEmpty() && Role.BACKGROUND !in roles) {
            parts += "场景按文字描述：${missing.place}；人物受光方向随该场景统一。"
        }
        if (missing.action.isNotEmpty() && Role.SCENE !in roles) {
            parts += "姿态按文字描述：${missing.action}；手脚数量按上面的计数句执行。"
        }
        if (missing.person.isNotEmpty() && !hasSubject) {
            parts += "人物按文字描述：${missing.person}；其余参考图只提供外观与环境，人物脸部与体型以文字为准，不把参考图里的人带进画面。"
        }
        // 模板模式下允许统一记号：模板正文用的是 <Picture n>，用户补充里若写「图1」
        // 就统一成同一种写法（指南 5.1：一条提示词只用一种编号写法）。直发不走这里。
        if (note.isNotEmpty()) {
            val spoken = PictureTokens.bind(note, refs.size).trimEnd { it in TRAILING_PUNCTUATION }
            parts += "另外，$spoken。"
        }
        parts += shape.fallback

        // The keep list repeats nothing the two sentences above already said.
        val said = if (hasSubject) Preserve.SUBJECT_SAID else Preserve.SUBJECT_SAID_BY_TEXT
        val clause = Preserve.clause(shape.mayChange, said)
        if (clause.isNotEmpty()) parts += clause
        if ((hasSubject || missing.person.isNotEmpty()) && shape.counts) parts += COUNT_SENTENCE
        parts += CLOSING_SENTENCE

        return ComposedInstruction(
            prompt = parts.joinToString(""),
            presetId = preset?.id ?: "",
            variant = variant,
            references = refs.size,
            roles = roles,
            verbatim = false,
        )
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

    private fun readMissing(value: Missing): Missing = Missing(
        person = value.person.trim(),
        place = value.place.trim(),
        action = value.action.trim(),
    )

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
