package dev.haljk.glow.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.IBinder
import android.os.PowerManager
import android.widget.Toast
import android.util.Log
import androidx.core.app.NotificationCompat
import dev.haljk.glow.MainActivity
import dev.haljk.glow.R
import dev.haljk.glow.data.GalleryStore
import dev.haljk.glow.data.CancellationText
import dev.haljk.glow.data.ImageIntake
import dev.haljk.glow.data.ImageProvider
import dev.haljk.glow.data.JobRegistry
import dev.haljk.glow.data.JobRequest
import dev.haljk.glow.data.JobRouting
import dev.haljk.glow.data.JobTarget
import dev.haljk.glow.data.ModelClient
import dev.haljk.glow.data.ModelException
import dev.haljk.glow.data.PendingJob
import dev.haljk.glow.data.PendingJobStore
import dev.haljk.glow.data.QueueBusy
import dev.haljk.glow.data.QueueGone
import dev.haljk.glow.data.QueueRejected
import dev.haljk.glow.data.QueueResultItem
import dev.haljk.glow.data.QueueRetriable
import dev.haljk.glow.data.QueueState
import dev.haljk.glow.data.RefImage
import dev.haljk.glow.data.ResultScenario
import dev.haljk.glow.data.Settings
import dev.haljk.glow.data.SettingsStore
import dev.haljk.glow.data.TaskStore
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.launch
import java.io.File
import java.util.Locale

/**
 * Runs one generation while the app is in the background.
 *
 * Without a server, the app is the backend, and Android suspends ordinary
 * background work. A 380-second edit would therefore die the moment the user
 * switches apps. A foreground service with a visible notification is the
 * supported way to keep it alive, and it also tells the user why the phone is
 * working.
 *
 * Two shapes since the queue exists. In queue mode this service submits a task,
 * polls it every few seconds, then downloads the result — every request is short,
 * so a dropped connection costs one poll instead of a whole generation. In sync
 * mode it keeps the old behaviour: one long request the service must survive.
 */
