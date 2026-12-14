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
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.grid.items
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

private enum class RootScreen { WORKBENCH, LIBRARY, JOBS, SETTINGS }

@Composable
fun GlowApp(vm: GlowViewModel) {
    var screen by remember { mutableStateOf(RootScreen.WORKBENCH) }
    val snackbar = remember { SnackbarHostState() }
    val context = LocalContext.current

    LaunchedEffect(vm.message) {
        val text = vm.message ?: return@LaunchedEffect
        Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
        vm.consumeMessage()
    }

    val viewing = vm.viewing
    if (viewing != null) {
        // Without this, system Back finishes the Activity instead of closing the
        // viewer — the user lands on the launcher and loses their place.
        BackHandler { vm.viewing = null }
        ViewerScreen(
            vm = vm,
            item = viewing,
            onClose = { vm.viewing = null },
            // The workbench is where the filled-in conditions have to be seen, so leaving
            // the viewer after 重做 / 继续改 has to land there regardless of where we came from.
            onBackToWorkbench = { screen = RootScreen.WORKBENCH },
        )
        return
    }

    when (screen) {
        RootScreen.WORKBENCH -> WorkbenchScreen(
            vm = vm,
            snackbar = snackbar,
            onOpenSettings = { screen = RootScreen.SETTINGS },
            onOpenArchive = { screen = RootScreen.LIBRARY },
            onOpenItem = { name -> vm.openResult(name) },
            onOpenJobs = { screen = RootScreen.JOBS },
        )

        RootScreen.JOBS -> {
            BackHandler { screen = RootScreen.WORKBENCH }
            JobQueueScreen(
                vm = vm,
                onBack = { screen = RootScreen.WORKBENCH },
                onOpenItem = { name -> vm.openResult(name) },
            )
        }

        RootScreen.LIBRARY -> {
            BackHandler { screen = RootScreen.WORKBENCH }
            LibraryScreen(
                vm = vm,
                snackbar = snackbar,
                onBack = { screen = RootScreen.WORKBENCH },
            )
        }

        RootScreen.SETTINGS -> {
            BackHandler { screen = RootScreen.WORKBENCH }
            SettingsScreen(
                vm = vm,
                onBack = { screen = RootScreen.WORKBENCH },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkbenchScreen(
    vm: GlowViewModel,
    snackbar: SnackbarHostState,
    onOpenSettings: () -> Unit,
    onOpenArchive: () -> Unit,
    onOpenItem: (String) -> Unit,
    onOpenJobs: () -> Unit,
) {
    val job by JobRegistry.current.collectAsState()
    var showInstructionSheet by remember { mutableStateOf(false) }
    var showOutputSheet by remember { mutableStateOf(false) }
    var showFavoriteName by remember { mutableStateOf(false) }
    var favoriteToDelete by remember { mutableStateOf<Favorite?>(null) }
    var showFavoritesManager by remember { mutableStateOf(false) }
    // The chip rows start open, like the plugin; this only lets a phone get its height back.
    var chipsOpen by remember { mutableStateOf(false) }
    // Saved prompts: six by default, the rest behind 「还有 N 条」. Ten names in two or three
    // lines are still quicker to scan than a sideways strip you have to swipe.
    var favoritesOpen by remember { mutableStateOf(false) }

    // 精修 only ever has one picture: picking again replaces it, it never appends.
    val pickImages = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri ->
        if (uri != null) vm.pickRef(listOf(uri.toString()))
    }
    val requestNotifications = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }

    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    LaunchedEffect(job?.stage) {
        val snapshot = job ?: return@LaunchedEffect
        if (!snapshot.isActive) vm.onJobFinished()
    }

    val busy = job?.isActive == true
    val blocked = vm.submitBlockedReason()
    // 后台继续 hides the progress surface; a new job shows it again.
    var progressMinimized by remember(job?.id) { mutableStateOf(false) }
    val newestItemId = vm.activeItems.firstOrNull()?.name
    LaunchedEffect(job?.id, job?.stage) {
        when (job?.stage) {
            JobRegistry.Stage.FAILED -> {
                val reason = job?.message?.takeIf { it.isNotBlank() } ?: "这次没生成成功"
                // The action used to be decoration: the result of showSnackbar was dropped,
                // so 重试 could be tapped and nothing happened. It now re-sends what is still
                // in the panel, with a fresh key and seed — a new task, not a re-used one.
                val answer = snackbar.showSnackbar(
                    message = reason,
                    actionLabel = "重试",
                    duration = SnackbarDuration.Long,
                )
                if (answer == SnackbarResult.ActionPerformed) vm.submit()
                // Only this job leaves the strip: another one may still be queueing.
                job?.id?.let(JobRegistry::clear)
            }
            // 已生成 withdraws by itself: the message said everything it had to say, and
            // making the user tap 关闭 to get the screen back was the other half of the
            // complaint. The result is already on the shelf above.
            JobRegistry.Stage.DONE -> {
                delay(DONE_STRIP_VISIBLE_MILLIS)
                val doneId = job?.id
                if (doneId != null && JobRegistry.snapshot(doneId)?.stage == JobRegistry.Stage.DONE) {
                    JobRegistry.clear(doneId)
                }
            }
            else -> Unit
        }
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            Column(Modifier.fillMaxWidth()) {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                    TopAppBar(
                        modifier = Modifier.widthIn(max = ContentMaxWidth),
                        title = { Text("阁楼", style = MaterialTheme.typography.headlineSmall) },
                        actions = {
                            // The connection state used to sit on its own row under the bar, spending a
                            // full line on two words. It is a status, not content: it belongs next to the
                            // title, and tapping it is the shortcut into settings that the failing case
                            // needs anyway.
                            // 后台继续 collapses the bar, so a running job needs somewhere to live:
                            // this chip is that place, and it stays visible from any screen.
                            if (job?.isActive == true) {
                                // 后台 folds the strip away, and then the chip is the only place the
                                // numbers can live. While the strip is up it carries them, so the
                                // chip keeps to the state and the same progress is not printed twice.
                                JobChip(job!!, showProgress = progressMinimized, onClick = onOpenJobs)
                            }
                            else {
                                // 任务 used to be reachable only from the running chip, so the
                                // history vanished the moment nothing was in flight.
                                TextButton(
                                    onClick = onOpenJobs,
                                    modifier = Modifier.heightIn(min = 40.dp),
                                ) { Text("任务") }
                            }
                            ConnectionPill(
                                imageOk = vm.imageProbe?.ok,
                                probing = vm.probing,
                                onClick = onOpenSettings,
                            )
                            IconButton(onClick = onOpenSettings, modifier = Modifier.size(48.dp)) {
                                Icon(
                                    Icons.Filled.Settings,
                                    contentDescription = "设置",
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = MaterialTheme.colorScheme.background,
                        ),
                    )
                }
                // The grid scrolls underneath the bar; without a hairline the cut
                // reads as a rendering fault rather than as a boundary.
                HorizontalDivider(
                    thickness = 1.dp,
                        // Bar and page are 1.08:1 apart, so scrolled text was cut by
                        // an invisible edge; the outline role is the 3:1 boundary.
                        color = MaterialTheme.colorScheme.outline.copy(alpha = 0.35f),
                )
                JobStatusStrip(
                    job = job,
                    others = JobRegistry.jobs.collectAsState().value.count { it.isActive && it.id != job?.id },
                    showProgress = job?.isActive == true && !progressMinimized,
                    newestItemId = newestItemId,
                    onOpenItem = onOpenItem,
                    onBackground = { progressMinimized = true },
                    onCancel = {
                        // Cancel this job only: the ones behind it keep their place.
                        job?.id?.let(JobRegistry::requestCancel)
                        vm.post("如果还在排队，会取消；已经开跑就停止等待，结果跑完会自动保存")
                    },
                    onRetrieve = { vm.recoverPending() },
                    onOpenJobs = onOpenJobs,
                )
            }
        },
        bottomBar = {
            // Only the action lives down here now. The status strip moved under the title
            // bar: the bottom is the strip the keyboard fights over, and a running job, a
            // finished one and an open keyboard could not share it (a finished job left a
            // keyboard-height band of solid surface sitting over the editor).
            //
            // The inset padding sits OUTSIDE the surface on purpose: if the platform reports
            // a taller keyboard than it draws, the surplus stays transparent instead of
            // turning into a coloured band.
            Box(
                Modifier
                    .fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)),
            ) {
                Surface(color = MaterialTheme.colorScheme.surface, shadowElevation = 8.dp) {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                        Column(
                            Modifier
                                .widthIn(max = ContentMaxWidth)
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                        ) {
                            if (blocked != null) {
                                Text(
                                    blocked,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.height(6.dp))
                            }
                            PrimaryAction(
                                label = when (vm.scenario) {
                                    Scenario.TEXT -> "生成图片"
                                    Scenario.RETOUCH -> "开始精修"
                                },
                                enabled = blocked == null,
                                busy = false,
                                onClick = { vm.submit() },
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        Box(
            Modifier
                .fillMaxSize()
                .padding(padding),
            contentAlignment = Alignment.TopCenter,
        ) {
            // Landscape puts ~411dp of height on screen: the cards and the status
            // strip have to give some back or the input falls below the fold.
            val compact = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 520
            LazyVerticalGrid(
                columns = GridCells.Fixed(2),
                modifier = Modifier
                    .widthIn(max = ContentMaxWidth)
                    .fillMaxHeight()
                    .testTag("workbench-list"),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 24.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (!compact) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                    }
                }

                item(span = { GridItemSpan(maxLineSpan) }) {
                    ScenarioRow(current = vm.scenario, compact = compact) { picked ->
                        vm.scenario = picked
                    }
                }

                item(span = { GridItemSpan(maxLineSpan) }) {
                    // Which service draws the next picture. One label and two capsules on a
                    // single line — a switch belongs within reach, not behind a page — and the
                    // one sentence under it is the whole difference that shows up at submit
                    // time. Picking writes straight through: there is no 保存 on this page.
                    Column(Modifier.fillMaxWidth()) {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                "图像服务",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                modifier = Modifier.width(64.dp),
                            )
                            ProviderChips(
                                provider = vm.settings.provider,
                                onPick = { vm.chooseProvider(it) },
                                modifier = Modifier.weight(1f),
                            )
                        }
                        Text(
                            providerCapability(vm.settings.provider),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                }


                item(span = { GridItemSpan(maxLineSpan) }) {
                    GlowCard {
                        // 精修 starts with the picture it works on: exactly one, and picking
                        // again replaces it rather than adding a second.
                        if (vm.scenario == Scenario.RETOUCH) {
                            SectionHeader(
                                title = "① 要修改的这张图",
                                hint = "只用一张图：再选一次会换掉现在这张，不会多出来一张。",
                            )
                            RefPicker(
                                slot = vm.refs.firstOrNull(),
                                onPick = {
                                    pickImages.launch(
                                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                                    )
                                },
                                onRemove = { vm.removeRef(it) },
                            )
                            Spacer(Modifier.height(14.dp))
                        }
                        // 文生图 has two ways to say the same thing: one sentence of your own, or
                        // five boxes that get composed. The switch sits above so the choice is
                        // made before the boxes appear.
                        if (vm.scenario == Scenario.TEXT) {
                            Row(
                                Modifier.fillMaxWidth().padding(bottom = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text("按模板填", style = MaterialTheme.typography.titleSmall)
                                    Text(
                                        "五个格子各填一句，空着也能出图；关掉就按一整句话发。",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Switch(
                                    checked = vm.useTemplate,
                                    onCheckedChange = { vm.useTemplate = it },
                                    modifier = Modifier.padding(start = 12.dp),
                                )
                            }
                        }
                        if (vm.scenario == Scenario.TEXT && vm.useTemplate) {
                            TextTemplateFields(vm)
                        } else {
                            if (vm.scenario == Scenario.TEXT) {
                                SectionHeader(title = "写一句描述")
                            } else {
                                SectionHeader(
                                    title = "② 想让这张图怎么变",
                                    hint = "写什么就发什么：不套模板、不改写，用「图1」指代这张图也认。",
                                )
                            }
                            OutlinedTextField(
                                value = vm.prompt,
                                onValueChange = { vm.prompt = it },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 104.dp),
                                placeholder = {
                                    Text(
                                        if (vm.scenario == Scenario.TEXT) {
                                            "大白话就行，例如「雨后的旧书店，暖黄吊灯」"
                                        } else {
                                            "例如：背景换成海边日落，保持原来的光线和肤色"
                                        },
                                        style = MaterialTheme.typography.bodyMedium,
                                    )
                                },
                                textStyle = MaterialTheme.typography.bodyLarge,
                                shape = RoundedCornerShape(12.dp),
                            )
                        }
                        // The prompts live on two shelves since 2.4: this scene's own one.
                        // A 改图 prompt written for another scene is not offered here, and
                        // neither is one that has no version for the service in force.
                        val shelfCount = vm.favoriteCount(vm.currentFavoriteMode)
                        if (shelfCount > 0) {
                            Spacer(Modifier.height(8.dp))
                            FavoritesRow(
                                favorites = vm.favorites,
                                mode = vm.currentFavoriteMode,
                                // Only the versions this service can send are listed; the panel
                                // filters by the same service the submit button will use.
                                provider = vm.settings.provider,
                                onUse = { vm.useFavorite(it) },
                                expanded = favoritesOpen,
                                onToggleExpanded = { favoritesOpen = !favoritesOpen },
                            )
                        }
                        // Words that only decorate the sentence already written: picking one
                        // appends it, so the box keeps holding exactly what will be sent.
                        // 文生图 only — 精修 sends the user's own sentence untouched.
                        if (vm.scenario == Scenario.TEXT && !vm.useTemplate) {
                            Spacer(Modifier.height(6.dp))
                            // Folded by default: 33 words are taller than a screen, and when
                            // they were open they pushed the saved prompts — the thing you
                            // actually pick from — below the fold.
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "加点风格",
                                    style = MaterialTheme.typography.labelLarge,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    if (chipsOpen) "收起" else "展开",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { chipsOpen = !chipsOpen }
                                        .padding(horizontal = 8.dp, vertical = 8.dp),
                                )
                            }
                            if (chipsOpen) {
                                ChipRow("风格", Chips.style) { vm.appendWord(it) }
                                ChipRow("光线", Chips.light) { vm.appendWord(it) }
                                ChipRow("镜头", Chips.shot) { vm.appendWord(it) }
                            }
                        }

                        Row(
                            Modifier.fillMaxWidth().padding(top = 4.dp),
                            horizontalArrangement = Arrangement.End,
                        ) {
                            // Plain clickable text, not TextButton: the button's own
                            // horizontal padding pulled both links 13dp inside the
                            // field above them, and the left one lost its alignment
                            // with the field's left edge too.
                            // Template mode has no box of the user's own — the five cells
                            // replaced it — so there is nothing here to name and keep.
                            if (vm.scenario != Scenario.TEXT || !vm.useTemplate) {
                                Text(
                                    // The count is this shelf's, not every saved prompt: 10 is
                                    // the cap per list, so a 文生图 filler must not look full
                                    // because the 改图 shelf is.
                                    "存为常用（$shelfCount/${FavoriteStore.MAX}）",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { if (vm.requestSaveFavorite()) showFavoriteName = true }
                                        .padding(horizontal = 12.dp, vertical = 12.dp),
                                )
                            }
                            Text(
                                "看会发送什么",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { showInstructionSheet = true }
                                    .padding(start = 12.dp, top = 12.dp, bottom = 12.dp),
                            )
                            // The chip row is for using a prompt; arranging ten of them needs
                            // its own place, or the row just keeps growing sideways.
                            if (vm.favorites.isNotEmpty()) {
                                Text(
                                    "管理",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { showFavoritesManager = true }
                                        .padding(start = 12.dp, top = 12.dp, bottom = 12.dp),
                                )
                            }
                        }
                    }
                }

                item(span = { GridItemSpan(maxLineSpan) }) {
                    GlowCard(onClick = { showOutputSheet = true }) {
                        // One row instead of a seven-chip grid: the chip labels ("超清横版"
                        // vs "电脑壁纸") were both 16:9 and neither said how big the result
                        // would be. Ratio and quality are two questions; ask them in a sheet.
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(
                                    "输出",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Text(vm.outputSummary(), style = MaterialTheme.typography.titleMedium)
                            }
                            Text(
                                vm.resolvedSizeLabel(),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Icon(
                                Icons.AutoMirrored.Filled.KeyboardArrowRight,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.outline,
                            )
                        }
                    }
                }

                item(span = { GridItemSpan(maxLineSpan) }) {
                    Row(
                        Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "以前做的（${vm.activeCount}）",
                            style = MaterialTheme.typography.titleMedium,
                            modifier = Modifier.weight(1f),
                        )
                    // Same trap as the 帮我写 link: TextButton centres its label inside a
                    // 58dp minimum, which pulled this one 12dp off the 16dp rail.
                    Text(
                        "全部 ›",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onOpenArchive() }
                            .padding(horizontal = 4.dp, vertical = 12.dp),
                    )
                    }
                }

                if (vm.activeItems.isEmpty()) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant,
                        ) {
                            Text(
                                "这里还是空的。第一次用，先点下面的「生成图片」。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )
                        }
                    }
                } else {
                    // The home grid is a shelf, not the archive: show the newest few and
                    // send the rest to 全部作品, so the page does not grow with history.
                    items(vm.activeItems.take(8), key = { it.name }) { item ->
                        GalleryTile(
                            item = item,
                            file = vm.fileOf(item),
                            onOpen = { vm.openInSideBySide = false; vm.viewing = item },
                            onCompare = if (item.refFiles.isNotEmpty()) {
                                { vm.openInSideBySide = true; vm.viewing = item }
                            } else {
                                null
                            },
                        )
                    }
                }
            }
        }
    }

    if (showFavoriteName) {
        FavoriteNameDialog(
            provider = vm.settings.provider,
            onDismiss = { showFavoriteName = false },
            onConfirm = { name ->
                vm.saveFavorite(name)
                showFavoriteName = false
            },
        )
    }

    if (showFavoritesManager) {
        FavoritesManagerSheet(
            vm = vm,
            onDismiss = { showFavoritesManager = false },
            onDelete = { favoriteToDelete = it },
        )
    }

    val doomed = favoriteToDelete
    if (doomed != null) {
        val cancelFocus = remember { FocusRequester() }
        // Focus lands on the harmless answer: this dialog opens from a stray tap on a
        // small ✕, so Enter must not delete anything.
        LaunchedEffect(Unit) { cancelFocus.requestFocus() }
        AlertDialog(
            onDismissRequest = { favoriteToDelete = null },
            title = { Text("删除这个常用？") },
            text = {
                Text(
                    // Two versions go with the entry: deleting by half is refused inside the
                    // manager, so this is the one place both wordings can disappear.
                    "「${doomed.displayTitle}」会被删掉，两个服务的那几版一起，不能恢复。",
                    style = MaterialTheme.typography.bodyMedium,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.removeFavorite(doomed)
                    favoriteToDelete = null
                }) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(
                    onClick = { favoriteToDelete = null },
                    modifier = Modifier.focusRequester(cancelFocus),
                ) { Text("不删了") }
            },
        )
    }

    if (showOutputSheet) {
        ModalBottomSheet(
            onDismissRequest = { showOutputSheet = false },
            // Sheets and dialogs inherited a violet container while cards are white;
            // one surface token everywhere keeps purple for state and the primary action.
            containerColor = MaterialTheme.colorScheme.surface,
        ) {
            OutputSheet(vm) { showOutputSheet = false }
        }
    }

    if (showInstructionSheet) {
        // A dialog clipped the text with no way to scroll it, and it showed the same
        // sentence twice (once as 你写的, once inside the payload). One scrollable block,
        // with the user's own sentence marked, answers the only question this panel has.
        ModalBottomSheet(
            onDismissRequest = { showInstructionSheet = false },
            containerColor = MaterialTheme.colorScheme.surface,
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp),
            ) {
                Text("会发送的指令", style = MaterialTheme.typography.titleLarge)
                Spacer(Modifier.height(4.dp))
                val (typed, sent) = vm.previewParts()
                // 精修 sends the sentence exactly as written, so there is nothing around it to
                // point at; 文生图's five boxes are the only case where the two differ.
                val asWritten = sent == typed || typed == "（还没写）"
                Text(
                    if (asWritten) {
                        // 精修 has a template around it that could be pointed at; 文生图 sent the
                        // sentence alone, so the sentence is the whole explanation.
                        if (vm.scenario == Scenario.RETOUCH) {
                            "这就是发出去的全部内容：模板一个字都不加，「图1」也原样发。"
                        } else {
                            "发出去的就是这一句。"
                        }
                    } else {
                        "紫色是你写的那句，其余是应用补的约束。"
                    },
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(12.dp))
                val accent = MaterialTheme.colorScheme.primary
                val accentBg = MaterialTheme.colorScheme.primaryContainer
                val marked = remember(typed, sent) {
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
                                withStyle(SpanStyle(color = accent, background = accentBg)) {
                                    append(needle)
                                }
                                cursor = at + needle.length
                            }
                            append(sent.substring(cursor))
                        }
                    }
                }
                Box(
                    Modifier
                        .weight(1f, fill = false)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                ) {
                    Text(
                        marked,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                Spacer(Modifier.height(12.dp))
                Button(
                    onClick = { showInstructionSheet = false },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                    shape = RoundedCornerShape(14.dp),
                ) { Text("知道了") }
                Spacer(Modifier.height(16.dp))
            }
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
private fun FavoritesManagerSheet(
    vm: GlowViewModel,
    onDismiss: () -> Unit,
    onDelete: (Favorite) -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        FavoritesManagerContent(vm = vm, onDelete = onDelete)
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
) {
    // Opening the manager lands on the session's own shelf: 文生图 session → 文生图 tab. The
    // tabs are for looking at the other list, not for remembering last time's detour, and
    // this only picks a tab — the draft and the session are untouched.
    LaunchedEffect(Unit) { vm.selectFavoriteManagerMode(vm.currentFavoriteMode) }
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
    val scene = if (Favorite.normaliseMode(mode) == Favorite.MODE_EDIT) "拿一张图精修" else "写一句话出图"
    return "「${favoriteModeLabel(mode)}」这份清单还没有条目。在工作台「$scene」里写一句，" +
        "点「存为常用」，它就落在这份清单里。"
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
private fun ChipRow(label: String, words: List<String>, onPick: (String) -> Unit) {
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
 * Size options as fixed three-column rows.
 *
 * A FlowRow with weighted chips stretches the last row when it holds a single
 * chip ("小图试手 · 512²" spanned the full width), which looks like a button that
 * lost its siblings. Chunking keeps every chip the same size and the columns
 * aligned.
 */
@Composable
private fun OutputSheet(vm: GlowViewModel, onDismiss: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Text("输出设置", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(4.dp))
        Text(
            "最终会是 ${vm.resolvedSizeLabel()}",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(14.dp))
        Text("比例", style = MaterialTheme.typography.labelLarge)
        Spacer(Modifier.height(6.dp))
        // Five ratios on one row: the old 3+2 split left 29% of the second row empty,
        // which reads as a layout fault rather than as a group. 跟随原图 gets its own
        // row when it applies — it is a different kind of answer from a fixed ratio.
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
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AspectRatio.entries.forEach { entry ->
                ChoiceChip(
                    label = entry.id,
                    secondLine = entry.label,
                    // In 文生图 autoSize stays true in state but means nothing, so
                    // "!autoSize" alone left every ratio unselected: the app row
                    // said 1:1 while the sheet showed no selection at all.
                    selected = (vm.scenario == Scenario.TEXT || !vm.autoSize) && vm.ratio == entry,
                    modifier = Modifier.weight(1f),
                    onClick = { vm.autoSize = false; vm.ratio = entry },
                )
            }
        }
        Spacer(Modifier.height(16.dp))
        Text("清晰度", style = MaterialTheme.typography.labelLarge)
        Spacer(Modifier.height(6.dp))
        DensityChips(vm.quality) { vm.quality = it }
        if (vm.scenario == Scenario.TEXT) {
            Spacer(Modifier.height(16.dp))
            Text("张数", style = MaterialTheme.typography.labelLarge)
            Spacer(Modifier.height(6.dp))
            // The service decides how many one request may ask for; offering 2 张 on Qwen
            // would be a button the service refuses and a summary that lies about the job.
            val most = vm.maxBatchCount()
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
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
                    modifier = Modifier.padding(top = 6.dp),
                )
            }
        }
        Spacer(Modifier.height(18.dp))
        Button(
            onClick = onDismiss,
            modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
            shape = RoundedCornerShape(14.dp),
        ) { Text("完成", style = MaterialTheme.typography.titleLarge) }
        Spacer(Modifier.height(12.dp))
    }
}

