package dev.haljk.glow.core

/** One of the four ways a background swap can be asked for. */
data class PresetChoice(val id: String, val label: String)

/**
 * One flavour of a preset. `mayChange` only appears when a variant is stricter or
 * looser than its preset; `fallback` replaces the preset's own list.
 */
data class PresetVariant(
    val action: String,
    val fallback: List<String> = emptyList(),
    val mayChange: List<String>? = null,
    val subjectAvoid: String? = null,
    val redraw: Boolean = false,
)

/**
 * A treatment (处理方式): the exact wording plus the aspects it may change.
 *
 * `mayChange` is the whole point: it names the aspects this treatment is allowed
 * to touch, and everything else is frozen by [Preserve.clause]. A non-technical
 * user cannot reliably write that instruction, which is why it lives here as data.
 */
data class Preset(
    val id: String,
    val label: String,
    val summary: String,
    val scene: String = "retouch",
    /** Roles that must be assigned before this treatment can run. */
    val needs: List<Role> = listOf(Role.SUBJECT),
    /** Roles it can use when present, but does not require. */
    val optional: List<Role> = emptyList(),
    val focusLabel: String = "",
    val focusPlaceholder: String = "",
    val choices: List<PresetChoice> = emptyList(),
    val defaultVariant: String = "",
    val mayChange: List<String> = emptyList(),
    val subjectAvoid: String = DEFAULT_SUBJECT_AVOID,
    val action: String = "",
    val fallback: List<String> = emptyList(),
    val variants: Map<String, PresetVariant> = emptyMap(),
    val caution: String = "",
    /** A whole-frame redraw, not a retouch: the opening and subject sentences change. */
    val redraw: Boolean = false,
)

/** A retired preset id and the treatment it answers today. */
data class LegacyPreset(val presetId: String, val variant: String)

/** The treatment an id resolved to, plus the variant of it this request means. */
data class ResolvedPreset(val preset: Preset?, val variant: String)

/**
 * The wording one preset (or one of its variants) contributes: what to do, what to
 * add around it, what it is allowed to change, and what it must not take from the
 * subject photo.
 */
data class PresetShape(
    val action: String,
    val fallback: List<String>,
    val mayChange: List<String>,
    val avoid: String,
    /** Removing people is the one job where a head-count sentence would contradict it. */
    val counts: Boolean,
    val redraw: Boolean,
)

object Presets {
    /** The four ways a background swap can be asked for. */
    val BG_CHOICES: List<PresetChoice> = listOf(
        PresetChoice("describe", "用一句话说个地方"),
        PresetChoice("photo", "换成这张照片的背景"),
        PresetChoice("solid", "换成纯色底"),
        PresetChoice("id-photo", "证件照用的纯色底"),
    )

    /**
     * Names a background swap used to have. The new treatment answers the same
     * request, so an old picture can still be redone instead of failing outright.
     */
    val LEGACY_PRESET_MAP: Map<String, LegacyPreset> = mapOf(
        "cutout-white" to LegacyPreset("bg-replace", "solid"),
        "id-photo" to LegacyPreset("bg-replace", "id-photo"),
    )

    val BG_REPLACE = Preset(
        id = "bg-replace",
        label = "换背景",
        summary = "保留人物，只换后面的场景",
        scene = "retouch",
        // The new background may come from a second photo *or* from the user's own
        // words ("换到海边日落"), so only the subject is truly required.
        needs = listOf(Role.SUBJECT),
        optional = listOf(Role.BACKGROUND),
        focusLabel = "换成什么背景",
        focusPlaceholder = "用一句话说个地方，例如：海边日落、家里白墙、老城区咖啡馆靠窗位",
        choices = BG_CHOICES,
        defaultVariant = "describe",
        // A new background brings its own light and colour, so those are excluded
        // from the kept list instead of fighting the instruction.
        mayChange = listOf("background", "lighting", "palette"),
        subjectAvoid = "旧背景与画面文字",
        variants = mapOf(
            "photo" to PresetVariant(
                action = "把人物从原背景中干净地分离出来，背景换成另一张照片里的场景。",
                fallback = listOf(
                    "人物与地面或台面的接触处有收紧的深色接触阴影，阴影方向与新背景的光源一致。",
                    "人物受光方向与新背景的光线方向一致。",
                    "画面中若有玻璃、金属或水面，上面有与人物位置对应的倒影。",
                ),
            ),
            "describe" to PresetVariant(
                action = "把人物从原背景中干净地分离出来，换成一句话里描述的新场景。",
                fallback = listOf(
                    "人物与地面或台面的接触处有收紧的深色接触阴影，阴影方向与新背景的光源一致。",
                    "人物受光方向与新背景的光线方向一致。",
                    "画面中若有玻璃、金属或水面，上面有与人物位置对应的倒影。",
                ),
            ),
            "solid" to PresetVariant(
                action = "把人物从原背景中干净地分离出来，换成纯净的单色背景。",
                // A flat colour has nothing to cast a shadow on and nothing to reflect,
                // so neither sentence is added here.
                fallback = listOf(
                    "人物受光方向与新背景的光线方向一致。",
                    "背景四周留白均匀，人物边缘干净利落。",
                ),
            ),
            "id-photo" to PresetVariant(
                action = "把人物从原背景中干净地分离出来，做成证件照的纯色底与端正正面。",
                // A passport-style picture is allowed to square the shoulders, so the
                // pose leaves the kept list instead of contradicting the instruction.
                fallback = listOf(
                    "人物受光方向与新背景的光线方向一致。",
                    "背景四周留白均匀，人物边缘干净利落。",
                    "人物正面端正，光线均匀，五官清晰无遮挡。",
                ),
                mayChange = listOf("background", "lighting", "palette", "pose"),
            ),
        ),
        caution = "复杂发丝边缘可能出现毛边，用 1024 以上出图更稳。新背景会带进它自己的光线方向。",
    )

