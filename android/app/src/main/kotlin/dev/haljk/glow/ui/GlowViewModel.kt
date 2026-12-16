package dev.haljk.glow.ui

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import org.json.JSONArray
import org.json.JSONObject
import dev.haljk.glow.core.AspectRatio
import dev.haljk.glow.core.OutputTable
import dev.haljk.glow.core.Density
import dev.haljk.glow.core.InstructionComposer
import dev.haljk.glow.core.Chips
import dev.haljk.glow.core.InstructionRejected
import dev.haljk.glow.core.TextTemplate
import dev.haljk.glow.core.Role
import dev.haljk.glow.core.SizeFit
import dev.haljk.glow.data.ResultScenario
import dev.haljk.glow.data.Favorite
import dev.haljk.glow.data.FavoriteSave
import dev.haljk.glow.data.ConfigExchange
import dev.haljk.glow.data.ConfigRejected
import dev.haljk.glow.data.FavoriteStore
import dev.haljk.glow.data.ImportedConfig
import dev.haljk.glow.data.GalleryItem
import dev.haljk.glow.data.GalleryStore
import dev.haljk.glow.data.ImageIntake
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.data.JobRequest
import dev.haljk.glow.data.ModelClient
import dev.haljk.glow.data.PendingJob
import dev.haljk.glow.data.PendingJobStore
import dev.haljk.glow.data.Settings
import dev.haljk.glow.data.SettingsStore
import dev.haljk.glow.data.TaskRecord
import dev.haljk.glow.data.TaskStore
import dev.haljk.glow.service.GenerationService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.properties.ReadWriteProperty
import kotlin.reflect.KProperty

/**
 * The two paths through the app.
 *
 * 多图合成 used to be the third one: several pictures, a role per photo, and three boxes
 * for whatever nobody had photographed. It is gone, and with it everything that only
 * existed to serve it — the role picker, the merge draft and the missing-reference boxes.
 */
enum class Scenario(val title: String, val blurb: String) {
    TEXT("写一句话出图", "没有素材，只想画一张图"),
    RETOUCH("拿一张图精修", "换背景、换衣服、去掉多余的人或物"),
}

/**
 * The one reference image a 精修 works on.
 *
 * [width]/[height] are filled in off the main thread right after the pick, so aspect
 * inheritance never touches the disk during composition. [role] is always the subject now;
 * it is still stored because old records and 填回面板 read a role back per picture.
 */
data class RefSlot(
    val uri: String,
    val role: Role = Role.SUBJECT,
    val width: Int = 0,
    val height: Int = 0,
) {
    val hasSize: Boolean get() = width > 0 && height > 0
}

