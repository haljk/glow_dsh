package dev.haljk.glow.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Create
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.FilterChip
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.haljk.glow.core.AspectRatio
import dev.haljk.glow.core.Chips
import dev.haljk.glow.core.Density
import dev.haljk.glow.data.Favorite
import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.data.ResultScenario
import dev.haljk.glow.ui.theme.GlowColors
import dev.haljk.glow.ui.theme.glow
import kotlinx.coroutines.launch

/**
 * The creation flow from the approved redesign (design/glow-app).
 *
 * The home page only carries the four steps: pick a photo, write/choose one sentence,
 * submit, see the result. Everything rarer (templates, style words, output, service and
 * address, saved-prompt management) lives behind 「更多选项」, the one menu on the home page.
 * The screens here own presentation only; all rules, drafts and jobs stay in GlowViewModel /
 * JobRegistry / GalleryStore, exactly as before.
 */

private val SubbarTitleStyle = TextStyle(
    fontSize = 17.sp,
    lineHeight = 24.sp,
    fontWeight = FontWeight.SemiBold,
)

private val BodySentenceStyle = TextStyle(
    fontSize = 16.sp,
    lineHeight = 26.sp,
)

private val ResultDescStyle = TextStyle(
    fontSize = 17.sp,
    lineHeight = 25.sp,
    fontWeight = FontWeight.Medium,
)

/** Bottom tab bar (创作 / 作品 / 任务), shown on the three top-level pages. */
@Composable
internal fun GlowTabBar(
    current: RootScreen,
    onPick: (RootScreen) -> Unit,
    modifier: Modifier = Modifier,
) {
    val tabs = listOf(
        Triple(RootScreen.CREATE, "创作", Icons.Filled.Create),
        Triple(RootScreen.LIBRARY, "作品", Icons.Filled.List),
        Triple(RootScreen.JOBS, "任务", Icons.Filled.Refresh),
    )
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .navigationBarsPadding(),
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.96f),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        tonalElevation = 0.dp,
    ) {
        Row(
            Modifier.fillMaxWidth().padding(6.dp).height(48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            tabs.forEach { (dest, label, icon) ->
                val selected = current == dest
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(999.dp))
                        .background(
                            if (selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
                        )
                        .clickable(role = Role.Tab) { onPick(dest) },
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        icon,
                        contentDescription = null,
                        tint = if (selected) MaterialTheme.colorScheme.onPrimaryContainer
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        label,
                        style = MaterialTheme.typography.labelLarge,
                        color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
internal fun FlowTopBar(
    title: String,
    onBack: (() -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(start = 6.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) {
            IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                Icon(
                    Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = "返回",
                    tint = MaterialTheme.colorScheme.onSurface,
                )
            }
        } else {
            Spacer(Modifier.width(14.dp))
        }
        Text(
            title,
            style = SubbarTitleStyle,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f).padding(start = 4.dp),
        )
        trailing()
    }
}

@Composable
private fun GoldButton(
    label: String,
    enabled: Boolean = true,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(999.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
            disabledContainerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.42f),
            disabledContentColor = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.55f),
        ),
        elevation = ButtonDefaults.buttonElevation(defaultElevation = 0.dp, pressedElevation = 0.dp),
        contentPadding = PaddingValues(horizontal = 24.dp, vertical = 15.dp),
        modifier = modifier.fillMaxWidth().heightIn(min = 56.dp),
    ) {
        Text(label, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun SecondaryPill(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = modifier,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 12.dp),
        )
    }
}

/** A one-line text button with a real 44dp target; used for quiet secondary entries. */
@Composable
private fun QuietLink(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.primary,
    style: TextStyle = MaterialTheme.typography.labelLarge,
) {
    Text(
        text,
        style = style,
        color = color,
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .clickable(role = Role.Button) { onClick() }
            .padding(horizontal = 8.dp, vertical = 12.dp),
    )
}

