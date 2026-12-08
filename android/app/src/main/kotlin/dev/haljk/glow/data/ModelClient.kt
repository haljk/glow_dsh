package dev.haljk.glow.data

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/** One generated image returned by the service. */
class GeneratedImage(
    val bytes: ByteArray,
    val seed: Long,
    val seconds: Double,
    val revisedPrompt: String,
)

/** A reference image on its way to the service. */
class RefImage(val bytes: ByteArray, val mimeType: String, val fileName: String)

class ModelException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** The queue accepted the task but asked us to wait before trying again (429). */
class QueueBusy(message: String, val retryAfterMs: Long) : Exception(message)

/** The queue does not know this task any more: it was cleaned up, or never existed. */
class QueueGone(message: String) : Exception(message)

/** Worth another try: transport hiccup, 5xx, or an unreadable answer. */
class QueueRetriable(message: String, cause: Throwable? = null) : Exception(message, cause)

/** The request itself is wrong; sending it again would fail the same way. */
class QueueRejected(message: String) : Exception(message)

/** What the queue says about one task. */
data class QueueState(
    val id: String,
    val status: String,
    /**
     * 0–100, or null when this service reports no percentage.
     *
     * Qwen-Image-2.1 answers `progress.percent: null` on purpose and reports how long it has
     * been working instead. Reading that as 0 would make the app claim the task had not
     * started, so "no percentage" is kept as its own answer all the way up.
     */
    val percent: Int?,
    val etaSeconds: Int,
    /**
     * How long the service says the model has been running, in seconds.
     *
     * The only honest progress figure from a service that reports no percentage; 0 while it
     * has said nothing yet.
     */
    val elapsedSeconds: Int,
    /** 1 means "next"; only meaningful while `status == queued`. */
    val queuePosition: Int,
    val error: String,
    val data: List<QueueResultItem>,
) {
    val isTerminal: Boolean get() = status == STATUS_SUCCEEDED || status == STATUS_FAILED || status == STATUS_CANCELED

    companion object {
        const val STATUS_QUEUED = "queued"
        const val STATUS_RUNNING = "running"
        const val STATUS_SUCCEEDED = "succeeded"
        const val STATUS_FAILED = "failed"
        const val STATUS_CANCELED = "canceled"
    }
}

/** One finished image as the queue describes it. The bytes are fetched separately. */
data class QueueResultItem(
    val url: String,
    val seed: Long,
    val size: String,
    val seconds: Double,
    val revisedPrompt: String,
)

/**
 * Client for the two local model services.
 *
 * Two shapes for the image side. The queue ([Settings.MODE_QUEUE]) takes a task
 * and answers immediately, so every request here is short; the blocking endpoint
 * ([Settings.MODE_SYNC]) needs a timeout as long as one generation, which is
 * exactly the fragility the queue was built to remove.
 *
 * The sync timeouts are still generous because an edit can take 400 seconds, and
 * OkHttp's default read timeout is 10 seconds. The desktop version hit the same
 * class of bug with Node's fetch, which silently caps response headers at 300 s.
 */
