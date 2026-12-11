package dev.haljk.glow.ui

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import android.app.Activity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.foundation.Canvas
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlin.math.min
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.ui.theme.glow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.abs

private enum class CompareMode(val label: String) {
    /** One full-size image at a time, flipped by swipe or tap. Default on a phone. */
    SWITCH("切换"),
    SIDE("并排"),
    WIPE("滑动"),
}

/** Modes offered when a reference image exists; side-by-side is opt-in on a phone. */
private val COMPARE_MODES = listOf(CompareMode.SWITCH, CompareMode.SIDE, CompareMode.WIPE)

/**
 * Full-screen viewer.
 *
 * Deliberately not a Scaffold: the chrome here is a fixed dark surface in both
 * themes, and the picture should get every pixel between the two bars. The
 * previous version used a light TopAppBar with white text on it, which made the
 * title and the only exit control literally invisible in light mode.
 */
@Composable
fun ViewerScreen(
    vm: GlowViewModel,
    item: GalleryItem,
    onClose: () -> Unit,
    /**
     * Called after the workbench has been filled in from this result. The caller has to
     * take the user back there: this screen knows nothing about which page is underneath.
     */
    onBackToWorkbench: () -> Unit = {},
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    // The viewer is a dark surface in both themes, so the system bar icons must be light
    // here regardless of the app theme — otherwise light mode draws dark icons on the
    // black chrome and the status bar disappears.
    val view = LocalView.current
    val darkTheme = isSystemInDarkTheme()
    DisposableEffect(Unit) {
        val activity = view.context as? Activity
        val controller = activity?.window?.let { WindowCompat.getInsetsController(it, view) }
        controller?.isAppearanceLightStatusBars = false
        controller?.isAppearanceLightNavigationBars = false
        onDispose {
            controller?.isAppearanceLightStatusBars = !darkTheme
            controller?.isAppearanceLightNavigationBars = !darkTheme
        }
    }

    val resultFile = vm.fileOf(item)
    val refFile = vm.originalOf(item)
    val chrome = MaterialTheme.glow.viewerSurface
    val onChrome = MaterialTheme.glow.viewerContent
    val danger = MaterialTheme.glow.viewerDanger

    var mode by remember { mutableStateOf(if (vm.openInSideBySide && refFile != null) CompareMode.SIDE else CompareMode.SWITCH) }
    var fraction by remember { mutableFloatStateOf(0.5f) }
    var showReference by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var hintVisible by remember { mutableStateOf(true) }
    // 1:1 only means anything for a single upscaled picture; the comparison modes fit their
    // panes on purpose, so the toggle is offered only when there is nothing to compare to.
    var actualPixels by remember { mutableStateOf(false) }

    LaunchedEffect(mode, showReference) {
        hintVisible = true
        delay(3000)
        hintVisible = false
    }

    val requestWrite = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) scope.launch { export(context, resultFile, vm::post) }
        else vm.post("没有存储权限，无法存到相册")
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(chrome)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        // ---------------------------------------------------------------- chrome
        Row(
            Modifier
                .fillMaxWidth()
                .height(48.dp)
                // Both ends on the 16dp rail: the arrow sat at 16dp while the
                // 原图/结果 pill ended at 8.4dp, which read as a lopsided bar.
                .padding(start = 4.dp, end = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onClose, modifier = Modifier.size(48.dp)) {
                Icon(
                    Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = "返回",
                    tint = onChrome,
                )
            }
            Column(Modifier.weight(1f).padding(start = 4.dp, end = 12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    // The same tag the card carried: a result outlives the setting that made
                    // it, and the two services draw differently.
                    ProviderTag(item.provider, onDark = true)
                    Spacer(Modifier.width(6.dp))
                    Text(
                        // Falling back to the pixel size put the same string on both
                        // lines; when the user typed nothing, the date is more useful.
                        item.note.ifBlank { relativeTime(item.createdAt) },
                        style = MaterialTheme.typography.titleMedium,
                        color = onChrome,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                Text(
                    // What the service said it produced first, then the measurement; a
                    // missing piece is dropped instead of leaving a dangling separator.
                    listOf(
                        shownSize(item.actualSize, item.width, item.height),
                        item.elapsedLabel(),
                    ).filter { it.isNotEmpty() }.joinToString(" · "),
                    style = MaterialTheme.typography.labelMedium,
                    color = onChrome.copy(alpha = 0.7f),
                    maxLines = 1,
                )
            }
            // Only the switch mode has a "which one am I looking at" question; in
            // side-by-side and wipe both panes are on screen at once, so the pill
            // did nothing there.
            if (refFile != null && mode == CompareMode.SWITCH) {
                Row(
                    Modifier
                        .clip(RoundedCornerShape(16.dp))
                        .background(onChrome.copy(alpha = 0.12f))
                        .padding(2.dp),
                ) {
                    SwitchPill("原图", showReference, chrome, onChrome) { showReference = true }
                    SwitchPill("结果", !showReference, chrome, onChrome) { showReference = false }
                }
            }
        }

        // ------------------------------------------------------------------ image
        val resultBitmap = rememberFileBitmap(resultFile, targetPx = 2048)
        var imageBox by remember { mutableStateOf(IntSize.Zero) }
        val boxDensity = LocalDensity.current
        Box(
            Modifier.weight(1f).fillMaxWidth().onSizeChanged { imageBox = it },
            contentAlignment = Alignment.Center,
        ) {
            when (mode) {
                CompareMode.SWITCH -> SwitchCompare(
                    referenceFile = refFile,
                    resultFile = resultFile,
                    showReference = showReference,
                    onToggle = { showReference = !showReference },
                    actualPixels = actualPixels,
                )

                CompareMode.SIDE -> ZoomableArea(Modifier.fillMaxSize()) {
                    Row(
                    Modifier.fillMaxSize(),
                    // Two nearly identical pictures butted together are unreadable:
                    // the seam is what tells you there are two of them.
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    LabeledPane("原图", refFile, Modifier.weight(1f)) {
                        showReference = true
                        mode = CompareMode.SWITCH
                    }
                    LabeledPane("结果", resultFile, Modifier.weight(1f)) {
                        showReference = false
                        mode = CompareMode.SWITCH
                    }
                    }
                }

                CompareMode.WIPE -> WipeCompare(
                    referenceFile = refFile,
                    resultFile = resultFile,
                    recordedWidth = item.width,
                    recordedHeight = item.height,
                    fraction = fraction,
                    onFractionChange = { fraction = it },
                )
            }

            // One label row for both split modes, anchored to the photo rather than
            // to the pane: side-by-side used to label at the top of the picture and
            // wipe at the bottom of the screen, so switching moved the same words.
            if (refFile != null && mode != CompareMode.SWITCH &&
                resultBitmap != null && imageBox.height > 0
            ) {
                // Full-width photo height, i.e. the size the wipe view draws at, so the
                // label row lands on the same line in both split modes instead of
                // following each pane's own size.
                val photoHeight = min(
                    imageBox.height.toFloat(),
                    imageBox.width * resultBitmap.height.toFloat() / resultBitmap.width,
                )
                val photoBottom = (imageBox.height - photoHeight) / 2f + photoHeight
                Box(
                    Modifier
                        .align(Alignment.TopStart)
                        .offset {
                            // 24dp below the picture: on the photo the tag fought the
                            // image for contrast (a grey pill on a white frame), and the
                            // other mode drew the same tag on plain black.
                            IntOffset(0, (photoBottom + with(boxDensity) { 24.dp.toPx() }).toInt())
                        }
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp),
                ) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        PaneTag("原图")
                        PaneTag("结果")
                    }
                }
            }

            val hintText = when {
                refFile != null && mode == CompareMode.SWITCH -> "左右滑动切换原图与结果"
                refFile != null && mode == CompareMode.WIPE -> "拖动分界线对比"
                refFile == null -> "双指缩放 · 双击放大"
                else -> ""
            }
            val hintAlpha by animateFloatAsState(
                targetValue = if (hintVisible) 1f else 0f,
                animationSpec = tween(400),
                label = "hint",
            )
            if (hintText.isNotEmpty() && hintAlpha > 0.01f) {
                Text(
                    hintText,
                    color = onChrome.copy(alpha = 0.85f),
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 16.dp)
                        .graphicsLayer { alpha = hintAlpha }
                        .clip(RoundedCornerShape(8.dp))
                        .background(MaterialTheme.glow.scrim.copy(alpha = 0.45f))
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                )
            }
        }

        // ------------------------------------------------------- thumbnail strip
        // Moving to the next picture used to mean closing the viewer and finding it in the
        // list. A strip of every result keeps the "which one is this" question answerable
        // without losing your place — and it is told which picture is current, so opening,
        // swiping and picking all leave the same square in the middle instead of the strip
        // sitting at the first result while a different one fills the screen.
        val strip = remember(vm.activeItems, vm.archivedItems, item.name) { vm.viewerStrip(item) }
        ThumbnailStrip(
            strip = strip,
            currentName = item.name,
            onPick = { vm.viewing = it },
            fileOf = { vm.fileOf(it) },
        )

        // ------------------------------------------------------------- bottom bar
        if (refFile != null) {
            ModeSegments(current = mode, chrome = chrome, onChrome = onChrome) { mode = it }
        } else {
            // A missing comparison used to be silent: the controls simply were not there,
            // which reads as "the feature disappeared". Name the actual reason — "no copy"
            // and "copies are switched off" look identical on screen and need different fixes.
            Text(
                when {
                    item.isEdit && item.refFiles.isNotEmpty() -> "原图副本已经不在了，所以没法对比"
                    item.isEdit && !vm.settings.keepReferenceCopies ->
                        "「保留参考图副本」是关着的，这张的原图没有被存下来；打开它之后的新任务就能对比"
                    item.isEdit -> "这张的原图没留下来（多半是当时选图的权限失效了），只能看结果"
                    else -> "这是文生图结果，没有原图可对比"
                },
                color = onChrome.copy(alpha = 0.7f),
                style = MaterialTheme.typography.labelMedium,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }
        HorizontalDivider(
            thickness = 1.dp,
            color = onChrome.copy(alpha = 0.10f),
            modifier = Modifier.padding(horizontal = 12.dp),
        )
        Row(
            Modifier
                .fillMaxWidth()
                // Five actions no longer divide evenly on a phone: forcing them to would
                // clip the longer labels, so they keep their natural width and the strip
                // scrolls instead.
                .horizontalScroll(rememberScrollState())
                .heightIn(min = 56.dp)
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ViewAction("存到相册", onChrome) {
                val needsPermission = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
                    ContextCompat.checkSelfPermission(
                        context,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE,
                    ) != PackageManager.PERMISSION_GRANTED
                if (needsPermission) {
                    requestWrite.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                } else {
                    scope.launch { export(context, resultFile, vm::post) }
                }
            }
            // Two ways of getting this picture back into the next round. Both live here
            // rather than on the grid tile: the tile is one tap away from opening the
            // picture, and a mis-tap there would silently rewrite the workbench.
            ViewAction("按这张重做", onChrome) {
                vm.redoWith(item)
                onClose()
                onBackToWorkbench()
            }
            ViewAction("继续改这张", onChrome) {
                vm.continueEditing(item)
                onClose()
                onBackToWorkbench()
            }
            // Only where there is one picture filling the screen: 并排 and 滑动 both fit their
            // panes deliberately, so a 1:1 switch there would mean nothing.
            if (refFile == null) {
                ViewAction(if (actualPixels) "按屏幕大小" else "按实际像素看", onChrome) {
                    actualPixels = !actualPixels
                }
            }
            ViewAction(if (item.archived) "移出归档" else "归档", onChrome) {
                vm.archive(item, archived = !item.archived)
                onClose()
            }
            ViewAction("删除", danger) { confirmDelete = true }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("删除这张？") },
            text = { Text("图片与它的参考图副本会一起删掉，不能恢复。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    vm.delete(item)
                    onClose()
                }) { Text("删除", color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) { Text("取消") }
            },
        )
    }
}

