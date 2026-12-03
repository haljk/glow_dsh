/**
 * Host-side guards for the Glow plugin: the promises it makes about its own
 * files and about the gallery.
 *
 *   1. 删除只认图片 — `/delete` refuses anything that is not a `.png`, so the
 *      favourites file (or any other sidecar) cannot be removed by asking nicely.
 *   2. 删一张就删干净 — deleting a result also removes its sidecar and every
 *      reference copy listed in it, and only a same-origin request may try.
 *   3. 一张图只入库一次 — a batch collected twice (the picture is saved, then the
 *      run breaks before the task is recorded as finished) reuses what is already
 *      on disk instead of downloading and writing the same picture again.
 *   4. 参考图的用途跟着结果走 — the role each reference was given is written into
 *      the sidecar and comes back with the gallery row, so "redo with these
 *      settings" can put the photos back with the job they had. A result without
 *      references has no such field at all.
 *   5. 提交阶段有总预算 — a task that cannot reach the queue fails in about 30 秒
 *      instead of six minutes, says why, and keeps its request so the very same
 *      body can be sent again with one click, under the same Idempotency-Key.
 *   6. 配置搬家是整体替换 — /config/export hands over one JSON file with a
 *      download name, /config/import replaces both settings.json and
 *      favorites.json on disk, and a file that is refused leaves both files
 *      exactly as they were. No half-imported machine.
 *
 * A fake image service, a throwaway HOME and a throwaway output directory are
 * used throughout, so nothing here touches the user's real settings, gallery or
 * a real model host:
 *
 *   node tools/check-host-guards.mjs
 *
 * Exits non-zero when any assertion fails.
 */

import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

// Fast loop: the queue is polled on a timer, and a check should not sit through
// the production interval. Nothing here needs a small value for
// GLOW_STATUS_FAILURES, so that knob is left alone.
process.env.GLOW_POLL_MS = '100'
// The submit phase is 30 s long in production; here it is 1.5 s, so "an
// unreachable queue gives up on time" is a real-time check that still runs in
// seconds. The retry backoff is second-scale, so three tries fit inside it.
process.env.GLOW_SUBMIT_BUDGET_MS = '1500'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'glow-guards-home-'))
process.env.USERPROFILE = home
process.env.HOME = home

const { apply } = await import(new URL('../index.js', import.meta.url).href)

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG.split(',')[1], 'base64')

/**
 * Every submit gets this same task id. That is what makes "the same batch is
 * collected twice" reachable from the outside: the second job finds the first
 * job's pictures already on disk, exactly like a retry after a late failure.
 */
const TASK_ID = 'task-shared-1'

/**
 * An edit is one picture, so it gets its own task id and a single result: the
 * shared id above exists to make a two-slot batch reachable from the outside.
 */
const EDIT_TASK_ID = 'task-edit-1'

let serviceUrl = ''
let downloads = 0
// 每次取图请求的地址都记下来：计数器会被在飞的那次请求干扰，地址表不会。
const downloadLog = []

/**
 * 第 3 节用的仪器：插件第一次取 `result-2.png` 是第一轮，第二次来取就说明它
 * 正在重试。重试是**插件自己的节奏**（轮询间隔），测试端没法准确掐住那一刻，
 * 所以把「撤掉阻断 + 拍下重试前的取图日志与已写下的图」放在这一次请求里做：
 * 请求到达 → 撤阻断 → 返回图片 → 插件接着落盘。顺序由 HTTP 请求本身保证，
 * 不再依赖「3 秒阻断窗口」和轮询时机这种会飘的东西。
 */
let onRetryFetch = null
const retrySnapshots = []

const result2Count = () => downloadLog.filter((url) => /\/result-2\.png$/.test(url)).length

/**
 * Every POST this service received, in order, with the Idempotency-Key it
 * carried. A retry is only safe while that key stays the same, so the check has
 * to see what actually left the plugin.
 */
const submits = []

const service = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const url = req.url || ''
    if (req.method === 'POST') {
      submits.push({ path: url, key: String(req.headers['idempotency-key'] || '') })
    }

    if (req.method === 'GET' && /\/result(-2)?\.png$/.test(url)) {
      if (typeof onRetryFetch === 'function' && /\/result-2\.png$/.test(url) && result2Count() === 1) {
        const hook = onRetryFetch
        onRetryFetch = null
        retrySnapshots.push(hook())
      }
      downloads += 1
      downloadLog.push(url)
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG_BYTES.length })
      res.end(PNG_BYTES)
      return
    }

    if (req.method === 'GET' && url.includes(EDIT_TASK_ID)) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: EDIT_TASK_ID,
          status: 'succeeded',
          seconds: 3,
          data: [{ url: `${serviceUrl}/v1/images/jobs/${EDIT_TASK_ID}/result.png`, seed: 21 }],
        }),
      )
      return
    }

    if (req.method === 'GET' && /\/v1\/images\/jobs\//.test(url)) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: TASK_ID,
          status: 'succeeded',
          seconds: 4,
          // No `index` on purpose: the plugin has to fall back to the position
          // in the batch, which is the shape a plain service reply comes in.
          data: [
            { url: `${serviceUrl}/v1/images/jobs/${TASK_ID}/result.png`, seed: 11 },
            { url: `${serviceUrl}/v1/images/jobs/${TASK_ID}/result-2.png`, seed: 12 },
          ],
        }),
      )
      return
    }

    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', ok: true, allow_4k: false }))
      return
    }

    if (req.method === 'POST' && /\/v1\/images\/jobs\/edits$/.test(url)) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: EDIT_TASK_ID, status: 'queued' }))
      return
    }

    if (req.method === 'POST' && /\/v1\/images\/edits$/.test(url)) {
      // The blocking service hands the picture back in the reply itself.
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ b64_json: PNG_BYTES.toString('base64'), seed: 22, seconds: 3 }] }))
      return
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: TASK_ID, status: 'queued' }))
  })
})
await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve))
serviceUrl = `http://127.0.0.1:${service.address().port}`

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'glow-guards-out-'))