class ModelClient(
    private val settings: Settings,
    /** Back-off between 409 retries on the blocking endpoint; tests pass 0. */
    private val busyRetryDelayMs: Long = BUSY_RETRY_DELAY_MS,
    /**
     * The service this client talks to; defaults to the one the settings select.
     *
     * A job passes the service recorded on itself, so its polls go to the queue that actually
     * issued its task id even when the settings have been switched since.
     */
    provider: String = settings.imageProvider,
    /** The address recorded on the job; empty means "ask the settings for [provider]'s address". */
    endpoint: String = "",
) {

    /** Normalised once: every request in this client belongs to the same service. */
    private val service: String = ImageProvider.normalise(provider)

    /** Fixed for the lifetime of this client, so a settings change can never split a job's traffic. */
    private val endpoint: String = endpoint.trim().trimEnd('/')
        .ifEmpty { settings.endpointFor(service) }

    /** Qwen only has a queue; H3 follows the mode the settings are in. */
    private val usesQueue: Boolean get() = ImageProvider.alwaysQueue(service) || settings.isQueueMode

    private val imageClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.MINUTES)
        .readTimeout(settings.imageTimeoutSeconds.toLong(), TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .build()

    /** Queue calls are all short: submit, one status read, one download. */
    private val queueClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .readTimeout(SUBMIT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val downloadClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(RESULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    // ---------------------------------------------------------------- health

    /**
     * Queue mode reports queue depth and whether the queue's own upstream is up; a
     * degraded queue still accepts tasks, so "ok" means "we can submit", not "the
     * model is warm".
     */
    fun probeImage(): ProbeResult = try {
        if (usesQueue) probeQueue() else probeSync()
    } catch (error: IOException) {
        ProbeResult(false, "连不上 $endpoint")
    }

    private fun probeSync(): ProbeResult {
        val request = Request.Builder().url("$endpoint/health").get().build()
        imageClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return ProbeResult(false, "没连上（代码 ${response.code}）")
            val body = response.body?.string().orEmpty()
            val model = runCatching { JSONObject(body).optString("model", "") }.getOrDefault("")
            return ProbeResult(true, model.ifEmpty { "已连接" })
        }
    }

    private fun probeQueue(): ProbeResult {
        val request = Request.Builder().url("$endpoint/health").get().build()
        queueClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return ProbeResult(false, "没连上（代码 ${response.code}）")
            val root = runCatching { JSONObject(response.body?.string().orEmpty()) }.getOrNull()
                ?: return ProbeResult(false, "服务返回的内容看不懂")
            val upstream = root.optJSONObject("upstream")
            val upstreamOk = upstream?.optBoolean("ok", true) ?: true
            val depth = root.optJSONObject("queue")
            val queued = depth?.optInt("queued", 0) ?: 0
            val running = depth?.optInt("running", 0) ?: 0
            // A degraded queue still queues; surfacing it as "down" would make the
            // user chase a working service.
            val detail = buildString {
                append(if (upstreamOk) "已连接" else "连上了，但出图的机器没响应")
                if (queued > 0 || running > 0) append("（进行中 $running，排队 $queued）")
            }
            return ProbeResult(true, detail)
        }
    }

    // ------------------------------------------------------- queue: submit

    /**
     * Submit a text-to-image job. Returns the queue's id; nothing is generated yet.
     *
     * The idempotency key is what makes a retry safe: the same key cannot produce a
     * second image, so a submit that timed out after the service accepted it is not
     * a lost job.
     */
    fun submitTextToImage(
        prompt: String,
        size: String,
        count: Int,
        seed: Long,
        idempotencyKey: String,
    ): QueueState {
        val payload = JSONObject().apply {
            put("prompt", prompt)
            put("size", size)
            // How many pictures one request may ask for is the service's own rule: H3-Image
            // does up to two, Qwen-Image-2.1 refuses anything but one.
            put("n", ImageProvider.clampCount(service, count))
            put("seed", seed)
        }
        val request = Request.Builder()
            .url("$endpoint/v1/images/jobs")
            .header("Idempotency-Key", idempotencyKey)
            .post(payload.toString().toRequestBody(JSON_MEDIA))
            .build()
        return parseSubmitted(callQueue(request))
    }

    /** Submit an edit job. Same flow, multipart body with the references attached. */
    fun submitEdit(
        prompt: String,
        size: String,
        seed: Long,
        references: List<RefImage>,
        idempotencyKey: String,
    ): QueueState {
        val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
        builder.addFormDataPart("prompt", prompt)
        builder.addFormDataPart("size", size)
        builder.addFormDataPart("seed", seed.toString())
        // Qwen-Image-2.1 takes exactly one reference photo: anything past the first is
        // dropped rather than refused, so a future caller sending two still gets a job.
        references.take(ImageProvider.maxReferences(service)).forEachIndexed { index, ref ->
            builder.addFormDataPart(
                "image",
                ref.fileName.ifEmpty { "ref-${index + 1}.png" },
                ref.bytes.toRequestBody(ref.mimeType.toMediaType()),
            )
        }
        val request = Request.Builder()
            .url("$endpoint/v1/images/jobs/edits")
            .header("Idempotency-Key", idempotencyKey)
            .post(builder.build())
            .build()
        return parseSubmitted(callQueue(request))
    }

    // --------------------------------------------------------- queue: status

    fun jobState(remoteId: String): QueueState {
        val request = Request.Builder()
            .url("$endpoint/v1/images/jobs/$remoteId")
            .get()
            .build()
        val response = callQueue(request)
        val body = response.body
        val status = response.code
        if (status == 404) throw QueueGone("服务端查不到这个任务")
        if (status !in 200..299) {
            val message = describeServiceError(body) ?: "查进度时服务返回错误（代码 $status）"
            if (status >= 500) throw QueueRetriable(message) else throw QueueRejected(message)
        }
        val root = runCatching { JSONObject(body) }.getOrElse { throw QueueRetriable("服务返回的内容看不懂") }
        return parseState(root)
    }

    /** Download one finished image. Results expire after a week, so a 404 is final. */
    fun fetchResult(url: String): ByteArray = try {
        val request = Request.Builder().url(url).get().build()
        downloadClient.newCall(request).execute().use { response ->
            if (response.code == 404) throw QueueGone("结果已过期（服务端只保留 7 天）")
            if (!response.isSuccessful) throw QueueRetriable("取图失败（代码 ${response.code}）")
            response.body?.bytes() ?: throw QueueRetriable("下载结果失败：内容为空")
        }
    } catch (error: IOException) {
        throw QueueRetriable("下载结果失败：${error.message}", error)
    }

    /**
     * Ask the queue to drop a task.
     *
     * @return true when the queue accepted it; false when the task already started
     *   (HTTP 409) — the model cannot be interrupted, so "cancel" stops being
     *   possible at that point.
     */
    fun cancelJob(remoteId: String): Boolean {
        val request = Request.Builder()
            .url("$endpoint/v1/images/jobs/$remoteId/cancel")
            .post(EMPTY_BODY)
            .build()
        val response = callQueue(request)
        if (response.code in 200..299) return true
        if (response.code == 409) return false
        throw QueueRejected(describeServiceError(response.body) ?: "取消时服务返回错误（代码 ${response.code}）")
    }

    // ------------------------------------------------------------ queue glue

    private class Reply(val code: Int, val body: String, val retryAfterMs: Long?)

    /**
     * One round trip. Only the answers that are the same everywhere are classified
     * here (busy, retriable transport/5xx); 4xx is left to the caller because a 404
     * means "gone" for a status read but "rejected" for a submit.
     */
    private fun callQueue(request: Request): Reply = try {
        queueClient.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (response.code == 429) {
                throw QueueBusy("服务端同时在跑的任务满了，稍后自动重试", retryAfterMs(response.header("Retry-After")))
            }
            if (response.code == 408 || response.code >= 500) {
                throw QueueRetriable(describeServiceError(text) ?: "服务返回错误（代码 ${response.code}）")
            }
            Reply(response.code, text, null)
        }
    } catch (error: IOException) {
        throw QueueRetriable("连不上出图服务 $endpoint：${error.message}", error)
    }

    private fun parseSubmitted(reply: Reply): QueueState {
        if (reply.code !in 200..299) {
            // A 4xx on submit is a parameter problem: the same body fails again.
            throw QueueRejected(describeServiceError(reply.body) ?: "提交时服务返回错误（代码 ${reply.code}）")
        }
        val root = runCatching { JSONObject(reply.body) }.getOrElse {
            throw QueueRetriable("服务返回的内容看不懂")
        }
        val id = root.optString("id", "")
        if (id.isEmpty()) throw QueueRetriable("服务端没有给回任务号，没法跟进")
        return parseState(root)
    }

    private fun parseState(root: JSONObject): QueueState {
        val progress = root.optJSONObject("progress")
        val list = root.optJSONArray("data")
        val items = buildList {
            if (list != null) {
                for (index in 0 until list.length()) {
                    val entry = list.optJSONObject(index) ?: continue
                    val url = entry.optString("url", "")
                    if (url.isEmpty()) continue
                    add(
                        QueueResultItem(
                            url = url,
                            seed = entry.optLong("seed", 0L),
                            size = entry.optString("size", ""),
                            seconds = entry.optDouble("seconds", 0.0),
                            revisedPrompt = entry.optString("revised_prompt", ""),
                        ),
                    )
                }
            }
        }
        val status = root.optString("status", QueueState.STATUS_QUEUED)
        val ahead = progress?.optInt("queue_position", 0) ?: 0
        return QueueState(
            id = root.optString("id", ""),
            status = status,
            percent = percentOf(progress),
            etaSeconds = (progress?.optInt("eta_seconds", 0) ?: 0).coerceAtLeast(0),
            elapsedSeconds = (progress?.optInt("elapsed_seconds", 0) ?: 0).coerceAtLeast(0),
            queuePosition = if (status == QueueState.STATUS_QUEUED && ahead > 0) ahead else 0,
            error = root.optString("error", ""),
            data = items,
        )
    }

    /**
     * The percentage a status read really carries.
     *
     * `null` is an answer, not a zero: Qwen-Image-2.1 does not report a percentage at all, and
     * writing 0 there makes the app claim the work has not begun. A value that is missing, a
     * JSON null, or a non-number all mean "no percentage" too.
     */
    private fun percentOf(progress: JSONObject?): Int? {
        if (progress == null) return null
        val value = progress.optNullableInt("percent") ?: return null
        return value.coerceIn(0, 100)
    }

    /** Honour the delay the service asks for instead of one we invented. */
    private fun retryAfterMs(header: String?): Long {
        val seconds = header?.trim()?.toLongOrNull() ?: return DEFAULT_RETRY_AFTER_MS
        if (seconds <= 0) return DEFAULT_RETRY_AFTER_MS
        return (seconds * 1000).coerceIn(1_000, 300_000)
    }

    private fun describeServiceError(body: String): String? = runCatching {
        val root = JSONObject(body)
        root.optString("error").ifEmpty {
            root.optString("detail").ifEmpty {
                root.optJSONObject("error")?.optString("message").orEmpty()
            }
        }.take(160)
    }.getOrNull()?.takeIf { it.isNotBlank() }

    // ------------------------------------------------- blocking endpoint (sync)

    fun generate(prompt: String, size: String, count: Int, seed: Long): List<GeneratedImage> {
        val payload = JSONObject().apply {
            put("prompt", prompt)
            put("size", size)
            put("n", ImageProvider.clampCount(service, count))
            put("seed", seed)
            put("response_format", "b64_json")
        }
        val request = Request.Builder()
            .url("$endpoint/v1/images/generations")
            .post(payload.toString().toRequestBody(JSON_MEDIA))
            .build()
        return callImage(request)
    }

    fun edit(
        prompt: String,
        size: String,
        seed: Long,
        references: List<RefImage>,
    ): List<GeneratedImage> {
        val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
        builder.addFormDataPart("prompt", prompt)
        builder.addFormDataPart("size", size)
        builder.addFormDataPart("seed", seed.toString())
        builder.addFormDataPart("response_format", "b64_json")
        references.take(ImageProvider.maxReferences(service)).forEachIndexed { index, ref ->
            builder.addFormDataPart(
                "image",
                ref.fileName.ifEmpty { "ref-${index + 1}.png" },
                ref.bytes.toRequestBody(ref.mimeType.toMediaType()),
            )
        }
        val request = Request.Builder()
            .url("$endpoint/v1/images/edits")
            .post(builder.build())
            .build()
        return callImage(request)
    }

    // ---------------------------------------------------------------- shared

    private fun callImage(request: Request): List<GeneratedImage> {
        var attempt = 0
        while (true) {
            attempt++
            try {
                imageClient.newCall(request).execute().use { response ->
                    if (response.code == 409) {
                        // The service runs one generation at a time; back off and retry.
                        if (attempt > MAX_BUSY_RETRIES) {
                            throw ModelException("图像服务一直很忙，请稍后再试")
                        }
                        Thread.sleep(busyRetryDelayMs)
                        return@use
                    }
                    if (!response.isSuccessful) {
                        throw ModelException(describeFailure(response.code, response.body?.string().orEmpty()))
                    }
                    return parseImages(response.body?.string().orEmpty())
                }
            } catch (error: IOException) {
                throw ModelException(
                    "连不上图像服务 $endpoint，请检查地址与网络（${error.message ?: "未知原因"}）",
                    error,
                )
            }
        }
    }

    private fun parseImages(body: String): List<GeneratedImage> {
        val root = runCatching { JSONObject(body) }.getOrElse {
            throw ModelException("图像服务返回了无法解析的内容")
        }
        val data = root.optJSONArray("data") ?: throw ModelException("图像服务没有返回图片")
        val images = buildList {
            for (index in 0 until data.length()) {
                val entry = data.optJSONObject(index) ?: continue
                val base64 = entry.optString("b64_json", "")
                val bytes = when {
                    // java.util.Base64 needs API 26, which is this app's minimum.
                    base64.isNotEmpty() -> java.util.Base64.getDecoder().decode(base64)
                    entry.optString("url", "").isNotEmpty() -> download(entry.optString("url"))
                    else -> continue
                }
                add(
                    GeneratedImage(
                        bytes = bytes,
                        seed = entry.optLong("seed", 0L),
                        seconds = entry.optDouble("seconds", 0.0),
                        revisedPrompt = entry.optString("revised_prompt", ""),
                    ),
                )
            }
        }
        if (images.isEmpty()) throw ModelException("图像服务没有返回可用的图片")
        return images
    }

    private fun download(url: String): ByteArray = try {
        val request = Request.Builder().url(url).get().build()
        downloadClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw ModelException("取图失败（代码 ${response.code}）")
            response.body?.bytes() ?: throw ModelException("下载生成的图片失败（内容为空）")
        }
    } catch (error: IOException) {
        throw ModelException("下载生成的图片失败：${error.message}", error)
    }

    private fun describeFailure(code: Int, body: String): String {
        val detail = runCatching {
            JSONObject(body).let { it.optString("error").ifEmpty { it.optString("detail") } }
        }.getOrDefault("")
        val reason = detail.ifBlank { body.take(160) }
        return when {
            code == 422 -> "服务没有接受这个请求：描述不能为空，或尺寸不合法"
            code == 400 -> "请求被拒绝：$reason"
            code in 500..599 -> "出图服务出错（代码 $code）：$reason"
            else -> "出图服务返回错误（代码 $code）：$reason"
        }
    }

    /** Exposed so a test can prove the 10-second default was actually overridden. */
    fun imageReadTimeoutSeconds(): Long = imageClient.readTimeoutMillis.toLong() / 1000

    /** Queue calls must never inherit the long blocking budget. */
    fun queueReadTimeoutSeconds(): Long = queueClient.readTimeoutMillis.toLong() / 1000

    data class ProbeResult(val ok: Boolean, val detail: String)

    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
        private val EMPTY_BODY = ByteArray(0).toRequestBody(null)


        const val SUBMIT_TIMEOUT_SECONDS = 30L
        const val RESULT_TIMEOUT_SECONDS = 180L
        const val DEFAULT_RETRY_AFTER_MS = 30_000L

        private const val MAX_BUSY_RETRIES = 3
        private const val BUSY_RETRY_DELAY_MS = 20_000L
    }
}