    val OUTFIT_REPLACE = Preset(
        id = "outfit-replace",
        label = "换衣服",
        summary = "保留人物、脸与背景，只换身上的衣服",
        scene = "retouch",
        needs = listOf(Role.SUBJECT),
        optional = listOf(Role.OUTFIT),
        focusLabel = "换成什么衣服",
        focusPlaceholder = "用一句话描述衣服，例如：米白色针织开衫、深蓝牛仔裤",
        mayChange = listOf("outfit"),
        subjectAvoid = "旧衣服与画面文字",
        action = "把人物身上的衣服换成新的这一件，脸和背景都不动。",
        // No shadow and no reflection here: a garment swap that starts inventing
        // cast shadows is what makes the person look pasted on.
        fallback = listOf("衣服的受光与褶皱走向跟原场景一致。"),
        caution = "描述衣服时写清颜色、版型、材质，比说\"好看一点\"可靠得多。",
    )

    val CLEAN_UP = Preset(
        id = "clean-up",
        label = "去掉路人或杂物",
        summary = "抹掉画面里多余的人或东西",
        scene = "retouch",
        needs = listOf(Role.SUBJECT),
        focusLabel = "要去掉什么",
        focusPlaceholder = "用一句话说去掉什么，例如：背景里的两个路人和地上的饮料瓶",
        mayChange = listOf("objects", "background"),
        subjectAvoid = "杂物与画面文字",
        action = "把画面里多余的路人和杂物去掉，用周围正常的材质自然补上。",
        fallback = listOf(
            "补上的区域与周围的材质、纹理与明暗自然衔接，看不出修改痕迹，原来的光线方向、明暗对比与颗粒感都保持不变。",
            "被移走的位置按相邻区域的材质继续延伸，墙面、地面或台面的纹理走向与颜色连续，不出现重复图案或模糊色块。",
        ),
        caution = "被移走物体后面原本被挡住的内容是模型猜的，复杂处可能不自然。",
    )

    val RESTORE = Preset(
        id = "restore",
        label = "老照片修复",
        summary = "去噪点、补细节，保留年代感",
        scene = "retouch",
        needs = listOf(Role.SUBJECT),
        focusLabel = "修到什么程度",
        focusPlaceholder = "用一句话说修到什么程度，例如：只要看清脸就行；默认中等",
        mayChange = listOf("sharpness"),
        subjectAvoid = "噪点、划痕与模糊",
        action = "把这张老照片修复到清晰自然的样子：去掉噪点与划痕，补回丢失的细节。",
        // Repairing an old print is not a relight and not a composite, so there is
        // no merging sentence and no new light source anywhere in this preset.
        fallback = listOf("保留照片原有的年代颗粒与人物神态，皮肤质感真实自然。"),
        caution = "修得越狠越容易变成\"塑料脸\"，一次只做一档更稳。",
    )