/** One square of the strip: 48dp is both the picture and the touch target. */
private val THUMB_SIZE = 48.dp

/** The seam between two squares. */
private val THUMB_GAP = 8.dp

/**
 * How far to scroll so an item ends up in the middle of the viewport.
 *
 * Kept as a plain function because it is the one part of "follow the current picture" that can
 * be checked without a screen: the strip itself is laid out by the device, but whether "middle"
 * is arithmetic or a guess is not. The four arguments are the numbers a `LazyListLayoutInfo`
 * hands out, and they share one coordinate space, so the subtraction is meaningful; a positive
 * result scrolls towards the end of the list (the content slides left), a negative one back.
 *
 * An unmeasured viewport — start equals end, which is exactly what the first composition sees
 * before the row has been laid out — answers 0. Any other answer there would be a delta
 * against nothing, and applying it would throw the strip somewhere nobody asked for.
 */
internal fun centeringScrollDelta(
    targetOffset: Float,
    targetSize: Float,
    viewportStart: Float,
    viewportEnd: Float,
): Float {
    if (viewportEnd <= viewportStart) return 0f
    // A zero-size square means the layout has not produced a real item yet; leave it alone
    // rather than scrolling by a number derived from nothing.
    if (targetSize <= 0f) return 0f
    val viewportCentre = (viewportStart + viewportEnd) / 2f
    val targetCentre = targetOffset + targetSize / 2f
    return targetCentre - viewportCentre
}

