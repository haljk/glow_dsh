package dev.haljk.glow.ui.theme

import android.app.Activity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat

/**
 * 墨金影像：近黑画室 + 香槟金点睛。
 *
 * 设计稿（design/glow-app/tokens.css）只定义了深色一套：页面底 #0E0E10，卡片 #18181B，
 * 香槟金只给主操作与关键选中态。照片是屏幕上最亮的东西，界面本身退后。
 *
 * 与旧版（浅紫）不同，这里的颜色是角色而不是装饰：background 是画室，surface 是卡片，
 * outline 是输入框描边，primary 只出现在主按钮、选中与进度上。
 */
object GlowColors {
    val Background = Color(0xFF0E0E10)
    val BackgroundDeep = Color(0xFF08080A)
    val Surface = Color(0xFF18181B)
    val Surface2 = Color(0xFF202024)
    val Surface3 = Color(0xFF2A2A2F)
    val Text = Color(0xFFF2EFE9)
    val Muted = Color(0xFFA19C93)
    val Line = Color(0xFF2C2C30)
    val LineStrong = Color(0xFF3A3A40)
    val Primary = Color(0xFFC9A86A)
    val PrimaryStrong = Color(0xFFDDBC7C)
    val PrimaryInk = Color(0xFF17140E)
    val PrimarySoft = Color(0xFF3A3225)
    val Accent = Color(0xFFE8E2D6)
    val Success = Color(0xFF8FC9A5)
    val SuccessSoft = Color(0xFF22342B)
    val Warning = Color(0xFFD8B26A)
    val WarningSoft = Color(0xFF352D1F)
    val Danger = Color(0xFFE58A7B)
    val DangerSoft = Color(0xFF3A201C)
    val Dialog = Color(0xFF1B1B1F)
    val Scrim = Color(0xA6040406)
    val MediaGlass = Color(0x8C0A0A0C)
    val MediaLine = Color(0x1FFFFFFF)
}

/** 只有一套：深色墨金。系统浅色模式不改变画室底色。 */
private val InkGoldColors = darkColorScheme(
    primary = GlowColors.Primary,
    onPrimary = GlowColors.PrimaryInk,
    primaryContainer = GlowColors.PrimarySoft,
    onPrimaryContainer = GlowColors.PrimaryStrong,
    inversePrimary = GlowColors.PrimaryInk,
    secondary = GlowColors.Muted,
    onSecondary = GlowColors.PrimaryInk,
    secondaryContainer = GlowColors.Surface3,
    onSecondaryContainer = GlowColors.Text,
    tertiary = GlowColors.Accent,
    onTertiary = GlowColors.PrimaryInk,
    tertiaryContainer = GlowColors.Surface3,
    onTertiaryContainer = GlowColors.Text,
    background = GlowColors.Background,
    onBackground = GlowColors.Text,
    surface = GlowColors.Surface,
    onSurface = GlowColors.Text,
    surfaceVariant = GlowColors.Surface2,
    onSurfaceVariant = GlowColors.Muted,
    surfaceTint = Color.Transparent,
    inverseSurface = GlowColors.Text,
    inverseOnSurface = GlowColors.PrimaryInk,
    error = GlowColors.Danger,
    onError = Color(0xFF2B0E0A),
    errorContainer = GlowColors.DangerSoft,
    onErrorContainer = Color(0xFFF5C3BA),
    outline = GlowColors.LineStrong,
    outlineVariant = GlowColors.Line,
    scrim = GlowColors.Scrim,
    surfaceBright = GlowColors.Surface3,
    surfaceDim = GlowColors.Background,
    surfaceContainerLowest = Color(0xFF0B0B0D),
    surfaceContainerLow = Color(0xFF141417),
    surfaceContainer = GlowColors.Surface,
    surfaceContainerHigh = Color(0xFF1E1E22),
    surfaceContainerHighest = GlowColors.Surface3,
)

