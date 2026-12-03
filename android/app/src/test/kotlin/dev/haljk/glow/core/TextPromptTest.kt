package dev.haljk.glow.core

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The 文生图 five-box template, recorded from the shipped implementation.
 *
 * The five boxes are what a non-technical user can fill; the frame, the subject,
 * the material, the light and the lettering rule are fixed sentences in the
 * template, so an empty box never becomes a missing sentence the model invents.
 */
class TextPromptTest {

    @Test
    fun `every box empty still yields the full frame, subject and no-lettering rules`() {
        val prompt = InstructionComposer.composeText(
            ratioLabel = InstructionComposer.ratioLabel(896, 1216),
            template = TextTemplate(),
        )
        assertEquals(
            "生成一张3:4 竖版图片，用于日常分享。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线自然，画面明亮。画面不含任何文字、字母、数字与水印。",
            prompt,
        )
    }

    @Test
    fun `a filled template uses the user's words and adds the mood as style`() {
        val prompt = InstructionComposer.composeText(
            ratioLabel = InstructionComposer.ratioLabel(1024, 1024),
            template = TextTemplate(
                mood = "温馨。",
                hero = "一只橘猫坐在窗台上",
                look = "短毛，眼睛圆亮；",
                scene = "午后的旧书店，木书架和斜射的阳光，",
                text = "今天的猫",
            ),
        )
        assertEquals(
            "生成一张1:1 方形图片，用于温馨风格的画面。画面主体：一只橘猫坐在窗台上。外观：短毛，眼睛圆亮。场景：午后的旧书店，木书架和斜射的阳光。光线偏暖，画面明亮。风格：温馨。画面文字逐字为：‘今天的猫’，居中排布，字号为画面最大一级；以上引号内为画面全部文字，逐字准确呈现，不增字、不减字、不改字、不重复，不出现乱码与伪英文；除此以外画面不含任何文字、字母与数字。",
            prompt,
        )
    }

    @Test
    fun `one filled box leaves the other defaults in place`() {
        val prompt = InstructionComposer.composeText(
            ratioLabel = InstructionComposer.ratioLabel(1920, 1080),
            template = TextTemplate(hero = "一位穿白衬衫的女性"),
        )
        assertEquals(
            "生成一张16:9 横版图片，用于日常分享。画面主体：一位穿白衬衫的女性。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线自然，画面明亮。画面不含任何文字、字母、数字与水印。",
            prompt,
        )
    }

    @Test
    fun `a mood word is turned into the light the model can act on`() {
        val expected = mapOf(
            "复古胶片" to "生成一张3:4 竖版图片，用于复古胶片风格的画面。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线柔和，带一点年代感。风格：复古胶片。画面不含任何文字、字母、数字与水印。",
            "清新自然" to "生成一张3:4 竖版图片，用于清新自然风格的画面。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线明亮均匀，画面干净。风格：清新自然。画面不含任何文字、字母、数字与水印。",
            "热闹喜庆" to "生成一张3:4 竖版图片，用于热闹喜庆风格的画面。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线明亮，颜色饱满。风格：热闹喜庆。画面不含任何文字、字母、数字与水印。",
            "随手拍" to "生成一张3:4 竖版图片，用于随手拍风格的画面。画面主体：一位自然真实的人物，正面朝向镜头，在画面中间完整呈现。外观：外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然。场景：简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来。光线自然，画面明亮。风格：随手拍。画面不含任何文字、字母、数字与水印。",
        )
        for ((mood, prompt) in expected) {
            val actual = InstructionComposer.composeText(
                ratioLabel = "3:4 竖版",
                template = TextTemplate(mood = mood),
            )
            assertEquals("mood '$mood'", prompt, actual)
        }
    }

    @Test
    fun `the frame label is the closest known ratio, never an invented one`() {
        val expected = listOf(
            "1:1 方形" to (1024 to 1024),
            "3:4 竖版" to (896 to 1216),
            "4:3 横版" to (1216 to 896),
            "2:3 竖版" to (1024 to 1536),
            "3:2 横版" to (1536 to 1024),
            "9:16 竖版" to (768 to 1344),
            "16:9 横版" to (1344 to 768),
            "21:9 横幅" to (2016 to 864),
            "1:1 方形" to (0 to 0),
            "1:1 方形" to (0 to 0),
        )
        for ((label, size) in expected) {
            assertEquals("ratio for ${size.first}x${size.second}", label, InstructionComposer.ratioLabel(size.first, size.second))
        }
    }
}