@Composable
private fun PromptField(
    vm: GlowViewModel,
    enabled: Boolean,
    placeholder: String,
    minLines: Int = 3,
) {
    OutlinedTextField(
        value = vm.prompt,
        onValueChange = { vm.prompt = it },
        enabled = enabled,
        modifier = Modifier.fillMaxWidth(),
        minLines = minLines,
        maxLines = minLines + 2,
        placeholder = {
            Text(
                placeholder,
                style = BodySentenceStyle,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        textStyle = BodySentenceStyle.copy(color = MaterialTheme.colorScheme.onSurface),
        shape = RoundedCornerShape(20.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = MaterialTheme.colorScheme.outline,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
            disabledBorderColor = MaterialTheme.colorScheme.outlineVariant,
            focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
            disabledContainerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.72f),
            cursorColor = MaterialTheme.colorScheme.primary,
            focusedTextColor = MaterialTheme.colorScheme.onSurface,
            unfocusedTextColor = MaterialTheme.colorScheme.onSurface,
            disabledTextColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.72f),
            focusedPlaceholderColor = MaterialTheme.colorScheme.onSurfaceVariant,
            unfocusedPlaceholderColor = MaterialTheme.colorScheme.onSurfaceVariant,
            disabledPlaceholderColor = MaterialTheme.colorScheme.onSurfaceVariant,
        ),
    )
}

/**
 * The three most useful saved prompts for the current draft, plus 「全部」.
 *
 * Only versions the selected service can actually send are offered here, so a chip never
 * fills the box with a sentence written for the other model. Longer shelves are on the
 * saved-prompt page.
 */
@Composable
private fun FavoriteStrip(
    vm: GlowViewModel,
    onAll: () -> Unit,
) {
    val mode = vm.currentFavoriteMode
    val shelf = vm.favorites.filter { it.mode == Favorite.normaliseMode(mode) }
    val usable = shelf.filter { it.version(vm.settings.provider) != null }
    Row(
        Modifier.fillMaxWidth().padding(top = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            "常用",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(end = 8.dp),
        )
        Row(
            Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            usable.take(3).forEach { favorite ->
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Text(
                        favorite.displayTitle,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .widthIn(max = 104.dp)
                            .clickable(role = Role.Button) { vm.useFavorite(favorite) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                    )
                }
            }
            if (usable.isEmpty()) {
                Text(
                    if (shelf.isEmpty()) "还没有常用词" else "这份清单还没有当前服务的版本",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        QuietLink(
            if (shelf.isNotEmpty()) "全部" else "管理",
            onClick = onAll,
            modifier = Modifier.padding(start = 2.dp),
        )
    }
}

@Composable
private fun RunningProgress(snapshot: JobRegistry.Snapshot) {
    val isEdit = snapshot.summary.startsWith("精修")
    val verb = if (isEdit) "正在修图" else "正在生成"
    val label = when {
        snapshot.stage == JobRegistry.Stage.QUEUED && snapshot.queuePosition > 1 ->
            "$verb · 排队第 ${snapshot.queuePosition} 位"
        snapshot.percent != null && snapshot.stage != JobRegistry.Stage.QUEUED ->
            "$verb · ${snapshot.percent}%"
        snapshot.modelSeconds > 0 -> "$verb · 已用 ${elapsedLabel(snapshot.modelSeconds.toLong())}"
        else -> "$verb…"
    }
    Column(Modifier.fillMaxWidth().padding(bottom = 4.dp)) {
        Text(
            "$verb，可以离开这一页；结果好了会进「作品」，完成时会直接给你看",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        )
        Text(
            label,
            style = TextStyle(
                fontSize = 17.sp,
                lineHeight = 24.sp,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.primary,
            ),
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        )
        val percent = snapshot.percent
        if (percent != null && snapshot.stage != JobRegistry.Stage.QUEUED) {
            LinearProgressIndicator(
                progress = { (percent / 100f).coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(999.dp)),
                color = MaterialTheme.colorScheme.primary,
                trackColor = MaterialTheme.colorScheme.outlineVariant,
            )
        } else {
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(999.dp)),
                color = MaterialTheme.colorScheme.primary,
                trackColor = MaterialTheme.colorScheme.outlineVariant,
            )
        }
    }
}

/** 首页：选照片 → 写/点一句 → 开始修图。 */
@Composable
internal fun CreateScreen(
    vm: GlowViewModel,
    running: JobRegistry.Snapshot?,
    onMore: () -> Unit,
    onText: () -> Unit,
    onAllFavorites: () -> Unit,
    onTab: (RootScreen) -> Unit,
) {
    val pickImage = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) vm.pickRef(listOf(uri.toString()))
    }
    val launchPick: () -> Unit = {
        pickImage.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }
    val busy = running != null

    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 4.dp, bottom = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "阁楼",
                style = TextStyle(
                    fontFamily = dev.haljk.glow.ui.theme.GlowDisplayFont,
                    fontSize = 30.sp,
                    lineHeight = 38.sp,
                    fontWeight = FontWeight.Medium,
                    letterSpacing = 1.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                ),
                modifier = Modifier.weight(1f),
            )
            IconButton(
                onClick = onMore,
                modifier = Modifier.size(48.dp),
            ) {
                Icon(
                    Icons.Filled.MoreVert,
                    contentDescription = "更多选项",
                    tint = MaterialTheme.colorScheme.onSurface,
                )
            }
        }

        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Spacer(Modifier.height(4.dp))
            PhotoStage(vm = vm, enabled = !busy, onPick = launchPick)
            Spacer(Modifier.height(16.dp))
            Text(
                "想让这张图怎么变？",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            PromptField(
                vm = vm,
                enabled = !busy,
                placeholder = "比如：背景换成海边日落，保持原来的光线和肤色",
            )
            Spacer(Modifier.height(10.dp))
            if (!busy) {
                FavoriteStrip(vm = vm, onAll = onAllFavorites)
                Spacer(Modifier.height(14.dp))
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    QuietLink(
                        "没有照片？写一句话出图",
                        onClick = onText,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
            Spacer(Modifier.height(12.dp))
        }

        Column(Modifier.fillMaxWidth().imePadding()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.background)
                    .padding(horizontal = 16.dp)
                    .padding(top = 6.dp, bottom = 6.dp),
            ) {
                if (busy) {
                    RunningProgress(running)
                } else {
                    val hint = when {
                        vm.refs.isEmpty() && vm.prompt.isBlank() ->
                            "先选一张照片，再写一句想让这张图怎么变"
                        vm.refs.isEmpty() -> "先选一张照片"
                        vm.prompt.isBlank() -> "写一句想让这张图怎么变"
                        else -> null
                    }
                    if (hint != null) {
                        Text(
                            hint,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
                        )
                    }
                    GoldButton(
                        label = "开始修图",
                        enabled = vm.canSubmit(),
                        onClick = { vm.submit() },
                    )
                }
            }
            GlowTabBar(current = RootScreen.CREATE, onPick = onTab)
        }
    }
}

