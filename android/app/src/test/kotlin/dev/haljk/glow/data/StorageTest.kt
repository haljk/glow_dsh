package dev.haljk.glow.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.json.JSONObject
import java.io.File

/**
 * Storage behaviour, tested on a plain JVM.
 *
 * These classes touch only files and JSON, so they can be verified without a
 * device — which matters because the emulator needs a hypervisor this machine
 * does not have yet.
 */
class StorageTest {

    @get:Rule
    val temp = TemporaryFolder()

    // ---- settings

    @Test
    fun `service urls must be usable http addresses`() {
        assertEquals("http://10.0.0.5:9741", Settings.normaliseUrl(" http://10.0.0.5:9741/ "))
        assertEquals("https://glow.local:9741", Settings.normaliseUrl("https://glow.local:9741"))
        assertNull(Settings.normaliseUrl(""))
        assertNull(Settings.normaliseUrl("10.0.0.5:9741"))
        assertNull(Settings.normaliseUrl("ftp://x"))
        assertNull(Settings.normaliseUrl("http://"))
        assertNull(Settings.normaliseUrl("http://has space"))
    }

    @Test
    fun `timeouts are clamped to a sane range`() {
        // A queued 2K edit can wait before it even starts, so the floor moved up.
        assertEquals(60, Settings(imageTimeoutSeconds = 1).normalised().imageTimeoutSeconds)
        assertEquals(7200, Settings(imageTimeoutSeconds = 99_999).normalised().imageTimeoutSeconds)
    }

    @Test
    fun `settings survive a round trip and a corrupt file`() {
        val dir = temp.newFolder("settings")
        val store = SettingsStore(dir)
        val saved = store.save(
            Settings(
                imageBaseUrl = "http://192.168.1.9:9741",
                imageTimeoutSeconds = 1200,
                keepReferenceCopies = false,
            ),
        )
        assertEquals("http://192.168.1.9:9741", saved.imageBaseUrl)
        val reloaded = store.load()
        assertEquals(1200, reloaded.imageTimeoutSeconds)
        assertFalse(reloaded.keepReferenceCopies)

        File(dir, "settings.json").writeText("{ not json")
        // A corrupt file falls back to defaults instead of crashing the app.
        assertEquals(Settings.DEFAULT_IMAGE_URL, store.load().imageBaseUrl)
    }

    @Test
    fun `which service to use survives a round trip`() {
        val dir = temp.newFolder("provider-round-trip")
        SettingsStore(dir).save(
            Settings(
                imageProvider = ImageProvider.QWEN,
                imageQwenBaseUrl = "http://10.0.0.9:9745/",
            ),
        )

        val reloaded = SettingsStore(dir).load()

        assertEquals(ImageProvider.QWEN, reloaded.imageProvider)
        assertEquals("the trailing slash is stripped, not carried", "http://10.0.0.9:9745", reloaded.imageQwenBaseUrl)
    }

    @Test
    fun `a settings file written before the second service existed reads as H3`() {
        val dir = temp.newFolder("legacy-settings")
        // No `imageProvider` and no `imageQwenBaseUrl`: this file predates the choice. H3-Image
        // was the only service it could have meant, so reading it as H3 is what the file says.
        File(dir, "settings.json").writeText(
            """{"imageApiMode":"queue","imageBaseUrl":"http://10.0.0.5:9742",
               "imageSyncBaseUrl":"http://10.0.0.5:9741","imageTimeoutSeconds":900,
               "keepReferenceCopies":true}""",
        )

        val loaded = SettingsStore(dir).load()

        assertEquals(ImageProvider.H3, loaded.provider)
        assertEquals(Settings.DEFAULT_QWEN_URL, loaded.imageQwenBaseUrl)
        assertEquals("the addresses it does carry are kept", "http://10.0.0.5:9742", loaded.imageBaseUrl)
    }

    @Test
    fun `an unknown service name in a settings file is read as H3 rather than stored as it is`() {
        val dir = temp.newFolder("unknown-provider")
        File(dir, "settings.json").writeText("""{"imageApiMode":"queue","imageProvider":"midjourney"}""")

        // The settings file is this app's own memory, not the exchange contract: an unknown
        // value here is a leftover, and the safe reading is the service that has always existed.
        assertEquals(ImageProvider.H3, SettingsStore(dir).load().provider)
    }