/**
 * Roles Material does not expose: positive status and the fixed dark chrome of the
 * full-screen viewer.
 */
@Immutable
data class GlowExtras(
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val viewerSurface: Color,
    val viewerContent: Color,
    val viewerDanger: Color,
    /** Overlays drawn on top of photographs; identical in both modes. */
    val scrim: Color,
    val onScrim: Color,
    /** Frosted glass chips on photographs. */
    val mediaGlass: Color,
    val mediaLine: Color,
)

private val InkGoldExtras = GlowExtras(
    success = GlowColors.Success,
    successSoft = GlowColors.SuccessSoft,
    warning = GlowColors.Warning,
    warningSoft = GlowColors.WarningSoft,
    danger = GlowColors.Danger,
    dangerSoft = GlowColors.DangerSoft,
    viewerSurface = GlowColors.BackgroundDeep,
    viewerContent = GlowColors.Text,
    viewerDanger = GlowColors.Danger,
    scrim = GlowColors.Scrim,
    onScrim = GlowColors.Text,
    mediaGlass = GlowColors.MediaGlass,
    mediaLine = GlowColors.MediaLine,
)

private val LocalGlowExtras = staticCompositionLocalOf { InkGoldExtras }

val MaterialTheme.glow: GlowExtras
    @Composable @ReadOnlyComposable get() = LocalGlowExtras.current

/** 标题用衬线（宋体）——设计稿里的大标题、卡片标题都走这一族。 */
val GlowDisplayFont: FontFamily = FontFamily.Serif

/**
 * 字号阶梯：与设计稿对齐（32 / 22 / 18 / 15 / 14 / 13 / 12）。
 * 旧页面仍读同一组角色，因此数字只做小幅调整，避免把已有表单挤坏。
 */
private val GlowTypography = Typography(
    headlineMedium = TextStyle(
        fontFamily = GlowDisplayFont,
        fontSize = 30.sp,
        lineHeight = 38.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 1.sp,
    ),
    headlineSmall = TextStyle(
        fontFamily = GlowDisplayFont,
        fontSize = 26.sp,
        lineHeight = 34.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 0.5.sp,
    ),
    titleLarge = TextStyle(
        fontFamily = GlowDisplayFont,
        fontSize = 22.sp,
        lineHeight = 30.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 0.5.sp,
    ),
    titleMedium = TextStyle(
        fontFamily = GlowDisplayFont,
        fontSize = 18.sp,
        lineHeight = 26.sp,
        fontWeight = FontWeight.Medium,
    ),
    titleSmall = TextStyle(
        fontSize = 13.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.SemiBold,
    ),
    bodyLarge = TextStyle(fontSize = 15.sp, lineHeight = 23.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 21.sp),
    bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 18.sp),
    labelLarge = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontSize = 13.sp, lineHeight = 18.sp),
    labelSmall = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
)

private val GlowShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(20.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

@Composable
fun GlowTheme(
    @Suppress("UNUSED_PARAMETER") darkTheme: Boolean = true,
    content: @Composable () -> Unit,
) {
    val view = LocalView.current
    if (!view.isInEditMode) {
        LaunchedEffect(Unit) {
            val window = (view.context as? Activity)?.window
            if (window != null) {
                WindowCompat.getInsetsController(window, view).apply {
                    isAppearanceLightStatusBars = false
                    isAppearanceLightNavigationBars = false
                }
            }
        }
    }
    CompositionLocalProvider(LocalGlowExtras provides InkGoldExtras) {
        MaterialTheme(
            colorScheme = InkGoldColors,
            typography = GlowTypography,
            shapes = GlowShapes,
            content = content,
        )
    }
}

val Spacing = object {
    val xs = 4.dp
    val s = 8.dp
    val m = 12.dp
    val l = 16.dp
    val xl = 24.dp
}

/** Widest the single-column layout is allowed to get, so landscape stays sane. */
val ContentMaxWidth = 560.dp