@Composable
private fun PhotoStage(
    vm: GlowViewModel,
    enabled: Boolean,
    onPick: () -> Unit,
) {
    val ref = vm.refs.firstOrNull()
    val shape = RoundedCornerShape(28.dp)
    Surface(
        shape = shape,
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(5f / 4f)
            .clip(shape)
            .then(
                if (enabled && ref == null) {
                    Modifier.clickable(role = Role.Button, onClick = onPick)
                } else {
                    Modifier
                },
            ),
    ) {
        Box(Modifier.fillMaxSize()) {
            if (ref == null) {
                Column(
                    Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(
                        Modifier
                            .size(54.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.primaryContainer),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Filled.Add,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(26.dp),
                        )
                    }
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "选一张照片",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "点一下，从相册里挑一张",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                val bitmap = rememberUriBitmap(ref.uri, targetPx = 1000)
                if (bitmap != null) {
                    Image(
                        bitmap = bitmap,
                        contentDescription = "已选的照片",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                if (enabled) {
                    Surface(
                        onClick = onPick,
                        shape = RoundedCornerShape(999.dp),
                        color = MaterialTheme.glow.mediaGlass,
                        border = BorderStroke(1.dp, MaterialTheme.glow.mediaLine),
                        modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp),
                    ) {
                        Text(
                            "换一张",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.glow.onScrim,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 11.dp),
                        )
                    }
                }
            }
        }
    }
}