/**
 * The one picture a 精修 works on.
 *
 * Empty: a full-width dashed target that says what to do. Chosen: the thumbnail, the size
 * it came from, and 换一张 — picking again replaces it, because a second photo would be a
 * request the service refuses.
 */
@Composable
private fun RefPicker(
    slot: RefSlot?,
    onPick: () -> Unit,
    onRemove: (String) -> Unit,
) {
    if (slot == null) {
        Box(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 104.dp)
                .clip(RoundedCornerShape(12.dp))
                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp))
                .clickable { onPick() },
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    "＋",
                    style = MaterialTheme.typography.headlineSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
                Text(
                    "先选一张图",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
        return
    }
    val bitmap = rememberUriBitmap(slot.uri, targetPx = 360)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(96.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant),
        ) {
            if (bitmap != null) {
                androidx.compose.foundation.Image(
                    bitmap = bitmap,
                    contentDescription = "要修改的这张图",
                    modifier = Modifier.fillMaxSize(),
                    contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                )
            }
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .padding(4.dp)
                    .size(24.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.glow.scrim.copy(alpha = 0.55f))
                    .clickable { onRemove(slot.uri) },
                contentAlignment = Alignment.Center,
            ) {
                Text("×", color = MaterialTheme.glow.onScrim, style = MaterialTheme.typography.labelLarge)
            }
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(
                if (slot.hasSize) "${slot.width}×${slot.height}" else "正在读取原图尺寸…",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        TextButton(onClick = onPick, modifier = Modifier.heightIn(min = 44.dp)) { Text("换一张") }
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
private fun TextTemplateFields(vm: GlowViewModel) {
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
private fun LibraryScreen(vm: GlowViewModel, snackbar: SnackbarHostState, onBack: () -> Unit) {
    // 归档箱 is not a separate place: it is the same list with a filter, so a result has
    // one home instead of two screens that both claim to show "what you made".
    var archivedOnly by remember { mutableStateOf(false) }
    val gridState = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf<Set<String>>(emptySet()) }
    var pendingDelete by remember { mutableStateOf<Set<String>>(emptySet()) }
    val list = if (archivedOnly) vm.archivedItems else vm.activeItems
    val selecting = selected.isNotEmpty()

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            Column(Modifier.fillMaxWidth()) {
                TopAppBar(
                    title = {
                        Text(
                            if (selecting) "已选 ${selected.size} 项" else "全部作品",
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
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            if (list.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        if (archivedOnly) "没有归档的作品。\n在结果上点「归档」就会收进来，文件不会被删。"
                        else "还没有作品。回到工作台写一句描述就能生成第一张。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(24.dp),
                    )
                }
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    modifier = Modifier.widthIn(max = ContentMaxWidth).fillMaxHeight(),
                    state = gridState,
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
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

/** Exposed so a future settings screen can reset to the shipped defaults. */
fun defaultDensity(): Density = Density.NORMAL

/** Compact "still running" chip in the app bar; tapping it opens the 任务 screen. */
@Composable
private fun JobChip(
    snapshot: JobRegistry.Snapshot,
    /**
     * Whether this chip is the one carrying the numbers.
     *
     * It is, once 后台 has folded the strip under the bar away. While that strip is up it says
     * the percentage and the clock, and a second copy in the title bar is the same line twice.
     */
    showProgress: Boolean,
    onClick: () -> Unit,
) {
    // One line in the title bar, so it gets the short form: the queue position is 任务's
    // business, and the seconds stand in only when the service reports no percentage.
    val detail = progressDetail(
        percent = snapshot.percent,
        modelSeconds = snapshot.modelSeconds,
        elapsedSeconds = elapsedSecondsOf(snapshot),
    )
    val label = when {
        !showProgress ->
            if (snapshot.stage == JobRegistry.Stage.QUEUED) "任务" else "生成中"
        snapshot.stage == JobRegistry.Stage.QUEUED ->
            if (snapshot.queuePosition > 0) "排队 ${snapshot.queuePosition}" else "排队中"
        detail.isNotEmpty() -> "生成中 $detail"
        else -> "排队中"
    }
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(MaterialTheme.colorScheme.primaryContainer)
            .clickable(onClick = onClick)
            .heightIn(min = 32.dp)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onPrimaryContainer,
            maxLines = 1,
        )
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
                            onClick = {
                                JobRegistry.requestCancel(active.id)
                                vm.post("如果还在排队，会取消；已经开跑就停止等待，结果跑完会自动保存")
                            },
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            ),
                        ) { Text("取消") }
                        Button(
                            onClick = onBack,
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                        ) { Text("回工作台") }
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

/** How long 已生成 stays before it withdraws by itself. */
private const val DONE_STRIP_VISIBLE_MILLIS = 10_000L

/**
 * Job state, in one line under the title bar.
 *
 * It used to live in the bottom bar, which is exactly the strip the keyboard and the
 * editor fight over: a running job, a finished one and an open keyboard could not share
 * it — a finished job left a keyboard-height band of solid surface sitting over the
 * editor, and the only way to get that space back was to tap 关闭. Status is something you
 * read, so it belongs at the top; the bottom is left to the one control the thumb reaches
 * for. 已生成 also withdraws by itself after [DONE_STRIP_VISIBLE_MILLIS].
 */
@Composable
private fun JobStatusStrip(
    job: JobRegistry.Snapshot?,
    /** How many other jobs are still being followed behind this one. */
    others: Int,
    showProgress: Boolean,
    newestItemId: String?,
    onOpenItem: (String) -> Unit,
    onBackground: () -> Unit,
    onCancel: () -> Unit,
    onRetrieve: () -> Unit,
    onOpenJobs: () -> Unit,
) {
    val stage = job?.stage
    val running = showProgress && job != null && job.isActive
    val visible = running || stage == JobRegistry.Stage.UNRETRIEVED || stage == JobRegistry.Stage.DONE
    if (!visible) return

    // A running job needs a clock that keeps moving: the elapsed time is the only proof
    // that the thing is alive.
    var now by remember(job?.id) { mutableStateOf(System.currentTimeMillis()) }
    if (running) {
        LaunchedEffect(job?.id) {
            while (true) {
                delay(1000)
                now = System.currentTimeMillis()
            }
        }
    }

    Column(Modifier.fillMaxWidth()) {
        HorizontalDivider(
            thickness = 1.dp,
            color = MaterialTheme.colorScheme.outline.copy(alpha = 0.35f),
        )
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier
                    .widthIn(max = ContentMaxWidth)
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
            ) {
                when {
                    running && job != null -> Column {
                        RunningStrip(
                            job = job,
                            now = now,
                            onBackground = onBackground,
                            onCancel = onCancel,
                        )
                        if (others > 0) {
                            // The strip speaks for one job; say out loud that there are more,
                            // and make the number a way into 任务 rather than a dead label.
                            Text(
                                "另有 $others 个任务在排队或生成 · 查看",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable(onClick = onOpenJobs)
                                    .padding(vertical = 6.dp),
                            )
                        }
                    }

                    stage == JobRegistry.Stage.UNRETRIEVED && job != null -> Row(
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("结果还在服务端", style = MaterialTheme.typography.titleSmall)
                            Text(
                                job.message.ifBlank { "任务在服务端，随时可以取回" },
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        TextButton(onClick = onRetrieve, modifier = Modifier.heightIn(min = 44.dp)) {
                            Text("继续取回", color = MaterialTheme.colorScheme.primary)
                        }
                    }

                    else -> Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            "已生成",
                            style = MaterialTheme.typography.titleSmall,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(
                            onClick = { newestItemId?.let(onOpenItem) },
                            enabled = newestItemId != null,
                            modifier = Modifier.heightIn(min = 44.dp),
                        ) { Text("查看", color = MaterialTheme.colorScheme.primary) }
                    }
                }
            }
        }
    }
}

@Composable
private fun RunningStrip(
    job: JobRegistry.Snapshot,
    now: Long,
    onBackground: () -> Unit,
    onCancel: () -> Unit,
) {
    val elapsed = elapsedSecondsOf(job, now)
    val title = runningTitle(job, elapsed)
    val timing = if (job.etaSeconds > 0) {
        "约剩 ${mmss(job.etaSeconds)} · 已用 ${mmss(elapsed)}"
    } else {
        "已用 ${mmss(elapsed)}"
    }
    Column(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleSmall)
                Text(
                    timing,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            // 后台 hides the strip; the chip in the title bar keeps the job reachable.
            TextButton(onClick = onBackground, modifier = Modifier.heightIn(min = 44.dp)) {
                Text("后台", color = MaterialTheme.colorScheme.primary)
            }
            TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 44.dp)) {
                Text("取消", color = MaterialTheme.colorScheme.error)
            }
        }
        Spacer(Modifier.height(4.dp))
        // A bar with a number behind it when the service reports one; an indeterminate bar
        // otherwise. Drawing it at 0 % was the app inventing a progress figure it never had.
        val percent = job.percent
        if (percent != null && percent > 0) {
            LinearProgressIndicator(
                progress = { percent / 100f },
                modifier = Modifier.fillMaxWidth().height(2.dp),
            )
        } else {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth().height(2.dp))
        }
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

