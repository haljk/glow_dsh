package dev.haljk.glow.ui

import android.Manifest
import android.content.Intent
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.core.content.FileProvider
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.items
import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import dev.haljk.glow.core.AspectRatio
import dev.haljk.glow.core.Chips
import dev.haljk.glow.core.Density
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import dev.haljk.glow.data.Favorite
import dev.haljk.glow.data.FavoriteStore
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.data.TaskRecord
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import dev.haljk.glow.ui.theme.ContentMaxWidth
import dev.haljk.glow.ui.theme.glow

/**
 * Every page the app can show. The creation pages follow the approved redesign; the
 * library, task list, settings and viewer keep their own layouts and the shared rules.
 */
internal enum class RootScreen {
    CREATE, TEXT, TEMPLATE, STYLE, OUTPUT, INSTRUCTION,
    FAVORITE_SAVE, MORE, FAVORITES, LIBRARY, JOBS, SETTINGS,
}

@Composable
fun GlowApp(vm: GlowViewModel) {
    var screen by remember { mutableStateOf(RootScreen.CREATE) }
    val snackbar = remember { SnackbarHostState() }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    // ---- cross-page state: where a subpage returns to, what the result shows, the shelf
    var favoritesMode by remember { mutableStateOf(Favorite.MODE_EDIT) }
    var favoritesFrom by remember { mutableStateOf(RootScreen.CREATE) }
    var moreFrom by remember { mutableStateOf(RootScreen.CREATE) }
    var outputFrom by remember { mutableStateOf(RootScreen.MORE) }
    var instrFrom by remember { mutableStateOf(RootScreen.TEXT) }
    var moreScenario by remember { mutableStateOf(Scenario.RETOUCH) }
    // 存为常用 can be entered from 更多选项 (改图 shelf) or from the write page itself
    // (写一句话 shelf); leaving it goes back where it came from.
    var favoriteSaveFrom by remember { mutableStateOf(RootScreen.MORE) }

    LaunchedEffect(vm.message) {
        val text = vm.message ?: return@LaunchedEffect
        Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
        vm.consumeMessage()
    }

    // The old workbench asked for notification permission; the new home does it at the root.
    val requestNotifications = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }
    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    // A page's scenario is decided by the page, not by whatever was visited before.
    LaunchedEffect(screen) {
        when (screen) {
            RootScreen.CREATE -> vm.scenario = Scenario.RETOUCH
            RootScreen.TEXT -> {
                vm.scenario = Scenario.TEXT
                vm.useTemplate = false
            }
            else -> Unit
        }
    }

    val jobs by JobRegistry.jobs.collectAsState()
    val revision by JobRegistry.revision.collectAsState()
    LaunchedEffect(revision) { vm.onJobFinished() }
    val screenNow by rememberUpdatedState(screen)
    // Jobs already present when this composition seeds the list are never re-opened as if
    // they had just finished: only a job that ends after we started watching counts.
    val seeded = remember { mutableStateOf(false) }
    val handledJobIds = remember { mutableSetOf<String>() }
    // 结果页已去掉：结果只进「作品」。这里仍记录最近一次提交的草稿，供失败弹条的「重试」
    // 判断是否还是同一张草稿；任务完成时不自动跳页，只给一条带「查看」动作的提示。
    val watchedJobIds = remember { mutableSetOf<String>() }
    var draftAtLastSubmit by remember { mutableStateOf(vm.draftFingerprint()) }
    var lastQueuedJobId by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(jobs) {
        if (!seeded.value) {
            seeded.value = true
            jobs.forEach { snapshot -> if (!snapshot.isActive) handledJobIds.add(snapshot.id) }
            draftAtLastSubmit = vm.draftFingerprint()
            // 注册表按新任务在前排列：取第一个（最新的）活跃任务，别把重试挂到较旧的那条上。
            lastQueuedJobId = jobs.firstOrNull { it.isActive }?.id
            return@LaunchedEffect
        }
        val newlyActive = jobs.filter { it.isActive && it.id !in watchedJobIds }
        newlyActive.forEach { watchedJobIds.add(it.id) }
        // 同一帧出现多个新任务时也只认最新的那个（列表同样新任务在前），避免基准被较旧的覆盖。
        newlyActive.firstOrNull()?.let { snapshot ->
            draftAtLastSubmit = vm.draftFingerprint()
            lastQueuedJobId = snapshot.id
        }
        val ended = jobs.filter { it.id !in handledJobIds && !it.isActive }
        if (ended.isEmpty()) return@LaunchedEffect
        vm.onJobFinished()
        ended.forEach { snapshot -> handledJobIds.add(snapshot.id) }
        // 不再有独立「结果」页，也不自动跳页：任务完成时在根级弹条里给一句提示 + 「查看」按钮；
        // 点「查看」进入该结果的唯一作品详情（查看/对比）页。提示在任何页面都出现（不依赖当前页，
        // 也不看草稿是否改过——因为不会抢页面）。
        val lastDone = ended.lastOrNull { it.stage == JobRegistry.Stage.DONE }
        if (lastDone != null) {
            val names = runCatching { vm.taskStore.find(lastDone.id)?.resultNames }.getOrNull().orEmpty()
            val name = names.firstOrNull()
            if (name != null) {
                // 提示条放在独立的协程里：两个任务前后脚完成时，jobs 变化会重启上面的
                // LaunchedEffect，若在这里直接 await showSnackbar，提示会被取消掉。
                scope.launch {
                    val answer = snackbar.showSnackbar(
                        message = "刚才那张已经好了",
                        actionLabel = "查看",
                        duration = SnackbarDuration.Long,
                    )
                    if (answer == SnackbarResult.ActionPerformed) {
                        vm.openInSideBySide = false
                        vm.openResult(name)
                    }
                }
            } else {
                vm.post("结果已经出来了，去「作品」里看")
            }
        }
        ended.filter { it.stage == JobRegistry.Stage.FAILED }.forEach { snapshot ->
            val reason = snapshot.message.takeIf { it.isNotBlank() } ?: "这次没生成成功"
            // 重试 sends whatever draft is on screen now. Offer it only for the job queued
            // from that same draft; for an older failure the task page's 填回面板 is the
            // honest way back, not silently sending the next picture twice.
            val retryable = snapshot.id == lastQueuedJobId && vm.draftFingerprint() == draftAtLastSubmit
            val answer = snackbar.showSnackbar(
                message = reason,
                actionLabel = if (retryable) "重试" else null,
                duration = SnackbarDuration.Long,
            )
            // 弹条可能停留好几秒：用户在这段时间改了草稿的话，点「重试」不能再把下一张发出去。
            if (retryable && answer == SnackbarResult.ActionPerformed &&
                snapshot.id == lastQueuedJobId && vm.draftFingerprint() == draftAtLastSubmit
            ) {
                vm.submit()
            }
        }
    }

    val viewing = vm.viewing
    if (viewing != null) {
        // Without this, system Back finishes the Activity instead of closing the
        // viewer — the user lands on the launcher and loses their place.
        BackHandler { vm.viewing = null }
        Box(Modifier.fillMaxSize()) {
            ViewerScreen(
                vm = vm,
                item = viewing,
                onClose = { vm.viewing = null },
                // After 重做 / 继续改, land on the creation home where the filled-in conditions show.
                onBackToWorkbench = { screen = RootScreen.CREATE },
            )
            // A job can fail while the viewer is open; the reason and 重试 must not be hidden under it.
            GlowSnackbarHost(
                snackbar,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            )
        }
        return
    }

    val activeJobs = jobs.filter { it.isActive }
    val running = activeJobs.firstOrNull()
    val activeCount = activeJobs.size

    Box(Modifier.fillMaxSize()) {
        when (screen) {
            RootScreen.CREATE -> {
                CreateScreen(
                    vm = vm,
                    running = running,
                    activeCount = activeCount,
                    onMore = {
                        moreFrom = RootScreen.CREATE
                        moreScenario = Scenario.RETOUCH
                        screen = RootScreen.MORE
                    },
                    onText = { screen = RootScreen.TEXT },
                    onAllFavorites = {
                        favoritesMode = vm.currentFavoriteMode
                        favoritesFrom = RootScreen.CREATE
                        screen = RootScreen.FAVORITES
                    },
                    onTab = { target -> screen = target },
                )
            }

            RootScreen.TEXT -> {
                BackHandler { screen = RootScreen.CREATE }
                TextScreen(
                    vm = vm,
                    running = running,
                    activeCount = activeCount,
                    onBack = { screen = RootScreen.CREATE },
                    onTemplate = {
                        instrFrom = RootScreen.TEXT
                        screen = RootScreen.TEMPLATE
                    },
                    onStyle = { screen = RootScreen.STYLE },
                    onInstruction = {
                        instrFrom = RootScreen.TEXT
                        screen = RootScreen.INSTRUCTION
                    },
                    onOutput = {
                        outputFrom = RootScreen.TEXT
                        screen = RootScreen.OUTPUT
                    },
                    onAllFavorites = {
                        favoritesMode = Favorite.MODE_TEXT
                        favoritesFrom = RootScreen.TEXT
                        screen = RootScreen.FAVORITES
                    },
                    onSaveFavorite = {
                        if (vm.requestSaveFavorite()) {
                            favoriteSaveFrom = RootScreen.TEXT
                            screen = RootScreen.FAVORITE_SAVE
                        }
                    },
                )
            }

            RootScreen.TEMPLATE -> {
                LaunchedEffect(Unit) { vm.useTemplate = true }
                BackHandler {
                    vm.useTemplate = false
                    screen = RootScreen.TEXT
                }
                TemplateScreen(
                    vm = vm,
                    running = running,
                    activeCount = activeCount,
                    onBack = {
                        vm.useTemplate = false
                        screen = RootScreen.TEXT
                    },
                    onInstruction = {
                        instrFrom = RootScreen.TEMPLATE
                        screen = RootScreen.INSTRUCTION
                    },
                    onGenerate = {
                        vm.useTemplate = false
                        screen = RootScreen.TEXT
                    },
                )
            }

            RootScreen.STYLE -> {
                BackHandler { screen = RootScreen.TEXT }
                StyleScreen(vm = vm, onBack = { screen = RootScreen.TEXT })
            }

            RootScreen.OUTPUT -> {
                BackHandler { screen = outputFrom }
                OutputScreen(
                    vm = vm,
                    onBack = {
                        if (outputFrom == RootScreen.MORE) vm.scenario = moreScenario
                        screen = outputFrom
                    },
                )
            }

            RootScreen.INSTRUCTION -> {
                BackHandler { screen = instrFrom }
                InstructionScreen(vm = vm, onBack = { screen = instrFrom })
            }

            RootScreen.FAVORITE_SAVE -> {
                BackHandler { screen = favoriteSaveFrom }
                FavoriteSaveScreen(
                    vm = vm,
                    onBack = { screen = favoriteSaveFrom },
                    onSaved = { screen = favoriteSaveFrom },
                )
            }

            RootScreen.MORE -> {
                BackHandler { screen = moreFrom }
                MoreScreen(
                    vm = vm,
                    onBack = { screen = moreFrom },
                    onOutputText = {
                        vm.scenario = Scenario.TEXT
                        outputFrom = RootScreen.MORE
                        screen = RootScreen.OUTPUT
                    },
                    onOutputRetouch = {
                        vm.scenario = Scenario.RETOUCH
                        outputFrom = RootScreen.MORE
                        screen = RootScreen.OUTPUT
                    },
                    onSettings = { screen = RootScreen.SETTINGS },
                    onFavorites = {
                        favoritesMode = vm.currentFavoriteMode
                        favoritesFrom = RootScreen.MORE
                        screen = RootScreen.FAVORITES
                    },
                    onSaveFavorite = {
                        if (vm.requestSaveFavorite()) {
                            favoriteSaveFrom = RootScreen.MORE
                            screen = RootScreen.FAVORITE_SAVE
                        }
                    },
                    onInstruction = {
                        instrFrom = RootScreen.MORE
                        screen = RootScreen.INSTRUCTION
                    },
                    onTemplate = {
                        vm.scenario = Scenario.TEXT
                        vm.useTemplate = true
                        instrFrom = RootScreen.TEXT
                        screen = RootScreen.TEMPLATE
                    },
                    onStyle = {
                        vm.scenario = Scenario.TEXT
                        screen = RootScreen.STYLE
                    },
                )
            }

            RootScreen.FAVORITES -> {
                BackHandler { screen = favoritesFrom }
                FavoritesPickScreen(
                    vm = vm,
                    initialMode = favoritesMode,
                    onBack = { screen = favoritesFrom },
                    onPicked = { favorite ->
                        screen = if (favorite.mode == Favorite.MODE_EDIT) RootScreen.CREATE
                        else RootScreen.TEXT
                    },
                    onNewInMode = { mode ->
                        screen = if (mode == Favorite.MODE_EDIT) RootScreen.CREATE else RootScreen.TEXT
                    },
                )
            }

            RootScreen.LIBRARY -> {
                BackHandler { screen = RootScreen.CREATE }
                LibraryScreen(
                    vm = vm,
                    snackbar = snackbar,
                    onBack = { screen = RootScreen.CREATE },
                    bottomBar = {
                        GlowTabBar(current = RootScreen.LIBRARY, onPick = { target -> screen = target })
                    },
                )
            }

            RootScreen.JOBS -> {
                BackHandler { screen = RootScreen.CREATE }
                JobQueueScreen(
                    vm = vm,
                    onBack = { screen = RootScreen.CREATE },
                    onOpenItem = { name -> vm.openResult(name) },
                    bottomBar = {
                        GlowTabBar(current = RootScreen.JOBS, onPick = { target -> screen = target })
                    },
                )
            }

            RootScreen.SETTINGS -> {
                BackHandler { screen = RootScreen.MORE }
                SettingsScreen(
                    vm = vm,
                    onBack = { screen = RootScreen.MORE },
                )
            }
        }

        // One host above every page carries job failures (reason + 重试) and the completion
        // prompt (刚才那张已经好了 + 查看), so landing on 任务 / 设置 when a job finishes never
        // hides the message. Library's Scaffold no longer draws its own host, so it shows once.
        GlowSnackbarHost(
            snackbar,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(horizontal = 16.dp, vertical = 86.dp),
        )
    }
}