/**
 * The strip of every result in the list this picture came from.
 *
 * The square for [currentName] is brought to the **middle** of the strip: that is what answers
 * "where am I in this list" without the user counting thumbnails, and it applies equally when
 * the viewer is opened on the 11th picture, when a swipe moves on, and when a square is tapped.
 *
 * The scroll runs once per change of [currentName], never per frame: dragging the strip is a
 * normal thing to do, and a loop that keeps pulling it back would make it impossible. A strip
 * of one square draws nothing at all — the picture already fills the screen.
 */
@Composable
internal fun ThumbnailStrip(
    strip: List<GalleryItem>,
    currentName: String,
    onPick: (GalleryItem) -> Unit,
    fileOf: (GalleryItem) -> File?,
    modifier: Modifier = Modifier,
    state: LazyListState = rememberLazyListState(),
) {
    if (strip.size <= 1) return

    val onChrome = MaterialTheme.glow.viewerContent
    // The row's real width, measured rather than assumed: the gutter that makes "middle"
    // reachable is derived from it, so it has to follow every screen and every rotation.
    var viewportPx by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val edgePadding = with(density) { (viewportPx / 2f).toDp() }

    // The gutter is part of the key on purpose: the first pass runs before the row has been
    // measured, so the width arrives a moment later and the scroll has to be redone against
    // the real one. Rotation lands here too, which is where it belongs.
    LaunchedEffect(currentName, strip, state, edgePadding) {
        val index = strip.indexOfFirst { it.name == currentName }
        if (index < 0) return@LaunchedEffect
        // Nothing can be measured on the first composition: the row is not laid out yet, so
        // the viewport is zero wide and every offset is zero. Wait for the frame that lays it
        // out — a bounded wait, never a loop that could spin if the strip never appears.
        var waited = 0
        while (state.layoutInfo.viewportEndOffset <= state.layoutInfo.viewportStartOffset && waited < 3) {
            withFrameNanos { }
            waited++
        }
        if (state.layoutInfo.viewportEndOffset <= state.layoutInfo.viewportStartOffset) {
            return@LaunchedEffect
        }
        state.animateScrollToItem(index)
        // animateScrollToItem only promises that the square is *in view*, and it lines it up
        // with the start of the strip rather than its middle. One more frame so the final
        // layout is in hand, then close the remaining gap with a plain scroll.
        withFrameNanos { }
        val info = state.layoutInfo
        val target = info.visibleItemsInfo.firstOrNull { it.index == index } ?: return@LaunchedEffect
        val delta = centeringScrollDelta(
            targetOffset = target.offset.toFloat(),
            targetSize = target.size.toFloat(),
            viewportStart = info.viewportStartOffset.toFloat(),
            viewportEnd = info.viewportEndOffset.toFloat(),
        )
        if (delta != 0f) state.scrollBy(delta)
    }

    LazyRow(
        modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .onSizeChanged { viewportPx = it.width },
        state = state,
        // Half a viewport of gutter at each end. Without it the pictures near either end can
        // never reach the middle at all: the content simply runs out first, and the strip
        // ends up pinned at the edge with the current square in the corner.
        contentPadding = PaddingValues(horizontal = edgePadding),
        horizontalArrangement = Arrangement.spacedBy(THUMB_GAP),
    ) {
        items(strip, key = { it.name }) { entry ->
            val isCurrent = entry.name == currentName
            val thumb = rememberFileBitmap(fileOf(entry), targetPx = 160)
            Box(
                Modifier
                    .size(THUMB_SIZE)
                    .clip(RoundedCornerShape(6.dp))
                    .background(onChrome.copy(alpha = 0.10f))
                    .then(
                        if (isCurrent) {
                            Modifier.border(2.dp, onChrome, RoundedCornerShape(6.dp))
                        } else {
                            Modifier
                        },
                    )
                    .clickable { if (!isCurrent) onPick(entry) }
                    // On the square, not on the picture inside it: a thumbnail that failed to
                    // decode was previously a nameless, unreachable box for a screen reader.
                    .semantics { contentDescription = if (isCurrent) "当前这张" else "查看 ${entry.name}" },
                contentAlignment = Alignment.Center,
            ) {
                if (thumb != null) {
                    Image(
                        bitmap = thumb,
                        contentDescription = null,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                }
            }
        }
    }
}

@Composable
private fun SwitchPill(
    label: String,
    selected: Boolean,
    chrome: Color,
    onChrome: Color,
    onClick: () -> Unit,
) {
    Text(
        label,
        color = if (selected) chrome else onChrome.copy(alpha = 0.75f),
        style = MaterialTheme.typography.labelMedium,
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        modifier = Modifier
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) onChrome.copy(alpha = 0.95f) else Color.Transparent)
            .clickable { onClick() }
            .padding(horizontal = 14.dp, vertical = 6.dp),
    )
}

