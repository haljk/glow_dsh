package dev.haljk.glow.data

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * One generation, stored on disk.
 *
 * The registry only knows the job in front of you: it is a StateFlow that is gone the
 * moment the process dies, and its history was kept in memory. That left two holes the
 * user hit in real use — a task disappeared from the app after the bar collapsed, and a
 * result could end up with no original to compare because the picker grant was gone by
 * the time the copy would have been written.
 *
 * A task record fixes both: status is written on every poll, and the reference images are
 * copied into the task's own directory at submit time, before anything can revoke them.
 * The result then points back at the task, so the comparison view no longer depends on the
 * gallery copy surviving.
 */
data class TaskRecord(
    val id: String,
    /** The queue's task id, empty until the submit comes back. */
    val remoteId: String = "",
    val createdAt: Long,
    val updatedAt: Long,
    /**
     * one of [STATUS_QUEUED], [STATUS_RUNNING], [STATUS_DONE], [STATUS_FAILED],
     * [STATUS_CANCELLED], [STATUS_UNRETRIEVED].
     */
    val status: String,
    val summary: String = "",
    val note: String = "",
    val prompt: String = "",
    val size: String = "",
    val count: Int = 1,
    /**
     * 0–100 as the service reported it, or null when it reports no percentage at all.
     *
     * Qwen-Image-2.1 answers `progress.percent: null` on purpose. Storing 0 there would make
     * the task row claim the work had not started, which is why "unknown" is its own value.
     */
    val percent: Int? = 0,
    val etaSeconds: Int = 0,
    val message: String = "",
    /** Gallery file names this task produced. */
    val resultNames: List<String> = emptyList(),
    /** File names inside this task's directory; see [TaskStore.taskDir]. */
    val referenceFiles: List<String> = emptyList(),
    /**
     * True when this task edited reference images instead of generating from words.
     *
     * 继续取回 needs it to continue as the same kind of task: it decides whether the
     * originals are copied beside the result and how the result is labelled. Records
     * written before this flag existed read as false, which is how they were treated.
     */
    val isEdit: Boolean = false,
    /** text / retouch; empty on records written before it was stored. */
    val scenario: String = "",
    /** How each reference copy was meant to be used, aligned with [referenceFiles]. */
    val refRoles: List<String> = emptyList(),
    /**
     * Which service produced this task; see [ImageProvider].
     *
     * H3-Image was the only service before the choice existed, so a record with no value is
     * read as H3 — that is what it really was, not a guess.
     */
    val provider: String = ImageProvider.H3,
    /**
     * The address the task was submitted to.
     *
     * Kept so 继续取回 asks the same queue, not whatever the settings say weeks later. Empty
     * on records written before it was stored; the service then falls back to the queue
     * address that belongs to [provider].
     */
    val endpoint: String = "",
    /**
     * The size the service says it actually produced, `WxH`.
     *
     * Empty when it did not say. Never filled in from the request: 「要求的」and「实际出的」
     * are two different numbers and showing one as the other is a lie the user cannot check.
     */
    val actualSize: String = "",
) {
    fun encode(): JSONObject = JSONObject().apply {
        put("id", id)
        put("remoteId", remoteId)
        put("createdAt", createdAt)
        put("updatedAt", updatedAt)
        put("status", status)
        put("summary", summary)
        put("note", note)
        put("prompt", prompt)
        put("size", size)
        put("count", count)
        put("percent", percent ?: JSONObject.NULL)
        put("etaSeconds", etaSeconds)
        put("message", message)
        put("resultNames", JSONArray(resultNames))
        put("referenceFiles", JSONArray(referenceFiles))
        put("isEdit", isEdit)
        put("scenario", scenario)
        put("refRoles", JSONArray(refRoles))
        put("provider", provider)
        put("endpoint", endpoint)
        put("actualSize", actualSize)
    }

    companion object {
        const val STATUS_QUEUED = "queued"
        const val STATUS_RUNNING = "running"
        const val STATUS_DONE = "done"
        const val STATUS_FAILED = "failed"
        const val STATUS_CANCELLED = "cancelled"

        /**
         * The client stopped reading progress while the server still owns the task.
         *
         * Neither done nor failed: nothing has been produced yet, and nothing has been
         * refused. Kept distinct so the 任务 list can offer 继续取回 instead of telling
         * the user the job went wrong when it may well still be running.
         */
        const val STATUS_UNRETRIEVED = "unretrieved"

        fun decode(json: JSONObject): TaskRecord = TaskRecord(
            id = json.optString("id"),
            remoteId = json.optString("remoteId", ""),
            createdAt = json.optLong("createdAt", 0L),
            updatedAt = json.optLong("updatedAt", 0L),
            status = json.optString("status", STATUS_FAILED),
            summary = json.optString("summary", ""),
            note = json.optString("note", ""),
            prompt = json.optString("prompt", ""),
            size = json.optString("size", ""),
            count = json.optInt("count", 1),
            percent = json.optNullableInt("percent"),
            etaSeconds = json.optInt("etaSeconds", 0),
            message = json.optString("message", ""),
            resultNames = json.optJSONArray("resultNames")?.toStringList() ?: emptyList(),
            referenceFiles = json.optJSONArray("referenceFiles")?.toStringList() ?: emptyList(),
            isEdit = json.optBoolean("isEdit", false),
            scenario = json.optString("scenario", ""),
            refRoles = json.optJSONArray("refRoles")?.toStringList() ?: emptyList(),
            provider = ImageProvider.normalise(json.optString("provider", "")),
            endpoint = json.optString("endpoint", ""),
            actualSize = json.optString("actualSize", ""),
        )

        private fun JSONArray.toStringList(): List<String> =
            buildList { for (i in 0 until length()) add(optString(i)) }
    }
}