private fun mmss(seconds: Int): String {
    val safe = seconds.coerceAtLeast(0)
    return "${safe / 60}:${(safe % 60).toString().padStart(2, '0')}"
}

/**
 * Name a prompt before keeping it.
 *
 * The list shows names only, so an unnamed entry would be an unusable blank chip — 保存
 * stays disabled until there is a name that fits. The same dialog gives an old unnamed
 * entry its name: same text, same entry, nothing renumbered.
 *
 * [provider] is the service this save is for: one name can hold one version per service, and
 * saying which one is being written is what stops "存为常用" from looking like it replaced
 * the other service's wording.
 */
@Composable
private fun FavoriteNameDialog(
    provider: String,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var name by remember { mutableStateOf("") }
    val trimmed = name.trim()
    val tooLong = FavoriteStore.countChars(trimmed) > FavoriteStore.MAX_TITLE
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("给它起个名字") },
        text = {
            Column {
                Text(
                    "这次存的是 ${providerLongLabel(provider)} 那一版；同名的条目如果已经有另一版，会一起留下来。",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    singleLine = true,
                    label = { Text("名字") },
                    isError = tooLong,
                    supportingText = {
                        Text(
                            if (tooLong) "最多 ${FavoriteStore.MAX_TITLE} 字"
                            else "${FavoriteStore.countChars(trimmed)}/${FavoriteStore.MAX_TITLE}",
                        )
                    },
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(trimmed) },
                enabled = trimmed.isNotEmpty() && !tooLong,
            ) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