/** Reading "how" is navigation, not a task: it is styled as a selector, not buttons. */
/** "原图" / "结果" tag. One style, one place, so both split modes agree. */
@Composable
private fun PaneTag(label: String) {
    Text(
        label,
        color = MaterialTheme.glow.onScrim.copy(alpha = 0.85f),
        style = MaterialTheme.typography.labelMedium,
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(MaterialTheme.glow.scrim.copy(alpha = 0.5f))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

@Composable
private fun ModeSegments(
    current: CompareMode,
    chrome: Color,
    onChrome: Color,
    onPick: (CompareMode) -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(onChrome.copy(alpha = 0.08f))
            .padding(2.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        COMPARE_MODES.forEach { entry ->
            val selected = entry == current
            // A Text given weight(1f) draws at the start of its slot, which left all
            // three labels hugging the left edge of their segments and the selected
            // one visibly off-centre against its pill. Centre both axes instead.
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = 38.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (selected) onChrome.copy(alpha = 0.95f) else Color.Transparent)
                    .clickable { onPick(entry) },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    entry.label,
                    color = if (selected) chrome else onChrome.copy(alpha = 0.6f),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun RowScope.ViewAction(label: String, color: Color, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(label, color = color, style = MaterialTheme.typography.labelLarge, maxLines = 1)
    }
}


@Composable
private fun LabeledPane(
    label: String,
    file: File?,
    modifier: Modifier = Modifier,
    onClick: () -> Unit = {},
) {
    val bitmap = rememberFileBitmap(file, targetPx = 1400)
    Box(
        modifier
            .fillMaxSize()
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = label,
                modifier = Modifier.fillMaxWidth(),
                contentScale = ContentScale.Fit,
            )
        }

    }
}

/**
 * One full-size image at a time, flipped left/right.
 *
 * A split view leaves each image under 200dp on a 411dp screen, which is useless
 * for judging whether a retouch kept the face. Pinch-zoom only applies when there
 * is nothing to switch to, so the two gestures never fight over the same drag.
 */
@Composable
private fun SwitchCompare(
    referenceFile: File?,
    resultFile: File?,
    showReference: Boolean,
    onToggle: () -> Unit,
    actualPixels: Boolean = false,
) {
    if (referenceFile == null) {
        ZoomableImage(resultFile, actualPixels)
        return
    }
    val bitmap = rememberFileBitmap(if (showReference) referenceFile else resultFile, targetPx = 2048)
    Box(
        modifier = Modifier
            .fillMaxSize()
            .pointerInput(Unit) {
                var travelled = 0f
                detectHorizontalDragGestures(
                    onDragStart = { travelled = 0f },
                    onDragEnd = { if (abs(travelled) > 100f) onToggle() },
                    onHorizontalDrag = { _, delta -> travelled += delta },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
                if (bitmap != null) {
            ZoomableArea(Modifier.fillMaxSize()) {
                Image(
                    bitmap = bitmap,
                    contentDescription = if (showReference) "原图" else "结果",
                    modifier = Modifier.fillMaxSize(),
                    contentScale = ContentScale.Fit,
                )
            }
        }
    }
}

/**
 * Wipe comparison.
 *
 * The reference is drawn on top of the result and clipped to the left of the
 * divider with `clipRect`, so both images keep the same scale and position —
 * without that, each side would re-fit and the comparison would be meaningless.
 *
 * Width comes from `onSizeChanged` rather than `BoxWithConstraints`: wrapping
 * content in a subcomposition stopped touch handling from working elsewhere in
 * this app, and the drag gesture lives right here.
 */
@Composable
private fun WipeCompare(
    referenceFile: File?,
    resultFile: File?,
    /** The size the record says the result has; only used before the file decodes. */
    recordedWidth: Int,
    recordedHeight: Int,
    fraction: Float,
    onFractionChange: (Float) -> Unit,
) {
    val reference = rememberFileBitmap(referenceFile, targetPx = 1800)
    val result = rememberFileBitmap(resultFile, targetPx = 1800)
    var boxSize by remember { mutableStateOf(IntSize.Zero) }
    val density = LocalDensity.current
    ZoomableArea(Modifier.fillMaxSize()) {
    Box(
        Modifier
            .fillMaxSize()
            .onSizeChanged { boxSize = it }
            // Tap to place the divider, drag to sweep it. The tap path matters on a
            // phone: a 2dp handle is not a target, and the whole area is.
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        val down = awaitPointerEvent()
                        val change = down.changes.firstOrNull() ?: continue
                        if (
                            (down.type == PointerEventType.Press || down.type == PointerEventType.Move) &&
                            boxSize.width > 0
                        ) {
                            onFractionChange((change.position.x / boxSize.width).coerceIn(0.02f, 0.98f))
                        }
                    }
                }
            },
    ) {
        // One rectangle for both layers, sized by the result. Fitting each image on its
        // own put the same face at two different heights once the shapes differed, and
        // that is the defect the plugin's own design note calls out. The record's size is
        // the fallback while the file is still decoding, so the layout does not jump once
        // the bitmap arrives; only then does the reference's own shape get a say.
        val shapeWidth = result?.width ?: recordedWidth.takeIf { it > 0 } ?: reference?.width ?: 0
        val shapeHeight = result?.height ?: recordedHeight.takeIf { it > 0 } ?: reference?.height ?: 0
        val photo = photoRect(
            boxWidth = boxSize.width.toFloat(),
            boxHeight = boxSize.height.toFloat(),
            imageWidth = shapeWidth,
            imageHeight = shapeHeight,
        )
        Box(
            Modifier
                .align(Alignment.Center)
                .size(with(density) { photo.width.toDp() }, with(density) { photo.height.toDp() }),
        ) {
            DrawPane(result, "结果", Modifier.fillMaxSize(), ContentScale.Crop)
            DrawPane(
                bitmap = reference,
                label = "原图",
                modifier = Modifier
                    .fillMaxSize()
                    .drawWithContent {
                        clipRect(right = size.width * fraction) {
                            this@drawWithContent.drawContent()
                        }
                    },
                contentScale = ContentScale.Crop,
            )
            if (boxSize.width > 0) {
                // Drawn inside the photo rectangle, so the line stops where the picture
                // does instead of running past it into the hint pill.
                val lineColor = MaterialTheme.glow.onScrim.copy(alpha = 0.9f)
                Canvas(Modifier.fillMaxSize()) {
                    val x = size.width * fraction
                    drawLine(
                        color = lineColor,
                        start = Offset(x, 0f),
                        end = Offset(x, size.height),
                        strokeWidth = 2.dp.toPx(),
                    )
                }
            }
        }
    }
    }
}