    val TO_REAL = Preset(
        id = "to-real",
        label = "转真实世界",
        summary = "把画出来的人物和场景重画成一张真实照片",
        scene = "retouch",
        needs = listOf(Role.SUBJECT),
        focusLabel = "想让它看起来像什么",
        focusPlaceholder = "用一句话说想看起来像什么，例如：像手机随手拍的生活照（可留空）",
        // 这是重绘，不是给原图上色：画风要整幅换掉，所以背景、光色与服装都允许变；
        // 人物的可辨识特征、构图与配色关系仍然留着。
        redraw = true,
        mayChange = listOf("sharpness", "lighting", "palette", "background", "outfit"),
        subjectAvoid = "动画的脸型比例、平涂色块与描边",
        // 开头句（REDRAW_SENTENCE）已经把「整幅重画」说清了，这里不再重复一遍。
        action = "",
        fallback = listOf(
            // 顺序照指南：先脸、再造型、再清晰度分配，最后环境与光——越靠前越不会被截断。
            "身材按真人比例：头身比、肩宽与四肢长度按真人写实，肘与膝关节朝正确方向弯曲，重心落在承重的脚上。",
            // 指南里最要紧的一条：动漫的五官比例与肤质在真实世界里不成立，必须点名按真人重造。
            "脸按真人重造：轮廓收紧、鼻梁挺直、眼裂细长、唇形饱满；肤色轻微不均，毛孔与细小绒毛可见，鼻翼与额头有薄油光，唇纹清晰，耳廓与鼻翼边缘透一点血色，眼睛里有环境高光、眼白湿润。年龄按原图的可见特征：原图明显中老年就照原图，其余成年人物落在 22–38 岁。",
            // 人物不靠脸"长得像"，靠造型认人：这条是把二次元造型翻译成真实工艺。
            "可识别性放在造型上：发色按真实染发画，发根露原生发色、发梢略浅；头发是发蜡抓出的毛束，有碎发、毛躁与发梢分叉；服装是真实成衣，见织纹、缝线与磨旧；原图里的头饰、护额、道具是真实加工件，金属见氧化、漆面见划痕。",
            "表情收敛到真人幅度：眼睛自然睁开，嘴角放松地轻微笑。",
            "背景按真实环境重造：天空有云的层次，建筑与地面见真实材质与磨损；人物、衣服、道具、建筑与地面、天空与光五类都换成真实材质。",
            "光沿用原图的光位，亮面方向与原图一致：主光柔化、比视线略高，暗侧用反光板补亮，亮到暗连续衰减，面部边缘有一圈很淡的亮边；原图看不出明暗方向时从斜前上方给一个真实光源。人物站在画面前层、背景在其后方；人物与物件接触处有收紧的深色接触阴影，投影方向统一；玻璃、金属或水面映出倒影，明度低于实体约两成；所有物体共用同一视平线。",
            "镜头：对焦落在人物脸上，面部是画面最实的区域、五官边界清楚，轮廓有极细的柔化，噪点只在暗部，背景保持原图景深。",
        ),
        caution = "这一项是整幅重画，不是给原图上色：人脸会按真人比例重新画，所以和动画里的样子不会一模一样。",
    )

    /** Panel order. */
    val ALL: List<Preset> = listOf(BG_REPLACE, OUTFIT_REPLACE, CLEAN_UP, RESTORE, TO_REAL)

    /**
     * A preset id that no longer exists is not an error: an old piece of work says
     * "cutout-white", the panel reopens it, and the plain edit is a far better answer
     * than a red box. Retired ids that still map onto a live treatment map.
     */
    fun byId(id: String?): Preset? {
        if (id.isNullOrBlank()) return null
        val target = LEGACY_PRESET_MAP[id]?.presetId ?: id
        return ALL.firstOrNull { it.id == target }
    }

    /**
     * The treatment plus the variant the request means: an explicit choice wins, a
     * retired id keeps the flavour it used to mean, and an attached background photo
     * counts as the photo flavour on its own — asking the user to describe a
     * background they already supplied would be a second, conflicting answer.
     */
    fun resolve(id: String?, variant: String = "", roles: List<Role> = emptyList()): ResolvedPreset {
        val preset = byId(id) ?: return ResolvedPreset(null, "")
        val fixed = if (id != null) LEGACY_PRESET_MAP[id]?.variant ?: "" else ""
        return ResolvedPreset(preset, chooseVariant(preset, variant, fixed, roles))
    }

    /** The wording this request contributes; a plain edit gets none of it. */
    fun shape(preset: Preset?, variant: String): PresetShape {
        if (preset == null) {
            return PresetShape(
                action = "",
                fallback = emptyList(),
                mayChange = emptyList(),
                avoid = DEFAULT_SUBJECT_AVOID,
                counts = true,
                redraw = false,
            )
        }
        val part = preset.variants[variant]
        return PresetShape(
            action = part?.action ?: preset.action,
            fallback = part?.fallback ?: preset.fallback,
            mayChange = part?.mayChange ?: preset.mayChange,
            avoid = part?.subjectAvoid ?: preset.subjectAvoid.ifEmpty { DEFAULT_SUBJECT_AVOID },
            // Removing people and things is the one job where a head-count sentence
            // would contradict the instruction.
            counts = preset.id != "clean-up",
            redraw = part?.redraw == true || preset.redraw,
        )
    }

    private fun chooseVariant(preset: Preset, asked: String, fixed: String, roles: List<Role>): String {
        if (preset.choices.isEmpty()) return ""
        if (fixed.isNotEmpty()) return fixed
        val trimmed = asked.trim()
        if (trimmed.isNotEmpty() && preset.choices.any { it.id == trimmed }) return trimmed
        if (Role.BACKGROUND in roles && preset.choices.any { it.id == "photo" }) return "photo"
        return preset.defaultVariant.ifEmpty { preset.choices.first().id }
    }
}