    @Test
    fun `each service is asked on its own address, and Qwen only ever has a queue`() {
        val h3 = Settings(
            imageProvider = ImageProvider.H3,
            imageBaseUrl = "http://a:9742",
            imageQwenBaseUrl = "http://b:9745",
            imageSyncBaseUrl = "http://a:9741",
        )

        assertEquals("http://a:9742", h3.endpointFor(ImageProvider.H3))
        assertEquals("http://a:9742", h3.queueEndpoint(ImageProvider.H3))
        assertEquals(
            "H3 in 直连 mode keeps the blocking endpoint as its rollback road",
            "http://a:9741",
            h3.copy(imageApiMode = Settings.MODE_SYNC).endpointFor(ImageProvider.H3),
        )

        val qwen = h3.copy(imageProvider = ImageProvider.QWEN)
        assertEquals("http://b:9745", qwen.endpointFor(ImageProvider.QWEN))
        // The defect this guards: with 直连 selected, Qwen must still not be sent to H3's
        // :9741 — it has no blocking endpoint, and the setting is left as the user left it.
        val qwenSync = qwen.copy(imageApiMode = Settings.MODE_SYNC)
        assertEquals("http://b:9745", qwenSync.endpointFor(ImageProvider.QWEN))
        assertTrue(qwenSync.runsQueued())
        assertEquals(Settings.MODE_SYNC, qwenSync.imageApiMode)
        assertEquals("b:9745 is what the settings screen probes", "http://b:9745", qwen.imageEndpoint)
    }

    @Test
    fun `a job goes to the service chosen at submit time, not the one chosen later`() {
        val atSubmit = Settings(
            imageProvider = ImageProvider.QWEN,
            imageBaseUrl = "http://h3:9742",
            imageQwenBaseUrl = "http://qwen:9745",
        )
        val request = JobRequest(
            mode = JobRequest.MODE_TEXT,
            prompt = "一只橘猫坐在窗台上",
            note = "",
            size = "1024x1024",
            seed = 7L,
            count = 1,
            referenceUris = emptyList(),
            summary = "生成 · 一只橘猫…",
        )

        val fresh = JobRouting.resolve(request, atSubmit)
        assertEquals(ImageProvider.QWEN, fresh.provider)
        assertEquals("http://qwen:9745", fresh.endpoint)
        assertTrue(fresh.queued)

        // Later the user switches to H3. The task's own record still says Qwen and carries its
        // address, so 继续取回 asks that queue: polling H3 for a task id it never issued is how
        // a finished picture was reported as lost.
        val switched = atSubmit.copy(imageProvider = ImageProvider.H3)
        val resume = JobRouting.resolve(
            request.copy(resumeRemoteId = "job-7"),
            switched,
            storedProvider = ImageProvider.QWEN,
            storedEndpoint = "http://qwen:9745",
        )
        assertEquals(ImageProvider.QWEN, resume.provider)
        assertEquals("http://qwen:9745", resume.endpoint)
        assertTrue("only a queue hands out a task id", resume.queued)
    }

    @Test
    fun `a request that carries its own address wins over the settings`() {
        val settings = Settings(imageProvider = ImageProvider.H3, imageBaseUrl = "http://new:9742")
        val request = JobRequest(
            mode = JobRequest.MODE_TEXT,
            prompt = "x",
            note = "",
            size = "1024x1024",
            seed = 1L,
            count = 1,
            referenceUris = emptyList(),
            summary = "",
            provider = ImageProvider.H3,
            endpoint = "http://old:9742/",
        )

        val target = JobRouting.resolve(request, settings)

        assertEquals("http://old:9742", target.endpoint)
        assertEquals(ImageProvider.H3, target.provider)
    }

    // ---- favourites