let handler = null
apply(
  {
    effect(fn) {
      const cleanup = fn()
      return typeof cleanup === 'function' ? cleanup : () => {}
    },
    webServer: {
      register(entry) {
        handler = entry.handler
        return () => {}
      },
    },
    logger: () => () => {},
  },
  {
    imageApiMode: 'queue',
    imageBaseUrl: serviceUrl,
    imageSyncBaseUrl: serviceUrl,
    llmBaseUrl: serviceUrl,
    llmModel: 'default_model',
    outputDir: out,
    imageTimeoutMs: 1800000,
    llmTimeoutMs: 180000,
    keepReferenceCopies: true,
  },
)
if (!handler) throw new Error('插件没有注册路由，无法验证')
const server = http.createServer((req, res) => handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const base = `${origin}/api/glow`

/** Same POST shape the page sends: JSON body plus the cross-site header. */
async function call(pathname, body, extraHeaders = {}) {
  const res = await fetch(base + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-glow': '1', ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* reported through the raw text */
  }
  return { status: res.status, json, text }
}

async function waitFor(predicate, ms = 20000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  return null
}

let failed = 0
let passed = 0
function check(name, condition, detail) {
  if (condition) {
    passed++
    return
  }
  failed++
  console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
}

const exists = (name) => fs.existsSync(path.join(out, name))

const pngs = () => fs.readdirSync(out).filter((name) => name.endsWith('.png')).length

/**
 * Finished rows of one queue task, grouped by batch slot. A sidecar is written
 * last, so a png without one is a half-written result and does not count.
 */
function rowsByIndex(remoteId) {
  const rows = new Map()
  for (const name of fs.readdirSync(out)) {
    if (!name.endsWith('.json') || name === 'favorites.json') continue
    let meta
    try {
      meta = JSON.parse(fs.readFileSync(path.join(out, name), 'utf8'))
    } catch {
      continue
    }
    if (!meta || meta.queueJobId !== remoteId) continue
    const list = rows.get(meta.queueIndex) || []
    list.push(meta)
    rows.set(meta.queueIndex, list)
  }
  return rows
}

/** The sidecar of one result, exactly as the gallery reads it. */
function sidecarOf(name) {
  if (!name) return null
  try {
    return JSON.parse(fs.readFileSync(path.join(out, String(name).replace(/\.png$/, '.json')), 'utf8'))
  } catch {
    return null
  }
}

/** Same stamp the plugin puts in front of a result name: YYYYMMDD-HHMMSS. */
function stampAt(ms) {
  const at = new Date(ms)
  const pad = (value) => String(value).padStart(2, '0')
  return (
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
    `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
  )
}

/**
 * Block the sidecar write of one batch slot by putting a directory where its
 * `.json` should go: the picture is written, the write fails right after it, and
 * the task stays in flight for a retry. That is the "saved, then the rest of the
 * run broke" state, reached from the outside without patching the plugin.
 *
 * The window is deliberately much wider than the attempt itself (a couple of
 * minutes rather than a few seconds): its *length* must never be part of the
 * reasoning, because a busy machine can take longer than a narrow window and
 * then the first attempt would simply succeed. It is the caller that takes the
 * block away — at the moment the plugin comes back for the missing picture,
 * which is a fact the test can observe instead of a moment it has to guess.
 */
const BLOCK_WINDOW_SECONDS = 120
function blockSidecarWrites(seconds, seed) {
  const made = []
  const now = Date.now()
  for (let offset = 0; offset < seconds; offset++) {
    const target = path.join(out, `${stampAt(now + offset * 1000)}-${seed}.json`)
    fs.mkdirSync(target, { recursive: true })
    made.push(target)
  }
  return made
}

async function findJob(id) {
  const res = await call('/jobs')
  const all = [].concat(res.json?.active || [], res.json?.recent || [])
  return all.find((job) => job.id === id) || null
}

async function submitBatch(prompt) {
  const response = await call('/generate', { prompt, size: '1024x1024', n: 2 })
  const id = response.json?.job?.id
  const done = await waitFor(async () => {
    const job = await findJob(id)
    return job && job.status === 'done' ? job : null
  })
  return { response, id, done, items: (done && done.items) || [] }
}

// ======================================================== 1) 删除只认图片

// A real favourites file, so the assertion is about the file the user would
// actually lose rather than an empty stand-in.
const FAVORITES = path.join(out, 'favorites.json')
fs.writeFileSync(
  FAVORITES,
  JSON.stringify(
    { version: 1, items: [{ id: 'p-1', text: '黄昏的窗台', mode: 'text2image', createdAt: Date.now() }] },
    null,
    2,
  ),
  'utf8',
)

let response = await call('/delete', { name: 'favorites.json' })
check('删除收藏文件被拒绝', response.status === 400, `${response.status} ${response.text}`)
check('拒绝时说明是文件名问题', String(response.json?.error || '').includes('非法的文件名'), response.text)
check('收藏文件没有被删掉', fs.existsSync(FAVORITES), 'favorites.json 不见了')
let favoritesKept = null
try {
  favoritesKept = JSON.parse(fs.readFileSync(FAVORITES, 'utf8'))
} catch {
  /* a missing or mangled file is reported by the check below */
}
check(
  '收藏内容仍然完整',
  Boolean(favoritesKept && favoritesKept.items && favoritesKept.items.length === 1),
  'favorites.json 被改写或删掉了',
)

// ==================================================== 2) 删一张图就删干净

const RESULT = '20240101-120000-11.png'
const SIDECAR = '20240101-120000-11.json'
const REF = '20240101-120000-11.ref-1.png'
fs.writeFileSync(path.join(out, RESULT), PNG_BYTES)
fs.writeFileSync(path.join(out, REF), PNG_BYTES)
fs.writeFileSync(
  path.join(out, SIDECAR),
  JSON.stringify({ name: RESULT, mode: 'image2image', note: '换成夜景', refFiles: [REF], createdAt: Date.now() }, null, 2),
  'utf8',
)

response = await call('/delete', { name: RESULT }, { origin: 'http://elsewhere.example' })
check('跨站删除被拒绝', response.status === 403, `${response.status} ${response.text}`)
check('跨站删除什么都没删', exists(RESULT) && exists(SIDECAR) && exists(REF), '有文件被删掉了')

const noHeader = await fetch(`${base}/delete`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: RESULT }),
})
check('缺少 x-glow 的删除被拒绝', noHeader.status === 403, String(noHeader.status))
check('被拒绝的删除没有动文件', exists(RESULT) && exists(SIDECAR) && exists(REF), '有文件被删掉了')

response = await call('/delete', { name: RESULT }, { origin })
check('同源删除一张图返回 200', response.status === 200, `${response.status} ${response.text}`)
const removed = Array.isArray(response.json?.removed) ? response.json.removed : []
check('png 被删掉', !exists(RESULT), '图片还在')
check('旁车被删掉', !exists(SIDECAR), '旁车还在')
check('参考图副本被删掉', !exists(REF), '参考图副本还在')
check(
  '返回值列出被删的三个文件',
  [RESULT, SIDECAR, REF].every((name) => removed.includes(name)),
  JSON.stringify(removed),
)

// ================================================= 3) 同一张图只入库一次

// The second slot's sidecar write is blocked, so the first attempt saves slot 0
// completely and then breaks on slot 1 — the task stays in flight and the batch
// is collected a second time.
//
// 这里的判断全部改成**事件驱动**，不再看阻断窗口有多长、也不猜重试在哪一刻发生：
//   ① 阻断窗口开到 2 分钟，足够宽，第一轮必定失败；
//   ② 插件第二次来取 result-2.png 就算「它开始重试了」——就在那次请求里撤掉阻断、
//      记下此刻的取图日志与已经写下的图（这份快照就是「第一轮的状态」）；
//   ③ 之后等任务变成 done（上限放宽到 60 秒），再断言重试只取、只写了一张。
const BLOCKED_SEED = 12
const blocked = blockSidecarWrites(BLOCK_WINDOW_SECONDS, BLOCKED_SEED)
const attempt = await call('/generate', { prompt: '黄昏的窗台', size: '1024x1024', n: 2 })
check('批量任务被受理', attempt.status === 200, attempt.text)
const jobId = attempt.json?.job?.id
check('拿到任务号', Boolean(jobId), attempt.text)

onRetryFetch = () => {
  const snapshot = {
    // 这一次请求还没记进地址表，所以快照正好停在第一轮的两张图上。
    log: downloadLog.slice(),
    pngs: fs.readdirSync(out).filter((name) => name.endsWith('.png')),
  }
  for (const target of blocked) fs.rmSync(target, { recursive: true, force: true })
  return snapshot
}

const done = await waitFor(async () => {
  const job = await findJob(jobId)
  return job && job.status === 'done' ? job : null
}, 60000)
check('重试之后任务完成', Boolean(done), JSON.stringify(done && done.status))

const retrySnapshot = retrySnapshots[0] || null
check(
  '这一节真的走了「第一轮失败、第二轮补上」这条路（阻断窗口足够宽）',
  Boolean(retrySnapshot),
  `重试取图 ${retrySnapshots.length} 次 / ${JSON.stringify(downloadLog)}`,
)
const firstAttemptLog = (retrySnapshot && retrySnapshot.log) || []
check(
  '第一轮把两张图都下载了',
  firstAttemptLog.length === 2 &&
    firstAttemptLog.some((url) => /\/result\.png$/.test(url)) &&
    firstAttemptLog.some((url) => /\/result-2\.png$/.test(url)),
  JSON.stringify(firstAttemptLog),
)
check(
  '第一轮先写下了缺的那一张的图（只是旁车没写成）',
  Boolean(retrySnapshot) && retrySnapshot.pngs.some((name) => name.endsWith(`-${BLOCKED_SEED}.png`)),
  JSON.stringify((retrySnapshot && retrySnapshot.pngs) || []),
)

const items = (done && done.items) || []
check('重试仍然返回两张可展示的结果', items.length === 2, JSON.stringify(items.map((item) => item.name)))
check(
  '结果项带 fileUrl',
  items.every((item) => /\/file\//.test(String(item.fileUrl))),
  JSON.stringify(items.map((item) => item.fileUrl)),
)

const rows = rowsByIndex(TASK_ID)
check(
  '每张图只有一条完整记录',
  rows.size === 2 && [...rows.values()].every((list) => list.length === 1),
  JSON.stringify([...rows].map(([slot, list]) => [slot, list.map((meta) => meta.name)])),
)
check('第一张图没有重复入库', (rows.get(0) || []).length === 1, JSON.stringify(rows.get(0)))
// 重试期间的取图日志：只该有缺的那一张，result.png 一次都不许再出现。
const retryLog = downloadLog.slice(firstAttemptLog.length)
check(
  '重试只取了缺的那一张',
  retryLog.length === 1 && /result-2\.png$/.test(retryLog[0]),
  JSON.stringify(retryLog),
)
check(
  '重试没有再取已经存好的那一张',
  !retryLog.some((url) => /\/result\.png$/.test(url)),
  JSON.stringify(retryLog),
)
check(
  '重试只补写了缺的那一张',
  pngs() === (retrySnapshot ? retrySnapshot.pngs.length + 1 : -1),
  `png=${pngs()} / 重试前 ${retrySnapshot ? retrySnapshot.pngs.length : '?'}`,
)

const firstRow = (rows.get(0) || [])[0]
check(
  '返回的结果里就有之前存好的那一张',
  Boolean(firstRow) && items.some((item) => item.name === firstRow.name),
  `${firstRow && firstRow.name} / ${JSON.stringify(items.map((item) => item.name))}`,
)
const served = await fetch(`${base}/file/${encodeURIComponent(firstRow && firstRow.name)}`)
check(
  '返回的图片能直接打开',
  served.status === 200 && String(served.headers.get('content-type') || '').startsWith('image/png'),
  `${served.status} ${served.headers.get('content-type')}`,
)

// ========================================= 4) 旧图没有批次号时不误跳过

// A sidecar written before `queueIndex`/`localJobId` existed names the service
// task but neither the slot nor the local task, so it cannot be matched to this
// batch. The old behaviour is kept on purpose — saving one copy too many is
// visible, a picture nobody gets is not.
const LEGACY = '20240101-090000-5.png'
fs.writeFileSync(path.join(out, LEGACY), PNG_BYTES)
fs.writeFileSync(
  path.join(out, '20240101-090000-5.json'),
  JSON.stringify({ name: LEGACY, mode: 'text2image', queueJobId: TASK_ID, createdAt: Date.now() }, null, 2),
  'utf8',
)
const pngsBeforeLegacy = pngs()
const downloadsBeforeLegacy = downloads
const legacyJob = await submitBatch('黄昏的窗台')
check('旧记录在场时任务仍然完成', Boolean(legacyJob.done), JSON.stringify(legacyJob.done && legacyJob.done.status))
check('旧记录不会被当成整批已存', legacyJob.items.length === 2, JSON.stringify(legacyJob.items.length))
check(
  '无法判定批次号时照常再存一次',
  pngs() === pngsBeforeLegacy + 2,
  `png ${pngsBeforeLegacy} → ${pngs()}`,
)
check(
  '无法判定批次号时照常再下载',
  downloads === downloadsBeforeLegacy + 2,
  `downloads ${downloadsBeforeLegacy} → ${downloads}`,
)

// ============================================ 5) 常用提示词要有名字

// The file an older build wrote: no `title` anywhere. Reading it must not
// invent one, and a save must not drop the entry either.
fs.writeFileSync(
  FAVORITES,
  JSON.stringify(
    { version: 1, items: [{ id: 'old-1', text: '旧的一条', mode: 'text2image', createdAt: 1 }] },
    null,
    2,
  ),
  'utf8',
)

const favoritesRaw = () => fs.readFileSync(FAVORITES, 'utf8')
function favoriteItems() {
  try {
    const parsed = JSON.parse(favoritesRaw())
    return Array.isArray(parsed?.items) ? parsed.items : []
  } catch {
    return []
  }
}
const byText = (list, text) => list.find((item) => item.text === text) || null

const rawBeforeGet = favoritesRaw()
response = await call('/favorites')
const oldRead = Array.isArray(response.json?.items) ? response.json.items : []
check('旧条目照常读出', oldRead.length === 1 && oldRead[0].id === 'old-1', JSON.stringify(oldRead))
check(
  '旧条目原样带 text 和 mode',
  oldRead[0]?.text === '旧的一条' && oldRead[0]?.mode === 'text2image',
  JSON.stringify(oldRead[0]),
)
check('旧条目没有被编出一个标题', Boolean(oldRead[0]) && !('title' in oldRead[0]), JSON.stringify(oldRead[0]))
check('读收藏不改写文件', favoritesRaw() === rawBeforeGet, 'favorites.json 被读操作改写了')

const rawBeforeSave = favoritesRaw()
response = await call('/favorites', { text: '夜里的一条', mode: 'text2image' })
check('没有标题存不进去', response.status === 400, `${response.status} ${response.text}`)
check('没有标题时提示起名字', String(response.json?.error || '').includes('先给这条起个名字'), response.text)
check('被拒绝的保存没有改写文件', favoritesRaw() === rawBeforeSave, 'favorites.json 被改写了')
check('被拒绝的保存没有多出条目', favoriteItems().length === 1, String(favoriteItems().length))

response = await call('/favorites', { title: '   ', text: '夜里的一条', mode: 'text2image' })
check('只有空白的标题存不进去', response.status === 400, `${response.status} ${response.text}`)
check('空白标题同样提示起名字', String(response.json?.error || '').includes('先给这条起个名字'), response.text)
check('空白标题没有写进文件', favoriteItems().length === 1, String(favoriteItems().length))

response = await call('/favorites', { title: '夜'.repeat(41), text: '夜里的一条', mode: 'text2image' })
check('超过 40 个字的标题存不进去', response.status === 400, `${response.status} ${response.text}`)
check('超长标题说明最多 40 个字', String(response.json?.error || '').includes('标题最多 40 个字'), response.text)

const TITLE = '黄昏的窗台'
const PROMPT = '黄昏的窗台，暖光，胶片颗粒'
response = await call('/favorites', { title: TITLE, text: PROMPT, mode: 'text2image' })
check('带标题的提示词能存下', response.status === 200, `${response.status} ${response.text}`)
const savedEntry = byText(Array.isArray(response.json?.items) ? response.json.items : [], PROMPT)
check('返回的条目有 id', Boolean(savedEntry?.id), JSON.stringify(savedEntry))
check('返回的条目有标题', savedEntry?.title === TITLE, JSON.stringify(savedEntry))
check('返回的条目有 mode', savedEntry?.mode === 'text2image', JSON.stringify(savedEntry))
const onDisk = byText(favoriteItems(), PROMPT)
check(
  '文件里的条目正好是 id/title/text/mode/createdAt',
  Boolean(onDisk) && Object.keys(onDisk).sort().join(',') === 'createdAt,id,mode,text,title',
  JSON.stringify(onDisk),
)
const oldOnDisk = byText(favoriteItems(), '旧的一条')
check('旧条目在文件里仍然没有标题', Boolean(oldOnDisk) && !('title' in oldOnDisk), JSON.stringify(oldOnDisk))

response = await call('/favorites')
const reread = Array.isArray(response.json?.items) ? response.json.items : []
check('再读一次能读到这条', byText(reread, PROMPT)?.title === TITLE, JSON.stringify(byText(reread, PROMPT)))
check('旧条目还和新条目一起读出', Boolean(byText(reread, '旧的一条')), JSON.stringify(reread))

const countBeforeDuplicate = favoriteItems().length
response = await call('/favorites', { title: '另一个名字', text: PROMPT, mode: 'text2image' })
check('同一句再存一次返回 duplicate', response.json?.duplicate === true, response.text)
check(
  '重复的提示词没有新增条目',
  favoriteItems().length === countBeforeDuplicate,
  `${countBeforeDuplicate} → ${favoriteItems().length}`,
)
check('重复时原来的标题没被改掉', byText(favoriteItems(), PROMPT)?.title === TITLE, JSON.stringify(favoriteItems()))

// A saved prompt from before names existed has no title; typing that same
// wording again with a name is how the user gives it one.
response = await call('/favorites', { title: '补个名字', text: '旧的一条', mode: 'text2image' })
check('给没有标题的旧条目补名字', response.json?.renamed === true, response.text)
check('补名字后文件里有了标题', byText(favoriteItems(), '旧的一条')?.title === '补个名字', JSON.stringify(favoriteItems()))
check('补名字没有新增条目', favoriteItems().length === countBeforeDuplicate, `${countBeforeDuplicate} → ${favoriteItems().length}`)
check('补名字后条目 id 没变', byText(favoriteItems(), '旧的一条')?.id === oldOnDisk?.id, JSON.stringify(byText(favoriteItems(), '旧的一条')))

response = await call('/favorites', { title: '  夜景  ', text: '夜景，霓虹，雨后街道', mode: 'image2image' })
check('标题两边的空白被去掉', byText(favoriteItems(), '夜景，霓虹，雨后街道')?.title === '夜景', response.text)
check(
  'image2image 照旧存下',
  byText(favoriteItems(), '夜景，霓虹，雨后街道')?.mode === 'image2image',
  JSON.stringify(favoriteItems()),
)

const fortyTitle = '夜'.repeat(40)
response = await call('/favorites', { title: fortyTitle, text: '正好四十个字的标题', mode: 'text2image' })
check(
  '正好 40 个字的标题能存下',
  response.status === 200 && byText(favoriteItems(), '正好四十个字的标题')?.title === fortyTitle,
  `${response.status} ${response.text}`,
)

// 上限现在 10 条：一路存到第 10 条，第 11 条才该被拒。
for (let index = 5; index <= 10; index += 1) {
  response = await call('/favorites', { title: `第${index}条`, text: `第${index}条常用`, mode: 'text2image' })
  check(`第 ${index} 条也能存下`, response.status === 200, `${response.status} ${response.text}`)
}
check('十条都在', favoriteItems().length === 10, String(favoriteItems().length))

const rawWhenFull = favoritesRaw()
response = await call('/favorites', { title: '第十一条', text: '第十一条常用', mode: 'text2image' })
check('存满 10 条后再存被拒绝', response.status === 409, `${response.status} ${response.text}`)
check('存满时说明先删一条', String(response.json?.error || '').includes('先删掉一条'), response.text)
check('被拒绝的第十一条没有写进文件', favoritesRaw() === rawWhenFull, 'favorites.json 被改写了')

// ====================================== 6) 参考图的用途跟着结果一起记下

// "按这张的参数重做" has to put the photos back with the job each one had, so
// the row keeps the roles in the order the references were attached.
const ROLE_REFS = [
  { dataUrl: PNG, role: 'subject' },
  { dataUrl: PNG, role: 'background' },
]
const ROLE_PROMPT = '把背景换成雨夜街景'

const queuedEdit = await call('/edit', { prompt: ROLE_PROMPT, refs: ROLE_REFS })
check('队列模式下编辑任务被受理', queuedEdit.status === 200 && Boolean(queuedEdit.json?.job?.id), queuedEdit.text)
const queuedEditJob = await waitFor(async () => {
  const job = await findJob(queuedEdit.json?.job?.id)
  return job && job.status === 'done' ? job : null
}, 20000)
check('队列模式下的编辑任务完成', Boolean(queuedEditJob), JSON.stringify(queuedEditJob && queuedEditJob.status))

const queuedEditMeta = sidecarOf(queuedEditJob?.items?.[0]?.name)
check('队列落库的旁车写下了参考图用途', Array.isArray(queuedEditMeta?.refRoles), JSON.stringify(queuedEditMeta))
check(
  '队列落库的用途与顺序和提交时一致',
  JSON.stringify(queuedEditMeta?.refRoles) === JSON.stringify(['subject', 'background']),
  JSON.stringify(queuedEditMeta?.refRoles),
)
check(
  '用途张数与参考图张数一致',
  queuedEditMeta?.refRoles?.length === 2 && queuedEditMeta?.refFiles?.length === 2,
  JSON.stringify({ roles: queuedEditMeta?.refRoles, files: queuedEditMeta?.refFiles }),
)
check(
  '队列那条确实走的是队列落库',
  queuedEditMeta?.queueJobId === EDIT_TASK_ID,
  JSON.stringify(queuedEditMeta?.queueJobId),
)

// A text-to-image row has no references, so it must not grow the field at all.
const textRows = [...rowsByIndex(TASK_ID).values()].flat()
check(
  '文生图结果的旁车里没有用途字段',
  textRows.length > 0 && textRows.every((meta) => !('refRoles' in meta)),
  JSON.stringify(textRows.map((meta) => meta.name)),
)

const legacySidecar = path.join(out, '20240101-090000-5.json')
const legacyRaw = fs.readFileSync(legacySidecar, 'utf8')

response = await call('/history')
const historyItems = Array.isArray(response.json?.items) ? response.json.items : []
const historyEdit = historyItems.find((item) => item.name === queuedEditMeta?.name)
check(
  '/history 的编辑条目也带上了用途',
  JSON.stringify(historyEdit?.refRoles) === JSON.stringify(['subject', 'background']),
  JSON.stringify(historyEdit),
)
const historyText = historyItems.find((item) => item.name === textRows[0]?.name)
check(
  '/history 的文生图条目不补用途字段',
  Boolean(historyText) && !('refRoles' in historyText),
  JSON.stringify(historyText),
)
const historyLegacy = historyItems.find((item) => item.name === LEGACY)
check(
  '没有用途的旧图照常读出',
  Boolean(historyLegacy) && historyLegacy.mode === 'text2image' && historyLegacy.queueJobId === TASK_ID,
  JSON.stringify(historyLegacy),
)
check('读历史没有改写旧图的旁车', fs.readFileSync(legacySidecar, 'utf8') === legacyRaw, '旧旁车被改写了')

// The direct call is the other way a row is written, and it must remember the
// same list; the panel may be set to either mode.
response = await call('/settings', { imageApiMode: 'sync' })
check(
  '切到直连模式',
  response.status === 200 && response.json?.settings?.imageApiMode === 'sync',
  `${response.status} ${response.text}`,
)

const directEdit = await call('/edit', { prompt: ROLE_PROMPT, refs: ROLE_REFS })
check('直连模式下编辑任务被受理', directEdit.status === 200 && Boolean(directEdit.json?.job?.id), directEdit.text)
const directEditJob = await waitFor(async () => {
  const job = await findJob(directEdit.json?.job?.id)
  return job && job.status === 'done' ? job : null
}, 20000)
check('直连模式下的编辑任务完成', Boolean(directEditJob), JSON.stringify(directEditJob && directEditJob.status))
const directEditMeta = sidecarOf(directEditJob?.items?.[0]?.name)
check(
  '直连落库的旁车写下了同样的用途',
  JSON.stringify(directEditMeta?.refRoles) === JSON.stringify(['subject', 'background']),
  JSON.stringify(directEditMeta?.refRoles),
)
check(
  '直连那条确实走的是直连接口落库',
  directEditMeta?.queueJobId === '',
  JSON.stringify(directEditMeta?.queueJobId),
)

response = await call('/jobs')
const recent = Array.isArray(response.json?.recent) ? response.json.recent : []
check(
  '最近任务列表带着新字段照常返回',
  response.status === 200 && recent.length > 0,
  `${response.status} ${response.text.slice(0, 200)}`,
)
check(
  '刚做完的两条编辑任务都在最近列表里',
  recent.some((job) => job.id === queuedEdit.json?.job?.id) && recent.some((job) => job.id === directEdit.json?.job?.id),
  JSON.stringify(recent.map((job) => job.id)),
)

response = await call(`/jobs/${encodeURIComponent(directEdit.json?.job?.id || '')}`)
check(
  '单张任务查询不因这个字段报错',
  response.status === 200 && response.json?.job?.id === directEdit.json?.job?.id,
  `${response.status} ${response.text.slice(0, 200)}`,
)

// Archiving rewrites one sidecar in place, so it is the per-item read-and-write
// that could quietly drop the new field.
const archivable = directEditMeta?.name
response = await call('/archive', { name: archivable, archived: true })
check(
  '单张归档照常读到这条记录',
  response.status === 200 && response.json?.archived === true,
  `${response.status} ${response.text}`,
)
check(
  '归档后用途没有丢',
  JSON.stringify(sidecarOf(archivable)?.refRoles) === JSON.stringify(['subject', 'background']),
  JSON.stringify(sidecarOf(archivable)),
)
response = await call('/archive', { name: archivable, archived: false })
check(
  '取消归档后用途还在',
  response.status === 200 && JSON.stringify(sidecarOf(archivable)?.refRoles) === JSON.stringify(['subject', 'background']),
  JSON.stringify(sidecarOf(archivable)),
)

// An archived result is not ours to clean up: only the user's own /delete may
// remove it, and nothing else in the plugin touches files in the gallery. Lock
// that in: archive a finished picture, read everything a screen would read, run
// another job to the end, and the archived files must still be there.
response = await call('/archive', { name: archivable, archived: true })
const archivedPng = path.join(out, archivable)
const archivedSidecar = path.join(out, String(archivable).replace(/\.png$/, '.json'))
const archivedRefs = (sidecarOf(archivable)?.refFiles || []).map((ref) => path.join(out, ref))
check('归档的图还在盘上', fs.existsSync(archivedPng) && fs.existsSync(archivedSidecar), archivable)
check(
  '归档时参考图副本也没被顺手删掉',
  archivedRefs.every((file) => fs.existsSync(file)),
  JSON.stringify(archivedRefs),
)

await call('/history?limit=60&archived=0')
await call('/history?limit=200&archived=1')
await call('/jobs')
response = await call('/history?limit=200&archived=1')
check(
  '归档的图仍然在归档列表里读得到',
  (Array.isArray(response.json?.items) ? response.json.items : []).some((item) => item.name === archivable),
  JSON.stringify(response.json?.items?.map((item) => item.name)),
)

// Another item in the same directory gets archived next; that write must not
// sweep away what was already archived.
const neighbour = queuedEditMeta?.name && queuedEditMeta.name !== archivable ? queuedEditMeta.name : ''
if (neighbour) {
  response = await call('/archive', { name: neighbour, archived: true })
  check('归档另一张照常成功', response.status === 200, `${response.status} ${response.text}`)
}
check(
  '归档的图在别的写入之后依然完好',
  fs.existsSync(archivedPng) &&
    archivedRefs.every((file) => fs.existsSync(file)) &&
    sidecarOf(archivable)?.archived === true,
  JSON.stringify(sidecarOf(archivable)),
)

// ============================================ 7) 提交阶段有总预算，失败能重试

/**
 * A port nothing listens on: bound, read, then closed again. A connect there is
 * refused at once — the "服务没起来" case the user actually meets, and the one
 * that used to cost five minutes of silence.
 */
async function closedPort() {
  const probe = http.createServer(() => {})
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  return port
}

const deadBase = `http://127.0.0.1:${await closedPort()}`
response = await call('/settings', { imageApiMode: 'queue', imageBaseUrl: deadBase })
check(
  '把队列地址指到一个没人监听的端口',
  response.status === 200 && response.json?.settings?.imageBaseUrl === deadBase,
  `${response.status} ${response.text}`,
)

const FAILED_PROMPT = '提交失败要能一键重试'
const submitStart = Date.now()
const failing = await call('/generate', { prompt: FAILED_PROMPT, size: '1024x1024', n: 1 })
check('连不上队列时任务照常受理', failing.status === 200 && Boolean(failing.json?.job?.id), failing.text)
const failedId = failing.json?.job?.id || ''
const failedJob = await waitFor(async () => {
  const job = await findJob(failedId)
  return job && job.status === 'failed' ? job : null
}, 35000)
const submitTookMs = Date.now() - submitStart
const failedError = String(failedJob?.error || '')
check('连不上队列时任务很快变成失败', Boolean(failedJob), JSON.stringify(failedJob && failedJob.status))
check('整个提交阶段在 35 秒内结束', submitTookMs <= 35000, `用了 ${Math.round(submitTookMs / 1000)} 秒`)
check('失败文案说清是没提交到队列', failedError.includes('没能提交到队列服务'), failedError)
check(
  '失败文案带出服务原始错误',
  failedError.includes('连不上队列服务') && failedError.includes(deadBase),
  failedError,
)
check('失败文案带出秒数而不是「一直没成功」', /秒/.test(failedError), failedError)
check('提交阶段确实重试过', Number((/试了 (\d+) 次/.exec(failedError) || [])[1]) >= 2, failedError)

const failedDetail = await call(`/jobs/${encodeURIComponent(failedId)}`)
const failedView = failedDetail.json?.job || {}
check('失败任务标记为可重试', failedView.retryable === true, JSON.stringify(failedView.retryable))
check(
  '失败任务仍然带着回填用的参数',
  failedView.request?.prompt === FAILED_PROMPT && failedView.request?.mode === 'text2image',
  JSON.stringify(failedView.request),
)
check('jobView 里没有 submit 字段', !('submit' in failedView), Object.keys(failedView).join(','))
check(
  '返回体里没有 multipart 和请求头',
  !/multipart|idempotency-key/i.test(failedDetail.text),
  failedDetail.text.slice(0, 200),
)
const recentWhileFailed = (await call('/jobs')).json?.recent || []

// The durable record is what survives a restart. It has to carry the user's own
// wording and the roles, or "填回面板" after a restart reopens an empty box; and
// it must never claim to be retryable — the submit body is gone.
const taskRecordPath = path.join(home, '.glow', 'tasks', `${failedId}.json`)
// The record is written off the request path, so give it a moment to land.
await waitFor(() => (fs.existsSync(taskRecordPath) ? true : null), 4000)
let taskRecord = null
try {
  taskRecord = JSON.parse(fs.readFileSync(taskRecordPath, 'utf8'))
} catch {
  taskRecord = null
}
check('失败任务在磁盘上留了记录', Boolean(taskRecord), taskRecordPath)
check(
  '磁盘记录存了用户原话与用途（重启后也能填回）',
  Boolean(taskRecord) &&
    typeof taskRecord.note === 'string' &&
    Array.isArray(taskRecord.roles) &&
    'verbatim' in taskRecord,
  JSON.stringify(taskRecord && { note: taskRecord.note, roles: taskRecord.roles, verbatim: taskRecord.verbatim }),
)

// A text prompt has no wording or roles of its own, so the case that matters is
// an edit that never made it to the queue: its record must carry both, or a
// restart reopens the requirement box empty.
const FAILED_EDIT_NOTE = '把背景换成海边'
const submitEdit = await call('/edit', {
  refs: [{ role: 'subject', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }],
  note: FAILED_EDIT_NOTE,
  presetId: 'bg-replace',
  size: '896x1216',
})
check('编辑任务在连不上时也照常受理', submitEdit.status === 200 && Boolean(submitEdit.json?.job?.id), submitEdit.text)
const failedEditId = submitEdit.json?.job?.id || ''
const failedEditJob = await waitFor(async () => {
  const job = await findJob(failedEditId)
  return job && job.status === 'failed' ? job : null
}, 35000)
check('编辑任务同样在预算内失败', Boolean(failedEditJob), JSON.stringify(failedEditJob && failedEditJob.status))
check(
  '失败编辑的视图里带着要求与用途',
  Boolean(failedEditJob) &&
    failedEditJob.request?.note === FAILED_EDIT_NOTE &&
    JSON.stringify(failedEditJob.request?.roles) === JSON.stringify(['subject']),
  JSON.stringify(failedEditJob && failedEditJob.request),
)
const failedEditRecordPath = path.join(home, '.glow', 'tasks', `${failedEditId}.json`)
await waitFor(() => (fs.existsSync(failedEditRecordPath) ? true : null), 4000)
let failedEditRecord = null
try {
  failedEditRecord = JSON.parse(fs.readFileSync(failedEditRecordPath, 'utf8'))
} catch {
  failedEditRecord = null
}
check(
  '失败编辑的磁盘记录存下了原话与用途',
  Boolean(failedEditRecord) &&
    failedEditRecord.note === FAILED_EDIT_NOTE &&
    JSON.stringify(failedEditRecord.roles) === JSON.stringify(['subject']) &&
    failedEditRecord.verbatim === false,
  JSON.stringify(failedEditRecord && { note: failedEditRecord.note, roles: failedEditRecord.roles }),
)
check(
  '失败的记录留在最近列表里',
  recentWhileFailed.some((job) => job.id === failedId),
  JSON.stringify(recentWhileFailed.map((job) => job.id)),
)

// The queue comes back. A retry must now send the very same request again, and
// it must do so under the key the failed task was built with.
response = await call('/settings', { imageBaseUrl: serviceUrl })
check(
  '队列地址恢复',
  response.status === 200 && response.json?.settings?.imageBaseUrl === serviceUrl,
  `${response.status} ${response.text}`,
)
const retryKey = `glow-${failedId}`
const submitsBeforeRetry = submits.length
response = await call('/jobs/retry', { id: failedId })
const retriedId = response.json?.job?.id || ''
check('队列恢复后可以重试', response.status === 200 && Boolean(retriedId), `${response.status} ${response.text}`)
check('重试返回新的任务号', Boolean(retriedId) && retriedId !== failedId, `${failedId} → ${retriedId}`)
check(
  '重试任务回到排队或进行中',
  response.json?.job?.status === 'queued' || response.json?.job?.status === 'running',
  String(response.json?.job?.status),
)
check('重试任务带着原来的参数', response.json?.job?.request?.prompt === FAILED_PROMPT, JSON.stringify(response.json?.job?.request))

const retrySubmits = await waitFor(() => {
  const hits = submits.slice(submitsBeforeRetry).filter((entry) => entry.key === retryKey)
  return hits.length >= 1 ? hits : null
}, 20000)
check('重试把原来的提交又发了一次', Array.isArray(retrySubmits), JSON.stringify(submits.slice(submitsBeforeRetry)))
check(
  '重试用的是原来的 Idempotency-Key',
  Array.isArray(retrySubmits) && retrySubmits.every((entry) => entry.key === retryKey),
  JSON.stringify((retrySubmits || []).map((entry) => entry.key)),
)
const recentAfterRetry = (await call('/jobs')).json?.recent || []
const activeAfterRetry = (await call('/jobs')).json?.active || []
check(
  '重试之后原失败记录还在最近列表里',
  recentAfterRetry.some((job) => job.id === failedId),
  JSON.stringify(recentAfterRetry.map((job) => job.id)),
)
check(
  '重试任务自己也在列表里',
  recentAfterRetry.some((job) => job.id === retriedId) || activeAfterRetry.some((job) => job.id === retriedId),
  JSON.stringify([...recentAfterRetry, ...activeAfterRetry].map((job) => job.id)),
)

// Asking again must not turn into a second request on the service: one key is
// one task over there. This fake service answers every submit with the same task
// id on purpose (the "same batch collected twice" check above needs that), so how
// many pictures a duplicated submit would produce cannot be counted here — the
// key is what decides it, and it stays the same.
response = await call('/jobs/retry', { id: failedId })
const retriedAgainId = response.json?.job?.id || ''
check('再重试一次同样被受理', response.status === 200 && Boolean(retriedAgainId), `${response.status} ${response.text}`)
check(
  '两次重试是各自的本地任务号',
  Boolean(retriedAgainId) && retriedAgainId !== retriedId && retriedAgainId !== failedId,
  `${retriedId} / ${retriedAgainId}`,
)
const bothRetries = await waitFor(() => {
  const hits = submits.slice(submitsBeforeRetry).filter((entry) => entry.key === retryKey)
  return hits.length >= 2 ? hits : null
}, 20000)
check('两次重试都提交了', Array.isArray(bothRetries), JSON.stringify(submits.slice(submitsBeforeRetry)))
check(
  '两次提交带的是同一个 Idempotency-Key',
  Array.isArray(bothRetries) && bothRetries.length === 2,
  JSON.stringify((bothRetries || []).map((entry) => entry.key)),
)
check(
  '没有为第二次重试另造一个 key',
  Array.isArray(bothRetries) && bothRetries.every((entry) => entry.key === retryKey),
  JSON.stringify((bothRetries || []).map((entry) => entry.key)),
)

response = await call('/jobs/retry', { id: 'job-does-not-exist' })
check('重试不存在的任务返回 404', response.status === 404, `${response.status} ${response.text}`)
check('404 说清找不到这个任务', String(response.json?.error || '').includes('找不到这个任务'), response.text)

// A finished task has nothing left to send: retrying it must not be offered.
const doneView = await findJob(jobId)
check('做完的任务不标记为可重试', doneView?.retryable === false, JSON.stringify(doneView?.retryable))
response = await call('/jobs/retry', { id: jobId })
check('重试已完成的任务返回 409', response.status === 409, `${response.status} ${response.text}`)
check('409 说明可以填回面板再提交', String(response.json?.error || '').includes('填回面板'), response.text)

// ==================================== 8) 五个预设与五格模板要走完整条链路

/**
 * The panel draws its buttons and its one input box straight from /presets, so
 * the route has to carry the business fields, not just an id. And a retired
 * preset id — an old work being redone — must not turn into a 500.
 */
const presetResponse = await call('/presets')
const presetRows = Array.isArray(presetResponse.json?.presets) ? presetResponse.json.presets : []
check('预设收敛成五个', presetRows.length === 5, JSON.stringify(presetRows.map((row) => row.id)))
check(
  '五个预设就是这五件事',
  JSON.stringify(presetRows.map((row) => row.id)) ===
    JSON.stringify(['bg-replace', 'outfit-replace', 'clean-up', 'restore', 'to-real']),
  JSON.stringify(presetRows.map((row) => row.id)),
)
check(
  '每个预设都带输入框标题与提示语',
  presetRows.every((row) => Boolean(row.focusLabel) && Boolean(row.focusPlaceholder)),
  JSON.stringify(presetRows.map((row) => row.focusLabel)),
)
check(
  '每个预设都带说明、注意事项与引用图要求',
  presetRows.every(
    (row) => Boolean(row.summary) && Boolean(row.caution) && Array.isArray(row.needs) && Array.isArray(row.optional),
  ),
  JSON.stringify(presetRows.map((row) => row.summary)),
)
const bgRow = presetRows.find((row) => row.id === 'bg-replace') || {}
check(
  '换背景的四个选项原样给到界面',
  JSON.stringify((bgRow.choices || []).map((choice) => choice.id)) ===
    JSON.stringify(['describe', 'photo', 'solid', 'id-photo']),
  JSON.stringify(bgRow.choices),
)
check(
  '换背景的每个选项都有中文标签',
  (bgRow.choices || []).length === 4 && (bgRow.choices || []).every((choice) => /[\u4e00-\u9fa5]/.test(choice.label)),
  JSON.stringify((bgRow.choices || []).map((choice) => choice.label)),
)
check(
  '界面拿不到拼提示词用的内部文字',
  Boolean(bgRow.id) && !('variants' in bgRow) && !('action' in bgRow) && !('instruction' in bgRow),
  Object.keys(bgRow).join(','),
)

// 旧的预设 id：映射到新预设，或按普通编辑处理，两种都不能 500
response = await call('/preview', {
  refs: [{ role: 'subject' }],
  presetId: 'cutout-white',
  note: '换个干净底',
})
check('旧的抠图预设仍能预览', response.status === 200, `${response.status} ${response.text}`)
check(
  '旧的抠图预设映射到纯色底',
  String(response.json?.prompt || '').includes('单色背景'),
  String(response.json?.prompt).slice(0, 80),
)
response = await call('/preview', { refs: [{ role: 'subject' }], presetId: 'id-photo', note: '换个证件照底' })
check(
  '旧的证件照预设映射到证件照底',
  response.status === 200 && String(response.json?.prompt || '').includes('证件照'),
  String(response.json?.prompt).slice(0, 80),
)
response = await call('/preview', { refs: [{ role: 'subject' }], presetId: 'expression', note: '笑得自然一点' })
check('撤掉的旧预设预览不报错', response.status === 200, `${response.status} ${response.text}`)
check('撤掉的旧预设按普通编辑处理', response.json?.presetId === '', JSON.stringify(response.json?.presetId))

// 多图：两张图各有用途、那句说明留空，是正常请求——照片的用途本身就是指令。
// 反例：只有一张「主体」图、既没处理方式也没说明，那才是真的没内容可做。
const combineBare = await call('/edit', {
  refs: [
    { role: 'subject', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
    { role: 'scene', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
  ],
  size: '1024x1024',
})
check('多图说明留空也受理', combineBare.status === 200 && Boolean(combineBare.json?.job?.id), combineBare.text)
check(
  '多图留空时按用途拼出职责句',
  String(combineBare.json?.job?.request?.prompt || '').includes('构图与机位参考'),
  String(combineBare.json?.job?.request?.prompt).slice(0, 160),
)
const subjectOnly = await call('/edit', {
  refs: [{ role: 'subject', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }],
  size: '1024x1024',
})
check('只有主体图、又没说明时才拒', subjectOnly.status === 400, `${subjectOnly.status} ${subjectOnly.text}`)
check(
  '拒绝时给出的正是「请说明想改什么」',
  String(subjectOnly.json?.error || '').includes('请说明想改什么'),
  subjectOnly.text,
)

const retiredEdit = await call('/edit', {
  refs: [{ role: 'subject', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }],
  presetId: 'hair-change',
  note: '把刘海剪短一点',
  size: '896x1216',
})
check('撤掉的旧预设提交也照常受理', retiredEdit.status === 200 && Boolean(retiredEdit.json?.job?.id), retiredEdit.text)
check(
  '旧预设提交时按普通编辑记参数',
  retiredEdit.json?.job?.request?.presetId === '' && retiredEdit.json?.job?.request?.note === '把刘海剪短一点',
  JSON.stringify(retiredEdit.json?.job?.request),
)
check(
  '旧预设拼出的提示词里没有预设主句',
  String(retiredEdit.json?.job?.request?.prompt || '').includes('另外，把刘海剪短一点'),
  String(retiredEdit.json?.job?.request?.prompt).slice(-80),
)

// 变体与「缺的那张图用文字顶上」都要记进任务，否则重做时用户还得重新想一遍
const variantEdit = await call('/edit', {
  refs: [
    { role: 'subject', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
    { role: 'background', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
  ],
  presetId: 'bg-replace',
  variant: 'solid',
  missing: { action: '双手插兜站着', place: '', person: '' },
  size: '896x1216',
})
check('选了哪种底也记进任务', variantEdit.json?.job?.request?.variant === 'solid', variantEdit.text)
check(
  '缺参考图的文字也记进任务',
  variantEdit.json?.job?.request?.missing?.action === '双手插兜站着',
  JSON.stringify(variantEdit.json?.job?.request?.missing),
)
check(
  '空着的文字不进记录',
  variantEdit.json?.job?.request?.missing && !('place' in variantEdit.json.job.request.missing),
  JSON.stringify(variantEdit.json?.job?.request?.missing),
)
check(
  '选的底真的进了提示词',
  String(variantEdit.json?.job?.request?.prompt || '').includes('单色背景'),
  String(variantEdit.json?.job?.request?.prompt).slice(0, 80),
)

// 五格模板：给了模板就由宿主拼提示词，prompt 也在时以模板为准
response = await call('/preview', {
  template: {
    hero: '一只橘猫',
    look: '橘色短毛',
    scene: '午后的木桌上',
    mood: '温暖',
    text: '春日限定',
  },
})
const previewTemplate = String(response.json?.prompt || '')
check('预览也能拼五格模板', response.status === 200 && previewTemplate.includes('画面主体：一只橘猫。'), response.text)
check('模板预览带上了逐字引号', previewTemplate.includes('‘春日限定’'), previewTemplate)
check(
  '模板预览收在不含文字句上',
  previewTemplate.endsWith('画面不含任何文字、字母、数字与水印。') ||
    previewTemplate.includes('除此以外画面不含任何文字、字母与数字。'),
  previewTemplate.slice(-40),
)
check('模板预览标记成文生图', response.json?.mode === 'text2image', String(response.json?.mode))

response = await call('/generate', {
  template: { hero: '一只橘猫', look: '橘色短毛', scene: '午后的木桌上', mood: '温暖', text: '' },
  size: '1024x1024',
  n: 1,
})
const templatePrompt = String(response.json?.job?.request?.prompt || '')
check('给了五格模板就由宿主拼提示词', response.status === 200 && templatePrompt.includes('画面主体：一只橘猫。'), response.text)
check('模板拼出的提示词写了场景', templatePrompt.includes('场景：午后的木桌上。'), templatePrompt)
check('没填文字时写不含任何文字', templatePrompt.includes('画面不含任何文字、字母、数字与水印。'), templatePrompt)
check('模板拼出的提示词不带引号文字块', !templatePrompt.includes('画面文字逐字为'), templatePrompt)

response = await call('/generate', {
  prompt: '用户自己写的旧提示词',
  template: { hero: '一只橘猫', look: '', scene: '', mood: '', text: '' },
  size: '1024x1024',
  n: 1,
})
const bothPrompt = String(response.json?.job?.request?.prompt || '')
check('prompt 与 template 同给时以模板为准', response.status === 200 && bothPrompt.includes('画面主体：一只橘猫。'), response.text)
check('模板优先时用户提示词不再出现', !bothPrompt.includes('用户自己写的旧提示词'), bothPrompt)
check('模板优先时也不报错', response.status === 200, `${response.status} ${response.text}`)

response = await call('/generate', { size: '1024x1024' })
check('既没提示词也没模板时仍然拒绝', response.status === 400, `${response.status} ${response.text}`)

// 缺参考图走文字兜底：这条路必须通到 HTTP 接口，而不是只在函数里成立
response = await call('/preview', {
  refs: [{ role: 'subject' }],
  missing: { place: '雨夜街口' },
})
check('缺背景图时预览不报错', response.status === 200, `${response.status} ${response.text}`)
check('缺背景图时预览带上了场景文字', String(response.json?.prompt || '').includes('场景按文字描述：雨夜街口'), response.text)
response = await call('/preview', {
  refs: [{ role: 'background' }],
  missing: { person: '三十岁左右的短发女性' },
})
check('缺主体图时预览不报错', response.status === 200, `${response.status} ${response.text}`)
check('缺主体图时预览带上了人物文字', String(response.json?.prompt || '').includes('人物按文字描述'), response.text)
response = await call('/preview', { refs: [] })
check('一张图都没有时返回 400', response.status === 400, `${response.status} ${response.text}`)
check(
  '文案说清没有图就走文生图',
  String(response.json?.error || '').includes('写一句话出图'),
  response.text,
)

// ================================================== 6) 配置搬家是整体替换

// 这一节最后跑：它会把 settings.json 与 favorites.json 都换掉，前面几节依赖的
// 地址和那 10 条常用提示词就都不在了。
const SETTINGS_ON_DISK = path.join(home, '.glow', 'settings.json')

/** 一个文件的当前内容；不存在就是 null，这样"没写"和"清空"能分开。 */
function rawOf(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** 磁盘上的常用提示词条目，按文件里写的顺序。 */
function favoriteItemsOnDisk() {
  try {
    const parsed = JSON.parse(rawOf(FAVORITES) || '{}')
    return Array.isArray(parsed.items) ? parsed.items : []
  } catch {
    return []
  }
}

response = await fetch(`${base}/config/export`)
const exportText = await response.text()
check('导出返回 200', response.status === 200, `${response.status} ${exportText.slice(0, 120)}`)
check(
  '导出的类型是 JSON + utf-8',
  String(response.headers.get('content-type') || '') === 'application/json; charset=utf-8',
  String(response.headers.get('content-type')),
)
const disposition = String(response.headers.get('content-disposition') || '')
check(
  '导出带下载头，文件名是 ASCII 的时间戳',
  /^attachment; filename="glow-config-\d{8}-\d{4}\.json"$/.test(disposition),
  disposition,
)
let exportFile = null
try {
  exportFile = JSON.parse(exportText)
} catch {
  /* 下面几条会把问题指出来 */
}
check('导出的内容是完整的配置文件', exportFile?.format === 'glow-config' && exportFile?.version === 1, exportText.slice(0, 120))
check('导出正好 9 项设置', Object.keys(exportFile?.settings || {}).length === 9, JSON.stringify(Object.keys(exportFile?.settings || {})))
check('导出是两空格缩进（人也能看）', exportText.startsWith('{\n  "format": "glow-config"'), exportText.slice(0, 40))
check(
  '导出的常用提示词不带本机 id',
  Array.isArray(exportFile?.favorites) && exportFile.favorites.length === 10 && exportFile.favorites.every((item) => !('id' in item)),
  JSON.stringify(exportFile?.favorites && exportFile.favorites.slice(0, 2)),
)
check(
  '导出的每条都是名字 + 原话 + 模式',
  Array.isArray(exportFile?.favorites) &&
    exportFile.favorites.every(
      (item) => typeof item.title === 'string' && item.title && typeof item.text === 'string' && item.text &&
        (item.mode === 'text2image' || item.mode === 'image2image'),
    ),
  JSON.stringify(exportFile?.favorites && exportFile.favorites.slice(0, 2)),
)

// 一份从"另一台设备"拿来的文件：地址换掉、常用提示词只剩两条、还带一个
// 别处的保存目录。source 是 android —— 导入方不该要求它必须是 dsh。
const IMPORT_SETTINGS = {
  imageApiMode: 'queue',
  imageBaseUrl: `${serviceUrl}/v2`,
  imageSyncBaseUrl: `${serviceUrl}/v2-sync`,
  llmBaseUrl: `${serviceUrl}/v2-llm`,
  llmModel: 'imported-model',
  outputDir: 'D:\\别的设备\\glow',
  imageTimeoutMs: 300000,
  llmTimeoutMs: 60000,
  keepReferenceCopies: false,
}
const IMPORT_FILE = {
  format: 'glow-config',
  version: 1,
  exportedAt: '2026-12-03T19:05:00.000Z',
  source: 'android',
  settings: IMPORT_SETTINGS,
  favorites: [
    { title: '导入的一条', text: '导入的原话一', mode: 'image2image' },
    { title: '导入的二条', text: '导入的原话二', mode: 'text2image' },
  ],
}
const settingsBefore = rawOf(SETTINGS_ON_DISK)
const favoritesBefore = rawOf(FAVORITES)
check('导入前磁盘上有 10 条常用提示词（说明下面不是白捡的）', favoriteItemsOnDisk().length === 10, String(favoriteItemsOnDisk().length))

response = await call('/config/import', IMPORT_FILE)
check('导入返回 200', response.status === 200, `${response.status} ${response.text}`)
check('响应写明已导入', response.json?.ok === true, response.text)
check(
  '响应带回新的 9 项设置',
  Object.keys(response.json?.settings || {}).length === 9 && response.json?.settings?.llmModel === 'imported-model',
  JSON.stringify(response.json?.settings),
)
check(
  '响应带回条数与截断数',
  response.json?.favorites?.count === 2 && response.json?.favorites?.truncated === 0,
  JSON.stringify(response.json?.favorites),
)

let settingsOnDisk = null
try {
  settingsOnDisk = JSON.parse(rawOf(SETTINGS_ON_DISK) || '{}')
} catch {
  /* 下面几条会指出来 */
}
check(
  '磁盘上的 settings.json 真的被替换',
  settingsOnDisk?.llmModel === 'imported-model' && settingsOnDisk?.imageBaseUrl === IMPORT_SETTINGS.imageBaseUrl,
  JSON.stringify(settingsOnDisk),
)
check(
  '导入把 9 项都写进了 settings.json',
  Object.keys(settingsOnDisk || {}).sort().join(',') === Object.keys(IMPORT_SETTINGS).sort().join(','),
  JSON.stringify(Object.keys(settingsOnDisk || {})),
)
check(
  '导出端的保存目录没有跟过来',
  settingsOnDisk?.outputDir !== IMPORT_SETTINGS.outputDir,
  String(settingsOnDisk?.outputDir),
)
check(
  '原来的地址确实被换掉了',
  settingsOnDisk?.imageBaseUrl !== settingsBefore && settingsOnDisk?.imageBaseUrl !== serviceUrl,
  String(settingsOnDisk?.imageBaseUrl),
)

const importedItems = favoriteItemsOnDisk()
check('磁盘上的 favorites.json 只剩导入的那两条', importedItems.length === 2, JSON.stringify(importedItems.map((item) => item.title)))
check(
  '导入的条目按文件里的顺序写下',
  importedItems.map((item) => item.title).join('/') === '导入的一条/导入的二条',
  JSON.stringify(importedItems.map((item) => item.title)),
)
check(
  '导入的条目带上了名字、原话与模式',
  importedItems[0]?.text === '导入的原话一' && importedItems[0]?.mode === 'image2image' &&
    importedItems[1]?.mode === 'text2image',
  JSON.stringify(importedItems),
)
check(
  '导入的条目是本机新编的 id',
  importedItems.every((item) => typeof item.id === 'string' && item.id.length > 0),
  JSON.stringify(importedItems.map((item) => item.id)),
)

response = await call('/favorites')
check(
  '读接口拿到的是导入后的两条',
  response.json?.items?.length === 2 && response.json.items[0].title === '导入的一条',
  response.text,
)
response = await call('/settings')
check('读设置拿到的是导入后的地址', response.json?.settings?.llmModel === 'imported-model', response.text)

// 被拒的文件一个字都不许写。
const settingsNow = rawOf(SETTINGS_ON_DISK)
const favoritesNow = rawOf(FAVORITES)
const REFUSED = [
  ['format 不是 glow-config', { ...IMPORT_FILE, format: 'glow-theme' }],
  ['版本号来自更新的版本', { ...IMPORT_FILE, version: 2 }],
  ['地址不是 http(s)', { ...IMPORT_FILE, settings: { ...IMPORT_SETTINGS, llmBaseUrl: 'ftp://example.com' } }],
  ['常用提示词没有名字', { ...IMPORT_FILE, favorites: [{ text: '没有名字的一句' }] }],
  ['标题超过 40 个字', { ...IMPORT_FILE, favorites: [{ title: '长'.repeat(41), text: '一句' }] }],
  ['原话超过 2000 个字', { ...IMPORT_FILE, favorites: [{ title: '很长', text: '字'.repeat(2001) }] }],
  ['常用提示词不是列表', { ...IMPORT_FILE, favorites: { title: '不是列表' } }],
]
for (const [name, bad] of REFUSED) {
  response = await call('/config/import', bad)
  check(`${name}时返回 400`, response.status === 400, `${response.status} ${response.text}`)
  check(
    `${name}时磁盘一个字都没写`,
    rawOf(SETTINGS_ON_DISK) === settingsNow && rawOf(FAVORITES) === favoritesNow,
    '被拒绝的文件改写了磁盘',
  )
  check(`${name}时错误信息是中文`, /[\u4e00-\u9fa5]/.test(String(response.json?.error || '')), response.text)
}

response = await call('/config/import', { ...IMPORT_FILE, format: 'glow-theme' })
check('拒绝时说明 format 应该是什么', String(response.json?.error || '').includes('glow-config'), response.text)
response = await call('/config/import', { ...IMPORT_FILE, version: 2 })
check('拒绝时说明文件来自更新的版本', String(response.json?.error || '').includes('这份文件来自更新的版本'), response.text)
response = await call('/config/import', { ...IMPORT_FILE, settings: { ...IMPORT_SETTINGS, llmBaseUrl: 'ftp://x' } })
check(
  '拒绝时点名是哪个设置项',
  String(response.json?.error || '').includes('llmBaseUrl'),
  response.text,
)

// 超过上限按顺序截断，多余的条数写在响应里。
response = await call('/config/import', {
  ...IMPORT_FILE,
  favorites: Array.from({ length: 13 }, (_, index) => ({ title: `第${index + 1}条`, text: `第${index + 1}条原话` })),
})
check('超上限的文件仍然导入成功', response.status === 200, `${response.status} ${response.text}`)
check('超上限时只留 10 条', response.json?.favorites?.count === 10, JSON.stringify(response.json?.favorites))
check('超上限时响应给出截断数', response.json?.favorites?.truncated === 3, JSON.stringify(response.json?.favorites))
check('磁盘上也只留了 10 条', favoriteItemsOnDisk().length === 10, String(favoriteItemsOnDisk().length))
check(
  '留下的是文件里靠前的 10 条',
  favoriteItemsOnDisk().map((item) => item.title).join('/') === Array.from({ length: 10 }, (_, index) => `第${index + 1}条`).join('/'),
  JSON.stringify(favoriteItemsOnDisk().map((item) => item.title)),
)

// ---- 写不进去时：两份文件都得回到导入前（全或无）
// 用「同名目录占住路径」让那次写必然失败，这是从外面能造出来的真实写失败，
// 不用改插件、也不用只读目录（Windows 上目录的只读属性对新建文件无效）。
const favoritesBeforeFailedImport = rawOf(FAVORITES)
const settingsBytesBeforeFailure = rawOf(SETTINGS_ON_DISK)
fs.rmSync(SETTINGS_ON_DISK, { force: true })
fs.mkdirSync(SETTINGS_ON_DISK, { recursive: true })
response = await call('/config/import', {
  ...IMPORT_FILE,
  favorites: [{ title: '不该进来的', text: '不该进来的一句' }],
})
check('设置文件写不进去时导入返回 500', response.status === 500, `${response.status} ${response.text}`)
check(
  '失败时明确说已恢复到导入前的状态',
  String(response.json?.error || '').includes('已恢复到导入前的状态'),
  response.text,
)
check(
  '设置写不进去时常用提示词一个字节都没动',
  rawOf(FAVORITES) === favoritesBeforeFailedImport,
  'favorites.json 被改写了',
)
check(
  '设置那条路径上还是原来的东西（没被写成半截）',
  fs.statSync(SETTINGS_ON_DISK).isDirectory(),
  '设置文件被换成了普通文件',
)

// 反过来再验一次「已经写下去的那份会被恢复」：设置先写成功、常用提示词写失败，
// 磁盘上的 settings.json 必须回到导入前，面板里的值也不能变。
fs.rmSync(SETTINGS_ON_DISK, { recursive: true, force: true })
fs.writeFileSync(SETTINGS_ON_DISK, settingsBytesBeforeFailure, 'utf8')
const settingsBeforeRollback = rawOf(SETTINGS_ON_DISK)
fs.rmSync(FAVORITES, { force: true })
fs.mkdirSync(FAVORITES, { recursive: true })
response = await call('/config/import', {
  ...IMPORT_FILE,
  settings: { ...IMPORT_SETTINGS, llmModel: '写到一半的模型名' },
})
check('常用提示词写不进去时导入返回 500', response.status === 500, `${response.status} ${response.text}`)
check(
  '失败时照样说已恢复到导入前的状态',
  String(response.json?.error || '').includes('已恢复到导入前的状态'),
  response.text,
)
check(
  '已经写下去的 settings.json 被恢复成导入前的内容',
  rawOf(SETTINGS_ON_DISK) === settingsBeforeRollback,
  `${rawOf(SETTINGS_ON_DISK)}`,
)
response = await call('/settings')
check(
  '面板里的设置也没有变成文件里的那一套',
  response.json?.settings?.llmModel === 'imported-model',
  response.text,
)
check('半截导入没有留下临时文件', !fs.existsSync(`${FAVORITES}.scratch`), '留下了 favorites.json.scratch')

// 收尾：把目录换回普通文件，后面的跨站检查还要读它。
fs.rmSync(FAVORITES, { recursive: true, force: true })
fs.writeFileSync(FAVORITES, favoritesBeforeFailedImport, 'utf8')

// 这是个能换掉整套配置的接口：跨站请求必须进不来，读取也一样。
const crossPost = await fetch(`${base}/config/import`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(IMPORT_FILE),
})
check('导入不带 x-glow 头时被拒', crossPost.status === 403, String(crossPost.status))
const crossGet = await fetch(`${base}/config/export`, { headers: { 'sec-fetch-site': 'cross-site' } })
check('跨站读导出被拒', crossGet.status === 403, String(crossGet.status))

// -------------------------------------------------------------------- 收尾
server.close()
service.close()
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(home, { recursive: true, force: true })

if (failed > 0) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
console.log(`Host 防护检查通过：${passed} 项断言全部成立`)
