package dev.haljk.glow.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * The one place the UI learns what the background jobs are doing.
 *
 * A generation runs in a foreground service, not in the screen, so the screen may be torn
 * down and rebuilt at any point. The registry survives both because it is process-scoped and
 * because finished results live on disk.
 *
 * **Several jobs, not one.** The server has a queue, so a second submission is not an error:
 * it waits its turn behind the first. This used to be a single `current` snapshot plus a
 * `running` flag that refused the second submit outright — which meant the app could never
 * actually use the queue it was talking to. Jobs are now a list, each addressed by its own
 * record id, and [current] is just "the one the status strip speaks about".
 */
object JobRegistry {

    enum class Stage {
        /** Building the request and posting it; no task id yet. */
        SUBMITTING,
        QUEUED,
        RUNNING,
        /** The image exists; we are downloading it. */
        FETCHING,
        DONE,
        FAILED,
        /**
         * We stopped reading progress; the server did not stop working.
         *
         * Treated as ended by the UI so no bar keeps spinning, but not as a failure: the
         * task id is still on disk and the result may still be waiting to be fetched.
         */
        UNRETRIEVED,
    }

    data class Snapshot(
        val id: String,
        val summary: String,
        val stage: Stage,
        val startedAt: Long,
        val expected: Int,
        val produced: Int,
        val message: String,
        /** The queue's task id, empty until the submit comes back. */
        val remoteId: String = "",
        /**
         * 0–100 as the service reported it, or null when this service reports no percentage.
         *
         * Qwen-Image-2.1 answers `null` on purpose and reports elapsed seconds instead, so a
         * bar filled to 0 % would be the interface inventing a number. Null is passed through
         * exactly as received; what to say about it is the screen's decision.
         */
        val percent: Int? = 0,
        val etaSeconds: Int = 0,
        /**
         * How long the service says the model has been working, in seconds.
         *
         * The only honest progress number on the service that reports no percentage.
         */
        val modelSeconds: Int = 0,
        /** 1 means "next"; only set while queued. */
        val queuePosition: Int = 0,
        /** Set when the job reaches DONE, FAILED or UNRETRIEVED. */
        val finishedAt: Long = 0,
        /** Which service this job is on; see [ImageProvider]. Never follows the setting. */
        val provider: String = ImageProvider.H3,
        /** The address this job was submitted to, so the screen can name the queue it is on. */
        val endpoint: String = "",
    ) {
        /**
         * UNRETRIEVED counts as ended: we are no longer following the job in this process,
         * so a live progress bar would be a lie. It is not a failure either.
         */
        val isActive: Boolean
            get() = stage != Stage.DONE && stage != Stage.FAILED && stage != Stage.UNRETRIEVED
    }

    /**
     * Task records on disk. Attached once at startup; every state change below writes
     * through, so the 任务 screen and the comparison view keep working after the process
     * dies and after the in-memory history is cleared.
     */
    var tasks: TaskStore? = null
        private set

    fun attach(store: TaskStore) {
        tasks = store
    }

    /** Every job this process knows about, newest first. */
    private val _jobs = MutableStateFlow<List<Snapshot>>(emptyList())
    val jobs: StateFlow<List<Snapshot>> = _jobs.asStateFlow()

    /** What the status strip shows: the newest active job, or the newest one if none is. */
    private val _current = MutableStateFlow<Snapshot?>(null)
    val current: StateFlow<Snapshot?> = _current.asStateFlow()

    val activeCount: Int get() = _jobs.value.count { it.isActive }

    /**
     * Live jobs on one service.
     *
     * The two queues are separate deployments with separate workers, so one being busy says
     * nothing about the other: counting them together would make a job on Qwen look as if it
     * had to wait behind the jobs on H3.
     */
    fun activeCountFor(provider: String): Int =
        _jobs.value.count { it.isActive && ImageProvider.normalise(it.provider) == ImageProvider.normalise(provider) }

    /** Every job this process knows about that belongs to [provider], newest first. */
    fun jobsFor(provider: String): List<Snapshot> =
        _jobs.value.filter { ImageProvider.normalise(it.provider) == ImageProvider.normalise(provider) }

    fun snapshot(id: String): Snapshot? = _jobs.value.firstOrNull { it.id == id }

    /** Bumped whenever a job finishes, so screens can refresh their gallery. */
    private val _revision = MutableStateFlow(0)
    val revision: StateFlow<Int> = _revision.asStateFlow()

    /** Jobs the user asked to cancel. Per job: cancelling one must not stop the others. */
    private val cancelRequests = java.util.Collections.synchronizedSet(mutableSetOf<String>())

    fun requestCancel(id: String) {
        cancelRequests.add(id)
    }

    fun isCancelRequested(id: String): Boolean = id in cancelRequests