    @Test
    fun `favourites cap at ten and reject duplicates`() {
        val store = FavoriteStore(temp.newFolder("fav"))
        for (i in 1..FavoriteStore.MAX) {
            assertEquals(
                FavoriteSave.ADDED,
                // The 2.3 signature: title first, then the wording and the service it is for.
                store.save(title = "名字 $i", text = "提示词 $i", provider = ImageProvider.H3).outcome,
            )
        }
        val extra = store.save(title = "名字 11", text = "第六条", provider = ImageProvider.H3)
        assertEquals(
            "the one past the cap must be refused, not silently dropped",
            FavoriteSave.FULL,
            extra.outcome,
        )
        assertEquals(FavoriteStore.MAX, store.load().size)

        // The same text again does not add a second entry, and an entry that already has a
        // name is left alone.
        assertEquals(
            FavoriteSave.ALREADY,
            store.save(title = "另一个名字", text = "提示词 3", provider = ImageProvider.H3).outcome,
        )
        assertEquals(FavoriteStore.MAX, store.load().size)

        assertEquals(FavoriteStore.MAX - 1, store.remove("提示词 3").size)
    }

    // ---- job request

    @Test
    fun `job request survives the intent round trip`() {
        val request = JobRequest(
            mode = JobRequest.MODE_EDIT,
            prompt = "把背景换成海边日落；其余不变。",
            note = "海边日落",
            size = "1024x1024",
            seed = 42L,
            count = 1,
            referenceUris = listOf("content://media/1"),
            summary = "精修 · 把背景换成海边日落…",
            scenario = ResultScenario.RETOUCH,
            refRoles = listOf("subject"),
            // Which service and which address travel with the request: the background service
            // is a different process, and losing these here is losing the job's home queue.
            provider = ImageProvider.QWEN,
            endpoint = "http://100.99.63.62:9745",
        )
        val restored = JobRequest.fromJson(request.toJson())
        assertNotNull(restored)
        assertEquals(request, restored)
        assertNull(JobRequest.fromJson("nonsense"))
    }

    @Test
    fun `a request written before the choice existed reads as no service at all`() {
        // Empty, not H3: the service then reads the record or the settings once and writes the
        // answer down, instead of this layer guessing on behalf of a job it knows nothing about.
        val restored = requireNotNull(
            JobRequest.fromJson(
                """{"mode":"text","prompt":"x","note":"","size":"1024x1024","seed":1,"count":1,"refUris":[],"summary":""}""",
            ),
        )
        assertEquals("", restored.provider)
        assertEquals("", restored.endpoint)
    }

    // ---- gallery

    private fun pngBytes(width: Int = 64, height: Int = 48): ByteArray {
        val bytes = ByteArray(24)
        bytes[0] = 0x89.toByte(); bytes[1] = 0x50; bytes[2] = 0x4E; bytes[3] = 0x47
        fun put(offset: Int, value: Int) {
            bytes[offset] = (value ushr 24).toByte()
            bytes[offset + 1] = (value ushr 16).toByte()
            bytes[offset + 2] = (value ushr 8).toByte()
            bytes[offset + 3] = value.toByte()
        }
        put(16, width)
        put(20, height)
        return bytes
    }

    @Test
    fun `saving an image writes a png and a sidecar`() {
        val dir = temp.newFolder("gallery")
        val store = GalleryStore(dir)
        store.ensureDir()
        val item = store.save(
            baseName = "20261122-101010-7",
            pngBytes = pngBytes(1024, 768),
            prompt = "一条指令",
            note = "备注",
            seed = 7L,
            width = 1024,
            height = 768,
            seconds = 220.0,
            revisedPrompt = "模型改写",
            referenceBytes = listOf(pngBytes()),
            keepReferenceCopies = true,
            isEditResult = true,
            scenario = ResultScenario.RETOUCH,
            refRoles = listOf("subject"),
        )
        assertTrue(File(dir, item.name).isFile)
        assertTrue(File(dir, "20261122-101010-7.json").isFile)
        assertEquals(1, item.refFiles.size)
        assertTrue(File(dir, item.refFiles[0]).isFile)

        val listed = store.list(archived = false)
        assertEquals(1, listed.size)
        assertEquals("备注", listed[0].note)
        assertEquals(1024, listed[0].width)
        assertEquals("the sidecar keeps which mode made it", ResultScenario.RETOUCH, listed[0].scenario)
        assertEquals("and the job each copy was given", listOf("subject"), listed[0].refRoles)
        assertEquals(220.0, listed[0].seconds, 0.001)
    }

