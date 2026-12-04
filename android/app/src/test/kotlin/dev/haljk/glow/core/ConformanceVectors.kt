package dev.haljk.glow.core

// GENERATED FILE — do not edit.
// Produced by tools/emit-kotlin-vectors.js from the recorded DSH implementation.
// Recorded at 2026-12-04T09:42:38.621Z
//
// These are the product rules as the shipped Node version actually behaves.
// The Android port must reproduce every expected value exactly.

internal object ConformanceVectors {

    data class EditCase(
        val name: String,
        val prompt: String,
        val references: Int,
        val expected: String,
    )

    val edit: List<EditCase> = listOf(
        EditCase("edit-plain", """把背景换成海边日落，其余不动""", 1, """把背景换成海边日落，其余不动"""),
        EditCase("edit-keeps-figure-one", """把图1的人放到画面左边，右边留出街道""", 1, """把图1的人放到画面左边，右边留出街道"""),
        EditCase("edit-keeps-map-words", """画面里不要出现地图与示意图""", 1, """画面里不要出现地图与示意图"""),
        EditCase("edit-trims-edges", """  去掉右下角的日期水印  """, 1, """去掉右下角的日期水印"""),
        EditCase("edit-long-sentence", """把咖啡馆的暖光换成傍晚的自然光；桌上的杯子与人物都保持在原位，不要加人。""", 1, """把咖啡馆的暖光换成傍晚的自然光；桌上的杯子与人物都保持在原位，不要加人。"""),
    )

    data class TextCase(
        val name: String,
        val size: String,
        val mood: String,
        val hero: String,
        val look: String,
        val scene: String,
        val text: String,
        val expected: String,
    )

    val text: List<TextCase> = listOf(
        TextCase("text-empty-template", "1024x1024", """""", """""", """""", """""", """""", """生成一张1:1 方形图片，用于日常分享。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线自然，画面明亮。画面不含任何文字、字母、数字与水印。"""),
        TextCase("text-full", "1440x1920", """温暖""", """一位穿白衬衫的女性，正面朝向镜头""", """短发，浅色毛衣，皮肤与衣料纹理自然""", """老城区咖啡馆靠窗位，午后侧光""", """今日咖啡""", """生成一张3:4 竖版图片，用于温暖风格的画面。画面主体：一位穿白衬衫的女性，正面朝向镜头。外观：短发，浅色毛衣，皮肤与衣料纹理自然。场景：老城区咖啡馆靠窗位，午后侧光。光线偏暖，画面明亮。风格：温暖。画面文字逐字为：‘今日咖啡’，居中排布，字号为画面最大一级；以上引号内为画面全部文字，逐字准确呈现，不增字、不减字、不改字、不重复，不出现乱码与伪英文；除此以外画面不含任何文字、字母与数字。"""),
        TextCase("text-words-only", "1024x1024", """""", """""", """""", """""", """阁楼""", """生成一张1:1 方形图片，用于日常分享。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线自然，画面明亮。画面文字逐字为：‘阁楼’，居中排布，字号为画面最大一级；以上引号内为画面全部文字，逐字准确呈现，不增字、不减字、不改字、不重复，不出现乱码与伪英文；除此以外画面不含任何文字、字母与数字。"""),
        TextCase("text-style-only", "1536x1536", """高级""", """""", """""", """""", """""", """生成一张1:1 方形图片，用于高级风格的画面。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线自然，画面明亮。风格：高级。画面不含任何文字、字母、数字与水印。"""),
        TextCase("text-odd-ratio", "1000x1000", """""", """一只橘猫坐在窗台上""", """""", """午后""", """""", """生成一张1:1 方形图片，用于日常分享。画面主体：一只橘猫坐在窗台上。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：午后。光线自然，画面明亮。画面不含任何文字、字母、数字与水印。"""),
        TextCase("text-trailing-punctuation", "896x1216", """""", """一位老人。""", """""", """海边，风很大；""", """""", """生成一张3:4 竖版图片，用于日常分享。画面主体：一位老人。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：海边，风很大。光线自然，画面明亮。画面不含任何文字、字母、数字与水印。"""),
    )

    data class FitCase(
        val name: String,
        val sourceWidth: Int,
        val sourceHeight: Int,
        val budget: Int,
        val expectedText: String,
        val expectedRatio: String,
        val expectedPixels: Int,
    )

    val fitting: List<FitCase> = listOf(
        FitCase("square-1024-fast", 1024, 1024, 409600, "640x640", "1:1", 409600),
        FitCase("square-1024-normal", 1024, 1024, 1048576, "1024x1024", "1:1", 1048576),
        FitCase("square-1024-sharp", 1024, 1024, 2073600, "1440x1440", "1:1", 2073600),
        FitCase("landscape-16x9-fast", 1920, 1080, 409600, "864x480", "9:5", 414720),
        FitCase("landscape-16x9-normal", 1920, 1080, 1048576, "1376x768", "1.79:1", 1056768),
        FitCase("landscape-16x9-sharp", 1920, 1080, 2073600, "1920x1088", "30:17", 2088960),
        FitCase("landscape-3x2-fast", 6000, 4000, 409600, "768x512", "3:2", 393216),
        FitCase("landscape-3x2-normal", 6000, 4000, 1048576, "1248x832", "3:2", 1038336),
        FitCase("landscape-3x2-sharp", 6000, 4000, 2073600, "1760x1184", "1.49:1", 2083840),
        FitCase("classic-4x3-fast", 4000, 3000, 409600, "736x544", "23:17", 400384),
        FitCase("classic-4x3-normal", 4000, 3000, 1048576, "1184x896", "37:28", 1060864),
        FitCase("classic-4x3-sharp", 4000, 3000, 2073600, "1664x1248", "4:3", 2076672),
        FitCase("portrait-3x4-fast", 3024, 4032, 409600, "544x736", "17:23", 400384),
        FitCase("portrait-3x4-normal", 3024, 4032, 1048576, "896x1184", "28:37", 1060864),
        FitCase("portrait-3x4-sharp", 3024, 4032, 2073600, "1248x1664", "3:4", 2076672),
        FitCase("portrait-9x16-fast", 1080, 1920, 409600, "480x864", "5:9", 414720),
        FitCase("portrait-9x16-normal", 1080, 1920, 1048576, "768x1376", "0.56:1", 1056768),
        FitCase("portrait-9x16-sharp", 1080, 1920, 2073600, "1088x1920", "17:30", 2088960),
        FitCase("panorama-5x1-fast", 4000, 800, 409600, "1440x288", "5:1", 414720),
        FitCase("panorama-5x1-normal", 4000, 800, 1048576, "2048x416", "4.92:1", 851968),
        FitCase("panorama-5x1-sharp", 4000, 800, 2073600, "2048x416", "4.92:1", 851968),
        FitCase("tall-1x5-fast", 800, 4000, 409600, "288x1440", "1:5", 414720),
        FitCase("tall-1x5-normal", 800, 4000, 1048576, "416x2048", "0.2:1", 851968),
        FitCase("tall-1x5-sharp", 800, 4000, 2073600, "416x2048", "0.2:1", 851968),
    )

    data class RejectCase(
        val name: String,
        val references: Int,
        val prompt: String,
        val rejected: Boolean,
        val status: Int,
    )

    val rejects: List<RejectCase> = listOf(
        RejectCase("no-picture", 0, """把背景换成海边""", true, 400),
        RejectCase("two-pictures", 2, """把两张合起来""", true, 400),
        RejectCase("empty-prompt", 1, """   """, true, 400),
    )
}