    private fun releaseCancel(id: String) {
        cancelRequests.remove(id)
    }

    private fun publish(next: List<Snapshot>) {
        _jobs.value = capPerService(next)
        _current.value = _jobs.value.firstOrNull { it.isActive } ?: _jobs.value.firstOrNull()
    }

    /**
     * Keep the in-memory list bounded **per service**.
     *
     * The list used to be capped as a whole, newest wins. That reads as one shared budget:
     * a dozen H3 jobs push the Qwen jobs out of the list while they are still being followed,
     * and the screen loses a task that is still running on the other queue. Each service now
     * fills its own quota, and a job we are still following is never dropped.
     */
    private fun capPerService(list: List<Snapshot>): List<Snapshot> {
        val kept = HashMap<String, Int>()
        return list.filter { job ->
            val service = ImageProvider.normalise(job.provider)
            val already = kept[service] ?: 0
            if (job.isActive || already < MAX_JOBS_PER_SERVICE) {
                kept[service] = already + 1
                true
            } else {
                false
            }
        }
    }

    private fun replace(id: String, change: (Snapshot) -> Snapshot) {
        val next = _jobs.value.map { if (it.id == id) change(it) else it }
        publish(next)
    }

    private fun writeThrough(id: String, change: (TaskRecord) -> TaskRecord) {
        val store = tasks ?: return
        if (store.find(id) == null) return
        store.update(id, change)
    }

    /**
     * Begin a job.
     *
     * [id] is the record id: a resumed job passes the one already on disk, so the same task
     * does not appear once per restart, and a fresh one passes a new id.
     */
    fun start(
        id: String,
        summary: String,
        expected: Int,
        note: String = "",
        prompt: String = "",
        size: String = "",
        remoteId: String = "",
        isEdit: Boolean = false,
        scenario: String = "",
        refRoles: List<String> = emptyList(),
        provider: String = ImageProvider.H3,
        endpoint: String = "",
    ) {
        releaseCancel(id)
        val service = ImageProvider.normalise(provider)
        tasks?.let { store ->
            val now = System.currentTimeMillis()
            if (store.find(id) == null) {
                store.upsert(
                    TaskRecord(
                        id = id,
                        remoteId = remoteId,
                        createdAt = now,
                        updatedAt = now,
                        status = TaskRecord.STATUS_QUEUED,
                        summary = summary,
                        note = note,
                        prompt = prompt,
                        size = size,
                        count = expected,
                        isEdit = isEdit,
                        scenario = scenario,
                        refRoles = refRoles,
                        provider = service,
                        endpoint = endpoint,
                    ),
                )
            } else {
                store.update(id) {
                    it.copy(
                        remoteId = remoteId.ifEmpty { it.remoteId },
                        // Followed again, so whatever it said before is stale.
                        status = TaskRecord.STATUS_QUEUED,
                        summary = it.summary.ifEmpty { summary },
                        message = "",
                        // A record written before these were stored can still learn them,
                        // so a resumed 精修 does not come back looking like 文生图.
                        scenario = it.scenario.ifEmpty { scenario },
                        refRoles = it.refRoles.ifEmpty { refRoles },
                        // Which service it belongs to is decided once, at submit. A record that
                        // already names one keeps it: resuming must not drag a Qwen task onto
                        // H3 because the user changed their mind in the settings meanwhile.
                        // (A record written before the choice existed reads as H3, which is
                        // what it really was.)
                        provider = ImageProvider.normalise(it.provider),
                        endpoint = it.endpoint.ifEmpty { endpoint },
                    )
                }
            }
        }
        val fresh = Snapshot(
            id = id,
            summary = summary,
            stage = Stage.SUBMITTING,
            startedAt = System.currentTimeMillis(),
            expected = expected,
            produced = 0,
            message = "",
            remoteId = remoteId,
            provider = service,
            endpoint = endpoint,
        )
        publish(listOf(fresh) + _jobs.value.filterNot { it.id == id })
    }

    fun submitted(id: String, remoteId: String) {
        replace(id) { it.copy(remoteId = remoteId, stage = Stage.QUEUED, message = "") }
        // Written to disk, not just held in memory: the record is what a restart reads,
        // and without this the task id was lost the moment the process died.
        writeThrough(id) { it.copy(remoteId = remoteId) }
    }