    @Test
    fun `archiving hides a result without touching the file`() {
        val dir = temp.newFolder("archive")
        val store = GalleryStore(dir).also { it.ensureDir() }
        val item = store.save(
            "x-1", pngBytes(), "p", "", 1L, 64, 48, 10.0, "", emptyList(), keepReferenceCopies = false,
        )
        store.setArchived(item.name, true)

        assertEquals(0, store.list(archived = false).size)
        assertEquals(1, store.list(archived = true).size)
        assertEquals(0 to 1, store.counts())
        assertTrue("archiving must not delete the image", File(dir, item.name).isFile)

        store.setArchived(item.name, false)
        assertEquals(1, store.list(archived = false).size)
        assertEquals(1 to 0, store.counts())
    }

    @Test
    fun `deleting a result removes the image, the sidecar and the reference copies`() {
        val dir = temp.newFolder("delete")
        val store = GalleryStore(dir).also { it.ensureDir() }
        val item = store.save(
            "y-2", pngBytes(), "p", "", 2L, 64, 48, 10.0, "", listOf(pngBytes()), keepReferenceCopies = true,
        )
        assertTrue(store.delete(item.name))
        assertFalse(File(dir, item.name).exists())
        assertFalse(File(dir, "y-2.json").exists())
        assertFalse(File(dir, item.refFiles.first()).exists())
        assertEquals(0, store.list(archived = false).size)
    }

    @Test
    fun `favorites file is never mistaken for a result`() {
        val dir = temp.newFolder("mixed")
        val store = GalleryStore(dir).also { it.ensureDir() }
        store.save("z-3", pngBytes(), "p", "", 3L, 64, 48, 1.0, "", emptyList(), keepReferenceCopies = false)
        FavoriteStore(dir).save(title = "名字", text = "一条常用提示词", mode = "text2image", provider = "h3")
        assertEquals(1, store.list(archived = false).size)
    }

    @Test
    fun `two results finishing in the same second both survive`() {
        // The name comes from the clock and the seed, so a second save can land on a name the
        // first one already took. Overwriting was the old behaviour: the earlier image and its
        // record disappeared without anything reporting an error.
        val dir = temp.newFolder("same-name")
        val store = GalleryStore(dir).also { it.ensureDir() }

        val first = store.save("same-name", pngBytes(), "第一张", "", 7L, 64, 48, 1.0, "", listOf(pngBytes()), keepReferenceCopies = true)
        val second = store.save("same-name", pngBytes(), "第二张", "", 7L, 64, 48, 1.0, "", listOf(pngBytes()), keepReferenceCopies = true)

        assertNotEquals("the second must not reuse the first name", first.name, second.name)
        assertEquals(2, store.list(archived = false).size)
        assertEquals("第一张", requireNotNull(store.find(first.name)).prompt)
        assertEquals("第二张", requireNotNull(store.find(second.name)).prompt)
        assertTrue("the first picture's reference copy is still there", File(dir, first.refFiles.first()).isFile)
    }

    @Test
    fun `png size is read from the header`() {
        assertEquals(1024 to 768, GalleryStore.pngSize(pngBytes(1024, 768)))
        assertEquals(0 to 0, GalleryStore.pngSize(ByteArray(4)))
    }

    // ---- which service a result / task belongs to

    @Test
    fun `a result remembers which service made it and the size the service reported`() {
        val dir = temp.newFolder("provider-gallery")
        val store = GalleryStore(dir).also { it.ensureDir() }
        val item = store.save(
            "q-1", pngBytes(1024, 1024), "一只橘猫", "", 5L, 1024, 1024, 30.0, "",
            emptyList(),
            keepReferenceCopies = false,
            provider = ImageProvider.QWEN,
            actualSize = "1024x1024",
        )

        assertEquals(ImageProvider.QWEN, item.provider)
        // Read back from disk: 按这张重做 and the viewer only ever see the sidecar.
        val reloaded = requireNotNull(GalleryStore(dir).find(item.name))
        assertEquals(ImageProvider.QWEN, reloaded.provider)
        assertEquals("1024x1024", reloaded.actualSize)
    }

