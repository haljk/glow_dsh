package dev.haljk.glow.data

import org.json.JSONArray
import org.json.JSONObject

/**
 * Everything the background service needs to run one generation.
 *
 * Kept as JSON in an Intent extra because reference images are passed as URIs —
 * a photo is far too large for the Binder transaction limit, and the service
 * reads and downscales it itself.
 */
data class JobRequest(
    /** "text" or "edit". */
    val mode: String,
    val prompt: String,
    val note: String,
    val size: String,
    val seed: Long,
    val count: Int,
    val referenceUris: List<String>,
    val summary: String,
    /**
     * Set when the service is picking up a task it already submitted — after a
     * restart, or after the user came back to an app that had been killed. The
     * queue still owns the task, so there is nothing to submit.
     */
    val resumeRemoteId: String = "",
    /**
     * The task record this resume belongs to, so the new attempt continues the existing
     * row instead of adding a second one for the same job.
     */
    val resumeTaskId: String = "",
    /**
     * Passed to the queue so a retried submit cannot produce a second image. Empty
     * means "make one up when submitting".
     */
    val idempotencyKey: String = "",
    /**
     * text / retouch; see [ResultScenario]. Empty means "not stated" — a resumed job rebuilt
     * from an older pending file — and the service then falls back to the mode.
     */
    val scenario: String = "",
    /**
     * Role id per reference photo, in the order they are sent.
     *
     * 精修 only ever carries one picture and it is always the subject, so this is written
     * as `["subject"]`; the field survives because older records list more than one.
     */
    val refRoles: List<String> = emptyList(),
    /**
     * Which service this job belongs to: [ImageProvider.H3] or [ImageProvider.QWEN].
     *
     * Empty means "not stated" — a request built by a screen, or a resumed job rebuilt from
     * a record written before the choice existed. The service then reads it from the record
     * or from the settings, once, and writes the answer down; nothing polls on a guess.
     */
    val provider: String = "",
    /**
     * The address this job was submitted to, recorded so that every later poll, cancel and
     * download asks the same machine — switching services in the settings must not move it.
     */
    val endpoint: String = "",
) {
    val isEdit: Boolean get() = mode == MODE_EDIT

    /**
     * Whether this request cannot go out without its reference images.
     *
     * Only a fresh submit does. A resumed one already has a task on the server and is
     * only collecting the result, so a picker grant that expired while the process was
     * gone must not turn a generation that has already been paid for into a failure.
     */
    val requiresReferences: Boolean get() = isEdit && resumeRemoteId.isEmpty()

    fun toJson(): String = JSONObject().apply {
        put("mode", mode)
        put("prompt", prompt)
        put("note", note)
        put("size", size)
        put("seed", seed)
        put("count", count)
        put("refUris", JSONArray(referenceUris))
        put("summary", summary)
        put("resumeRemoteId", resumeRemoteId)
        put("resumeTaskId", resumeTaskId)
        put("idempotencyKey", idempotencyKey)
        put("scenario", scenario)
        put("refRoles", JSONArray(refRoles))
        put("provider", provider)
        put("endpoint", endpoint)
    }.toString()

    companion object {
        const val MODE_TEXT = "text"
        const val MODE_EDIT = "edit"

        fun fromJson(raw: String): JobRequest? = runCatching {
            val json = JSONObject(raw)
            val array = json.optJSONArray("refUris") ?: JSONArray()
            JobRequest(
                mode = json.optString("mode", MODE_TEXT),
                prompt = json.optString("prompt", ""),
                note = json.optString("note", ""),
                size = json.optString("size", "1024x1024"),
                seed = json.optLong("seed", 0L),
                count = json.optInt("count", 1),
                referenceUris = buildList { for (i in 0 until array.length()) add(array.optString(i)) },
                summary = json.optString("summary", ""),
                resumeRemoteId = json.optString("resumeRemoteId", ""),
                resumeTaskId = json.optString("resumeTaskId", ""),
                idempotencyKey = json.optString("idempotencyKey", ""),
                scenario = json.optString("scenario", ""),
                refRoles = json.optJSONArray("refRoles")?.let { array ->
                    buildList { for (i in 0 until array.length()) add(array.optString(i)) }
                } ?: emptyList(),
                provider = json.optString("provider", ""),
                endpoint = json.optString("endpoint", ""),
            )
        }.getOrNull()
    }
}

/**
 * Which service and which address one generation runs against, decided once.
 *
 * A task belongs to the service it was submitted to. Reading today's setting on every poll
 * is the defect this type exists to prevent: the task id was real, but after the user
 * switched services it was asked about on the other queue, which had never heard of it —
 * the job looked lost while the image was still being produced.
 */
data class JobTarget(
    /** [ImageProvider.H3] or [ImageProvider.QWEN]. */
    val provider: String,
    /** The queue (or blocking) address this job lives on, without a trailing slash. */
    val endpoint: String,
    /** Whether the job is followed through a queue. Qwen is always; H3 follows the mode. */
    val queued: Boolean,
)

object JobRouting {
    /**
     * Work out a job's service and address from, in order: what the request states, what the
     * record on disk says, and only then the current settings.
     *
     * A resumed job always goes back to the queue: the only thing that hands out a task id is
     * a queue, so switching the settings to 直连 while a result is still waiting must not
     * quietly submit the work a second time on the blocking endpoint.
     */
    fun resolve(
        request: JobRequest,
        settings: Settings,
        storedProvider: String = "",
        storedEndpoint: String = "",
    ): JobTarget {
        val provider = when {
            request.provider.isNotBlank() -> ImageProvider.normalise(request.provider)
            storedProvider.isNotBlank() -> ImageProvider.normalise(storedProvider)
            else -> settings.provider
        }
        val queued = request.resumeRemoteId.isNotEmpty() ||
            ImageProvider.alwaysQueue(provider) ||
            settings.isQueueMode
        val recorded = listOf(request.endpoint, storedEndpoint)
            .firstOrNull { it.isNotBlank() }
            ?.let { Settings.normaliseUrl(it) }
        val endpoint = recorded
            ?: if (queued) settings.queueEndpoint(provider) else settings.endpointFor(provider)
        return JobTarget(provider = provider, endpoint = endpoint, queued = queued)
    }
}