/** 写一句话出图：与首页同一套极简结构。 */
@Composable
internal fun TextScreen(
    vm: GlowViewModel,
    running: JobRegistry.Snapshot?,
    onBack: () -> Unit,
    onTemplate: () -> Unit,
    onStyle: () -> Unit,
    onInstruction: () -> Unit,
    onOutput: () -> Unit,
    onAllFavorites: () -> Unit,
    onSaveFavorite: () -> Unit,
) {
    val busy = running != null
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "写一句话出图", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Spacer(Modifier.height(4.dp))
            Text(
                "想画什么？",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            PromptField(
                vm = vm,
                enabled = !busy,
                placeholder = "大白话就行，比如：平静湖面上的木船和倒影",
                minLines = 5,
            )
            Spacer(Modifier.height(10.dp))
            if (!busy) {
                FavoriteStrip(vm = vm, onAll = onAllFavorites)
                Spacer(Modifier.height(14.dp))
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    QuietLink("用模板填", onClick = onTemplate, style = MaterialTheme.typography.labelMedium)
                    Text("·", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    QuietLink("加点风格", onClick = onStyle, style = MaterialTheme.typography.labelMedium)
                    Text("·", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    QuietLink("看会发送什么", onClick = onInstruction, style = MaterialTheme.typography.labelMedium)
                    Text("·", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    // Saving from this page is the only way a 写一句话 sentence reaches its own
                    // shelf: 更多选项 hangs off the photo home, which always speaks for 改图.
                    QuietLink("存为常用", onClick = onSaveFavorite, style = MaterialTheme.typography.labelMedium)
                }
                Spacer(Modifier.height(12.dp))
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    QuietLink(
                        "画幅与清晰度：${vm.outputSummary()}",
                        onClick = onOutput,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
            Spacer(Modifier.height(12.dp))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .imePadding()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = 16.dp)
                .padding(top = 6.dp, bottom = 10.dp)
                .navigationBarsPadding(),
        ) {
            if (busy) {
                RunningProgress(running)
            } else {
                if (vm.prompt.isBlank()) {
                    Text(
                        "写一句描述，再点「生成图片」",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
                    )
                }
                GoldButton(
                    label = "生成图片",
                    enabled = vm.canSubmit(),
                    onClick = { vm.submit() },
                )
            }
        }
    }
}

/** 按模板填：五格替换这一句话，提交时由系统拼成模板。 */
@Composable
internal fun TemplateScreen(
    vm: GlowViewModel,
    running: JobRegistry.Snapshot?,
    onBack: () -> Unit,
    onInstruction: () -> Unit,
    onGenerate: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "按模板填", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Spacer(Modifier.height(2.dp))
            Text(
                "五个格子各填一句，空着也会用默认描述。",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            TextTemplateFields(vm)
            Spacer(Modifier.height(10.dp))
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                QuietLink(
                    "看会发送什么",
                    onClick = onInstruction,
                    style = MaterialTheme.typography.labelMedium,
                )
            }
            Spacer(Modifier.height(12.dp))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .imePadding()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = 16.dp)
                .padding(top = 6.dp, bottom = 10.dp)
                .navigationBarsPadding(),
        ) {
            if (running != null) {
                RunningProgress(running)
            } else {
                GoldButton(
                    label = "生成图片",
                    enabled = vm.canSubmit(),
                    onClick = {
                        vm.useTemplate = true
                        vm.submit()
                        onGenerate()
                    },
                )
            }
        }
    }
}

/** 加点风格：点一个词，就接到刚才那句话后面。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun StyleScreen(
    vm: GlowViewModel,
    onBack: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "加点风格", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Text(
                "点一个词，就接到刚才那句话后面。一个词都没点，发送的内容一个字也不会变。",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(4.dp))
            ChipRow("风格", Chips.style) { vm.appendWord(it) }
            ChipRow("光线", Chips.light) { vm.appendWord(it) }
            ChipRow("镜头", Chips.shot) { vm.appendWord(it) }
            Spacer(Modifier.height(12.dp))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = 16.dp)
                .padding(top = 6.dp, bottom = 10.dp)
                .navigationBarsPadding(),
        ) {
            GoldButton(label = "完成", onClick = onBack)
        }
    }
}

/** 输出设置页：写一句话与精修共用一套控件，按当前场景显示对应项。 */
@Composable
internal fun OutputScreen(
    vm: GlowViewModel,
    onBack: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "输出设置", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Text(
                "最终会是 ${vm.resolvedSizeLabel()}",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(14.dp))
            Text("比例", style = MaterialTheme.typography.labelLarge)
            Spacer(Modifier.height(8.dp))
            if (vm.scenario != Scenario.TEXT) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceChip(
                        label = "跟随原图",
                        secondLine = if (vm.autoSize) "当前" else null,
                        selected = vm.autoSize,
                        modifier = Modifier.weight(1f),
                        onClick = { vm.autoSize = true },
                    )
                }
                Spacer(Modifier.height(8.dp))
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                AspectRatio.entries.forEach { entry ->
                    ChoiceChip(
                        label = entry.id,
                        secondLine = entry.label,
                        selected = (vm.scenario == Scenario.TEXT || !vm.autoSize) && vm.ratio == entry,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            vm.autoSize = false
                            vm.ratio = entry
                        },
                    )
                }
            }
            Spacer(Modifier.height(18.dp))
            Text("清晰度", style = MaterialTheme.typography.labelLarge)
            Spacer(Modifier.height(8.dp))
            DensityChips(vm.quality) { vm.quality = it }
            if (vm.scenario == Scenario.TEXT) {
                Spacer(Modifier.height(18.dp))
                Text("张数", style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.height(8.dp))
                val most = vm.maxBatchCount()
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    (1..most).forEach { value ->
                        ChoiceChip(
                            label = "$value 张",
                            selected = vm.batchCount.coerceIn(1, most) == value,
                            onClick = { vm.batchCount = value },
                        )
                    }
                }
                if (most == 1) {
                    Text(
                        "${providerLongLabel(vm.settings.provider)} 一次只出 1 张。",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = 16.dp)
                .padding(top = 6.dp, bottom = 10.dp)
                .navigationBarsPadding(),
        ) {
            GoldButton(label = "完成", onClick = onBack)
        }
    }
}