    @Test
    fun `a picture saved before the choice existed belongs to H3 and reports no size`() {
        val dir = temp.newFolder("old-gallery")
        val store = GalleryStore(dir).also { it.ensureDir() }
        val item = store.save(
            "old-1", pngBytes(), "p", "", 1L, 64, 48, 1.0, "", emptyList(), keepReferenceCopies = false,
        )
        // Stand in for a sidecar written by the previous build: the two new keys are absent.
        val sidecar = File(dir, "old-1.json")
        val stripped = JSONObject(sidecar.readText()).apply {
            remove("provider")
            remove("actualSize")
        }
        sidecar.writeText(stripped.toString())

        val reloaded = requireNotNull(GalleryStore(dir).find(item.name))
        assertEquals(ImageProvider.H3, reloaded.provider)
        assertEquals("nothing reported the size, so nothing is claimed", "", reloaded.actualSize)
        assertEquals("the measured size is unaffected", "64×48", reloaded.displaySize)
    }

    @Test
    fun `a task record keeps its service, address and reported size across a restart`() {
        val dir = temp.newFolder("task-provider")
        TaskStore(dir).upsert(
            TaskRecord(
                id = "t-1",
                createdAt = 1L,
                updatedAt = 1L,
                status = TaskRecord.STATUS_RUNNING,
                provider = ImageProvider.QWEN,
                endpoint = "http://qwen:9745",
                actualSize = "1024x1024",
                // Qwen answers `null`; it must not come back as 0 after a restart.
                percent = null,
            ),
        )

        val reloaded = requireNotNull(TaskStore(dir).find("t-1"))
        assertEquals(ImageProvider.QWEN, reloaded.provider)
        assertEquals("http://qwen:9745", reloaded.endpoint)
        assertEquals("1024x1024", reloaded.actualSize)
        assertNull("no percentage is not zero per cent", reloaded.percent)
    }

    @Test
    fun `a record written before the choice existed reads as H3`() {
        val dir = temp.newFolder("old-task")
        File(dir, "t-old.json").writeText(
            JSONObject()
                .put("id", "t-old")
                .put("createdAt", 1L)
                .put("updatedAt", 1L)
                .put("status", TaskRecord.STATUS_DONE)
                .toString(),
        )

        val old = requireNotNull(TaskStore(dir).find("t-old"))
        assertEquals(ImageProvider.H3, old.provider)
        assertEquals("", old.endpoint)
        assertEquals("", old.actualSize)
    }

    @Test
    fun `a pending file keeps the service and address it was submitted to`() {
        val dir = temp.newFolder("pending-provider")
        val job = PendingJob(
            id = "t-9",
            remoteId = "job-9",
            summary = "生成 · 一只橘猫…",
            expected = 1,
            startedAt = 1L,
            prompt = "一只橘猫坐在窗台上",
            note = "",
            size = "1024x1024",
            seed = 9L,
            isEdit = false,
            idempotencyKey = "glow-9",
            provider = ImageProvider.QWEN,
            endpoint = "http://qwen:9745",
        )

        assertTrue(PendingJobStore(dir).save(job))
        // A new store object stands in for the next process: only the file carries over.
        val reloaded = requireNotNull(PendingJobStore(dir).find("t-9"))
        assertEquals(ImageProvider.QWEN, reloaded.provider)
        assertEquals("http://qwen:9745", reloaded.endpoint)
    }

    @Test
    fun `a pending file written before the choice existed reads as H3`() {
        val dir = temp.newFolder("old-pending")
        File(dir, "pending").mkdirs()
        File(dir, "pending/t-1.json").writeText(
            """{"id":"t-1","remoteId":"job-1","summary":"生成 · 旧任务","expected":1,"startedAt":5,
               "prompt":"p","note":"n","size":"1024x1024","seed":1,"isEdit":false,
               "idempotencyKey":"k","referenceUris":[],"scenario":"text","refRoles":[]}""",
        )

        val old = requireNotNull(PendingJobStore(dir).find("t-1"))
        assertEquals(ImageProvider.H3, old.provider)
        assertEquals("", old.endpoint)
    }
}
