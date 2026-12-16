package dev.haljk.glow.ui

import androidx.compose.foundation.Image
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.Icons
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.haljk.glow.core.Density
import dev.haljk.glow.data.Favorite
import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.ui.theme.glow
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The one card surface.
 *
 * A hairline, not tonal elevation: at 1–3 dp the tonal mix is about 2% of the
 * primary colour, which measured as a 1.02:1 difference against the page and read
 * as no layer at all.
 */
@Composable
fun GlowCard(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(20.dp)
    // 墨金只有深色一套：卡片靠发丝线与近黑页面分开，投影在近黑底上看不见，
    // 所以恒用 1dp 描边、0 投影（不再看系统浅色模式）。
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier),
        shape = shape,
        color = MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shadowElevation = 0.dp,
    ) {
        Column(Modifier.padding(14.dp), content = content)
    }
}

@Composable
fun SectionHeader(
    title: String,
    hint: String? = null,
    action: String? = null,
    enabled: Boolean = true,
    onAction: (() -> Unit)? = null,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            if (hint != null) {
                Text(
                    hint,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (action != null && onAction != null) {
            // Plain clickable text: even with zero content padding, TextButton keeps a
            // 58dp minimum width and centres its label inside it, which pushed a
            // three-character link 9dp inside the field's right edge.
            Text(
                action,
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary.copy(alpha = if (enabled) 1f else 0.45f),
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(enabled = enabled) { onAction() }
                    .padding(horizontal = 4.dp, vertical = 10.dp),
            )
        }
    }
}


/**
 * The two services, said the way the screen says them.
 *
 * A task and a result belong to the service that made them, not to the one this phone is set
 * to today, so every row and every card carries the tag of its own service. A record with no
 * service reads as H3 — that is what it was made with, not a substitute for a missing answer.
 */
fun providerShortLabel(provider: String?): String =
    if (ImageProvider.normalise(provider) == ImageProvider.QWEN) "Qwen" else "H3"

/** The same two, in full, where there is room for the product name. */
fun providerLongLabel(provider: String?): String =
    if (ImageProvider.normalise(provider) == ImageProvider.QWEN) "Qwen-Image-2.1" else "H3-Image"

/**
 * The two prompt lists, said the way the screen says them.
 *
 * A saved prompt belongs to one scene's shelf — 文生图 or 改图 — and the app calls that a
 * 清单 rather than an 出图方式, because it is where the entry lives, not a setting on the
 * wording. The ids themselves are the ones the config file uses.
 */
fun favoriteModeLabel(mode: String?): String =
    if (Favorite.normaliseMode(mode) == Favorite.MODE_EDIT) "改图" else "文生图"

/**
 * The size to show for a result: what the service said it produced, else what the file measures.
 *
 * `actualSize` is the service's own answer and the PNG header is a measurement of the bytes we
 * saved, so the first one wins when both exist. Neither is invented: with nothing to show the
 * line is dropped instead of being drawn as "0×0".
 */
fun shownSize(actualSize: String, width: Int, height: Int): String {
    val said = actualSize.trim()
    if (said.isNotEmpty()) return said.replace('x', '×').replace('X', '×')
    return if (width > 0 && height > 0) "${width}×${height}" else ""
}

/**
 * Which service a task or a result belongs to, as one short tag.
 *
 * Two surfaces use it — a picture (dark scrim) and a task row (the page's own surface) — and
 * both have to read the same word, or "which one made this" turns into a guessing game.
 */
@Composable
fun ProviderTag(
    provider: String?,
    modifier: Modifier = Modifier,
    onDark: Boolean = false,
) {
    val container = if (onDark) MaterialTheme.glow.scrim.copy(alpha = 0.62f) else MaterialTheme.colorScheme.surfaceVariant
    val content = if (onDark) MaterialTheme.glow.onScrim else MaterialTheme.colorScheme.onSurfaceVariant
    Text(
        providerShortLabel(provider),
        style = MaterialTheme.typography.labelMedium,
        color = content,
        maxLines = 1,
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(container)
            .padding(horizontal = 7.dp, vertical = 2.dp),
    )
}

@Composable
fun GalleryTile(
    item: GalleryItem,
    file: java.io.File?,
    onOpen: () -> Unit,
    onLongPress: (() -> Unit)? = null,
    selected: Boolean = false,
    /** Shown as a 对比 chip when the original is still on disk; null hides it. */
    onCompare: (() -> Unit)? = null,
) {
    val bitmap = rememberFileBitmap(file, targetPx = 420)
    Column(
        Modifier
            .fillMaxWidth()
            .then(
                if (onLongPress != null) {
                    Modifier.combinedClickable(onClick = onOpen, onLongClick = onLongPress)
                } else {
                    Modifier.clickable { onOpen() }
                },
            ),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(if (item.ratio > 0.4f) 1f else 0.72f)
                .clip(RoundedCornerShape(16.dp))
                // Same shape and colour whether or not the bitmap has arrived: a
                // "载入中" label next to loaded images reads as a broken file.
                .background(MaterialTheme.colorScheme.surfaceVariant)
                // Selection has to be visible on the picture itself: a count in the
                // title ("已选 1 项") does not tell you which one, and batch delete
                // makes guessing expensive.
                .then(
                    if (selected) {
                        Modifier.border(3.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(16.dp))
                    } else {
                        Modifier
                    },
                ),
        ) {
            if (bitmap != null) {
                Image(
                    bitmap = bitmap,
                    contentDescription = item.note.ifBlank { "生成结果" },
                    modifier = Modifier.fillMaxSize(),
                    contentScale = ContentScale.Crop,
                )
            // Drawn after the image on purpose: a badge declared before a fillMaxSize
            // Image ends up underneath it, which is why the first attempt showed no tick.
            if (selected) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(6.dp)
                        .size(26.dp)
                        .clip(CircleShape)
                        .background(MaterialTheme.colorScheme.primary),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Filled.Check,
                        contentDescription = "已选中",
                        tint = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier.size(17.dp),
                    )
                }
            }
            }
            // Which service made it, on the picture itself: a result outlives the setting
            // that produced it, and two services draw differently, so the tag has to travel
            // with the card rather than be inferred from today's setting.
            ProviderTag(
                provider = item.provider,
                onDark = true,
                modifier = Modifier.align(Alignment.TopStart).padding(6.dp),
            )
            if (onCompare != null) {
                // The comparison lives one level deep (open the photo, then pick 并排);
                // without this chip a result that does have an original is indistinguishable
                // from one that does not.
                Text(
                    "对比",
                    color = MaterialTheme.glow.onScrim,
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(6.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(MaterialTheme.glow.scrim.copy(alpha = 0.62f))
                        .clickable { onCompare() }
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                )
            }
        }
        if (item.note.isNotBlank()) {
            Spacer(Modifier.height(5.dp))
            Text(
                item.note,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        // The size the service said it made, then the one the file measures. It used to be
        // absent from the card entirely, and an empty string must not become "0×0".
        val size = shownSize(item.actualSize, item.width, item.height)
        Text(
            listOf(relativeTime(item.createdAt), size).filter { it.isNotEmpty() }.joinToString(" · "),
            style = MaterialTheme.typography.labelMedium,
            // 75% ink measured 3.44:1 on the page; a 14sp line needs 4.5:1.
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
fun DensityChips(current: Density, onPick: (Density) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Density.entries.forEach { entry ->
            ChoiceChip(
                label = entry.label.substringBefore("（"),
                selected = entry == current,
                modifier = Modifier.weight(1f),
                onClick = { onPick(entry) },
            )
        }
    }
}

@Composable
fun ChoiceChip(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    secondLine: String? = null,
    /**
     * False greys the chip out and makes it inert.
     *
     * Used for a choice that does not apply to the service in force — 排队/直连 while Qwen is
     * selected, which only has a queue. It is not an error and nothing is written: the note
     * beside it says why, and the stored setting is left exactly as the user had it.
     */
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    // Splitting the label on a space inside this component was wrong: it also cut
    // "1 张" into "1" / "张" and collapsed the target to 27dp wide. The extra line
    // is now opt-in per call site, and there is a floor on the width either way.
    val shape = RoundedCornerShape(10.dp)
    val content = when {
        !enabled -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
        selected -> MaterialTheme.colorScheme.onPrimaryContainer
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Box(
        modifier = modifier
            .widthIn(min = 52.dp)
            .heightIn(min = 44.dp)
            .clip(shape)
            .background(
                when {
                    !enabled -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
                    selected -> MaterialTheme.colorScheme.primaryContainer
                    else -> MaterialTheme.colorScheme.surfaceVariant
                },
            )
            // Selected and unselected were 1.08:1 apart, so the state rode on hue
            // alone. A 1dp outline gives it a shape, and the outline role sits at
            // 3:1 so the chip boundary is visible on the sheet too.
            .border(
                width = if (selected && enabled) 1.5.dp else 1.dp,
                color = when {
                    !enabled -> MaterialTheme.colorScheme.outline.copy(alpha = 0.4f)
                    selected -> MaterialTheme.colorScheme.primary
                    else -> MaterialTheme.colorScheme.outline
                },
                shape = shape,
            )
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 8.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (selected) {
                // Fill versus no-fill is 1.08:1 apart, so the tick carries the state
                // for anyone who cannot separate those two greys.
                Icon(
                    Icons.Filled.Check,
                    contentDescription = null,
                    tint = if (enabled) MaterialTheme.colorScheme.onPrimaryContainer
                    else content,
                    modifier = Modifier.size(13.dp),
                )
            }
            Text(
                label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = content,
                maxLines = 1,
                textAlign = TextAlign.Center,
            )
            if (secondLine != null) {
                Text(
                    secondLine,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (enabled) content.copy(alpha = 0.8f) else content,
                    maxLines = 1,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

/**
 * The two services as every screen names them: h3 first, the same order the config file and
 * the saved-prompt file use, so the chip order never disagrees with the file order.
 */
internal data class ProviderEntry(val id: String, val short: String, val full: String)

internal val PROVIDERS = listOf(
    ProviderEntry(ImageProvider.H3, "H3", "H3-Image"),
    ProviderEntry(ImageProvider.QWEN, "Qwen", "Qwen-Image-2.1"),
)

/**
 * Choose which service draws the next picture: two capsules, one of them on.
 *
 * The workbench and the settings screen offer the same choice, and they offer it with the
 * same widget — the workbench writes it through immediately, the settings screen keeps it in
 * its draft until 保存 — so the two can never drift into different words for the same thing.
 */
@Composable
fun ProviderChips(
    provider: String,
    onPick: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val current = ImageProvider.normalise(provider)
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        PROVIDERS.forEach { entry ->
            ChoiceChip(
                label = entry.short,
                selected = current == entry.id,
                modifier = Modifier.weight(1f),
                onClick = { onPick(entry.id) },
            )
        }
    }
}

/**
 * The one sentence that matters at submit time, per service.
 *
 * Not a feature list: how many pictures one request may ask for, and whether there is a
 * second way to send it. Those are the two things a user discovers the hard way otherwise.
 */
fun providerCapability(provider: String?): String =
    if (ImageProvider.normalise(provider) == ImageProvider.QWEN) {
        "一次只出 1 张，只走队列（Qwen 没有同步）。"
    } else {
        "一次最多 2 张，队列或同步都行。"
    }

/** 43 秒 / 1 分 20 秒 — matches how long these jobs actually take. */
fun elapsedLabel(seconds: Long): String =
    if (seconds < 60) "$seconds 秒" else "${seconds / 60} 分 ${seconds % 60} 秒"

fun relativeTime(timestamp: Long): String {
    val zone = ZoneId.systemDefault()
    val moment = Instant.ofEpochMilli(timestamp).atZone(zone)
    val today = LocalDate.now(zone)
    val clock = String.format(java.util.Locale.US, "%02d:%02d", moment.hour, moment.minute)
    return when (moment.toLocalDate()) {
        today -> "今天 $clock"
        today.minusDays(1) -> "昨天 $clock"
        else -> "${moment.monthValue} 月 ${moment.dayOfMonth} 日"
    }
}