/** 看会发送什么：只读预览，逐字展示最终发出去的内容。 */
@Composable
internal fun InstructionScreen(
    vm: GlowViewModel,
    onBack: () -> Unit,
) {
    val (typed, sent) = vm.previewParts()
    val asWritten = sent == typed || typed == "（还没写）"
    val templateMode = vm.scenario == Scenario.TEXT && vm.useTemplate
    val marked = remember(typed, sent, asWritten) {
        buildAnnotatedString {
            val needle = typed.takeIf { !asWritten && it.isNotBlank() && it != "（还没写）" }
            if (needle == null) {
                append(sent)
            } else {
                var cursor = 0
                while (true) {
                    val at = sent.indexOf(needle, cursor)
                    if (at < 0) break
                    append(sent.substring(cursor, at))
                    withStyle(SpanStyle(color = GlowColors.PrimaryStrong)) {
                        append(needle)
                    }
                    cursor = at + needle.length
                }
                append(sent.substring(cursor))
            }
        }
    }
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "会发送的指令", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Surface(
                shape = RoundedCornerShape(999.dp),
                color = MaterialTheme.colorScheme.surfaceVariant,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Text(
                    if (templateMode) "按模板拼好" else "直接发送",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
            Spacer(Modifier.height(10.dp))
            Text(
                when {
                    asWritten && vm.scenario == Scenario.RETOUCH ->
                        "这就是发出去的全部内容：模板一个字都不加，「图1」也原样发。"
                    asWritten -> "发出去的就是这一句。"
                    else -> "金色是你写的那句，其余是应用补的约束。"
                },
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(12.dp))
            Surface(
                shape = RoundedCornerShape(18.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    marked,
                    style = BodySentenceStyle,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.padding(16.dp),
                )
            }
            Spacer(Modifier.height(16.dp))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = 16.dp)
                .padding(top = 6.dp, bottom = 10.dp)
                .navigationBarsPadding(),
        ) {
            GoldButton(label = "知道了", onClick = onBack)
        }
    }
}

