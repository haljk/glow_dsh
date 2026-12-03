package dev.haljk.glow.core

/**
 * What a subject photo must not contribute when no preset says otherwise.
 *
 * A reference described by what it provides alone drags its own background and
 * lettering into the result, so every subject sentence ends with what it must not
 * take from that picture.
 */
const val DEFAULT_SUBJECT_AVOID = "背景杂物与画面文字"

/**
 * Aspects an edit protects by default. A preset declares which of them it is
 * allowed to change (`mayChange`), and the protection sentence is generated from
 * the remainder — a blanket "lighting stays the same" would otherwise contradict
 * a preset whose whole job is to change the light.
 */
enum class PreserveItem(val id: String, val label: String) {
    IDENTITY("identity", "人物身份与面部特征"),
    SKIN("skin", "肤色与体型"),
    EXPRESSION("expression", "表情与视线"),
    HAIR("hair", "发型"),
    POSE("pose", "姿态与手部"),
    OUTFIT("outfit", "服装其余部分"),
    CAMERA("camera", "镜头角度与焦段"),
    LIGHTING("lighting", "光照方向与强度"),
    SHARPNESS("sharpness", "画面清晰度与噪点"),
    PALETTE("palette", "整体色调"),
    BACKGROUND("background", "背景内容"),
    COMPOSITION("composition", "主体在画面中的位置与构图"),
    ;

    companion object {
        /** Not a preserve item: it only appears in "what stays" and "what changes". */
        const val OBJECTS_ID = "objects"
        const val OBJECTS_TEXT = "画面中的物体数量与位置保持不变"
        const val OBJECTS_LABEL = "画面中的物体"

        fun fromId(id: String): PreserveItem? = entries.firstOrNull { it.id == id }
    }
}

/**
 * The subject sentence protects the same things the preset may not change, so it
 * takes `mayChange` too. The wording is shorter than [PreserveItem.label] because
 * this sentence is read next to the role sentence, not instead of it.
 */
private val SUBJECT_ITEMS = listOf(
    PreserveItem.IDENTITY to "身份、面部特征与五官比例",
    PreserveItem.SKIN to "肤色",
    PreserveItem.HAIR to "发型",
    PreserveItem.EXPRESSION to "表情",
    PreserveItem.POSE to "姿态",
    PreserveItem.CAMERA to "镜头角度",
)

object Preserve {
    /** Everything the subject sentence of a real subject photo already named. */
    val SUBJECT_SAID: List<String> = listOf(
        PreserveItem.IDENTITY.id,
        PreserveItem.SKIN.id,
        PreserveItem.HAIR.id,
        PreserveItem.EXPRESSION.id,
        PreserveItem.POSE.id,
        PreserveItem.CAMERA.id,
    )

    /** Without a subject photo only the words can have named these three. */
    val SUBJECT_SAID_BY_TEXT: List<String> = listOf(
        PreserveItem.IDENTITY.id,
        PreserveItem.SKIN.id,
        PreserveItem.HAIR.id,
    )

    /**
     * `以 <Picture n> 为主体，完整保留其…；只取这些，不取该图的…。`
     *
     * The keep half is skipped for aspects the preset may change; the take half is
     * what keeps the reference's own background and lettering out of the result.
     */
    fun subjectSentence(n: Int, mayChange: Collection<String>, avoid: String = ""): String {
        val skip = mayChange.toSet()
        val kept = SUBJECT_ITEMS.filter { (item, _) -> item.id !in skip }.map { (_, label) -> label }
        val head = if (kept.isEmpty()) {
            "以 <Picture $n> 为主体"
        } else {
            "以 <Picture $n> 为主体，完整保留其${kept.joinToString("、")}"
        }
        return if (avoid.isEmpty()) "$head。" else "$head；只取这些，不取该图的$avoid。"
    }

    /**
     * The keep list states what is still true after the edit, never "no X": on this
     * service a bare negative tends to summon the thing it names.
     *
     * [alsoSaid] drops what an earlier sentence already covered — the subject line
     * names the face and the hair, and repeating them here only dilutes both.
     *
     * @return the sentence appended to the instruction, or an empty string when
     *         nothing is left to protect.
     */
    fun clause(mayChange: Collection<String>, alsoSaid: Collection<String> = emptyList()): String {
        val skip = mayChange.toMutableSet()
        skip.addAll(alsoSaid)
        val kept = PreserveItem.entries.filter { it.id !in skip }.map { it.label }
        val clauses = buildList {
            if (kept.isNotEmpty()) add("画面其余部分保持不变：${kept.joinToString("、")}")
            if (PreserveItem.OBJECTS_ID !in skip) add(PreserveItem.OBJECTS_TEXT)
        }
        if (clauses.isEmpty()) return ""
        return "除上述改动外，${clauses.joinToString("；")}。"
    }

    /** Human labels for what a preset may change, shown in the UI. */
    fun describeChanges(mayChange: Collection<String>): List<String> {
        val skip = mayChange.toSet()
        val labels = PreserveItem.entries.filter { it.id in skip }.map { it.label }.toMutableList()
        if (PreserveItem.OBJECTS_ID in skip) labels.add(PreserveItem.OBJECTS_LABEL)
        return labels
    }

    /**
     * One narrow job per picture, always written as "only this, not that": when a
     * reference is described by what it provides alone, its model, background and
     * lettering come along with it.
     */
    fun roleSentence(role: Role, n: Int, mayChange: Collection<String>, avoid: String = ""): String = when (role) {
        Role.SUBJECT -> subjectSentence(n, mayChange, avoid)
        Role.BACKGROUND ->
            "背景替换为 <Picture $n> 的场景，只取其中的场景、陈设与光线方向，不取其中的人物、文字与构图。"
        Role.OUTFIT ->
            "服装换成 <Picture $n> 里的这一件，只取版型、材质与褶皱，不取该图的模特、脸部与背景。"
        Role.STYLE ->
            "色调与画风参考 <Picture $n>，只取它的配色与光感，不取它的具体内容与人物。"
        Role.SCENE ->
            "构图与机位参考 <Picture $n>，只取它的取景角度与画面比例，不取它的场景内容与人物。"
        Role.DETAIL ->
            "局部细节参考 <Picture $n>，只取它的材质纹理，不取它的场景与人物。"
    }
}