class GlowViewModel(
    application: Application,
    private val saved: SavedStateHandle = SavedStateHandle(),
) : AndroidViewModel(application) {

    private val settingsStore = SettingsStore(application.filesDir)
    private val galleryStore = GalleryStore(File(application.filesDir, "gallery")).also { it.ensureDir() }
    private val favoriteStore = FavoriteStore(application.filesDir)

    // ---- settings
    val taskStore = TaskStore(File(getApplication<Application>().filesDir, "tasks"))

    /**
     * Pending tasks this ViewModel already asked the service to resume, before the service
     * has published them into [JobRegistry].
     *
     * The start call is asynchronous: without this, the app-launch resume and the first
     * ON_RESUME could both start the same task, and two pollers would download and save the
     * same result. The entry is dropped as soon as the registry knows the task (it then
     * shows up as active and the existing filter keeps it from being started again).
     */
    private val resumingIds: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    init {
        // One store for the whole process: the registry writes every state change through
        // it, and the viewer reads originals back from it.
        JobRegistry.attach(taskStore)
    }

    var settings by mutableStateOf(settingsStore.load())
        private set
    var imageProbe by mutableStateOf<ModelClient.ProbeResult?>(null)
        private set
    var probing by mutableStateOf(false)
        private set

    // ---- workbench state
    //
    // Every field here is backed by SavedStateHandle. Android destroys a
    // backgrounded Activity while keeping the process (the foreground service is
    // why), so a plain mutableStateOf loses the user's scenario, wording and
    // picked photo while the job keeps running. That is a real defect seen on a
    // device: the banner still counted up while the page had reset itself.
    var scenario by savedValue(saved, KEY_SCENARIO, Scenario.TEXT)
    // One draft per mode. A shared field meant switching to 精修 carried the 文生图
    // sentence over, and the reverse overwrote what the user had typed for the other.
    private var draftText by savedValue(saved, KEY_PROMPT_TEXT, "")
    private var draftRefine by savedValue(saved, KEY_PROMPT_REFINE, "")

    var prompt: String
        get() = when (scenario) {
            Scenario.TEXT -> draftText
            Scenario.RETOUCH -> draftRefine
        }
        set(value) {
            when (scenario) {
                Scenario.TEXT -> draftText = value
                Scenario.RETOUCH -> draftRefine = value
            }
        }

    init {
        // Builds before per-mode drafts kept one "prompt"; carry that text into the
        // 文生图 draft so an upgrade does not silently lose what the user had typed.
        if (draftText.isEmpty()) {
            saved.get<String>(KEY_PROMPT_LEGACY)?.takeIf { it.isNotBlank() }?.let { draftText = it }
        }
    }

    /** The picture being edited. 精修 takes one, so this list never holds two. */
    var refs by savedRefs(saved)
        private set

    // Ratio and quality replace the old seven fixed presets. "跟随原图" (autoSize) still
    // wins for 精修, in which case the ratio is ignored and the photo's own aspect is kept
    // through SizeFit.
    var ratio by savedValue(saved, KEY_RATIO, AspectRatio.SQUARE)
    var quality by savedValue(saved, KEY_QUALITY, Density.SHARP)
    var autoSize by savedValue(saved, KEY_AUTO_SIZE, true)

    // 文生图's five boxes. Off by default: saying it in one sentence is the shorter path,
    // and the boxes are for people who want to be told what to fill.
    var useTemplate by savedValue(saved, KEY_USE_TEMPLATE, false)
    var textHero by savedValue(saved, KEY_TEXT_HERO, "")
    var textLook by savedValue(saved, KEY_TEXT_LOOK, "")
    var textScene by savedValue(saved, KEY_TEXT_SCENE, "")
    var textText by savedValue(saved, KEY_TEXT_TEXT, "")
    var textStyle by savedValue(saved, KEY_TEXT_STYLE, "")
    var seedText by savedValue(saved, KEY_SEED, "")
    var batchCount by savedValue(saved, KEY_BATCH, 1)

    // ---- gallery
    var activeItems by mutableStateOf<List<GalleryItem>>(emptyList())
        private set
    var archivedItems by mutableStateOf<List<GalleryItem>>(emptyList())
        private set
    var activeCount by mutableStateOf(0)
        private set
    var archivedCount by mutableStateOf(0)
        private set

    // ---- favorites & messages
    var favorites by mutableStateOf(favoriteStore.load())
        private set
    var message by mutableStateOf<String?>(null)
        private set

    /**
     * True while any job is being followed — several can be, because a second submission
     * waits in the server's queue instead of being refused.
     *
     * Read from the process-scoped registry rather than remembered locally: after an
     * Activity recreation a local flag would say "idle" while jobs were running.
     */
    var submitting by mutableStateOf(JobRegistry.jobs.value.any { it.isActive })
        private set

    /** When the last submit was accepted: a double tap must not queue two identical jobs. */
    private var lastSubmitAt = 0L

    /** Which image the viewer is showing, if any. */
    var viewing by mutableStateOf<GalleryItem?>(null)

    /** Set when the gallery opens a result straight into 并排, then cleared on close. */
    var openInSideBySide by mutableStateOf(false)

    /** 精修 works on one picture; this is not a ceiling, it is the rule. */
    val maxRefs: Int get() = InstructionComposer.MAX_EDIT_REFERENCES

    init {
        refreshGallery()
        probeServices()
        resumePendingJob()
        // [submitting] used to be cleared only when the workbench screen saw a job end,
        // so a job that ended while the user stood on 任务 left the flag stuck: 生成图片
        // did nothing and 继续取回 refused. The registry is the one source of truth.
        viewModelScope.launch {
            JobRegistry.jobs.collect { jobs ->
                submitting = jobs.any { it.isActive }
                jobs.forEach { resumingIds.remove(it.id) }
            }
        }
    }

    /**
     * The queue still owns whatever we submitted before the process died; the only
     * thing that went missing is our memory of it. The task id is on disk, so the
     * poll picks up where it stopped instead of paying for a second generation.
     */
    private fun resumePendingJob(announce: Boolean = false): Boolean {
        val store = PendingJobStore(getApplication<Application>().filesDir)
        // One file per task, so a second submission no longer overwrites the first one's
        // task id — which is why several results can now be picked back up after a restart.
        val pending = store.list()
            .filter { it.remoteId.isNotEmpty() }
            .filterNot { job ->
                JobRegistry.jobs.value.any { it.id == job.id && it.isActive } || job.id in resumingIds
            }
        if (pending.isEmpty()) return false
        var started = 0
        pending.forEach { if (startRequest(it)) started++ }
        if (started > 0 && announce) {
            post(if (started == 1) "正在继续取回，结果一旦跑完就会存进来" else "正在继续取回 $started 个任务")
        }
        return started > 0
    }

    /**
     * The app came back to the foreground: ask the server once more about every task whose
     * result is still waiting to be retrieved, then keep following it as usual.
     *
     * A task the service is already following is left alone (the same filter as the launch
     * resume), and a failed start leaves the pending file in place for the next try. The
     * pending file keeps the provider/endpoint and task id, so the re-pull goes back to the
     * queue that issued the task, not to whatever the settings say now.
     */
    fun resumeOnForeground() {
        resumePendingJob()
    }

    private fun startRequest(pending: PendingJob): Boolean {
        resumingIds.add(pending.id)
        val request = JobRequest(
            mode = if (pending.isEdit) JobRequest.MODE_EDIT else JobRequest.MODE_TEXT,
            prompt = pending.prompt,
            note = pending.note,
            size = pending.size,
            seed = pending.seed,
            count = pending.expected,
            // Kept on disk for exactly this: the picker URIs usually outlive the process,
            // so a resumed edit can still keep its original beside the result. When they
            // really are gone the resume still collects the image — what goes missing is
            // the copy, not the generation.
            referenceUris = pending.referenceUris,
            summary = pending.summary,
            resumeRemoteId = pending.remoteId,
            resumeTaskId = pending.id,
            idempotencyKey = pending.idempotencyKey,
            // Carried through the resume as well: a result collected after the process died
            // is the same kind of work and must be remembered that way.
            scenario = pending.scenario,
            refRoles = pending.refRoles,
            // provider / endpoint stay empty on purpose. A resumed job goes back to the queue
            // that issued its task id, and only the pending file and the record know which one
            // that was; recomputing them from today's settings is exactly how a finished image
            // got reported as lost. The service resolves them from those two files.
        )
        return try {
            GenerationService.start(getApplication(), request)
            submitting = true
            true
        } catch (error: Exception) {
            // The task id stays on disk: a failure to start the service is a local
            // problem, and throwing the id away would lose a result the server still has.
            resumingIds.remove(pending.id)
            post("没能启动继续取回：${error.message ?: "未知原因"}")
            false
        }
    }

    /**
     * The 继续取回 action on a task that ended while the result was still on the server.
     *
     * Same path as the automatic resume, but reachable by hand: the automatic one only
     * runs when the app starts, so a job that gave up while the user was looking at the
     * screen would otherwise wait for the next launch.
     */
    fun recoverPending(): Boolean {
        if (!resumePendingJob(announce = true)) {
            post("没有待取回的任务了，可能已经取回或被清理")
            return false
        }
        return true
    }

    /**
     * 继续取回 for one row in 任务.
     *
     * The row is the source of truth here, not the pending file: only one job can be
     * pending at a time, so a later submit overwrites it and the old row's 继续取回 would
     * otherwise go and fetch the new task. The task id is on the record, which is enough
     * to ask the server again.
     */
    fun recoverTask(record: TaskRecord): Boolean {
        if (JobRegistry.jobs.value.any { it.id == record.id && it.isActive }) return true
        if (record.remoteId.isEmpty()) {
            post("这条记录没有留下任务号，取不回来了")
            return false
        }
        // The row decides which task to re-attach to. The picker URIs are a separate
        // question: they only live in the pending file, and only while it still names
        // this same task — a later submit overwrites it, which is why the row carries
        // the task id rather than relying on the pending file.
        val pendingStore = PendingJobStore(getApplication<Application>().filesDir)
        val pending = pendingStore.find(record.id)
            ?: pendingStore.list().firstOrNull { it.remoteId == record.remoteId }
        val request = JobRequest(
            // Continue as the same kind of task. The record now remembers whether it was
            // an edit, so the result keeps its original and stays labelled 精修 instead of
            // quietly turning into a text-to-image job.
            mode = if (record.isEdit) JobRequest.MODE_EDIT else JobRequest.MODE_TEXT,
            prompt = record.prompt.ifBlank { record.note },
            note = record.note,
            size = record.size.ifBlank { "1024x1024" },
            // The record does not keep the seed; the queue returns the real one with the
            // result, and a resumed job is not regenerated, so an empty seed changes
            // nothing but the file name.
            seed = 0L,
            count = record.count.coerceIn(1, 2),
            referenceUris = pending?.referenceUris ?: emptyList(),
            summary = record.summary,
            resumeRemoteId = record.remoteId,
            resumeTaskId = record.id,
            idempotencyKey = "",
            // The record carries the mode when it was written by a build that stored it;
            // otherwise the edit flag decides. Without this a 精修 record resumed from the
            // task row would come back as 文生图 and lose its picture.
            scenario = ResultScenario.effective(record.scenario, record.isEdit),
            refRoles = record.refRoles,
            // provider / endpoint stay empty: this row's own record says which queue owns the
            // task, and asking the settings instead would send the id to the other service.
        )
        return try {
            GenerationService.start(getApplication(), request)
            submitting = true
            post("正在继续取回，结果一旦跑完就会存进来")
            true
        } catch (error: Exception) {
            post("没能启动继续取回：${error.message ?: "未知原因"}")
            false
        }
    }

    // -------------------------------------------------------------- settings

    fun saveSettings(next: Settings) {
        settings = settingsStore.save(next)
        probeServices()
    }

    /**
     * Switch which service draws the next picture, and write it down at once.
     *
     * The workbench has no 保存 button, so a switch that only lived in the screen would look
     * like it worked and then be gone. Only a *new* job follows this: a task already submitted
     * keeps the service recorded on itself, which is why nothing here touches it.
     */
    fun chooseProvider(provider: String) {
        val next = ImageProvider.normalise(provider)
        if (next == settings.provider) return
        saveSettings(settings.copy(imageProvider = next))
    }

    /** How many pictures one request may ask for on the service in force: H3 two, Qwen one. */
    fun maxBatchCount(): Int = ImageProvider.maxCount(settings.provider)

    /**
     * Ask the service whether it is there.
     *
     * [candidate] defaults to the saved settings; the settings screen passes its draft, so
     * 测试连接 tests the service the chips above it are pointing at rather than the one that
     * happened to be saved last.
     */
    fun probeServices(candidate: Settings = settings) {
        probing = true
        viewModelScope.launch {
            val image = withContext(Dispatchers.IO) { ModelClient(candidate).probeImage() }
            imageProbe = image
            probing = false
        }
    }

    // ------------------------------------------------------------- references

    /**
     * Take this pick as *the* picture, replacing whatever was in hand.
     *
     * Picking again used to append, which belonged to 多图合成: a second photo with a role.
     * 精修 has one picture, and a second one would be a request the service refuses, so a
     * new pick replaces the old and says so.
     */
    fun pickRef(uris: List<String>) {
        val uri = uris.firstOrNull() ?: return
        val replaced = refs.isNotEmpty()
        val slot = RefSlot(uri = uri, role = Role.SUBJECT)
        refs = listOf(slot)
        loadDimensions(listOf(slot))
        post(if (replaced) "已替换为这张图" else "已选好这张图")
    }

    /** Reads intrinsic size once, off the main thread. */
    private fun loadDimensions(slots: List<RefSlot>) {
        if (slots.isEmpty()) return
        viewModelScope.launch {
            val measured = withContext(Dispatchers.IO) {
                slots.map { slot ->
                    val dims = ImageIntake.dimensions(getApplication(), android.net.Uri.parse(slot.uri))
                    dims?.let { slot.copy(width = it.first, height = it.second) } ?: slot
                }
            }
            val byUri = measured.associateBy { it.uri }
            refs = refs.map { byUri[it.uri] ?: it }
        }
    }

    fun removeRef(uri: String) {
        refs = refs.filterNot { it.uri == uri }
    }

    fun clearRefs() {
        refs = emptyList()
    }

    // --------------------------------------------------------------- compose

    /** What the app will actually send, for the "查看将发送的指令" sheet. */
    fun previewInstruction(): String = runCatching { buildInstruction() }.getOrElse { it.message ?: "还缺少信息" }

    /**
     * The panel shows what the user typed and what actually gets sent as two blocks.
     *
     * They used to be one string, which invited the suspicion that the app rewrites the
     * description behind your back. 精修 sends the sentence as written, so the two blocks
     * are the same text there; 文生图's five boxes are the case where they differ.
     */
    fun previewParts(): Pair<String, String> {
        val typed = prompt.trim().ifEmpty { "（还没写）" }
        return typed to previewInstruction()
    }

    private fun buildInstruction(): String = when (scenario) {
        Scenario.TEXT -> {
            // Two ways to write a picture: say it yourself, or fill five boxes. The
            // panel opens on the first and only shows the boxes after the switch.
            if (useTemplate) {
                val (width, height) = resolveSize()
                InstructionComposer.composeText(
                    ratioLabel = InstructionComposer.ratioLabel(width, height),
                    template = TextTemplate(
                        mood = textStyle,
                        hero = textHero,
                        look = textLook,
                        scene = textScene,
                        text = textText,
                    ),
                )
            } else {
                val note = prompt.trim()
                if (note.isEmpty()) throw InstructionRejected("先写一句描述")
                note
            }
        }
        // 精修 has no assembly: what was written is what is sent, 「图1」 included.
        Scenario.RETOUCH -> InstructionComposer.composeEdit(
            references = refs.size,
            prompt = prompt,
        )
    }

    /** Output size: 文生图 uses a named size, 精修 inherits the photo. */
    fun resolveSize(): Pair<Int, Int> {
        val followsPhoto = scenario != Scenario.TEXT && autoSize
        if (!followsPhoto) {
            val fixed = OutputTable.of(ratio, quality)
            return fixed.width to fixed.height
        }
        val first = refs.firstOrNull()
        val (w, h) = if (first != null && first.hasSize) first.width to first.height else 1024 to 1024
        val fitted = SizeFit.fit(w, h, quality.budget) ?: return 1024 to 1024
        return fitted.width to fitted.height
    }

    /** "1:1 · 推荐 · 1 张" — the one-line summary the output row shows. */
    fun outputSummary(): String {
        val followsPhoto = scenario != Scenario.TEXT && autoSize
        val ratioText = if (followsPhoto) "跟随原图" else ratio.id
        // Clamped to the service's own limit: promising two pictures on Qwen would be a
        // number the service refuses, and the row would be wrong for the whole job.
        val count = if (scenario == Scenario.TEXT) batchCount.coerceIn(1, maxBatchCount()) else 1
        return "$ratioText · ${quality.label.take(2)} · $count 张"
    }

    fun resolvedSizeLabel(): String {
        val (w, h) = resolveSize()
        val ratio = SizeFit.ratioLabel(w, h)
        val waiting = scenario != Scenario.TEXT && autoSize && refs.firstOrNull()?.hasSize == false
        return when {
            waiting -> "正在读取原图尺寸…"
            scenario == Scenario.TEXT || !autoSize -> "${w}×$h"
            else -> "${w}×$h · 跟随原图比例 $ratio"
        }
    }

    /** Whether pressing the primary action can produce anything. */
    fun canSubmit(): Boolean = when (scenario) {
        Scenario.TEXT -> useTemplate || prompt.isNotBlank()
        Scenario.RETOUCH -> refs.isNotEmpty() && prompt.isNotBlank()
    }

    /**
     * Identifies the draft on screen (what a submit would send right now).
     *
     * Several jobs may run at once and the page no longer locks while one does, so "a job
     * finished" no longer means "the user is still waiting on it". The app compares this
     * value with the draft captured when the job was queued: an unchanged value means the
     * user is still waiting (auto-opening the result is welcome), a changed one means they
     * are composing the next picture (do not take the page away from them).
     */
    fun draftFingerprint(): String = listOf(
        scenarioName(),
        prompt,
        refs.joinToString(",") { it.uri },
        useTemplate.toString(),
        textHero,
        textLook,
        textScene,
        textText,
        textStyle,
        ratio.id,
        quality.name,
        autoSize.toString(),
        batchCount.toString(),
        seedText,
    ).joinToString("|")

    fun submitBlockedReason(): String? = when {
        scenario == Scenario.TEXT && !useTemplate && prompt.isBlank() -> "先写一句描述"
        scenario == Scenario.RETOUCH && refs.isEmpty() -> "还差一张图"
        scenario == Scenario.RETOUCH && prompt.isBlank() -> "写一句想让这张图怎么变"
        else -> null
    }

    // ---------------------------------------------------------------- submit

    fun submit() {
        // Several jobs may be in flight: the server has a queue, and refusing the second one
        // here is exactly how the app used to be unable to queue at all. The only thing to
        // guard against is a double tap on the same button.
        val tappedAt = System.currentTimeMillis()
        if (tappedAt - lastSubmitAt < 1200) return
        lastSubmitAt = tappedAt
        // Explain rather than silently refusing: a dead button is worse than a message.
        val blocked = submitBlockedReason()
        if (blocked != null) {
            post(blocked)
            return
        }
        val instruction = try {
            buildInstruction()
        } catch (error: InstructionRejected) {
            post(error.message ?: "还缺少信息")
            return
        }
        val (width, height) = resolveSize()
        val seed = seedText.trim().toLongOrNull() ?: (System.currentTimeMillis() % 2_000_000_000L)
        val count = if (scenario == Scenario.TEXT) batchCount.coerceIn(1, maxBatchCount()) else 1
        val isEdit = scenario != Scenario.TEXT
        val request = JobRequest(
            mode = if (isEdit) JobRequest.MODE_EDIT else JobRequest.MODE_TEXT,
            prompt = instruction,
            note = prompt.trim(),
            size = "${width}x$height",
            seed = seed,
            count = count,
            referenceUris = refs.map { it.uri },
            summary = GenerationService.summarise(instruction, isEdit),
            // A retried submit must not produce a second image, so the key travels
            // with the request and the service reuses it on every attempt.
            idempotencyKey = "glow-$seed-${System.currentTimeMillis()}",
            scenario = scenarioName(),
            // One picture, and it is the subject. Older records may list more roles; that
            // is read back, never written.
            refRoles = if (isEdit) listOf(Role.SUBJECT.id) else emptyList(),
            // Which service this job belongs to, and where it goes. Settled here, once, and
            // written onto the job: switching the setting while it runs must not move a task
            // id onto a queue that never issued it.
            provider = settings.provider,
            endpoint = settings.endpointFor(settings.provider),
        )
        submitting = true
        try {
            GenerationService.start(getApplication(), request)
            post("已开始，等结果就行——可以切走做别的")
        } catch (error: Exception) {
            submitting = false
            post("没能启动后台任务：${error.message ?: "未知原因"}")
        }
    }

    /** Called when the service reports completion or failure. */
    fun onJobFinished() {
        submitting = false
        refreshGallery()
    }

    // --------------------------------------------------------------- gallery

    fun refreshGallery() {
        activeItems = galleryStore.list(archived = false)
        archivedItems = galleryStore.list(archived = true)
        val (active, archived) = galleryStore.counts()
        activeCount = active
        archivedCount = archived
    }

    fun fileOf(item: GalleryItem): File = galleryStore.fileOf(item.name)

    private fun scenarioName(): String = when (scenario) {
        Scenario.TEXT -> ResultScenario.TEXT
        Scenario.RETOUCH -> ResultScenario.RETOUCH
    }

    /**
     * 按这张的参数重做：put that round's conditions back on the workbench.
     *
     * The wording, the size and the photo come back. The seed deliberately does not: the
     * service contract says same prompt + same seed + same size = byte-identical picture,
     * and someone tapping 重做 is usually unhappy with the last one. Carrying the seed over
     * would faithfully draw the rejected picture again.
     */
    fun redoWith(item: GalleryItem) {
        val target = if (item.scenario == ResultScenario.RETOUCH) Scenario.RETOUCH else Scenario.TEXT
        scenario = target
        // Back to 「每次不同」: a redo is a new attempt, not a replay of the rejected one.
        seedText = ""
        val matched = OutputTable.match(item.width, item.height)
        if (target == Scenario.TEXT) {
            ratio = matched?.first ?: AspectRatio.SQUARE
            quality = matched?.second ?: Density.SHARP
            autoSize = false
            prompt = item.prompt
            post("已把当时的描述、尺寸填回来（编号不沿用）")
            return
        }
        // An edit result keeps its photo's own shape; the table row only says how sharp.
        autoSize = true
        quality = matched?.second ?: quality
        // The user's own words. Records from before the prune stored a composed instruction
        // built around those words, and sending that back would double the template.
        prompt = item.note.ifBlank { item.prompt }
        restoreReferences(item)
    }

    /**
     * 填回面板: put an old task's conditions back on the workbench.
     *
     * A failed task used to be a dead end — the only way on was to type everything again.
     * The record keeps the wording, the size and the reference copies, so the form can be
     * rebuilt from it.
     *
     * 重试 (resubmit with the same idempotency key) is deliberately not offered: the request
     * body only lives in the service while a submit is in flight, and after a restart there
     * is nothing left to resubmit — the same conclusion the plugin reached.
     */
    fun fillFromRecord(record: TaskRecord) {
        val target = when (record.scenario) {
            ResultScenario.RETOUCH -> Scenario.RETOUCH
            ResultScenario.TEXT -> Scenario.TEXT
            else -> if (record.isEdit) Scenario.RETOUCH else Scenario.TEXT
        }
        scenario = target
        prompt = record.note.ifBlank { record.prompt }

        val parsed = record.size.split("x").mapNotNull { it.trim().toIntOrNull() }
        val matched = if (parsed.size == 2) OutputTable.match(parsed[0], parsed[1]) else null
        if (target == Scenario.TEXT) {
            autoSize = false
            ratio = matched?.first ?: AspectRatio.SQUARE
        } else {
            // An edit follows its photo's own shape; the table row only says how sharp.
            autoSize = true
        }
        matched?.let { quality = it.second }

        val files = if (target == Scenario.TEXT) emptyList() else taskStore.referenceFiles(record.id).take(maxRefs)
        if (files.isNotEmpty()) {
            refs = files.mapIndexed { index, file ->
                RefSlot(
                    uri = android.net.Uri.fromFile(file).toString(),
                    role = record.refRoles.getOrNull(index)?.let { Role.fromId(it) } ?: Role.SUBJECT,
                )
            }
        }
        // What could not come back: a photo the request had but the record did not keep, or
        // the second of a 合成 pair that this build no longer accepts.
        val declared = if (target == Scenario.TEXT) 0 else record.referenceFiles.size
        val dropped = declared - files.size
        val notes = mutableListOf("已把当时的要求填回创作首页")
        if (files.isEmpty() && declared > 0) notes += "参考图需要重新选一次"
        if (dropped > 0) notes += "另外 $dropped 张没填回来（精修只用一张图）"
        post(notes.joinToString("；"))
    }

    // ---------------------------------------------------- configuration exchange

    /**
     * Write this device's configuration into a file the other end can read.
     *
     * Nothing is uploaded: the file is written into the app's own cache and then handed to
     * the system share sheet, which is how it reaches a computer, a chat, or a cable.
     */
    fun exportConfigFile(): File {
        val directory = File(getApplication<Application>().cacheDir, "config").apply { mkdirs() }
        val file = File(directory, ConfigExchange.fileName())
        // org.json escapes "/" as "\/". It parses back the same, but the file is meant to be
        // read by a person, and the plugin writes plain slashes.
        val text = ConfigExchange.export(settings, favorites).toString(2).replace("\\/", "/")
        file.writeText(text, Charsets.UTF_8)
        return file
    }

    /** Read a picked file, or say what is wrong with it. Throws [ConfigRejected] with the reason. */
    fun parseConfigFile(text: String): ImportedConfig {
        val root = runCatching { JSONObject(text) }
            .getOrElse { throw ConfigRejected("内容不是合法的 JSON") }
        return ConfigExchange.parse(root)
    }

    /**
     * Replace the settings and every saved prompt with what the file says.
     *
     * Import is whole replacement, so a half-applied file would leave the device in a state
     * that matches neither the old configuration nor the new one. Both files are kept in
     * memory first and put back if either write fails.
     */
    fun applyImportedConfig(config: ImportedConfig) {
        val previousSettings = settings
        val previousFavorites = favorites
        try {
            settings = settingsStore.save(config.settings)
            favoriteStore.replaceAll(config.favorites)
            favorites = favoriteStore.load()
            post("配置已导入：出图设置与 ${favorites.size} 条常用提示词")
            if (config.truncated > 0) {
                post("其余 ${config.truncated} 条常用提示词没有进来（每份清单最多 ${FavoriteStore.MAX} 条）")
            }
        } catch (error: Exception) {
            runCatching { settings = settingsStore.save(previousSettings) }
            runCatching { favoriteStore.replaceAll(previousFavorites) }
            favorites = previousFavorites
            post("导入没能写完：${error.message ?: "未知原因"}；已恢复到导入前的状态")
        }
    }

    /** 继续改这张：use a finished picture as the next round's material. */
    fun continueEditing(item: GalleryItem) {
        val file = galleryStore.fileOf(item.name).takeIf { it.isFile }
        if (file == null) {
            post("这张图打不开了")
            return
        }
        if (scenario == Scenario.TEXT) scenario = Scenario.RETOUCH
        // 精修只用一张图：换过来就是换掉手上那张。
        val replaced = refs.isNotEmpty()
        val slot = RefSlot(uri = android.net.Uri.fromFile(file).toString(), role = Role.SUBJECT)
        refs = listOf(slot)
        loadDimensions(listOf(slot))
        autoSize = true
        post(if (replaced) "已换成这张图，可以继续改" else "已作为素材加入，可以在这张图上改")
    }

    private fun restoreReferences(item: GalleryItem) {
        val limit = maxRefs
        // The record lists what was attached, whether or not the copy still exists; comparing
        // that against what could actually be read is the only way to say "还差 M 张".
        val declared = expectedReferences(item)
        val wanted = declared.take(limit)
        val restored = wanted.withIndex().mapNotNull { (index, expected) ->
            expected.file.takeIf { it.isFile }?.let { file ->
                RefSlot(
                    uri = android.net.Uri.fromFile(file).toString(),
                    role = expected.roleId?.let { Role.fromId(it) }
                        ?: if (index == 0) Role.SUBJECT else Role.SCENE,
                )
            }
        }
        if (restored.isEmpty()) {
            // Nothing in hand: leave whatever the user already attached exactly as it is.
            post("已把当时的要求、尺寸填回来（编号不沿用）；照片需要你重新选一次")
            return
        }
        refs = restored
        loadDimensions(restored)
        val missing = wanted.size - restored.size
        val dropped = declared.size - wanted.size
        val notes = mutableListOf<String>()
        notes += if (missing > 0) "已取回 ${restored.size} 张参考图，还差 $missing 张需要你重新选"
        else "已把当时的要求、参考图、尺寸填回来（编号不沿用）"
        if (dropped > 0) notes += "另外 $dropped 张没填回来（精修只用一张图）"
        post(notes.joinToString("；"))
    }

    /** One reference the record says was attached, and the role it was given. */
    private data class ExpectedRef(val file: File, val roleId: String?, val index: Int)

    /**
     * What the result says it was made from: its own copies first, then the copy kept with
     * the task at submit time.
     *
     * A gallery copy can be gone — deleted with another result, or 「保留参考图副本」 turned off
     * later — while the task copy survives; they are the same photo by position, so a missing
     * one is looked up there before it is reported as missing.
     */
    private fun expectedReferences(item: GalleryItem): List<ExpectedRef> {
        val record = taskStore.findByResult(item.name)
        val declared = item.refFiles.mapIndexed { index, name ->
            ExpectedRef(
                galleryStore.fileOf(name),
                item.refRoles.getOrNull(index) ?: record?.refRoles?.getOrNull(index),
                index,
            )
        }
        if (declared.isEmpty()) {
            val rec = record ?: return emptyList()
            // No copies listed at all (「保留参考图副本」 was off): the task kept the same photos
            // by position, and it knows the jobs they were given — do not fall back to the
            // defaults, or an old five-photo 合成 comes back as five 主体/构图 pairs.
            return rec.referenceFiles.mapIndexed { index, _ ->
                ExpectedRef(
                    taskStore.referenceFile(rec.id, index),
                    item.refRoles.getOrNull(index) ?: rec.refRoles.getOrNull(index),
                    index,
                )
            }
        }
        if (record == null) return declared
        return declared.map { expected ->
            if (expected.file.isFile) expected
            else taskStore.referenceFile(record.id, expected.index).takeIf { it.isFile }
                ?.let { expected.copy(file = it) }
                ?: expected
        }
    }

    /**
     * The result with that file name, wherever it currently lives.
     *
     * The result screen is opened right after a job finishes, sometimes before the list
     * snapshot has caught up; the disk lookup is the last resort rather than a failure.
     */
    fun itemByName(name: String): GalleryItem? =
        activeItems.firstOrNull { it.name == name }
            ?: archivedItems.firstOrNull { it.name == name }
            ?: galleryStore.find(name)

    /**
     * Open a result by file name, wherever it currently lives.
     *
     * 查看 on a finished task looked the name up in the un-archived list only, so a result
     * the user had archived made the button do nothing at all — no viewer, no message,
     * just nothing. Archived pictures are still pictures. The last fallback reads the file
     * itself, because a task record can outlive the list snapshot the screen is holding.
     */
    fun openResult(name: String) {
        val item = activeItems.firstOrNull { it.name == name }
            ?: archivedItems.firstOrNull { it.name == name }
            ?: galleryStore.find(name)
        if (item == null) {
            post("这张图已经不在了")
            return
        }
        viewing = item
    }

    /**
     * The original that belongs to this result.
     *
     * Prefers the copy next to the image, then falls back to the task that produced it —
     * the task copy is written at submit time and survives what the gallery copy does not.
     */
    fun originalOf(item: GalleryItem): File? {
        refFileOf(item, 0)?.let { return it }
        val task = taskStore.findByResult(item.name) ?: return null
        return taskStore.referenceFiles(task.id).firstOrNull()
    }

    fun refFileOf(item: GalleryItem, index: Int): File? =
        item.refFiles.getOrNull(index)?.let { galleryStore.fileOf(it) }

    /**
     * The pictures the viewer's thumbnail strip may walk through.
     *
     * Only the list this result belongs to: a 我的作品 picture must not lead into 归档箱, or
     * "browse the newest" quietly turns into "everything I ever put away".
     */
    fun viewerStrip(
        item: GalleryItem,
        active: List<GalleryItem> = activeItems,
        archived: List<GalleryItem> = archivedItems,
    ): List<GalleryItem> {
        val source = if (item.archived) archived else active
        return source.ifEmpty { listOf(item) }
    }

    fun archive(item: GalleryItem, archived: Boolean) {
        galleryStore.setArchived(item.name, archived)
        refreshGallery()
        post(if (archived) "已收进归档箱" else "已移出归档箱")
    }

    fun delete(item: GalleryItem) {
        galleryStore.delete(item.name)
        if (viewing?.name == item.name) viewing = null
        refreshGallery()
        post("已删除")
    }

    // ------------------------------------------------------------- favorites

    /**
     * The list the workbench is writing into, said the way a saved prompt says it.
     *
     * Since 2.4 the prompts live on two separate shelves — 文生图 and 改图 — and a session
     * belongs to exactly one of them: what the panel lists and what 存为常用 saves are both
     * from this list. The ids are the ones the config file uses.
     */
    val currentFavoriteMode: String
        get() = if (scenario == Scenario.RETOUCH) Favorite.MODE_EDIT else Favorite.MODE_TEXT

    /**
     * Which list the manager is arranging.
     *
     * Deliberately *not* [currentFavoriteMode]: the sheet opens on the session's own list (the
     * screen sets it when it opens), and looking at the other shelf must not switch the
     * session, clear the draft or restart anything. Switching tabs changes exactly one thing —
     * which entries are listed and which of them is selected.
     */
    var favoriteManagerMode by mutableStateOf(currentFavoriteMode)
        private set

    fun selectFavoriteManagerMode(mode: String) {
        favoriteManagerMode = Favorite.normaliseMode(mode)
    }

    /**
     * How many entries [mode]'s list holds.
     *
     * Counted per list, because that is what the cap enforces: a full 文生图 shelf leaves the
     * 改图 one free. Counted from memory rather than the file so a panel title can ask
     * during composition without touching the disk.
     */
    fun favoriteCount(mode: String = currentFavoriteMode): Int =
        favorites.count { it.mode == Favorite.normaliseMode(mode) }

    /**
     * Whether the workbench should open the "name this prompt" dialog.
     *
     * A prompt that is still empty cannot be saved at all, so the screen asks that first
     * rather than opening a dialog over nothing.
     */
    fun requestSaveFavorite(): Boolean {
        if (prompt.trim().isEmpty()) {
            post("先写一句，再存成常用")
            return false
        }
        return true
    }

    /**
     * Keep the sentence in the box as the selected service's version of [title].
     *
     * One entry, one version per service: saving the H3 wording and then the Qwen one under
     * the same name leaves a single entry with two versions, not two half-prompts. The list
     * saved into is the session's own ([currentFavoriteMode]), so a 文生图 sentence lands on
     * the 文生图 shelf and comes back only there.
     */
    /**
     * @return true only when a new entry was added or the selected service's version was
     * written. A full list, a duplicate title or an over-long wording writes nothing and
     * leaves the caller on its form, so the sentence in the toast is not hidden by a page
     * that already moved on.
     */
    fun saveFavorite(
        title: String,
        provider: String = settings.provider,
        mode: String = currentFavoriteMode,
    ): Boolean {
        val result = favoriteStore.save(title = title, text = prompt, mode = mode, provider = provider)
        favorites = result.items
        post(favoriteMessage(result.outcome, provider))
        return result.outcome == FavoriteSave.ADDED || result.outcome == FavoriteSave.UPDATED
    }

    /**
     * Rename one entry; its list and both versions travel with the new name.
     *
     * Renaming is not saving: the wording is untouched, and the message says so rather than
     * claiming a prompt was kept. Two entries of one list may not share a name — the store
     * refuses that as [FavoriteSave.TITLE_IN_USE] and nothing is written — while the same
     * name on the *other* shelf is no collision at all.
     *
     * [inMode] is **not** the version's 出图方式 (that one is gone: a version belongs to its
     * entry's list). It only picks the entry when the same title sits in both lists, which is
     * exactly what a manager looking at one tab has in hand.
     */
    fun renameFavorite(title: String, newTitle: String, inMode: String? = null) {
        val result = favoriteStore.rename(title, newTitle, inMode)
        favorites = result.items
        post(favoriteMessage(result.outcome))
    }

    /**
     * Replace one service's wording on an entry, leaving the other service's version alone.
     *
     * No list argument for the wording itself: the entry's list decides, and the mirror on
     * the version follows it. [inMode] picks the entry when the same title is on both shelves.
     */
    fun saveFavoriteVersion(
        title: String,
        provider: String,
        text: String,
        inMode: String? = null,
    ) {
        val result = favoriteStore.updateVersion(title, provider, text, inMode = inMode)
        favorites = result.items
        post(favoriteMessage(result.outcome, provider))
    }

    /** Remove one service's version; the store refuses the last one and says why. */
    fun removeFavoriteVersion(title: String, provider: String, inMode: String? = null) {
        val result = favoriteStore.removeVersion(title, provider, inMode)
        favorites = result.items
        post(favoriteMessage(result.outcome, provider))
    }

    /** Delete one whole entry — the one on this entry's own shelf, not a namesake elsewhere. */
    fun removeFavorite(favorite: Favorite) {
        favorites = favoriteStore.remove(favorite.text, favorite.mode)
        post("已删除「${favorite.displayTitle}」")
    }

    /**
     * One outcome, one sentence.
     *
     * "已存为常用" over a prompt that was merely renamed — or over one that replaced the other
     * service's version — is how a user ends up believing they saved a second copy.
     */
    private fun favoriteMessage(outcome: FavoriteSave, provider: String = settings.provider): String =
        when (outcome) {
            FavoriteSave.ADDED -> "已存为常用（${providerLongLabel(provider)} 版）"
            FavoriteSave.UPDATED ->
                "同名条目已有了一版：这段存成了 ${providerLongLabel(provider)} 那一版"
            FavoriteSave.RENAMED -> "已给这条补上名字"
            FavoriteSave.REMOVED -> "已删掉 ${providerLongLabel(provider)} 那一版"
            FavoriteSave.ALREADY -> "这条已经在常用里了"
            // The cap is per list: 10 文生图 and 10 改图, so a full shelf is not "the app is full".
            FavoriteSave.FULL -> "这份清单最多 ${FavoriteStore.MAX} 条，先删一条"
            FavoriteSave.NO_TITLE -> "给它起个名字再存，最多 ${FavoriteStore.MAX_TITLE} 字"
            FavoriteSave.TITLE_TOO_LONG -> "名字最多 ${FavoriteStore.MAX_TITLE} 字"
            FavoriteSave.TEXT_TOO_LONG -> "原话最多 ${FavoriteStore.MAX_TEXT} 字"
            FavoriteSave.EMPTY_TEXT -> "先写一句，再存成常用"
            FavoriteSave.MISSING -> "这条已经不在了，重新打开常用提示词再试"
            FavoriteSave.VERSION_MISSING -> "这条没有 ${providerLongLabel(provider)} 版，没东西可删"
            FavoriteSave.LAST_VERSION -> "只剩这一版了：要删就删整条"
            // 2.4.0 起：名字在同一份清单里不许重（另一份清单里同名不算冲突）
            FavoriteSave.TITLE_IN_USE -> "这份清单里已经有一条叫这个名字的了，换一个名字"
        }

    /**
     * Put one saved prompt's version for the selected service into the box.
     *
     * The version is the point: an entry written for Qwen and an entry written for H3 are two
     * different sentences for two different models, and the panel lists only the one this
     * service can send. The **entry's** list is what decides the session — a sentence kept on
     * the 改图 shelf needs a picture under it — so the panel switches to that scenario instead
     * of dropping it into a text-to-image box. The list is read from the entry, never from a
     * version: a version's own mode is only a mirror of it.
     */
    fun useFavorite(favorite: Favorite) {
        val provider = settings.provider
        val version = favorite.version(provider)
        if (version == null) {
            post("这一条没有 ${providerLongLabel(provider)} 版：切到另一个服务用，或在管理里补一份")
            return
        }
        scenario = if (favorite.mode == Favorite.MODE_EDIT) Scenario.RETOUCH else Scenario.TEXT
        // The five boxes replace the sentence field, so a sentence filled in behind them would
        // look as if nothing had happened.
        if (scenario == Scenario.TEXT) useTemplate = false
        prompt = version.text
    }

    /**
     * Put one list in the order it now has on screen, and keep that order on disk.
     *
     * The two lists are two shelves, not one sequence: moving a row past the end of its own
     * list must not drag the other shelf's entries along. So the screen hands over the whole
     * order of the list it is looking at, and each of those entries is re-placed into the
     * slots that list already held — the other list's entries keep their positions exactly.
     *
     * The order is the file: [FavoriteStore] writes the list as it stands, so what the user
     * arranges is exactly what they get back next launch — no second place to disagree with.
     */
    fun reorderFavorites(mode: String, ordered: List<Favorite>) {
        val list = Favorite.normaliseMode(mode)
        val wanted = ordered.filter { it.mode == list }
        val current = favorites.filter { it.mode == list }
        // A stale screen (one entry deleted meanwhile) must not shorten the list by accident.
        if (wanted.size != current.size || wanted.isEmpty() || wanted == current) return
        val queue = ArrayDeque(wanted)
        val next = favorites.map { item -> if (item.mode == list) queue.removeFirst() else item }
        favorites = next
        favoriteStore.replaceAll(next)
    }

    /**
     * Append one "加点风格" word to the sentence being written.
     *
     * Appending, not replacing: the word decorates what the user already wrote, and the box
     * after the tap is still — word for word — what will be sent.
     */
    fun appendWord(word: String) {
        prompt = Chips.append(prompt, word)
    }

    fun post(text: String) {
        message = text
    }

    fun consumeMessage() {
        message = null
    }

    // ------------------------------------------------------------- persistence

    /** Backs a field with SavedStateHandle so Activity recreation cannot lose it. */
    private fun <T> savedValue(
        handle: SavedStateHandle,
        key: String,
        initial: T,
    ): ReadWriteProperty<Any?, T> = object : ReadWriteProperty<Any?, T> {
        private val state = mutableStateOf(handle.get<T>(key) ?: initial)
        override fun getValue(thisRef: Any?, property: KProperty<*>): T = state.value
        override fun setValue(thisRef: Any?, property: KProperty<*>, value: T) {
            state.value = value
            handle[key] = value
        }
    }

    /**
     * The picked picture needs a converter: the bundle can hold primitives and
     * Serializable values, and a slot is neither. The URI may stop being readable if the
     * process died, which the picker path already reports.
     */
    private fun savedRefs(handle: SavedStateHandle): ReadWriteProperty<Any?, List<RefSlot>> =
        object : ReadWriteProperty<Any?, List<RefSlot>> {
            private val state = mutableStateOf(decodeRefs(handle.get<String>(KEY_REFS)))
            override fun getValue(thisRef: Any?, property: KProperty<*>): List<RefSlot> = state.value
            override fun setValue(thisRef: Any?, property: KProperty<*>, value: List<RefSlot>) {
                state.value = value
                handle[KEY_REFS] = encodeRefs(value)
            }
        }

    private fun encodeRefs(slots: List<RefSlot>): String = JSONArray().apply {
        slots.forEach { slot ->
            put(
                JSONObject().apply {
                    put("uri", slot.uri)
                    put("role", slot.role.id)
                    put("w", slot.width)
                    put("h", slot.height)
                },
            )
        }
    }.toString()

    @Suppress("unused")
    private fun decodeRefs(raw: String?): List<RefSlot> = runCatching {
        if (raw.isNullOrBlank()) return emptyList()
        val array = JSONArray(raw)
        buildList {
            for (index in 0 until array.length()) {
                val entry = array.optJSONObject(index) ?: continue
                val uri = entry.optString("uri", "")
                if (uri.isEmpty()) continue
                add(
                    RefSlot(
                        uri = uri,
                        role = Role.fromId(entry.optString("role", Role.SUBJECT.id)),
                        width = entry.optInt("w", 0),
                        height = entry.optInt("h", 0),
                    ),
                )
            }
        }
    }.getOrElse { emptyList() }

    companion object {
        private const val KEY_SCENARIO = "scenario"
        private const val KEY_PROMPT_TEXT = "promptText"
        private const val KEY_PROMPT_REFINE = "promptRefine"
        private const val KEY_PROMPT_LEGACY = "prompt"
        private const val KEY_REFS = "refs"
        private const val KEY_RATIO = "outputRatio"
        private const val KEY_QUALITY = "outputQuality"
        private const val KEY_AUTO_SIZE = "autoSize"
        private const val KEY_SEED = "seedText"
        private const val KEY_USE_TEMPLATE = "useTemplate"
        private const val KEY_TEXT_HERO = "textHero"
        private const val KEY_TEXT_LOOK = "textLook"
        private const val KEY_TEXT_SCENE = "textScene"
        private const val KEY_TEXT_TEXT = "textText"
        private const val KEY_TEXT_STYLE = "textStyle"
        private const val KEY_BATCH = "batchCount"
    }
}