@Composable
private fun DrawPane(
    bitmap: ImageBitmap?,
    label: String?,
    modifier: Modifier,
    contentScale: ContentScale = ContentScale.Fit,
) {
    Box(modifier, contentAlignment = Alignment.Center) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = label,
                modifier = Modifier.fillMaxSize(),
                contentScale = contentScale,
            )
        }

    }
}

/**
 * Pinch-to-zoom that leaves single-finger gestures alone.
 *
 * `transformable` consumes the whole event stream, which is why comparison mode had no
 * zoom at all: a single-finger swipe belongs to 切换 and to the 滑动 divider. This consumes
 * only while a second finger is down, so pinch and swipe share the area.
 */
@Composable
private fun ZoomableArea(
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    Box(
        modifier
            .clipToBounds()
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val event = awaitPointerEvent()
                        if (event.changes.size >= 2) {
                            val zoom = event.calculateZoom()
                            if (zoom != 1f) {
                                scale = (scale * zoom).coerceIn(1f, 5f)
                                val pan = event.calculatePan()
                                offset = if (scale <= 1.01f) Offset.Zero else offset + pan
                                event.changes.forEach { it.consume() }
                            }
                        }
                    } while (event.changes.any { it.pressed })
                }
            }
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y
            },
        contentAlignment = Alignment.Center,
        content = content,
    )
}