/**
 * An integer, or null when the file wrote `null` (or nothing at all).
 *
 * The difference matters for progress: `progress.percent: null` is Qwen-Image-2.1 saying "I do
 * not report a percentage", while a missing number is "not known yet". Neither is 0, and
 * reading either as 0 makes the interface claim the work has not started.
 */
internal fun JSONObject.optNullableInt(key: String): Int? = when (val raw = opt(key)) {
    null, JSONObject.NULL -> null
    is Number -> raw.toInt()
    is String -> raw.trim().toIntOrNull()
    else -> null
}

/**
 * Task records on disk, one JSON file each.
 *
 * One file per task rather than a single list: a crash mid-write costs one record instead
 * of the whole history, and the directory listing is the index.
 */
class TaskStore(private val directory: File) {

    companion object {
        /**
         * Records kept on disk, newest first.
         *
         * The page only ever lists 40, but nothing used to delete the older ones, so the
         * directory grew for as long as the app was used — and each record carries its own
         * reference copies. The plugin version caps this at the same number; both halves
         * now stop growing on their own. Records for a task still queued or running are
         * never dropped, however old they look.
         */
        const val MAX_RECORDS = 200
    }

    fun taskDir(id: String): File = File(directory, id).apply { mkdirs() }

    fun file(id: String): File = File(directory, "$id.json")

    fun upsert(record: TaskRecord) = runCatching {
        directory.mkdirs()
        file(record.id).writeText(record.encode().toString(2))
        Unit
    }.isSuccess.also { written -> if (written) pruneToLimit() }

    /**
     * Drop the oldest records once the directory is over [MAX_RECORDS].
     *
     * Runs only when the count is actually over the cap, so a job that polls every four
     * seconds pays for a directory listing, not for decoding two hundred files.
     */
    private fun pruneToLimit() = runCatching {
        val files = directory.listFiles { f -> f.isFile && f.name.endsWith(".json") } ?: return@runCatching
        if (files.size <= MAX_RECORDS) return@runCatching
        files
            .mapNotNull { f -> runCatching { TaskRecord.decode(JSONObject(f.readText())) }.getOrNull() }
            .sortedByDescending { it.createdAt }
            .drop(MAX_RECORDS)
            .filter { it.status != TaskRecord.STATUS_QUEUED && it.status != TaskRecord.STATUS_RUNNING }
            .forEach { old ->
                file(old.id).delete()
                File(directory, old.id).takeIf { it.isDirectory }?.deleteRecursively()
            }
    }

    fun update(id: String, change: (TaskRecord) -> TaskRecord): TaskRecord? {
        val current = find(id) ?: return null
        val next = change(current).copy(updatedAt = System.currentTimeMillis())
        upsert(next)
        return next
    }

    fun find(id: String): TaskRecord? = runCatching {
        val target = file(id)
        if (!target.isFile) null else TaskRecord.decode(JSONObject(target.readText()))
    }.getOrNull()

    /** Newest first. */
    fun list(limit: Int = 40): List<TaskRecord> {
        if (!directory.isDirectory) return emptyList()
        return directory.listFiles { f -> f.isFile && f.name.endsWith(".json") }
            ?.mapNotNull { runCatching { TaskRecord.decode(JSONObject(it.readText())) }.getOrNull() }
            ?.sortedByDescending { it.createdAt }
            ?.take(limit)
            ?: emptyList()
    }

    /** Newest task that produced [resultName], so a result can find its original. */
    fun findByResult(resultName: String): TaskRecord? =
        list(200).firstOrNull { it.resultNames.contains(resultName) }

    /**
     * Newest record for one server-side task id.
     *
     * A restart used to create a fresh record for a task it was resuming, so the same job
     * showed up once per launch. The task id is the only durable link between our row and
     * the server's task, which is why it is looked up here before starting anything.
     */
    fun findByRemote(remoteId: String): TaskRecord? {
        if (remoteId.isEmpty()) return null
        return list(200).firstOrNull { it.remoteId == remoteId }
    }

    /**
     * Copy the reference images next to the task record.
     *
     * Done at submit time, while the picker grant is still valid; a resumed job and the
     * viewer both read them from here afterwards.
     */
    fun saveReferences(id: String, bytes: List<ByteArray>): List<String> {
        if (bytes.isEmpty()) return emptyList()
        val dir = taskDir(id)
        return bytes.mapIndexed { index, data ->
            val name = "ref-${index + 1}.png"
            File(dir, name).writeBytes(data)
            name
        }
    }

    fun referenceFiles(id: String): List<File> {
        val record = find(id) ?: return emptyList()
        val dir = taskDir(id)
        return record.referenceFiles.map { File(dir, it) }.filter { it.isFile }
    }

    /**
     * The copy stored with a task, by position, whether or not the record still lists it.
     *
     * This is the half of an edit that makes redoing it possible: when the gallery's own
     * copy is gone (deleted, or 「保留参考图副本」 turned off later), the one copied at submit
     * time is usually still here.
     */
    fun referenceFile(id: String, index: Int): File = File(File(directory, id), "ref-${index + 1}.png")

    /**
     * Drop every record except [keepId].
     *
     * 清空记录 used to take the running task with it: the record file vanished mid-job,
     * so the page stopped updating and the comparison lost its originals. A task that has
     * not finished is not history yet.
     */
    fun clear(keepId: String = "") {
        runCatching {
            directory.listFiles()?.forEach { target ->
                val id = if (target.isDirectory) target.name else target.name.removeSuffix(".json")
                if (keepId.isNotEmpty() && id == keepId) return@forEach
                if (target.isDirectory) target.deleteRecursively() else target.delete()
            }
        }
    }
}
