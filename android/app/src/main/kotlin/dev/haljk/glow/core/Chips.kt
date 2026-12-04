package dev.haljk.glow.core

/**
 * The three rows of words under the text box — "加点风格".
 *
 * Purely local decoration: picking one **appends** the word to the sentence the user already
 * wrote. No model is called and nothing is composed, so the box still holds exactly what will
 * be sent — which is the whole point of 直发.
 *
 * The lists are the plugin's (`dsh/client.js`): same words, same three groups, so the two
 * ends read the same way even though nothing about them travels in a config file.
 */
object Chips {
    val style: List<String> = listOf("电影感", "日系清新", "产品摄影", "水墨国风", "3D 渲染", "胶片颗粒")
    val light: List<String> = listOf("自然晨光", "柔和棚拍光", "侧逆光", "黄金时刻", "阴天漫射", "夜灯氛围")
    val shot: List<String> = listOf("特写", "半身", "全身", "俯视", "微距", "广角环境", "浅景深")

    /**
     * `base` + "，" + [word]; an empty box becomes just the word.
     *
     * Trailing whitespace in the box is dropped first, so appending twice does not build up
     * "，  ，" — the sentence stays readable when the user later edits it by hand.
     */
    fun append(base: String, word: String): String {
        val text = base.trimEnd()
        return if (text.isEmpty()) word else "$text，$word"
    }
}