    /** One poll's worth of news. [percent] and [eta] are estimates; never promise them. */
    fun stage(
        id: String,
        stage: Stage,
        percent: Int? = null,
        etaSeconds: Int = 0,
        queuePosition: Int = 0,
        message: String = "",
        modelSeconds: Int = 0,
    ) {
        if (snapshot(id) == null) return
        val knownPercent = percent?.coerceIn(0, 100)
        replace(id) {
            it.copy(
                stage = stage,
                percent = knownPercent,
                etaSeconds = etaSeconds.coerceAtLeast(0),
                modelSeconds = modelSeconds.coerceAtLeast(0),
                queuePosition = queuePosition.coerceAtLeast(0),
                message = message,
            )
        }
        writeThrough(id) {
            it.copy(
                status = when (stage) {
                    Stage.QUEUED -> TaskRecord.STATUS_QUEUED
                    Stage.RUNNING, Stage.SUBMITTING, Stage.FETCHING -> TaskRecord.STATUS_RUNNING
                    Stage.DONE -> TaskRecord.STATUS_DONE
                    Stage.FAILED -> TaskRecord.STATUS_FAILED
                    Stage.UNRETRIEVED -> TaskRecord.STATUS_UNRETRIEVED
                },
                percent = knownPercent,
                etaSeconds = etaSeconds.coerceAtLeast(0),
                message = message,
            )
        }
    }

    fun progress(id: String, produced: Int, message: String = "") {
        replace(id) { it.copy(produced = produced, message = message) }
    }

    fun finish(id: String, produced: Int, resultNames: List<String> = emptyList()) {
        if (snapshot(id) == null) return
        replace(id) {
            it.copy(
                stage = Stage.DONE,
                produced = produced,
                percent = 100,
                finishedAt = System.currentTimeMillis(),
            )
        }
        writeThrough(id) {
            it.copy(
                status = TaskRecord.STATUS_DONE,
                percent = 100,
                resultNames = if (resultNames.isEmpty()) it.resultNames else resultNames,
            )
        }
        releaseCancel(id)
        _revision.value = _revision.value + 1
    }

    fun fail(id: String, message: String) {
        if (snapshot(id) == null) return
        replace(id) {
            it.copy(
                stage = Stage.FAILED,
                message = message,
                finishedAt = System.currentTimeMillis(),
            )
        }
        writeThrough(id) { it.copy(status = TaskRecord.STATUS_FAILED, message = message) }
        releaseCancel(id)
        _revision.value = _revision.value + 1
    }

    /**
     * The job was stopped, not broken.
     *
     * Either the user asked while it was still queued, or the queue itself reported the job
     * as cancelled. It ends the job like a failure does, but the record says 已取消: the row
     * must not read 没成功, and the service's own English wording must not be shown as if the
     * app had failed at something.
     */
    fun cancelled(id: String, message: String) {
        if (snapshot(id) == null) return
        replace(id) {
            it.copy(
                stage = Stage.FAILED,
                message = message,
                finishedAt = System.currentTimeMillis(),
            )
        }
        writeThrough(id) { it.copy(status = TaskRecord.STATUS_CANCELLED, message = message) }
        releaseCancel(id)
        _revision.value = _revision.value + 1
    }

    /**
     * We lost the connection, not the job.
     *
     * The progress percentage is kept as it was — it is the last thing the server told us,
     * and resetting it would suggest the work started over. Marking FAILED here was the
     * defect: it announced a failure for a task that was still running, and it invited the
     * caller to delete the only note of the task id.
     */
    fun unretrieved(id: String, message: String) {
        if (snapshot(id) == null) return
        replace(id) {
            it.copy(
                stage = Stage.UNRETRIEVED,
                message = message,
                finishedAt = System.currentTimeMillis(),
            )
        }
        writeThrough(id) { it.copy(status = TaskRecord.STATUS_UNRETRIEVED, message = message) }
        releaseCancel(id)
        _revision.value = _revision.value + 1
    }

    /** Drop one job from the in-memory list — finished, or one the user dismissed. */
    fun clear(id: String) {
        publish(_jobs.value.filterNot { it.id == id })
        releaseCancel(id)
    }

    /** Drop every job that is no longer running; live ones stay. */
    fun forgetAll() {
        publish(_jobs.value.filter { it.isActive })
    }

    /**
     * Jobs kept in memory for one service.
     *
     * Per service, not in total: the two queues are independent, so a long history on one
     * must not push the other's tasks out of the list while they are still being followed.
     */
    private const val MAX_JOBS_PER_SERVICE = 12
}

/**
 * One queue task we are following, written to disk.
 *
 * A client that forgets its task id cannot pick the result back up, and the result expires
 * after seven days anyway — so every accepted job gets its own file. This used to be a
 * single `pending-job.json`, which is the other half of why a second submission could not
 * really queue: there was only one place to remember a task id in.
 */