/** 存为常用：给刚写的一句起个短名字，存进当前场景的清单。 */
@Composable
internal fun FavoriteSaveScreen(
    vm: GlowViewModel,
    onBack: () -> Unit,
    onSaved: () -> Unit,
) {
    val modeLabel = if (vm.currentFavoriteMode == Favorite.MODE_EDIT) "改图" else "写一句话"
    val count = vm.favoriteCount(vm.currentFavoriteMode)
    var name by remember { mutableStateOf("") }
    val clean = name.trim()
    val tooLong = dev.haljk.glow.data.FavoriteStore.countChars(clean) > dev.haljk.glow.data.FavoriteStore.MAX_TITLE
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "存为常用", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Text(
                "要存的这句话",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surfaceVariant,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    vm.prompt.ifBlank { "（还没写）" },
                    style = BodySentenceStyle,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.padding(16.dp),
                )
            }
            Spacer(Modifier.height(18.dp))
            Text(
                "名字",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                singleLine = true,
                placeholder = { Text("给这句起个短名字，比如：城市换海滩") },
                textStyle = MaterialTheme.typography.bodyLarge,
                shape = RoundedCornerShape(18.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = MaterialTheme.colorScheme.outline,
                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
                    cursorColor = MaterialTheme.colorScheme.primary,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(8.dp))
            Text(
                "存进「$modeLabel」清单，现在 $count/${dev.haljk.glow.data.FavoriteStore.MAX} 条。名字最多 40 字。",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (tooLong) {
                Text(
                    "名字太长了：最多 ${dev.haljk.glow.data.FavoriteStore.MAX_TITLE} 字。",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            Spacer(Modifier.height(18.dp))
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    "列表里只显示名字，点名字就把这句原话填回输入框。",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(14.dp),
                )
            }
            Spacer(Modifier.height(16.dp))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .imePadding()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = 16.dp)
                .padding(top = 6.dp, bottom = 10.dp)
                .navigationBarsPadding(),
        ) {
            GoldButton(
                label = "保存",
                enabled = clean.isNotEmpty() && !tooLong,
                onClick = {
                    // A full list, a duplicate name or a wording the store refuses writes
                    // nothing: stay on the form so the sentence in the toast is readable.
                    if (vm.saveFavorite(clean)) onSaved()
                },
            )
        }
    }
}

/** 更多选项：首页只留核心四步，其余都在这里。 */
@Composable
internal fun MoreScreen(
    vm: GlowViewModel,
    onBack: () -> Unit,
    onOutputText: () -> Unit,
    onOutputRetouch: () -> Unit,
    onSettings: () -> Unit,
    onFavorites: () -> Unit,
    onSaveFavorite: () -> Unit,
    onInstruction: () -> Unit,
    onTemplate: () -> Unit,
    onStyle: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "更多选项", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Text(
                "首页只留「选照片、写一句、开始修图」。不常用的都在这里。",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 4.dp, bottom = 4.dp),
            )
            MoreGroupLabel("出图与地址")
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column {
                    MoreRow("输出设置 · 写一句话", "画幅、清晰度与张数", onOutputText)
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    MoreRow("输出比例 · 精修", "跟随原图，或手动指定比例", onOutputRetouch)
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    MoreRow("图像服务与地址", "H3 / Qwen、连哪台电脑、导出与导入配置", onSettings)
                }
            }
            MoreGroupLabel("提示词")
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column {
                    MoreRow("常用提示词", "管理「改图」与「写一句话」两份清单", onFavorites)
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    MoreRow("把当前这句话存为常用", "下次点一下就能填回来", onSaveFavorite)
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    MoreRow("看会发送什么", "发送前看一眼最终内容", onInstruction)
                }
            }
            MoreGroupLabel("写一句话出图时")
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column {
                    MoreRow("按模板填", "五个格子各填一句", onTemplate)
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    MoreRow("加点风格", "电影感、光线、镜头这些词", onStyle)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun MoreGroupLabel(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 4.dp, top = 18.dp, bottom = 8.dp),
    )
}

@Composable
private fun MoreRow(
    title: String,
    sub: String,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clickable(role = Role.Button) { onClick() }
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                title,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                sub,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 3.dp),
            )
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * 常用提示词：点一行就填回输入框，点右侧的笔才进编辑。
 *
 * Two tabs mirror the two shelves (改图 / 写一句话). Editing is the existing manager sheet,
 * opened on the shelf being shown; choosing a name follows the shelf's own scene, unchanged
 * from how favorites already worked.
 */