@Composable
private fun ZoomableImage(file: File?, actualPixels: Boolean = false) {
    // 1:1 decodes bigger on purpose: a 1536px result shown "at actual pixels" must not be
    // softened by the same 2048 budget that is fine for fitting it to the screen.
    val bitmap = rememberFileBitmap(file, targetPx = if (actualPixels) 4096 else 2048)
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val state = rememberTransformableState { zoomChange, panChange, _ ->
        scale = (scale * zoomChange).coerceIn(1f, 5f)
        // At 1:1 the picture is larger than the box, so panning has to work at scale 1 too.
        offset = if (scale <= 1f && !actualPixels) Offset.Zero else offset + panChange
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = "生成结果",
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        scaleX = scale
                        scaleY = scale
                        translationX = offset.x
                        translationY = offset.y
                    }
                    .transformable(state)
                    .pointerInput(Unit) {
                        detectTapGestures(
                            onDoubleTap = {
                                if (scale > 1.05f) {
                                    scale = 1f
                                    offset = Offset.Zero
                                } else {
                                    scale = 2.2f
                                }
                            },
                        )
                    },
                contentScale = if (actualPixels) ContentScale.None else ContentScale.Fit,
            )
        }
    }
}

private suspend fun export(context: Context, file: File?, post: (String) -> Unit) {
    if (file == null || !file.isFile) {
        post("找不到这张图")
        return
    }
    val ok = withContext(Dispatchers.IO) {
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, file.name)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Glow")
                }
                val uri = context.contentResolver
                    .insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: return@runCatching false
                context.contentResolver.openOutputStream(uri)?.use { output ->
                    file.inputStream().use { input -> input.copyTo(output) }
                } ?: return@runCatching false
                true
            } else {
                @Suppress("DEPRECATION")
                val dir = File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                    "Glow",
                )
                dir.mkdirs()
                file.copyTo(File(dir, file.name), overwrite = true)
                true
            }
        }.getOrDefault(false)
    }
    post(if (ok) "已存到相册的 Glow 文件夹" else "保存失败")
}
