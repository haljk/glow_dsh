package dev.haljk.glow.data

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Base64

/**
 * The HTTP contract with the model services.
 *
 * Runs against a local fake server, so the pieces most likely to break on a real
 * phone — request shape, base64 parsing, 409 back-off, the error wording, and the
 * timeout that the desktop version lost a job to — are verified without a device.
 */
class ModelClientTest {

    private lateinit var server: MockWebServer
    private lateinit var settings: Settings

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val base = server.url("/").toString().trimEnd('/')
        settings = Settings(imageBaseUrl = base, imageSyncBaseUrl = base)
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun client() = ModelClient(settings, busyRetryDelayMs = 0)

    /** The same client, but aimed at the second service — which lives at the fake queue here. */
    private fun qwenClient() = ModelClient(
        settings.copy(imageProvider = ImageProvider.QWEN, imageQwenBaseUrl = settings.imageBaseUrl),
        busyRetryDelayMs = 0,
    )

    /** The probe answers differently per mode, so tests say which one they mean. */
    private fun client(mode: String) =
        ModelClient(
            // Both modes must point at the fake server; only the endpoint differs.
            settings.copy(imageApiMode = mode, imageSyncBaseUrl = settings.imageBaseUrl),
            busyRetryDelayMs = 0,
        )

    private fun pngBase64(): String = Base64.getEncoder().encodeToString(
        byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A),
    )

    private fun imagesJson(count: Int = 1, seed: Long = 7L, seconds: Double = 220.5): String {
        val entries = (0 until count).joinToString(",") {
            """
            {"b64_json":"${pngBase64()}","seed":${seed + it},"seconds":$seconds,"revised_prompt":"改写 $it","size":"1024x1024"}
            """.trimIndent()
        }
        return """{"created":1,"data":[$entries],"model":"minimax-h3-image","steps":6}"""
    }

    // ------------------------------------------------------------ generation

    @Test
    fun `text to image sends the documented body`() {
        server.enqueue(MockResponse().setBody(imagesJson()))

        val images = client().generate("雨后的旧书店", "1024x1024", count = 1, seed = 42L)

        assertEquals(1, images.size)
        val request = server.takeRequest()
        assertEquals("/v1/images/generations", request.path)
        val body = request.body.readUtf8()
        assertTrue(body, body.contains("\"prompt\":\"雨后的旧书店\""))
        assertTrue(body, body.contains("\"size\":\"1024x1024\""))
        assertTrue(body, body.contains("\"seed\":42"))
        assertTrue("base64 avoids a second round trip", body.contains("\"response_format\":\"b64_json\""))
    }

    @Test
    fun `generated images are decoded with their metadata`() {
        server.enqueue(MockResponse().setBody(imagesJson(count = 2, seed = 100L, seconds = 72.25)))

        val images = client().generate("x", "512x512", count = 2, seed = 100L)

        assertEquals(2, images.size)
        assertEquals(8, images[0].bytes.size)
        assertEquals(100L, images[0].seed)
        assertEquals(101L, images[1].seed)
        assertEquals(72.25, images[0].seconds, 0.001)
        assertEquals("改写 0", images[0].revisedPrompt)
    }

    @Test
    fun `batch count is clamped to the two the service allows`() {
        server.enqueue(MockResponse().setBody(imagesJson()))
        client().generate("x", "512x512", count = 9, seed = 1L)
        val body = server.takeRequest().body.readUtf8()
        assertTrue(body, body.contains("\"n\":2"))
    }

    @Test
    fun `a batch of two is cut to one on the service that only makes one`() {
        server.enqueue(MockResponse().setResponseCode(202).setBody("""{"id":"job-qwen","status":"queued"}"""))

        // Qwen-Image-2.1 refuses anything but one picture, so asking for two would be a
        // rejected request rather than a smaller batch.
        qwenClient().submitTextToImage("一只橘猫坐在窗台上", "1024x1024", count = 2, seed = 3L, idempotencyKey = "k")

        val request = server.takeRequest()
        assertEquals("and it went to the second service's queue", "/v1/images/jobs", request.path)
        val body = request.body.readUtf8()
        assertTrue(body, body.contains("\"n\":1"))
    }

    // ------------------------------------------------------------------ edit

    @Test
    fun `edit uploads a multipart body with one part per reference`() {
        server.enqueue(MockResponse().setBody(imagesJson()))

        val references = listOf(
            RefImage(byteArrayOf(1, 2, 3), "image/jpeg", "reference.jpg"),
            RefImage(byteArrayOf(4, 5, 6), "image/jpeg", "reference.jpg"),
        )
        val images = client().edit("把背景换成海边日落；", "1024x1024", 5L, references)

        assertEquals(1, images.size)
        val request = server.takeRequest()
        assertEquals("/v1/images/edits", request.path)
        assertTrue(request.getHeader("Content-Type")!!.startsWith("multipart/form-data"))
        val body = request.body.readUtf8()
        assertEquals("two image parts expected", 2, Regex("name=\"image\"").findAll(body).count())
        assertTrue(body, body.contains("name=\"prompt\""))
        assertTrue(body, body.contains("把背景换成海边日落；"))
        assertTrue(body, body.contains("name=\"size\""))
        assertTrue(body, body.contains("name=\"seed\""))
        assertTrue(body, body.contains("image/jpeg"))
    }

    // ------------------------------------------------------------ busy retry

    @Test
    fun `a busy service is retried and then succeeds`() {
        server.enqueue(MockResponse().setResponseCode(409))
        server.enqueue(MockResponse().setBody(imagesJson()))

        val images = client().edit("x", "512x512", 1L, listOf(RefImage(byteArrayOf(1), "image/jpeg", "a.jpg")))

        assertEquals(1, images.size)
        assertEquals("both attempts were made", 2, server.requestCount)
    }

    @Test
    fun `a permanently busy service gives up with a readable message`() {
        repeat(5) { server.enqueue(MockResponse().setResponseCode(409)) }

        val error = assertThrows(ModelException::class.java) {
            client().generate("x", "512x512", 1, 1L)
        }
        assertTrue(error.message!!, error.message!!.contains("忙"))
        assertEquals("must not retry forever", 4, server.requestCount)
    }

    // ------------------------------------------------------------ error text

    @Test
    fun `empty prompt is reported as a rejected request`() {
        server.enqueue(MockResponse().setResponseCode(422).setBody("""{"error":"prompt required"}"""))
        val error = assertThrows(ModelException::class.java) { client().generate("", "512x512", 1, 1L) }
        assertTrue(error.message!!, error.message!!.contains("描述不能为空"))
    }

    @Test
    fun `server errors carry the service's own explanation`() {
        server.enqueue(
            MockResponse().setResponseCode(400)
                .setBody("""{"error":"size must be a multiple of 32"}"""),
        )
        val error = assertThrows(ModelException::class.java) { client().generate("x", "1000x1000", 1, 1L) }
        assertTrue(error.message!!, error.message!!.contains("multiple of 32"))
    }

    @Test
    fun `an unreachable service is reported with the address`() {
        server.shutdown()
        val error = assertThrows(ModelException::class.java) { client().generate("x", "512x512", 1, 1L) }
        assertTrue(error.message!!, error.message!!.contains("连不上图像服务"))
    }

    @Test
    fun `a response without images is an error, not an empty list`() {
        server.enqueue(MockResponse().setBody("""{"created":1,"data":[]}"""))
        val error = assertThrows(ModelException::class.java) { client().generate("x", "512x512", 1, 1L) }
        assertTrue(error.message!!, error.message!!.contains("没有返回"))
    }

    // --------------------------------------------------------------- timeout

    @Test
    fun `the image read timeout is raised far above the 10 second default`() {
        // OkHttp defaults to 10 s. An edit takes up to ~380 s, so an untouched
        // default would kill every real request — this is the exact failure the
        // desktop version hit with Node's fetch.
        val timeout = client().imageReadTimeoutSeconds()
        assertEquals(900L, timeout)
        assertTrue("must exceed the longest measured edit", timeout >= 400)
    }

    @Test
    fun `a longer budget in settings is honoured`() {
        val custom = client().let { ModelClient(settings.copy(imageTimeoutSeconds = 1800)) }
        assertEquals(1800L, custom.imageReadTimeoutSeconds())
    }

    // ------------------------------------------------------------------ probe

    @Test
    fun `probe reports the model name when the sync service answers`() {
        server.enqueue(MockResponse().setBody("""{"ok":true,"model":"minimax-h3-image"}"""))
        val result = client(mode = Settings.MODE_SYNC).probeImage()
        assertTrue(result.ok)
        assertEquals("minimax-h3-image", result.detail)
        assertEquals("/health", server.takeRequest().path)
    }

    @Test
    fun `the service with no direct road is probed as a queue even in sync mode`() {
        server.enqueue(
            MockResponse().setBody(
                """{"status":"ok","upstream":{"ok":false},"queue":{"queued":2,"running":1}}""",
            ),
        )

        // Only the queue probe reads `queue`/`upstream`; the blocking probe reads `model`.
        // Seeing the queue's own words here proves Qwen was not probed as a direct service,
        // which would report the wrong machine as connected.
        val result = qwenClient().probeImage()

        assertTrue(result.ok)
        assertTrue(result.detail, result.detail.contains("出图的机器没响应"))
        assertTrue(result.detail, result.detail.contains("排队 2"))
    }

    @Test
    fun `probe fails quietly when nothing is listening`() {
        server.shutdown()
        val result = client().probeImage()
        assertTrue(!result.ok)
        assertTrue(result.detail, result.detail.contains("连不上"))
    }

    // ------------------------------------------------- progress without a percentage

    @Test
    fun `a service that reports no percentage is not read as zero`() {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"id":"j1","status":"running","progress":{"percent":null,"elapsed_seconds":105}}""",
            ),
        )

        val state = client().jobState("j1")

        // Qwen-Image-2.1 sends `null` on purpose. Turning it into 0 makes the app claim the
        // work has not started, so null is kept and the elapsed seconds carry the news.
        assertNull("no percentage is an answer, not 0 %", state.percent)
        assertEquals(105, state.elapsedSeconds)
        assertEquals(QueueState.STATUS_RUNNING, state.status)
    }

    @Test
    fun `a percentage that is reported still arrives as a number`() {
        server.enqueue(
            MockResponse().setResponseCode(200)
                .setBody("""{"id":"j1","status":"running","progress":{"percent":37,"elapsed_seconds":12}}"""),
        )

        val state = client().jobState("j1")

        assertEquals(37, state.percent)
        assertEquals(12, state.elapsedSeconds)
    }

    @Test
    fun `every call about a task goes to the address recorded on it`() {
        // The settings have since been switched to another service (here: a dead port). The
        // job carries the queue it was submitted to, and that is where status, cancel and the
        // download must go — otherwise a task id is asked of a queue that never issued it.
        val switched = settings.copy(
            imageProvider = ImageProvider.QWEN,
            imageBaseUrl = "http://127.0.0.1:9",
            imageQwenBaseUrl = "http://127.0.0.1:9",
        )
        val pinned = ModelClient(
            switched,
            busyRetryDelayMs = 0,
            provider = ImageProvider.H3,
            endpoint = settings.imageBaseUrl,
        )

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"id":"j1","status":"queued"}"""))
        pinned.jobState("j1")
        assertEquals("/v1/images/jobs/j1", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"status":"canceled"}"""))
        assertTrue(pinned.cancelJob("j1"))
        assertEquals("/v1/images/jobs/j1/cancel", server.takeRequest().path)
    }
}