data class PendingJob(
    /** The task record this belongs to, so a resume continues the same row. */
    val id: String,
    val remoteId: String,
    val summary: String,
    val expected: Int,
    val startedAt: Long,
    val prompt: String,
    val note: String,
    val size: String,
    val seed: Long,
    val isEdit: Boolean,
    val idempotencyKey: String,
    /**
     * The picker URIs the job was submitted with.
     *
     * A resumed edit used to arrive with no references at all, so its result was saved
     * without the original copy and the comparison view silently showed one image. The
     * grants usually survive a process death; when they do not, reading them fails and the
     * result is stored without a copy as before.
     */
    val referenceUris: List<String> = emptyList(),
    /**
     * The round's conditions, so a resumed job is recorded as the same kind of work.
     *
     * Without these, 杀进程重开 or 继续取回 produced results remembered as 文生图: their
     * 按这张重做 would jump to the text screen and drop the photos.
     */
    val scenario: String = "",
    val refRoles: List<String> = emptyList(),
    /**
     * Which service this task is on, and the address it was submitted to.
     *
     * Written down at submit because the poller may wake up days later, on a phone whose
     * settings have since been switched to the other service. Asking the wrong queue for a
     * task id it never issued is how a finished image got reported as lost.
     */
    val provider: String = ImageProvider.H3,
    val endpoint: String = "",
)

/**
 * The tasks the server still owes us, one file each in `files/pending/`.
 *
 * The legacy single file `pending-job.json` is migrated on first read: it becomes one entry
 * in the new folder and is removed, so an upgrade cannot lose the task someone was waiting
 * for.
 */
class PendingJobStore(private val directory: File) {
    private val folder = File(directory, PENDING_DIR)
    private val legacy = File(directory, "pending-job.json")

    fun save(job: PendingJob): Boolean = runCatching {
        folder.mkdirs()
        File(folder, "${job.id}.json").writeText(toJson(job).toString(2))
    }.isSuccess

    fun list(): List<PendingJob> = runCatching {
        migrateLegacy()
        if (!folder.isDirectory) return emptyList()
        folder.listFiles { file -> file.isFile && file.name.endsWith(".json") }
            ?.mapNotNull { read(it) }
            ?.sortedByDescending { it.startedAt }
            ?: emptyList()
    }.getOrDefault(emptyList())

    fun find(id: String): PendingJob? = runCatching {
        val file = File(folder, "$id.json")
        if (file.isFile) read(file) else null
    }.getOrNull()

    fun clear(id: String) {
        runCatching { File(folder, "$id.json").delete() }
    }

    fun clearAll() {
        runCatching { folder.listFiles()?.forEach { it.delete() } }
    }

    private fun migrateLegacy() {
        if (!legacy.isFile) return
        val job = runCatching { read(legacy) }.getOrNull()
        if (job != null) {
            folder.mkdirs()
            File(folder, "${job.id}.json").writeText(toJson(job).toString(2))
        }
        legacy.delete()
    }

    private fun toJson(job: PendingJob): JSONObject = JSONObject().apply {
        put("id", job.id)
        put("remoteId", job.remoteId)
        put("summary", job.summary)
        put("expected", job.expected)
        put("startedAt", job.startedAt)
        put("prompt", job.prompt)
        put("note", job.note)
        put("size", job.size)
        put("seed", job.seed)
        put("isEdit", job.isEdit)
        put("idempotencyKey", job.idempotencyKey)
        put("referenceUris", JSONArray(job.referenceUris))
        put("scenario", job.scenario)
        put("refRoles", JSONArray(job.refRoles))
        put("provider", job.provider)
        put("endpoint", job.endpoint)
    }

    private fun read(file: File): PendingJob? = runCatching {
        val json = JSONObject(file.readText())
        val remoteId = json.optString("remoteId", "")
        if (remoteId.isEmpty()) return null
        // A legacy file has no id: its remote id identifies it well enough for a resume.
        val id = json.optString("id", "").ifEmpty { "t-$remoteId" }
        PendingJob(
            id = id,
            remoteId = remoteId,
            summary = json.optString("summary", ""),
            expected = json.optInt("expected", 1),
            startedAt = json.optLong("startedAt", System.currentTimeMillis()),
            prompt = json.optString("prompt", ""),
            note = json.optString("note", ""),
            size = json.optString("size", ""),
            seed = json.optLong("seed", 0L),
            isEdit = json.optBoolean("isEdit", false),
            idempotencyKey = json.optString("idempotencyKey", ""),
            referenceUris = json.optJSONArray("referenceUris")?.let { array ->
                buildList { for (i in 0 until array.length()) add(array.optString(i)) }
            } ?: emptyList(),
            scenario = json.optString("scenario", ""),
            refRoles = json.optJSONArray("refRoles")?.let { array ->
                buildList { for (i in 0 until array.length()) add(array.optString(i)) }
            } ?: emptyList(),
            // No provider in the file means it was written before there was a choice: H3 was
            // the only service then, so that is what it was using.
            provider = ImageProvider.normalise(json.optString("provider", "")),
            endpoint = json.optString("endpoint", ""),
        )
    }.getOrNull()

    companion object {
        const val PENDING_DIR = "pending"
    }
}