/**
 * 完成/失败提示条的外形按设计稿 `design/glow-app` 的墨金提示条：深色浮层、浅色文字、
 * 右侧香槟金胶囊按钮（44dp 高）。默认 Material 提示条是浅底深字，与这套深色界面不一致。
 */
@Composable
private fun GlowSnackbarHost(
    hostState: SnackbarHostState,
    modifier: Modifier = Modifier,
) {
    SnackbarHost(hostState = hostState, modifier = modifier) { data ->
        val actionLabel = data.visuals.actionLabel
        val shape = RoundedCornerShape(16.dp)
        Snackbar(
            shape = shape,
            containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
            contentColor = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.border(1.dp, MaterialTheme.colorScheme.outline, shape),
            action = actionLabel?.let { label ->
                {
                    Surface(
                        onClick = { data.performAction() },
                        shape = RoundedCornerShape(999.dp),
                        color = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        Box(
                            modifier = Modifier.padding(horizontal = 18.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                label,
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
            },
        ) {
            Text(data.visuals.message, style = MaterialTheme.typography.bodyMedium)
        }
    }
}


/**
 * Arrange and edit the saved prompts.
 *
 * The plugin puts the list and the editor side by side; a phone has no second column, so
 * they stack — the same narrow-screen layout it falls back to. The order **is** the file
 * order: moving a row rewrites the list the chips read, so there is no second ordering that
 * could drift away from what is stored.
 *
 * Since 2.4 the prompts are two lists, 文生图 and 改图, switched by the tabs at the top of the
 * content. Inside one list an entry is one name with up to two versions, one per service,
 * each with its own wording. The rows are **not** filtered by service here — this is where a
 * missing version gets written — so every row carries two badges saying which versions exist,
 * and the editor below edits one version at a time without touching the other.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FavoritesManagerSheet(
    vm: GlowViewModel,
    onDismiss: () -> Unit,
    onDelete: (Favorite) -> Unit,
    initialMode: String? = null,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        FavoritesManagerContent(vm = vm, onDelete = onDelete, initialMode = initialMode)
    }
}

/**
 * The manager's list and editors, without the sheet around them.
 *
 * Split out so the panel can be composed on its own: the sheet is a dialog window, and a
 * dialog is one more thing between the test and the layout that this screen's rules are
 * about (which shelf is listed, which version each row has, what the editor offers).
 *
 * Since 2.4 the prompts are **two lists** — 文生图 and 改图 — and the tabs at the top are the
 * shelf switch: one list is listed at a time, a row moves inside its own list only, and the
 * editor below changes a wording without ever moving the entry between lists.
 */
@Composable
internal fun FavoritesManagerContent(
    vm: GlowViewModel,
    onDelete: (Favorite) -> Unit,
    modifier: Modifier = Modifier,
    /** null lands on the session's own shelf; the picker passes the list it is showing. */
    initialMode: String? = null,
) {
    // Opening the manager lands on the session's own shelf: 文生图 session → 文生图 tab. The
    // tabs are for looking at the other list, not for remembering last time's detour, and
    // this only picks a tab — the draft and the session are untouched.
    LaunchedEffect(Unit) { vm.selectFavoriteManagerMode(initialMode ?: vm.currentFavoriteMode) }
    // The shelf the tabs are on. Only this one is listed: a name kept for 改图 has no
    // business being picked from the 文生图 tab, and carrying an entry across the two is not
    // offered — a sentence wanted on both shelves is two entries.
    val mode = vm.favoriteManagerMode
    val items = vm.favorites.filter { it.mode == mode }
    // Switching tabs starts at the top of that shelf: the rows are different rows, so a
    // position remembered from the other one is meaningless.
    var selected by remember(mode) { mutableIntStateOf(0) }
    if (items.isNotEmpty() && selected > items.lastIndex) selected = items.lastIndex
    val current = items.getOrNull(selected)
    // Keyed on the stored content, so saving a version or renaming re-reads the fields from
    // the file instead of leaving a stale draft on screen.
    var name by remember(current?.title, current?.texts) { mutableStateOf(current?.title.orEmpty()) }
    var dragY by remember(mode) { mutableFloatStateOf(0f) }
    val rowHeightPx = with(LocalDensity.current) { 52.dp.toPx() }
    // Drag handlers outlive one recomposition, so they must read the list as it stands now —
    // otherwise a second step of the same drag re-orders the list it started from.
    val liveItems = rememberUpdatedState(items)

    Column(
        modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            // Two version editors under a ten-row list are taller than any phone: without
            // this the lower one could not be reached at all.
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
    ) {
        Text("常用提示词", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(6.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // Two shelves with their own caps, so each tab carries its own count: a full
            // 文生图 list leaves the 改图 one free and the number has to say so.
            Favorite.MODES.forEach { list ->
                FavoriteListTab(
                    label = favoriteModeLabel(list),
                    count = vm.favoriteCount(list),
                    selected = list == mode,
                    modifier = Modifier.weight(1f),
                    onClick = { vm.selectFavoriteManagerMode(list) },
                )
            }
        }
        Text(
            "长按 ⠿ 拖动排序，或选中后用上移 / 下移。",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 6.dp),
        )
        Spacer(Modifier.height(8.dp))
        if (items.isEmpty()) {
            Text(
                // Nothing to arrange yet: say which list is empty and the way to fill it,
                // instead of a blank space that reads as a broken feature. The scene is named
                // because 存为常用 saves into the *session's* list — writing a sentence in the
                // other scene would land on the other shelf.
                favoriteEmptyShelfHint(mode),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
            )
        }
        Column(Modifier.fillMaxWidth()) {
            items.forEachIndexed { index, favorite ->
                val isSelected = index == selected
                Row(
                    Modifier
                        .fillMaxWidth()
                        .height(52.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(
                            if (isSelected) {
                                MaterialTheme.colorScheme.primaryContainer
                            } else {
                                MaterialTheme.colorScheme.surfaceVariant
                            },
                        )
                        .pointerInput(index, mode) {
                            // Long-press then drag: a plain drag on the row would fight the
                            // sheet's own scrolling. The move is inside this shelf only — the
                            // new order of the list in view goes to the ViewModel, which puts
                            // these entries back into the slots this list already held.
                            detectDragGesturesAfterLongPress(
                                onDragStart = { dragY = 0f },
                                onDrag = { _, amount ->
                                    dragY += amount.y
                                    if (dragY > rowHeightPx && index < liveItems.value.lastIndex) {
                                        vm.reorderFavorites(
                                            mode,
                                            liveItems.value.movedBy(index, index + 1),
                                        )
                                        selected = index + 1
                                        dragY = 0f
                                    } else if (dragY < -rowHeightPx && index > 0) {
                                        vm.reorderFavorites(
                                            mode,
                                            liveItems.value.movedBy(index, index - 1),
                                        )
                                        selected = index - 1
                                        dragY = 0f
                                    }
                                },
                                onDragEnd = { dragY = 0f },
                                onDragCancel = { dragY = 0f },
                            )
                        }
                        .clickable { selected = index },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "⠿",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 10.dp),
                    )
                    Text(
                        favorite.displayTitle,
                        style = MaterialTheme.typography.bodyLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f).padding(end = 8.dp),
                    )
                    // Which versions this entry has. An entry saved on one service only is
                    // not broken — it just has nothing to send to the other one.
                    Favorite.PROVIDERS.forEach { provider ->
                        VersionBadge(
                            provider = provider,
                            has = favorite.version(provider) != null,
                            highlighted = isSelected,
                        )
                        Spacer(Modifier.width(4.dp))
                    }
                    Spacer(Modifier.width(6.dp))
                }
                Spacer(Modifier.height(6.dp))
            }
        }
        if (current != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(
                    onClick = {
                        vm.reorderFavorites(mode, items.movedBy(selected, selected - 1))
                        selected -= 1
                    },
                    enabled = selected > 0,
                    modifier = Modifier.heightIn(min = 44.dp),
                ) { Text("上移") }
                TextButton(
                    onClick = {
                        vm.reorderFavorites(mode, items.movedBy(selected, selected + 1))
                        selected += 1
                    },
                    enabled = selected < items.lastIndex,
                    modifier = Modifier.heightIn(min = 44.dp),
                ) { Text("下移") }
                Spacer(Modifier.weight(1f))
                TextButton(
                    onClick = { onDelete(current) },
                    modifier = Modifier.heightIn(min = 44.dp),
                ) { Text("删除整条", color = MaterialTheme.colorScheme.error) }
            }
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                singleLine = true,
                label = { Text("名字") },
                isError = FavoriteStore.countChars(name.trim()) > FavoriteStore.MAX_TITLE,
                supportingText = {
                    Text("${FavoriteStore.countChars(name.trim())}/${FavoriteStore.MAX_TITLE}")
                },
                modifier = Modifier.fillMaxWidth(),
            )
            Button(
                // A name that already exists in this list is refused by the store, which says
                // 「这份清单里已经有一条叫这个名字的了」 — the same name on the other shelf is
                // no conflict, so the list travels with the call.
                onClick = { vm.renameFavorite(current.title, name, current.mode) },
                enabled = name.trim().isNotEmpty() && name.trim() != current.title,
                modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                shape = RoundedCornerShape(12.dp),
            ) { Text("保存名字") }
            // One editor per service, in the same order the file keeps them. Only the wording
            // is edited here: which list the entry is on was decided by the tab above.
            Favorite.PROVIDERS.forEach { provider ->
                FavoriteVersionEditor(
                    favorite = current,
                    provider = provider,
                    onSave = { text -> vm.saveFavoriteVersion(current.title, provider, text, current.mode) },
                    onRemove = { vm.removeFavoriteVersion(current.title, provider, current.mode) },
                )
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

/**
 * One of the manager's two list tabs: 「文生图 3/10」.
 *
 * A plain two-state block rather than a Material chip, because a chip grows a tick when it
 * is selected and the whole sheet below would jump every time someone switched lists. The
 * state is carried by fill **and** by a 1.5dp outline, so it does not ride on hue alone; the
 * target is a full 44dp tall and half the sheet wide, which is what a thumb needs.
 */
@Composable
private fun FavoriteListTab(
    label: String,
    count: Int,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = modifier
            .heightIn(min = 44.dp)
            .clip(shape)
            .background(
                if (selected) MaterialTheme.colorScheme.primaryContainer
                else MaterialTheme.colorScheme.surfaceVariant,
            )
            .border(
                width = if (selected) 1.5.dp else 1.dp,
                color = if (selected) MaterialTheme.colorScheme.primary
                else MaterialTheme.colorScheme.outline.copy(alpha = 0.5f),
                shape = shape,
            )
            .clickable { onClick() }
            .padding(horizontal = 8.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            "$label $count/${FavoriteStore.MAX}",
            style = MaterialTheme.typography.labelLarge,
            color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer
            else MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
        )
    }
}

/**
 * What an empty list tab says: which list is empty, and the way to put something in it.
 *
 * The scene is named because 存为常用 saves into the **session's** list: writing a sentence in
 * 文生图 while looking at the 改图 tab would fill the other shelf, and "点「存为常用」就行"
 * would then be wrong advise.
 */
private fun favoriteEmptyShelfHint(mode: String): String {
    val edit = Favorite.normaliseMode(mode) == Favorite.MODE_EDIT
    val scene = if (edit) "创作首页" else "「写一句话出图」页"
    val how = if (edit) "用「更多选项 → 把当前这句话存为常用」存下来" else "点「存为常用」存下来"
    return "「${favoriteModeLabel(mode)}」这份清单还没有条目。在${scene}写好一句，${how}，它就落在这份清单里。"
}

/**
 * [items] with the entry at [from] moved to [to].
 *
 * Ordering is done on the list in view and handed to the ViewModel whole, rather than by two
 * global indices: the two shelves are separate sequences, so an index in one of them says
 * nothing about where that entry sits in the file.
 */
private fun List<Favorite>.movedBy(from: Int, to: Int): List<Favorite> {
    if (from == to || from !in indices || to !in indices) return this
    val next = toMutableList()
    next.add(to, next.removeAt(from))
    return next
}

/**
 * One version's badge: [provider] in short, and whether that version exists.
 *
 * "未设" is the important state — it is what tells someone which service the panel is hiding
 * the entry from, and where a missing wording has to be written.
 */
@Composable
private fun VersionBadge(provider: String, has: Boolean, highlighted: Boolean) {
    val container = when {
        has && highlighted -> MaterialTheme.colorScheme.primary
        has -> MaterialTheme.colorScheme.primaryContainer
        highlighted -> MaterialTheme.colorScheme.surface
        else -> MaterialTheme.colorScheme.surface
    }
    val content = when {
        has && highlighted -> MaterialTheme.colorScheme.onPrimary
        has -> MaterialTheme.colorScheme.onPrimaryContainer
        else -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.75f)
    }
    Text(
        if (has) "${providerShortLabel(provider)} ✓" else "${providerShortLabel(provider)} 未设",
        style = MaterialTheme.typography.labelSmall,
        color = content,
        maxLines = 1,
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(container)
            .padding(horizontal = 5.dp, vertical = 2.dp),
    )
}

/**
 * The wording of one service's version.
 *
 * Editing here touches exactly one version: rewriting the H3 sentence must not silently
 * change what Qwen sends. Which **list** the entry belongs to is not edited here at all —
 * the tabs above decided it, and a version cannot sit on a different shelf than its entry —
 * so this editor only ever rewrites the sentence. The last version cannot be removed by half
 * — an entry with no wording is not an entry — so the button is greyed out and says to
 * delete the whole row instead.
 */
@Composable
private fun FavoriteVersionEditor(
    favorite: Favorite,
    provider: String,
    onSave: (String) -> Unit,
    onRemove: () -> Unit,
) {
    val version = favorite.version(provider)
    val versions = Favorite.normalisedVersions(favorite.texts, favorite.mode).size
    var body by remember(favorite.title, provider, version?.text) {
        mutableStateOf(version?.text.orEmpty())
    }
    Column(Modifier.fillMaxWidth().padding(top = 14.dp)) {
        Text("${providerLongLabel(provider)} 版", style = MaterialTheme.typography.titleSmall)
        if (version == null) {
            Text(
                "这一版还没写。存一份进来，另一版不受影响。",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
        Spacer(Modifier.height(6.dp))
        OutlinedTextField(
            value = body,
            onValueChange = { body = it },
            label = { Text("这一版的原话") },
            modifier = Modifier.fillMaxWidth().heightIn(min = 76.dp),
            textStyle = MaterialTheme.typography.bodyMedium,
            isError = FavoriteStore.countChars(body.trim()) > FavoriteStore.MAX_TEXT,
            supportingText = {
                Text("${FavoriteStore.countChars(body.trim())}/${FavoriteStore.MAX_TEXT}")
            },
        )
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Button(
                onClick = { onSave(body) },
                enabled = body.trim().isNotEmpty(),
                modifier = Modifier.heightIn(min = 44.dp),
                shape = RoundedCornerShape(12.dp),
            ) { Text(if (version == null) "补一份" else "保存这一版") }
            Spacer(Modifier.weight(1f))
            if (version != null) {
                TextButton(
                    onClick = onRemove,
                    enabled = versions > 1,
                    modifier = Modifier.heightIn(min = 44.dp),
                ) {
                    Text(
                        "删这一版",
                        color = if (versions > 1) MaterialTheme.colorScheme.error
                        else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f),
                    )
                }
            }
        }
        if (version != null && versions <= 1) {
            Text(
                "只剩这一版了：要删就删整条。",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/**
 * One row of "加点风格" words.
 *
 * A label on the left, then the words as chips that wrap. Tapping appends rather than
 * toggling, so there is no selected state to keep in sync with the sentence — the sentence
 * itself is the state, and the user can edit what was appended like any other text.
 */
@Composable
internal fun ChipRow(label: String, words: List<String>, onPick: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
        Text(
            label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.width(40.dp).padding(top = 10.dp),
        )
        FlowRow(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            words.forEach { word ->
                FilterChip(
                    selected = false,
                    onClick = { onPick(word) },
                    label = { Text(word, style = MaterialTheme.typography.labelMedium) },
                )
            }
        }
    }
}

/**
 * The five styles 文生图 offers. Empty means "no style promised". */
private val TEXT_STYLES = listOf(
    "" to "默认",
    "温暖" to "温暖",
    "干净" to "干净",
    "高级" to "高级",
    "复古" to "复古",
    "明亮" to "明亮",
)

/**
 * 文生图's five boxes.
 *
 * The point is not to collect parameters but to let someone who does not know how to write
 * a picture prompt still get one: four plain-language lines and a style choice, composed by
 * the same code the template mode uses. An empty box is filled with a generic line, never
 * left out — a half-filled card must not produce a broken picture.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TextTemplateFields(vm: GlowViewModel) {
    TemplateBox(
        label = "主角",
        placeholder = "例如：一位穿白衬衫的女性，正面朝向镜头",
        value = vm.textHero,
        onChange = { vm.textHero = it },
    )
    TemplateBox(
        label = "外观",
        placeholder = "例如：短发，浅色毛衣，皮肤与衣料纹理自然",
        value = vm.textLook,
        onChange = { vm.textLook = it },
    )
    TemplateBox(
        label = "场景",
        placeholder = "例如：老城区咖啡馆靠窗位，午后侧光",
        value = vm.textScene,
        onChange = { vm.textScene = it },
    )
    Column(Modifier.padding(top = 8.dp)) {
        Text(
            "风格",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            TEXT_STYLES.forEach { (id, label) ->
                FilterChip(
                    selected = vm.textStyle == id,
                    onClick = { vm.textStyle = id },
                    label = { Text(label) },
                )
            }
        }
    }
    TemplateBox(
        label = "文字",
        placeholder = "要出现在画面里的字，逐字照写；留空则不带任何文字",
        value = vm.textText,
        onChange = { vm.textText = it },
    )
}

@Composable
private fun TemplateBox(
    label: String,
    placeholder: String,
    value: String,
    onChange: (String) -> Unit,
) {
    Column(Modifier.padding(top = 8.dp)) {
        Text(
            label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedTextField(
            value = value,
            onValueChange = onChange,
            modifier = Modifier.fillMaxWidth(),
            placeholder = { Text(placeholder, style = MaterialTheme.typography.bodyMedium) },
            textStyle = MaterialTheme.typography.bodyMedium,
            shape = RoundedCornerShape(12.dp),
            singleLine = true,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LibraryScreen(
    vm: GlowViewModel,
    snackbar: SnackbarHostState,
    onBack: () -> Unit,
    bottomBar: @Composable () -> Unit = {},
) {
    // 归档箱 is not a separate place: it is the same list with a filter, so a result has
    // one home instead of two screens that both claim to show "what you made".
    var archivedOnly by remember { mutableStateOf(false) }
    val gridState = rememberLazyStaggeredGridState()
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf<Set<String>>(emptySet()) }
    var pendingDelete by remember { mutableStateOf<Set<String>>(emptySet()) }
    val list = if (archivedOnly) vm.archivedItems else vm.activeItems
    val selecting = selected.isNotEmpty()

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            Column(Modifier.fillMaxWidth()) {
                TopAppBar(
                    title = {
                        Text(
                            if (selecting) "已选 ${selected.size} 项" else "作品",
                            style = MaterialTheme.typography.headlineSmall,
                        )
                    },
                    navigationIcon = {
                        if (selecting) {
                            IconButton(
                                onClick = { selected = emptySet() },
                                modifier = Modifier.size(48.dp),
                            ) {
                                Icon(
                                    Icons.Filled.Close,
                                    contentDescription = "退出多选",
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        } else {
                            BackIcon(onBack)
                        }
                    },
                    actions = {
                        if (selecting) {
                            TextButton(
                                onClick = { selected = list.map { it.name }.toSet() },
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) { Text("全选") }
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.background,
                    ),
                )
                if (!selecting) {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        ChoiceChip(
                            label = "全部 ${vm.activeCount}",
                            selected = !archivedOnly,
                            onClick = { archivedOnly = false },
                        )
                        ChoiceChip(
                            label = "已归档 ${vm.archivedCount}",
                            selected = archivedOnly,
                            onClick = { archivedOnly = true },
                        )
                    }
                }
                HorizontalDivider(
                    thickness = 1.dp,
                    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f),
                )
            }
        },
        bottomBar = {
            if (selecting) {
                Surface(color = MaterialTheme.colorScheme.surface, shadowElevation = 8.dp) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = {
                                list.filter { it.name in selected }.forEach {
                                    vm.archive(it, archived = !archivedOnly)
                                }
                                selected = emptySet()
                            },
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            ),
                        ) { Text(if (archivedOnly) "移出归档" else "归档") }
                        Button(
                            onClick = { pendingDelete = selected },
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.errorContainer,
                                contentColor = MaterialTheme.colorScheme.onErrorContainer,
                            ),
                        ) { Text("删除") }
                    }
                }
            } else {
                bottomBar()
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            if (list.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        if (archivedOnly) "没有归档的作品。\n在结果上点「归档」就会收进来，文件不会被删。"
                        else "还没有作品。在创作首页选张照片写一句，或写一句话出图，就能生成第一张。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(24.dp),
                    )
                }
            } else {
                // 瀑布流：两列各自往下排，卡片高度由画面真实比例决定（设计稿 library.html 的
                // columns:2 + 每卡 aspect-ratio）。等行高的旧网格会按同行的最高卡留白，
                // 竖图/横图混排时右边一列全是空洞。
                LazyVerticalStaggeredGrid(
                    columns = StaggeredGridCells.Fixed(2),
                    modifier = Modifier.widthIn(max = ContentMaxWidth).fillMaxHeight(),
                    state = gridState,
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalItemSpacing = 10.dp,
                ) {
                    items(list, key = { it.name }) { item ->
                        GalleryTile(
                            item = item,
                            file = vm.fileOf(item),
                            onOpen = {
                                if (selecting) {
                                    selected = if (item.name in selected) selected - item.name else selected + item.name
                                } else {
                                    vm.viewing = item
                                }
                            },
                            onLongPress = { selected = selected + item.name },
                            onCompare = if (item.refFiles.isNotEmpty() && !selecting) {
                                { vm.openInSideBySide = true; vm.viewing = item }
                            } else {
                                null
                            },
                            selected = item.name in selected,
                        )
                    }
                }
                // A long archive is a scroll away from its own header. One floating button
                // brings it back, and only when the list is long enough to be worth the space:
                // leaving the archive is what the 全部 chip at the top already does, so a
                // second button doing the same thing only made the corner noisier.
                if (archivedOnly && list.size >= 8 && !selecting) {
                    FloatingActionButton(
                        onClick = { scope.launch { gridState.animateScrollToItem(0) } },
                        modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp),
                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    ) {
                        Icon(Icons.Filled.KeyboardArrowUp, contentDescription = "回到顶部")
                    }
                }
            }
        }
    }

    if (pendingDelete.isNotEmpty()) {
        val names = pendingDelete
        AlertDialog(
            onDismissRequest = { pendingDelete = emptySet() },
            title = { Text("删除 ${names.size} 项？") },
            text = {
                Text(
                    "这 ${names.size} 项的图片、描述与参考图副本会一起删掉，不能恢复。",
                    style = MaterialTheme.typography.bodyMedium,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    list.filter { it.name in names }.forEach { vm.delete(it) }
                    pendingDelete = emptySet()
                    selected = emptySet()
                }) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = emptySet() }) { Text("取消") }
            },
        )
    }
}

@Composable
fun BackIcon(onBack: () -> Unit) {
    IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
    }
}

/**
 * 任务 screen: the live job plus what already ran.
 *
 * 后台继续 used to be a one-way door — the bar collapsed and the only trace left was the
 * system notification. This page is the in-app answer to "what is running, and how did the
 * last few go".
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun JobQueueScreen(
    vm: GlowViewModel,
    onBack: () -> Unit,
    onOpenItem: (String) -> Unit,
    bottomBar: @Composable () -> Unit = {},
) {
    val job by JobRegistry.current.collectAsState()
    // Read from disk, not from the in-memory history: the record outlives the
    // process, and it is the only thing that knows where the originals are.
    // [recordsRevision] is a key on purpose: clearing deletes files without touching the
    // job state, so without it the list kept showing records that were already gone.
    var recordsRevision by remember { mutableStateOf(0) }
    val stored = remember(job?.stage, job?.percent, job?.id, recordsRevision) { vm.taskStore.list() }
    var confirmClear by remember { mutableStateOf(false) }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        bottomBar = bottomBar,
        topBar = {
            Column(Modifier.fillMaxWidth()) {
                TopAppBar(
                    title = { Text("任务", style = MaterialTheme.typography.headlineSmall) },
                    navigationIcon = { BackIcon(onBack) },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.background,
                    ),
                )
                HorizontalDivider(
                    thickness = 1.dp,
                    color = MaterialTheme.colorScheme.outline.copy(alpha = 0.35f),
                )
            }
        },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp),
        ) {
                        val live = JobRegistry.jobs.collectAsState().value.filter { it.isActive }
            if (live.isNotEmpty()) {
                Text(
                    if (live.size == 1) "正在跑 1 个" else "正在跑 ${live.size} 个（排队与出图）",
                    style = MaterialTheme.typography.titleSmall,
                )
                Spacer(Modifier.height(8.dp))
            }
            live.forEach { active ->
                GlowCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            runningTitle(active, elapsedSecondsOf(active)),
                            style = MaterialTheme.typography.titleMedium,
                            modifier = Modifier.weight(1f),
                        )
                        // Which queue it is on: the two services are separate deployments, and
                        // "which one is this" is the first question when two are running.
                        ProviderTag(active.provider)
                    }
                    Text(
                        active.summary,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (active.etaSeconds > 0) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "约剩 ${active.etaSeconds / 60}:${(active.etaSeconds % 60).toString().padStart(2, '0')}",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = onBack,
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                        ) { Text("去创作") }
                    }
                }
            }
            if (live.isEmpty()) {
                Text(
                    "现在没有在跑的任务。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(16.dp))
            }

            if (stored.isNotEmpty()) {
                Text("最近的任务", style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.height(8.dp))
                stored.forEach { record ->
                    val done = record.status == dev.haljk.glow.data.TaskRecord.STATUS_DONE
                    val failed = record.status == dev.haljk.glow.data.TaskRecord.STATUS_FAILED
                    // The server still has this one; only our copy of the answer is
                    // missing. That is a "come back for it" state, not a failure.
                    val unretrieved = record.status == dev.haljk.glow.data.TaskRecord.STATUS_UNRETRIEVED
                    // Stopped, not broken: the row says so instead of a red 没成功.
                    val cancelled = record.status == dev.haljk.glow.data.TaskRecord.STATUS_CANCELLED
                    GlowCard {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        when {
                                            done -> "已完成"
                                            unretrieved -> "结果待取回"
                                            cancelled -> "已取消"
                                            failed -> "没成功"
                                            else -> "进行中"
                                        },
                                        style = MaterialTheme.typography.titleSmall,
                                        color = when {
                                            failed -> MaterialTheme.colorScheme.error
                                            unretrieved -> MaterialTheme.colorScheme.primary
                                            else -> MaterialTheme.colorScheme.onSurface
                                        },
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    // The service travels with the record, not with the setting:
                                    // a Qwen task stays Qwen after the phone is switched to H3.
                                    ProviderTag(record.provider)
                                }
                                Text(
                                    record.summary.ifBlank { record.note.ifBlank { "—" } },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2,
                                )
                                if ((failed || unretrieved || cancelled) && record.message.isNotBlank()) {
                                    Text(
                                        record.message,
                                        style = MaterialTheme.typography.labelMedium,
                                        color = if (failed) MaterialTheme.colorScheme.error
                                        else MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                if (record.referenceFiles.isNotEmpty()) {
                                    Text(
                                        "原图 ${record.referenceFiles.size} 张已随任务保存",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            // Open this record's own result. The old code opened whatever
                            // was newest in the gallery, which is a different picture as
                            // soon as two tasks finish.
                            val result = record.resultNames.firstOrNull()
                            if (done && result != null) {
                                TextButton(onClick = { onOpenItem(result) }) { Text("查看") }
                            } else if (unretrieved) {
                                TextButton(onClick = { vm.recoverTask(record) }) { Text("继续取回") }
                            }
                            // A failed task is not a dead end: the record still holds the
                            // wording, the treatment, the size and the reference copies.
                            if (record.status == TaskRecord.STATUS_FAILED ||
                                record.status == TaskRecord.STATUS_CANCELLED
                            ) {
                                TextButton(onClick = { vm.fillFromRecord(record) }) { Text("填回面板") }
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                }
                TextButton(onClick = { confirmClear = true }) { Text("清空记录") }
            }
        }
    }

    // 清空记录 deletes real files, so it asks first and says what goes: the plugin's
    // product rules require that of every destructive action, and a single tap here used
    // to take the records, the original copies, and the running task's own record.
    if (confirmClear) {
        val runningId = job?.takeIf { it.isActive }?.id ?: ""
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("清空任务记录？") },
            text = {
                Text(
                    "记录与随任务保存的原图副本会一起删掉，作品不受影响，删了不能恢复。" +
                        if (runningId.isNotEmpty()) "正在进行的这条任务会保留。" else "",
                    style = MaterialTheme.typography.bodyMedium,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    JobRegistry.forgetAll()
                    vm.taskStore.clear(keepId = runningId)
                    recordsRevision++
                    confirmClear = false
                }) { Text("清空", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmClear = false }) { Text("取消") }
            },
        )
    }
}


/**
 * What to add after "正在生成", given what the service actually reported.
 *
 * H3-Image fills `progress.percent` with 0–100. Qwen-Image-2.1 answers `null` on purpose and
 * reports how long the model has been working instead, so there is no percentage to print —
 * "约 0%" would be the interface inventing a number and "约 null%" would be worse. The honest
 * substitute is the two facts that do exist: the seconds, and the job's place in its own queue.
 *
 * Empty string means "nothing to add", which is the case for a reported 0 %: the stage word
 * alone is the truth there.
 */
internal fun progressDetail(
    percent: Int?,
    modelSeconds: Int = 0,
    elapsedSeconds: Int = 0,
    queuePosition: Int = 0,
): String {
    if (percent != null) return if (percent > 0) "$percent%" else ""
    // The service's own clock is the one worth showing; ours is the stand-in when it says
    // nothing at all, and it starts before the submit, so it can only read longer.
    val seconds = (if (modelSeconds > 0) modelSeconds else elapsedSeconds).coerceAtLeast(0)
    val used = "已用 ${elapsedLabel(seconds.toLong())}"
    return if (queuePosition > 0) "$used · 本队列第 $queuePosition 位" else used
}

/** How long this job has been followed, in whole seconds. */
internal fun elapsedSecondsOf(job: JobRegistry.Snapshot, now: Long = System.currentTimeMillis()): Int =
    ((now - job.startedAt) / 1000).toInt().coerceAtLeast(0)

/** The one line a running job gets, in 任务 and in the status strip. */
internal fun runningTitle(job: JobRegistry.Snapshot, elapsedSeconds: Int): String = when (job.stage) {
    JobRegistry.Stage.QUEUED ->
        if (job.queuePosition > 0) "排队中 · 第 ${job.queuePosition} 位" else "排队中"

    JobRegistry.Stage.RUNNING -> {
        val detail = progressDetail(
            percent = job.percent,
            modelSeconds = job.modelSeconds,
            elapsedSeconds = elapsedSeconds,
            queuePosition = job.queuePosition,
        )
        if (detail.isEmpty()) "正在生成" else "正在生成 · $detail"
    }

    else -> "正在处理"
}