class GenerationService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    /**
     * Jobs this service is currently following.
     *
     * Several at once on purpose: the server has a queue, so a second submission waits its
     * turn instead of being refused. This set used to be a `running` flag that rejected the
     * second job with a toast — the app could never actually use the queue it was talking to.
     */
    private val active: MutableSet<String> = java.util.Collections.synchronizedSet(mutableSetOf())

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val raw = intent?.getStringExtra(EXTRA_REQUEST)
        val request = raw?.let { JobRequest.fromJson(it) }
        if (request == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        createChannel()
        // A resume must continue the row that already exists. The record is the only
        // durable link to the server's task, so it is looked up by task id first; an id the
        // caller passed wins, because it read the same disk and may know better.
        // The registry's store is shared, but the service can be started with no screen
        // alive, so this reads the same directory directly when it has to.
        val jobId = if (request.resumeRemoteId.isEmpty()) {
            "t-${request.seed}-${System.currentTimeMillis()}"
        } else {
            request.resumeTaskId.ifEmpty {
                val taskStore = JobRegistry.tasks ?: TaskStore(File(filesDir, TASKS_DIR))
                taskStore.findByRemote(request.resumeRemoteId)?.id.orEmpty()
            }.ifEmpty { "t-${request.seed}-${System.currentTimeMillis()}" }
        }
        active.add(jobId)
        createChannel()
        // Which service this job runs on is settled here, once, from what the request states,
        // what the record on disk says, and only then the settings. Every poll, cancel and
        // download below uses the answer; none of them re-reads the setting, so switching
        // services mid-job can no longer send a task id to a queue that never issued it.
        val (storedProvider, storedEndpoint) = storedOrigin(request)
        val settings = SettingsStore(filesDir).load()
        val target = JobRouting.resolve(
            request = request,
            settings = settings,
            storedProvider = storedProvider,
            storedEndpoint = storedEndpoint,
        )
        JobRegistry.start(
            id = jobId,
            summary = request.summary,
            expected = request.count,
            note = request.note,
            prompt = request.prompt,
            size = request.size,
            remoteId = request.resumeRemoteId,
            isEdit = request.isEdit,
            scenario = request.scenario,
            refRoles = request.refRoles,
            provider = target.provider,
            endpoint = target.endpoint,
        )
        if (request.resumeRemoteId.isNotEmpty()) {
            // The queue never lost the task; this process did.
            JobRegistry.submitted(jobId, request.resumeRemoteId)
        }
        startForeground(NOTIFICATION_ID, buildNotification(getString(R.string.app_name), runningLabel(), true))
        holdLocks()

        scope.launch {
            try {
                runJob(jobId, request, target, settings)
            } catch (error: ModelException) {
                Log.w(TAG, "generation failed: ${error.message}", error)
                JobRegistry.fail(jobId, error.message ?: "生成失败")
                notifyFinal("生成失败", error.message ?: "生成失败")
            } catch (error: QueueRejected) {
                Log.w(TAG, "server rejected the request: ${error.message}", error)
                JobRegistry.fail(jobId, error.message ?: "服务端没有接这次请求")
                notifyFinal("生成失败", error.message ?: "服务端没有接这次请求")
            } catch (error: Exception) {
                Log.w(TAG, "generation crashed: ${error.message}", error)
                JobRegistry.fail(jobId, error.message ?: "生成失败")
                notifyFinal("生成失败", error.message ?: "生成失败")
            } finally {
                active.remove(jobId)
                // The notification belongs to the service, not to one job: only take it
                // down when nothing else is still being followed.
                if (active.isEmpty()) {
                    // REMOVE rather than DETACH: detaching leaves the ongoing notification
                    // behind and the system then reports "Stop FGS timeout".
                    releaseLocks()
                    stopForeground(STOP_FOREGROUND_REMOVE)
                } else {
                    notifyRunning()
                }
                stopSelf(startId)
            }
        }
        return START_NOT_STICKY
    }

    /** "3 个任务进行中" — the notification has to speak for all of them. */
    private fun runningLabel(): String {
        val count = active.size
        return if (count <= 1) "正在准备…" else "$count 个任务进行中（排队与出图）"
    }

    /**
     * What the task's own record says about the service it belongs to.
     *
     * Only the pending file and the task record know this for a job resumed from an older
     * build; both are read here so the resolve happens in one place. An empty answer simply
     * means "nothing was written down" and the settings decide.
     */
    private fun storedOrigin(request: JobRequest): Pair<String, String> {
        if (request.resumeRemoteId.isEmpty() && request.resumeTaskId.isEmpty()) return "" to ""
        val pending = runCatching {
            val store = PendingJobStore(filesDir)
            (if (request.resumeTaskId.isNotEmpty()) store.find(request.resumeTaskId) else null)
                ?: store.list().firstOrNull { it.remoteId == request.resumeRemoteId }
        }.getOrNull()
        if (pending != null) return pending.provider to pending.endpoint
        val record = runCatching {
            val store = JobRegistry.tasks ?: TaskStore(File(filesDir, TASKS_DIR))
            (if (request.resumeTaskId.isNotEmpty()) store.find(request.resumeTaskId) else null)
                ?: store.findByRemote(request.resumeRemoteId)
        }.getOrNull() ?: return "" to ""
        return record.provider to record.endpoint
    }

    private suspend fun runJob(jobId: String, request: JobRequest, target: JobTarget, settings: Settings) {
        // The settings are read once, above, and used for what is still a per-device choice
        // (the timeout, whether reference copies are kept). The service and the address are
        // already settled in [target] and are never looked up again here.
        if (target.queued) {
            runQueueJob(jobId, request, settings, target)
        } else {
            runSyncJob(jobId, request, settings, target)
        }
    }

    // ------------------------------------------------------------- sync mode

    private suspend fun runSyncJob(jobId: String, request: JobRequest, settings: Settings, target: JobTarget) {
        val client = ModelClient(settings, provider = target.provider, endpoint = target.endpoint)
        // Sync mode never resumes — there is no task id to re-attach to — so this is
        // always a fresh submit and its references are mandatory.
        val references = readReferences(request)
        if (request.requiresReferences && references.isEmpty()) {
            throw ModelException("没能读取参考图，请重新选择")
        }
        JobRegistry.stage(jobId, JobRegistry.Stage.RUNNING, message = if (request.isEdit) "正在精修…" else "正在出图…")
        updateProgress(if (request.isEdit) "正在精修，最长约 6 分钟…" else "正在出图…")

        val startedAt = System.currentTimeMillis()
        val images = if (request.isEdit) {
            client.edit(request.prompt, request.size, request.seed, references)
        } else {
            client.generate(request.prompt, request.size, request.count, request.seed)
        }
        val producedNames = saveImages(
            jobId = jobId,
            request = request,
            settings = settings,
            provider = target.provider,
            startedAt = startedAt,
            // The blocking endpoint answers with bytes only: it never says what size it
            // produced, so the actual size stays empty instead of echoing the request.
            items = images.map { QueueResultItem("", it.seed, "", it.seconds, it.revisedPrompt) },
            load = { images[it].bytes },
            referenceBytes = references.map { it.bytes },
        )
        finishWith(jobId, request, producedNames.size, producedNames)
    }

    // ------------------------------------------------------------ queue mode

    private suspend fun runQueueJob(jobId: String, request: JobRequest, settings: Settings, target: JobTarget) {
        val client = ModelClient(settings, provider = target.provider, endpoint = target.endpoint)
        val store = PendingJobStore(filesDir)
        val startedAt = System.currentTimeMillis()

        val idempotencyKey = request.idempotencyKey.ifEmpty {
            "glow-${request.seed}-${System.currentTimeMillis()}"
        }
        // References are only needed to submit; a resumed task already has them. A resumed
        // edit still reads them, to keep an original copy beside the result — but a grant
        // that expired while the process was gone must not fail a result the server has
        // already produced. Requiring them there cost a generation: the resume threw
        // "没能读取参考图" before it ever asked the server, and the image expired unseen.
        val references = readReferences(request)
        if (request.requiresReferences && references.isEmpty()) {
            throw ModelException("没能读取参考图，请重新选择")
        }
        // Copy the originals now, while the picker grant still works. Waiting until the image
        // was saved was the hole: a 精修 runs for minutes, the process can die, and the resumed
        // job has no bytes left to store — the result then arrived with no original at all.
        rememberReferences(jobId, references)

        var remoteId = request.resumeRemoteId
        // True once the server refused to cancel. It ends the waiting, not the job: the
        // result still arrives, and throwing it away was the defect. Latched so the
        // server is asked to cancel once, not on every poll.
        var stoppedWaiting = false

        if (remoteId.isEmpty()) {
            if (request.isEdit) updateProgress("正在提交精修任务…") else updateProgress("正在提交…")
            remoteId = submit(client, request, references, idempotencyKey)
            JobRegistry.submitted(jobId, remoteId)
        }
        store.save(
            PendingJob(
                id = jobId,
                remoteId = remoteId,
                summary = request.summary,
                expected = request.count,
                startedAt = startedAt,
                prompt = request.prompt,
                note = request.note,
                size = request.size,
                seed = request.seed,
                isEdit = request.isEdit,
                idempotencyKey = idempotencyKey,
                referenceUris = request.referenceUris,
                scenario = request.scenario,
                refRoles = request.refRoles,
                // Written on the first submit, so a poll days later asks this same queue even
                // if the settings have been switched to the other service meanwhile.
                provider = target.provider,
                endpoint = target.endpoint,
            ),
        )

        // No wall-clock ceiling. A queued job keeps its place until the service says it
        // finished, failed or was cancelled; the user can stop waiting at any time from
        // the bottom bar. The old deadline turned a slow queue into a client-side failure
        // while the model was still working, which is the worst of both worlds.
        var statusFailures = 0
        // Cancel requests that never got an answer (the request may or may not have reached
        // the queue). Counted so the app keeps asking a few times instead of pretending the
        // server refused.
        var cancelAttempts = 0
        while (true) {
            if (JobRegistry.isCancelRequested(jobId) && !stoppedWaiting) {
                val outcome = try {
                    Result.success(client.cancelJob(remoteId))
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    Result.failure(error)
                }
                val accepted = outcome.getOrNull()
                when {
                    // The queue dropped it before the model started: the row is 已取消, not
                    // 没成功 — nothing went wrong, and no English wording belongs on screen.
                    accepted == true -> {
                        store.clear(jobId)
                        JobRegistry.cancelled(jobId, "已取消，模型还没开始")
                        notifyFinal("已取消", "这个任务不会再有结果")
                        return
                    }
                    // 409: the model is already working and cannot be stopped. Only the
                    // interactive wait ends here — the task is still ours, so it is followed
                    // to the end and the image is saved.
                    accepted == false -> {
                        stoppedWaiting = true
                        // Pass the last known progress through: stage() defaults to zero, and a
                        // bar dropping to 0% right after "cancel" reads as if it restarted.
                        val known = JobRegistry.snapshot(jobId)
                        JobRegistry.stage(
                            jobId,
                            JobRegistry.Stage.RUNNING,
                            percent = known?.percent,
                            etaSeconds = known?.etaSeconds ?: 0,
                            modelSeconds = known?.modelSeconds ?: 0,
                            message = STOPPED_WAITING,
                        )
                        updateProgress(STOPPED_WAITING)
                    }
                    // No answer at all. We do not know whether the queue saw it, so say that
                    // instead of "服务端拒绝取消", and ask again on the next poll.
                    else -> {
                        cancelAttempts += 1
                        if (cancelAttempts >= MAX_CANCEL_ATTEMPTS) {
                            stoppedWaiting = true
                            val message = "取消请求没发出去（连不上服务）。任务还在服务端，跑完会照常存进作品"
                            Log.w(TAG, "cancel unanswered $cancelAttempts times: ${outcome.exceptionOrNull()?.message}")
                            JobRegistry.stage(
                                jobId,
                                JobRegistry.Stage.RUNNING,
                                percent = JobRegistry.snapshot(jobId)?.percent,
                                message = message,
                            )
                            updateProgress(message)
                        } else {
                            updateProgress("取消请求没发出去，正在重试（第 $cancelAttempts 次）")
                        }
                    }
                }
            }

            delay(POLL_INTERVAL_MS)

            val state = try {
                val read = client.jobState(remoteId)
                statusFailures = 0
                read
            } catch (gone: QueueGone) {
                // The server looked and answered: this task does not exist for it. That is
                // a real failure and the pending file is what must not survive it.
                store.clear(jobId)
                throw ModelException("服务端没有这个任务了（可能已被清理，或结果已过期）")
            } catch (retriable: QueueRetriable) {
                statusFailures++
                if (statusFailures >= MAX_STATUS_FAILURES) {
                    // The connection went away; the task did not. Deleting the pending file
                    // here was the bug — the server went on producing an image nobody could
                    // claim afterwards. Keep it, say so plainly, and let 继续取回 finish it.
                    val message = "现在连不上服务，任务还在服务端。回到应用点『继续取回』"
                    // The id stays in the log, not in the sentence: a support case can still
                    // find the task, and the user is not asked to read a machine name.
                    Log.w(TAG, "status unreadable $statusFailures times, task id $remoteId: ${retriable.message}")
                    JobRegistry.unretrieved(jobId, message)
                    notifyFinal("暂时取不回来", message)
                    // Ends the service normally rather than throwing: the outer catch would
                    // overwrite the stage with a plain failure, which is not what happened.
                    return
                }
                // Keep the last known stage and progress: a failed read is no news, so it
                // must not look like the job slid back to 0%.
                val known = JobRegistry.snapshot(jobId)
                JobRegistry.stage(
                    jobId,
                    known?.stage ?: JobRegistry.Stage.QUEUED,
                    percent = known?.percent,
                    etaSeconds = known?.etaSeconds ?: 0,
                    modelSeconds = known?.modelSeconds ?: 0,
                    message = "暂时读不到进度（第 $statusFailures 次），继续试",
                )
                updateProgress("暂时读不到进度，继续试（第 $statusFailures 次）")
                continue
            }

            when (state.status) {
                QueueState.STATUS_QUEUED -> {
                    JobRegistry.stage(
                        jobId,
                        JobRegistry.Stage.QUEUED,
                        percent = state.percent,
                        etaSeconds = state.etaSeconds,
                        modelSeconds = state.elapsedSeconds,
                        queuePosition = state.queuePosition,
                    )
                    updateProgress(queueLine(state))
                }

                QueueState.STATUS_RUNNING -> {
                    JobRegistry.stage(
                        jobId,
                        JobRegistry.Stage.RUNNING,
                        percent = state.percent,
                        etaSeconds = state.etaSeconds,
                        modelSeconds = state.elapsedSeconds,
                        message = if (stoppedWaiting) STOPPED_WAITING else "",
                    )
                    updateProgress(runningLine(state, stoppedWaiting))
                }

                QueueState.STATUS_SUCCEEDED -> {
                    JobRegistry.stage(jobId, JobRegistry.Stage.FETCHING, percent = 99, message = "正在取图…")
                    updateProgress("图好了，正在取回…")
                    val items = state.data.ifEmpty { fallbackItems(remoteId, request, target) }
                    val producedNames = try {
                        saveImages(
                            jobId = jobId,
                            request = request,
                            settings = settings,
                            provider = target.provider,
                            startedAt = startedAt,
                            items = items,
                            // A brief drop while downloading must not throw away a finished
                            // generation: retry for a while before saying "come back for it".
                            load = { index -> fetchWithRetry(client, items[index].url) },
                            queueJobId = remoteId,
                            referenceBytes = references.map { it.bytes },
                        )
                    } catch (gone: QueueGone) {
                        // Second time the server answers with "gone", and this one is final:
                        // the result expired, so keeping the pending file would make every
                        // launch retry a download that can never succeed.
                        store.clear(jobId)
                        throw ModelException("结果在服务端已经过期，取不回来了（最多保留 7 天）")
                    } catch (pending: ResultUnavailable) {
                        // The image is on the server (kept 7 days); the pending file stays, so
                        // 「继续取回」 and the next launch can still collect it. Marking this
                        // failed is what made a finished generation look lost.
                        val message = "图已经生成好，暂时取不回来。回到应用点『继续取回』"
                        Log.w(TAG, "result pending: ${pending.message}")
                        JobRegistry.unretrieved(jobId, message)
                        notifyFinal("结果待取回", message)
                        return
                    }
                    store.clear(jobId)
                    finishWith(jobId, request, producedNames.size, producedNames, stoppedWaiting)
                    return
                }

                QueueState.STATUS_FAILED -> {
                    store.clear(jobId)
                    // A failed job whose own text says it was cancelled was stopped, not
                    // broken: the queue's wording ("Job was cancelled") must not reach the
                    // row as a red 没成功.
                    if (CancellationText.isCanceled(state.error)) {
                        JobRegistry.cancelled(jobId, "已取消")
                        notifyFinal("已取消", "这个任务不会再有结果")
                        return
                    }
                    throw ModelException(state.error.ifEmpty { "这次没成功，换个描述再试一次" })
                }

                QueueState.STATUS_CANCELED -> {
                    store.clear(jobId)
                    JobRegistry.cancelled(jobId, "已取消")
                    notifyFinal("已取消", "这个任务不会再有结果")
                    return
                }

                else -> {
                    // An unknown status is not terminal: keep polling.
                    JobRegistry.stage(jobId, JobRegistry.Stage.QUEUED, message = "状态是 $state.status，继续等")
                }
            }
        }
    }

    /** Submit, honouring the queue's own back-off instead of one we invented.
     *
     * The whole submit phase gets [SUBMIT_BUDGET_MS], not each attempt: a service that is
     * simply unreachable used to cost one 30-second timeout per try, so a dead address took
     * minutes to report. A 429 is the exception — the server is telling us to wait, so the
     * wait is added back to the budget instead of eating it.
     */
    private suspend fun submit(
        client: ModelClient,
        request: JobRequest,
        references: List<RefImage>,
        idempotencyKey: String,
    ): String {
        val deadline = AtomicLong(System.currentTimeMillis() + SUBMIT_BUDGET_MS)
        var attempt = 0
        var lastReason = ""
        while (true) {
            attempt++
            val remaining = deadline.get() - System.currentTimeMillis()
            if (remaining <= 0) {
                Log.w(TAG, "submit budget spent: $lastReason")
                throw ModelException(
                    "${SUBMIT_BUDGET_MS / 1000} 秒内试了 $attempt 次都没能提交" +
                        if (lastReason.isNotBlank()) "：$lastReason" else "",
                )
            }
            try {
                val state = withTimeoutOrNull(remaining) {
                    if (request.isEdit) {
                        client.submitEdit(request.prompt, request.size, request.seed, references, idempotencyKey)
                    } else {
                        client.submitTextToImage(request.prompt, request.size, request.count, request.seed, idempotencyKey)
                    }
                }
                if (state == null) {
                    lastReason = "连不上出图服务"
                    throw QueueRetriable("等待超时")
                }
                if (state.id.isEmpty()) throw QueueRetriable("服务端没有返回任务号")
                return state.id
            } catch (busy: QueueBusy) {
                if (attempt >= MAX_SUBMIT_ATTEMPTS) {
                    Log.w(TAG, "server stayed busy: ${busy.message}")
                    throw ModelException("服务端一直很忙，换个时间再试")
                }
                // Waiting for a full queue is not a failure, so it does not spend the budget.
                deadline.addAndGet(busy.retryAfterMs)
                updateProgress("服务端正忙，${busy.retryAfterMs / 1000} 秒后重试（第 $attempt 次）")
                delay(busy.retryAfterMs)
            } catch (retriable: QueueRetriable) {
                lastReason = retriable.message ?: "连不上出图服务"
                if (attempt >= MAX_SUBMIT_ATTEMPTS) {
                    // The transport detail goes to the log; the user gets a sentence they
                    // can act on instead of the service's own wording.
                    Log.w(TAG, "submit gave up: ${retriable.message}")
                    throw ModelException("没能提交到服务端，稍后再试")
                }
                val backoff = (1000L * attempt * attempt).coerceAtMost(15_000L)
                updateProgress("提交没成功，${backoff / 1000} 秒后重试（第 $attempt 次）")
                delay(backoff)
            }
        }
    }

    /** When the queue lists no results, the URLs are predictable. */
    private fun fallbackItems(remoteId: String, request: JobRequest, target: JobTarget): List<QueueResultItem> =
        (0 until ImageProvider.clampCount(target.provider, request.count)).map { index ->
            val suffix = if (index == 0) "result.png" else "result-$index.png"
            QueueResultItem(
                // The job's own address, not the one in the settings: a resumed task must
                // fetch from the queue that produced it.
                url = "${target.endpoint}/v1/images/jobs/$remoteId/$suffix",
                seed = request.seed + index,
                // Nothing here says what size came out, so nothing is claimed.
                size = "",
                seconds = 0.0,
                revisedPrompt = "",
            )
        }

    /**
     * Decode whatever references this request can still reach.
     *
     * Deliberately no throw when the list comes back short: whether that is fatal depends
     * on the request, and only [JobRequest.requiresReferences] can answer that. A resume
     * with nothing left to read still has a result waiting on the server.
     */
    private fun readReferences(request: JobRequest): List<RefImage> {
        if (!request.isEdit) return emptyList()
        val read = request.referenceUris.mapIndexed { index, raw ->
            index to runCatching { ImageIntake.read(applicationContext, Uri.parse(raw)) }.getOrNull()
        }
        // A silently dropped photo is worse than a refusal: the instruction still says
        // 「图 2 是背景」 while only one picture went out, and the user blames the model.
        // Name the photo that failed instead. A resumed job is exempt — its grant may have
        // expired while it waited, and losing the copy is better than losing the result.
        if (request.requiresReferences) {
            read.firstOrNull { it.second == null }?.let { (index, _) ->
                throw ModelException("第 ${index + 1} 张参考图读不出来，请重新选一次")
            }
        }
        return read.mapNotNull { it.second }
    }

    /**
     * Keep the originals in the task directory at submit time.
     *
     * This is the only moment the picker grant is reliably alive. Saving them only when the
     * image arrives left a hole for anything that outlived the process: the resumed job could
     * not read the granted URIs any more, so the result was stored with no original and the
     * comparison view had nothing to show.
     */
    private fun rememberReferences(jobId: String, references: List<RefImage>) {
        if (references.isEmpty()) return
        val store = JobRegistry.tasks ?: return
        val taskId = jobId
        val names = store.saveReferences(taskId, references.map { it.bytes })
        if (names.isNotEmpty()) store.update(taskId) { it.copy(referenceFiles = names) }
    }

    /** Bytes remembered at submit time, for a save whose in-memory copies are gone. */
    private fun rememberedReferenceBytes(jobId: String): List<ByteArray> {
        val store = JobRegistry.tasks ?: return emptyList()
        val taskId = jobId
        return store.referenceFiles(taskId).mapNotNull { file ->
            runCatching { file.readBytes() }.getOrNull()
        }
    }

    private suspend fun saveImages(
        jobId: String,
        request: JobRequest,
        settings: Settings,
        /** Which service produced these pictures; written onto every result. */
        provider: String,
        startedAt: Long,
        items: List<QueueResultItem>,
        load: suspend (Int) -> ByteArray,
        queueJobId: String = "",
        // Passed in rather than re-read: the photo-picker grant is minute-scoped on
        // some ROMs, and a queue job can run for six of them. Re-reading after the
        // wait could come back empty, which silently dropped the reference copy —
        // and with it the whole comparison view.
        referenceBytes: List<ByteArray> = emptyList(),
    ): List<String> {
        val gallery = GalleryStore(File(filesDir, "gallery")).also { it.ensureDir() }
        // Last line of defence: a resumed job whose grant expired still has the copies taken
        // at submit time, so its result is not stored bare.
        val references = if (request.isEdit) {
            referenceBytes.ifEmpty { rememberedReferenceBytes(jobId) }
        } else {
            emptyList()
        }
        var produced = 0
        val savedNames = mutableListOf<String>()
        items.forEachIndexed { index, item ->
            val bytes = try {
                load(index)
            } catch (gone: QueueGone) {
                // Passed through untouched: a result the server says no longer exists is
                // handled differently from a download that merely failed, and turning it
                // into a generic failure here would hide the difference from the caller.
                throw gone
            } catch (error: Exception) {
                // The picture exists on the server; only our download failed. That is not a
                // failure of the task — it is a result waiting to be collected, and the
                // caller keeps the pending file so 继续取回 can finish it.
                throw ResultUnavailable("图已经生成好，暂时取不回来：${error.message}")
            }
            val seed = if (item.seed != 0L) item.seed else request.seed + index
            val (width, height) = GalleryStore.pngSize(bytes)
            val saved = gallery.save(
                baseName = GalleryStore.baseName(seed),
                pngBytes = bytes,
                prompt = request.prompt,
                note = request.note,
                seed = seed,
                width = width,
                height = height,
                seconds = if (item.seconds > 0) item.seconds
                else (System.currentTimeMillis() - startedAt) / 1000.0,
                revisedPrompt = item.revisedPrompt,
                referenceBytes = references,
                keepReferenceCopies = settings.keepReferenceCopies,
            // Recorded even when the copies are not kept, so the viewer can explain why
            // there is nothing to compare.
            isEditResult = request.isEdit,
                queueJobId = queueJobId,
                // The conditions of this round are written onto the result itself: 重做 reads
                // them back, and without them a redo would send a 精修 result back into 文生图.
                // A resumed request carries no scenario when it came from an older pending
                // file; the mode fallback keeps a recovered 精修 result from being recorded
                // as a plain generation.
                scenario = ResultScenario.effective(request.scenario, request.isEdit),
                refRoles = request.refRoles,
                // Which service made it, and what that service says it produced. Both travel
                // with the result so 按这张重做 goes back to the same queue and the viewer can
                // show the real size instead of the one that was asked for.
                provider = provider,
                actualSize = item.size,
            )
            savedNames += saved.name
            produced++
            JobRegistry.progress(jobId, produced)
        }
        // Keep the original inside the task directory as well: the gallery copy can be
        // turned off, deleted, or lost with an expired picker grant, and the comparison
        // view should not care.
        JobRegistry.tasks?.let { store ->
            val taskId = JobRegistry.snapshot(jobId)?.id
            if (taskId != null) {
                val names = store.saveReferences(taskId, references)
                store.update(taskId) {
                    it.copy(
                        referenceFiles = names,
                        resultNames = savedNames,
                        actualSize = items.firstOrNull()?.size.orEmpty(),
                    )
                }
            }
        }
        return savedNames
    }

    /**
     * One result download, riding out a brief drop instead of failing the task.
     *
     * A phone that switches between Wi-Fi and 5G — or a VPN that re-keys — aborts the
     * socket mid-download. That is exactly what the old code turned into 「没成功」, even
     * though the picture was already on the server. A 404 is different: the result is
     * really gone, so it is passed straight through.
     */
    private suspend fun fetchWithRetry(client: ModelClient, url: String): ByteArray {
        var attempt = 0
        while (true) {
            attempt += 1
            try {
                return client.fetchResult(url)
            } catch (gone: QueueGone) {
                throw gone
            } catch (error: Exception) {
                if (attempt >= DOWNLOAD_ATTEMPTS) throw error
                Log.w(TAG, "result download failed ($attempt/$DOWNLOAD_ATTEMPTS): ${error.message}")
                delay(DOWNLOAD_RETRY_MS)
            }
        }
    }

    /**
     * [stoppedWaiting] is set when the user cancelled and the server was already working:
     * the final message has to say the result arrived anyway, because that is exactly
     * what the user was told would happen.
     */
    private fun finishWith(
        jobId: String,
        request: JobRequest,
        produced: Int,
        resultNames: List<String> = emptyList(),
        stoppedWaiting: Boolean = false,
    ) {
        JobRegistry.finish(jobId, produced, resultNames)
        val verb = if (request.isEdit) "精修" else "生成"
        Log.i(TAG, "generation done: $produced image(s)")
        val text = if (stoppedWaiting) {
            "已停止等待，结果已保存 $produced 张，回到阁楼查看"
        } else {
            "已保存 $produced 张，回到阁楼查看"
        }
        notifyFinal("${verb}完成", text)
    }

    /** "排队中（前面还有 2 个）" — the wait is real, so say why. */
    private fun queueLine(state: QueueState): String {
        val ahead = state.queuePosition
        val eta = state.etaSeconds
        return when {
            ahead > 1 -> "排队中，前面还有 ${ahead - 1} 个"
            ahead == 1 -> "排队中，下一个就是"
            eta > 0 -> "排队中，大约还要 ${eta / 60} 分"
            else -> "排队中"
        }
    }

    /**
     * The running line for the ongoing notification.
     *
     * A service that reports no percentage says so by answering `null`, and printing "约 null%"
     * — or worse, inventing 0 % — would be the notification lying about work it cannot see.
     * Qwen-Image-2.1 does report how long it has been running, so that number is used instead.
     */
    private fun runningLine(state: QueueState, stoppedWaiting: Boolean): String {
        val percent = state.percent
        val base = when {
            percent != null -> "正在生成，约 $percent%"
            state.elapsedSeconds > 0 -> "正在生成，已用 ${state.elapsedSeconds} 秒"
            else -> "正在生成…"
        }
        return if (stoppedWaiting) "$base，跑完会自动保存" else base
    }

    // ------------------------------------------------------------------- locks

    /**
     * Keep the CPU and the Wi-Fi radio awake for the duration of a job.
     *
     * A foreground service keeps the *process* alive, but the screen going off is
     * a separate hazard: the device can enter Doze (network suspended) and Wi-Fi
     * power save can stall an open socket. Both would surface as a five-minute
     * generation that never returns. Being exempt from battery optimisation covers
     * Doze; these two locks cover the rest, and they are released the moment the
     * job ends.
     */
    private fun holdLocks() {
        runCatching {
            val power = getSystemService(PowerManager::class.java)
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Glow:generation").apply {
                setReferenceCounted(false)
                acquire(MAX_LOCK_MS)
            }
        }
        runCatching {
            val wifi = applicationContext.getSystemService(WifiManager::class.java)
            wifiLock = wifi?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Glow:generation")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    private fun releaseLocks() {
        runCatching { if (wakeLock?.isHeld == true) wakeLock?.release() }
        runCatching { if (wifiLock?.isHeld == true) wifiLock?.release() }
        wakeLock = null
        wifiLock = null
    }

    // ------------------------------------------------------------ notifications

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            // The system keeps a channel across app updates and even across
            // `pm clear`, so importance can only be changed by shipping a new id.
            // v2 switched LOW -> DEFAULT: a silent channel gets no status-bar icon,
            // which made a multi-minute job invisible in the background. The noise
            // is switched off explicitly instead of by lowering importance.
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "生成任务", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "图像生成与精修的进度"
                    setShowBadge(false)
                    setSound(null, null)
                    enableVibration(false)
                },
            )
            // Retire the v1 channel so the settings list does not grow a dead entry.
            manager.deleteNotificationChannel(LEGACY_CHANNEL_ID)
        }
    }

    private fun openAppIntent(): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun buildNotification(title: String, text: String, ongoing: Boolean): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_stat_glow)
            .setContentIntent(openAppIntent())
            .setOngoing(ongoing)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    private fun updateProgress(text: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(NOTIFICATION_ID, buildNotification("阁楼 · 正在生成", text, true))
    }

    /** Refresh the ongoing notification while other jobs are still being followed. */
    private fun notifyRunning() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        manager.notify(NOTIFICATION_ID, buildNotification(getString(R.string.app_name), runningLabel(), true))
    }
    private fun notifyFinal(title: String, text: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(
            FINAL_NOTIFICATION_ID,
            NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(title)
                .setContentText(text)
                .setSmallIcon(R.drawable.ic_stat_glow)
                .setContentIntent(openAppIntent())
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .build(),
        )
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "Glow"
        private const val CHANNEL_ID = "glow_jobs_v2"
        private const val LEGACY_CHANNEL_ID = "glow_jobs"

        /** Safety net only; the job path releases far sooner. */
        private const val MAX_LOCK_MS = 20 * 60 * 1000L
        private const val NOTIFICATION_ID = 1001
        private const val FINAL_NOTIFICATION_ID = 1002
        private const val EXTRA_REQUEST = "request"

        /** Where the task records live; the screen reads the same directory. */
        private const val TASKS_DIR = "tasks"

        /** Shown while a cancelled wait keeps running, so the promise stays visible. */
        private const val STOPPED_WAITING = "已停止等待，跑完会自动保存"

        /** The service polls its own worker every 3 s; 4 s keeps us from queueing up. */
        const val POLL_INTERVAL_MS = 4000L

        // Consecutive unreadable polls, not elapsed time: 45 x 4s ≈ 3 minutes of a service
        // that will not answer. A dropped Wi-Fi frame or a server restart should not stop a
        // job that is still alive on the other side — and reaching this limit no longer
        // means the job is lost, only that this phone stops watching it.
        private const val MAX_STATUS_FAILURES = 45

        /**
         * Result downloads: a few tries a couple of seconds apart. Long enough to survive a
         * Wi-Fi/5G switch or a VPN re-key, short enough that the user is not left staring at
         * "正在取图" for minutes — after this the row says 结果待取回 and the button is there.
         */
        private const val DOWNLOAD_ATTEMPTS = 10
        private const val DOWNLOAD_RETRY_MS = 3000L

        /** How many polls may try to deliver a cancel whose request got no answer. */
        private const val MAX_CANCEL_ATTEMPTS = 3

        private const val MAX_SUBMIT_ATTEMPTS = 6

/** Whole-submit-phase budget: the panel promises 30 seconds, so this is 30 seconds. */
private const val SUBMIT_BUDGET_MS = 30_000L

        fun start(context: Context, request: JobRequest) {
            val intent = Intent(context, GenerationService::class.java)
                .putExtra(EXTRA_REQUEST, request.toJson())
            context.startForegroundService(intent)
        }

        fun summarise(prompt: String, isEdit: Boolean): String {
            val head = if (isEdit) "精修" else "生成"
            val snippet = prompt.take(18).replace("\n", " ")
            return String.format(Locale.US, "%s · %s…", head, snippet)
        }
    }
}

/**
 * A result the server already has, but this phone could not download.
 *
 * It is not a failure of the task: the pending file stays, the row becomes 结果待取回, and
 * 「继续取回」 (or the next launch) finishes the job without paying for a second generation.
 */
private class ResultUnavailable(message: String) : Exception(message)