@Composable
internal fun FavoritesPickScreen(
    vm: GlowViewModel,
    initialMode: String,
    onBack: () -> Unit,
    onPicked: (Favorite) -> Unit,
    onNewInMode: (String) -> Unit,
) {
    var mode by remember(initialMode) { mutableStateOf(Favorite.normaliseMode(initialMode)) }
    var showManager by remember { mutableStateOf(false) }
    var managerMode by remember { mutableStateOf(mode) }
    var pendingDelete by remember { mutableStateOf<Favorite?>(null) }
    val items = vm.favorites.filter { it.mode == mode }
    val other = if (mode == Favorite.MODE_EDIT) Favorite.MODE_TEXT else Favorite.MODE_EDIT

    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "常用提示词", onBack = onBack) {
            TextButton(
                onClick = {
                    managerMode = mode
                    showManager = true
                },
                modifier = Modifier.heightIn(min = 48.dp),
            ) { Text("管理", color = MaterialTheme.colorScheme.primary) }
        }
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                ShelfTab(
                    label = "写一句话 ${vm.favoriteCount(Favorite.MODE_TEXT)}/${dev.haljk.glow.data.FavoriteStore.MAX}",
                    selected = mode == Favorite.MODE_TEXT,
                    modifier = Modifier.weight(1f),
                    onClick = { mode = Favorite.MODE_TEXT },
                )
                ShelfTab(
                    label = "改图 ${vm.favoriteCount(Favorite.MODE_EDIT)}/${dev.haljk.glow.data.FavoriteStore.MAX}",
                    selected = mode == Favorite.MODE_EDIT,
                    modifier = Modifier.weight(1f),
                    onClick = { mode = Favorite.MODE_EDIT },
                )
            }
            Text(
                "点一行，这句就填回输入框；点右侧的笔可以改名字和文案。每份清单最多 10 条。",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 12.dp, bottom = 12.dp),
            )
            if (items.isEmpty()) {
                Text(
                    "这份清单还没有常用词。在创作首页或「写一句话出图」页写好一句，点「存为常用」就会出现在这里。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 12.dp),
                )
            } else {
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column {
                        items.forEachIndexed { index, favorite ->
                            if (index > 0) {
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            }
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 64.dp)
                                    .padding(start = 16.dp, end = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(
                                    Modifier
                                        .weight(1f)
                                        .clickable(role = Role.Button) {
                                            // A missing version for the selected service only says so
                                            // and stays here: switching pages with an unchanged box
                                            // would look as if a sentence had been filled in.
                                            val usable = favorite.version(vm.settings.provider) != null
                                            vm.useFavorite(favorite)
                                            if (usable) onPicked(favorite)
                                        }
                                        .padding(vertical = 10.dp),
                                ) {
                                    Text(
                                        favorite.displayTitle,
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Row(
                                        Modifier.padding(top = 4.dp),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Favorite.PROVIDERS.forEach { providerId ->
                                            val has = favorite.version(providerId) != null
                                            Surface(
                                                shape = RoundedCornerShape(999.dp),
                                                color = if (has) MaterialTheme.colorScheme.primaryContainer
                                                else MaterialTheme.colorScheme.surfaceVariant,
                                            ) {
                                                Text(
                                                    "${providerShortLabel(providerId)} ${if (has) "已写" else "未写"}",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = if (has) MaterialTheme.colorScheme.onPrimaryContainer
                                                    else MaterialTheme.colorScheme.onSurfaceVariant,
                                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                                IconButton(
                                    onClick = {
                                        vm.selectFavoriteManagerMode(favorite.mode)
                                        managerMode = favorite.mode
                                        showManager = true
                                    },
                                    modifier = Modifier.size(48.dp),
                                ) {
                                    Icon(
                                        Icons.Filled.Edit,
                                        contentDescription = "编辑「${favorite.displayTitle}」",
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    "改名字、写两个服务各自的文案、上下移动顺序或删除，都在右侧的笔里；删除会再确认一次。",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(14.dp),
                )
            }
            Spacer(Modifier.height(16.dp))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = 16.dp)
                .padding(top = 6.dp, bottom = 10.dp)
                .navigationBarsPadding(),
        ) {
            GoldButton(
                label = "去写一条",
                onClick = { onNewInMode(if (mode == Favorite.MODE_EDIT) Favorite.MODE_EDIT else Favorite.MODE_TEXT) },
            )
        }
    }

    if (showManager) {
        FavoritesManagerSheet(
            vm = vm,
            initialMode = managerMode,
            onDismiss = { showManager = false },
            onDelete = { pendingDelete = it },
        )
    }

    val doomed = pendingDelete
    if (doomed != null) {
        val cancelFocus = remember { FocusRequester() }
        LaunchedEffect(Unit) { cancelFocus.requestFocus() }
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            containerColor = GlowColors.Dialog,
            title = { Text("删除这个常用？") },
            text = {
                Text(
                    "「${doomed.displayTitle}」会被删掉，两个服务的那几版一起，不能恢复。",
                    style = MaterialTheme.typography.bodyMedium,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.removeFavorite(doomed)
                    pendingDelete = null
                }) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(
                    onClick = { pendingDelete = null },
                    modifier = Modifier.focusRequester(cancelFocus),
                ) { Text("不删了") }
            },
        )
    }
}

@Composable
private fun ShelfTab(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(999.dp)
    Box(
        modifier
            .heightIn(min = 48.dp)
            .clip(shape)
            .background(
                if (selected) MaterialTheme.colorScheme.primaryContainer
                else MaterialTheme.colorScheme.surface,
            )
            .border(
                if (selected) 1.5.dp else 1.dp,
                if (selected) MaterialTheme.colorScheme.primary
                else MaterialTheme.colorScheme.outlineVariant,
                shape,
            )
            .clickable(role = Role.Tab) { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelLarge,
            color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer
            else MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * 结果：提交完成后的落地页。
 *
 * One big picture, one sentence, one primary 「存到相册」, plus the two things a person
 * actually does next (改/写 一张 or 看大图/对比). Tasks, archive and delete stay out of the
 * way — those live on their own pages.
 */
@Composable
internal fun ResultScreen(
    vm: GlowViewModel,
    name: String,
    onBack: () -> Unit,
    onOpenLibrary: () -> Unit,
    onEditAgain: () -> Unit,
    onWriteAgain: () -> Unit,
) {
    val item = vm.itemByName(name)
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val requestWrite = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && item != null) {
            scope.launch { export(context, vm.fileOf(item), vm::post) }
        } else if (!granted) {
            vm.post("没有存储权限，无法存到相册")
        }
    }
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        FlowTopBar(title = "结果", onBack = onBack) {
            IconButton(onClick = onOpenLibrary, modifier = Modifier.size(48.dp)) {
                Icon(
                    Icons.Filled.List,
                    contentDescription = "全部作品",
                    tint = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
        if (item == null) {
            Box(Modifier.weight(1f).fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                Text(
                    "这张图还没出现在列表里，去「作品」里看一眼。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 10.dp).navigationBarsPadding(),
            ) {
                GoldButton(label = "去作品", onClick = onOpenLibrary)
            }
        } else {
            val isEdit = item.isEdit || item.scenario == ResultScenario.RETOUCH
            val bitmap = rememberFileBitmap(vm.fileOf(item), targetPx = 1600)
            val ratio = item.ratio.takeIf { it > 0f } ?: 1f
            Column(
                Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp),
            ) {
                Spacer(Modifier.height(4.dp))
                Surface(
                    shape = RoundedCornerShape(28.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(ratio.coerceIn(0.78f, 1.55f))
                        .clip(RoundedCornerShape(28.dp)),
                ) {
                    if (bitmap != null) {
                        Image(
                            bitmap = bitmap,
                            contentDescription = "生成结果",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
                Spacer(Modifier.height(16.dp))
                Text(
                    item.note.ifBlank { item.prompt }.ifBlank { "（没有描述）" },
                    style = ResultDescStyle,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Spacer(Modifier.height(6.dp))
                val size = shownSize(item.actualSize, item.width, item.height)
                val elapsed = item.elapsedLabel()
                Text(
                    listOfNotNull(
                        providerShortLabel(item.provider),
                        size.takeIf { it.isNotEmpty() },
                        elapsed.takeIf { it.isNotEmpty() }?.let { "用时 $it" },
                    ).joinToString(" · "),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(16.dp))
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (isEdit) {
                        SecondaryPill(
                            label = "再改一张",
                            onClick = {
                                vm.continueEditing(item)
                                onEditAgain()
                            },
                        )
                        val hasOriginal = vm.originalOf(item) != null
                        QuietLink(
                            if (hasOriginal) "看原图对比" else "看这张大图",
                            onClick = {
                                vm.openInSideBySide = hasOriginal
                                vm.viewing = item
                            },
                        )
                    } else {
                        SecondaryPill(
                            label = "再写一张",
                            onClick = {
                                vm.scenario = Scenario.TEXT
                                onWriteAgain()
                            },
                        )
                        QuietLink(
                            "看这张大图",
                            onClick = {
                                vm.openInSideBySide = false
                                vm.viewing = item
                            },
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.background)
                    .padding(horizontal = 16.dp)
                    .padding(top = 6.dp, bottom = 10.dp)
                    .navigationBarsPadding(),
            ) {
                GoldButton(
                    label = "存到相册",
                    onClick = {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            scope.launch { export(context, vm.fileOf(item), vm::post) }
                        } else {
                            requestWrite.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        }
                    },
                )
            }
        }
    }
}
