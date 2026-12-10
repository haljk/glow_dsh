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
 *   4. 精修是一张图加一句原话 — the sentence the user wrote is what the service
 *      receives, the sidecar keeps that same sentence, and the archive / history
 *      / job views never grow a preset, a switch, a role or a missing-photo
 *      field back.
 *   5. 提交阶段有总预算 — a task that cannot reach the queue fails in about 30 秒
 *      instead of six minutes, says why, and keeps its request so the very same
 *      body can be sent again with one click, under the same Idempotency-Key.
 *   6. 配置搬家是整体替换 — /config/export hands over one JSON file with a
 *      download name, /config/import replaces both settings.json and
 *      favorites.json on disk, and a file that is refused leaves both files
 *      exactly as they were. No half-imported machine.
 *   7. 只剩两个场景 — /presets is gone (a 404, not an empty list), 精修 takes
 *      exactly one picture and refuses two, and an empty instruction is refused
 *      with words the user can act on.
 *   8. 归档箱读得完 — /history takes `offset` and hands the archive back a window
 *      at a time (200 at most), so 归档箱 with 250 pictures still reaches all
 *      250. It used to be `slice(0, limit)`: the tab said 250, the page showed
 *      200, and the other 50 had no way in.
 *   9. 两套队列各归各的 — H3-Image（:9742）与 Qwen-Image-2.1（:9745）接口同形、
 *      档案不同：模型号、一次几张、参考图张数、给不给百分比。每条任务记住自己
 *      属于哪一套、提交到哪个地址；用户中途换服务，在跑的那条按自己的地址取回。
 *      capabilities 里两条队列各自探活：一条挂了另一条仍然 ok，接口不被拖住。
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

const { apply, __test } = await import(new URL('../index.js', import.meta.url).href)

/** 面板能改的设置项，从宿主那份白名单读，脚本里不再抄一份数字。 */
const SETTINGS_FIELDS = __test.EDITABLE_FIELDS.slice()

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

/**
 * 每一次精修提交都拿一个新任务号。让两条本地任务共用一个服务端任务，恢复时它们
 * 会互相认错（一条被另一条的进度顶掉）——真实服务不会这样发号，测试也不该这样。
 */
const editTasks = new Map()
let lastEditTaskId = ''
let editMint = 0

/**
 * 精修的状态读一直失败，直到测试把它放开。连续 45 次读不到进度就是插件认定的
 * 「待取回」——结果还在服务端，本地没有。第 9 节用它造出「重启后继续取回」。
 */
let failEditStatus = false

/**
 * 队列「满了」的开关：提交回 429 + Retry-After，本地任务就停在「还没提交」的
 * 状态上。第 11.7 节用它造出「两条队列各有本地排队任务」，检查排队位置是怎么数的。
 */
let h3Full = false
let qwenFull = false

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
      // 提交的身体也留下来：模型号、n 这些只能在真正发出去的那份 JSON 里看到。
      submits.push({ path: url, key: String(req.headers['idempotency-key'] || ''), body: Buffer.concat(chunks).toString('utf8') })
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

    const editMatch = /\/v1\/images\/jobs\/([A-Za-z0-9-]+)\/?$/.exec(url)
    if (req.method === 'GET' && editMatch && editTasks.has(editMatch[1])) {
      const current = editMatch[1]
      if (failEditStatus) {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: '暂时读不到这个任务' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: current,
          status: 'succeeded',
          seconds: 3,
          data: [{ url: `${serviceUrl}/v1/images/jobs/${current}/result.png`, seed: editTasks.get(current).seed }],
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
      editMint += 1
      const minted = editMint === 1 ? EDIT_TASK_ID : `${EDIT_TASK_ID}-${editMint}`
      editTasks.set(minted, { seed: 20 + editMint })
      lastEditTaskId = minted
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: minted, status: 'queued' }))
      return
    }

    if (req.method === 'POST' && /\/v1\/images\/edits$/.test(url)) {
      // The blocking service hands the picture back in the reply itself.
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ b64_json: PNG_BYTES.toString('base64'), seed: 22, seconds: 3 }] }))
      return
    }

    if (req.method === 'POST' && h3Full && /\/v1\/images\/jobs$/.test(url)) {
      // 队列满：429 + 很长的 Retry-After，任务就停在本地「还没提交」的状态。
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '300' })
      res.end(JSON.stringify({ detail: '队列已满' }))
      return
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: TASK_ID, status: 'queued' }))
  })
})
await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve))
serviceUrl = `http://127.0.0.1:${service.address().port}`

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'glow-guards-out-'))

/**
 * The config both instances share. 第 9 节会把同一个 HOME 与同一个保存目录再交给
 * 一份新的插件实例，那就是「DSH 重启」——插件自己的记忆没了，磁盘上的东西还在。
 */
const pluginConfig = {
  imageApiMode: 'queue',
  imageBaseUrl: serviceUrl,
  imageSyncBaseUrl: serviceUrl,
  outputDir: out,
  imageTimeoutMs: 1800000,
  keepReferenceCopies: true,
}

/** A plugin instance with its own fake host; `entry.handler` is the HTTP door. */
async function startInstance() {
  let instanceHandler = null
  apply(
    {
      effect(fn) {
        const cleanup = fn()
        return typeof cleanup === 'function' ? cleanup : () => {}
      },
      webServer: {
        register(entry) {
          instanceHandler = entry.handler
          return () => {}
        },
      },
      logger: () => () => {},
    },
    { ...pluginConfig },
  )
  if (!instanceHandler) throw new Error('插件没有注册路由，无法验证')
  const instanceServer = http.createServer((req, res) => instanceHandler(req, res))
  await new Promise((resolve) => instanceServer.listen(0, '127.0.0.1', resolve))
  const instanceOrigin = `http://127.0.0.1:${instanceServer.address().port}`
  return { server: instanceServer, origin: instanceOrigin, base: `${instanceOrigin}/api/glow` }
}

const first = await startInstance()
const server = first.server
const origin = first.origin
const base = first.base

/** Same POST shape the page sends: JSON body plus the cross-site header. */
async function call(pathname, body, extraHeaders = {}, root = base) {
  const res = await fetch(root + pathname, {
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
    { version: 2, items: [{ id: 'p-1', text: '黄昏的窗台', mode: 'text2image', createdAt: Date.now() }] },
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
//
// 一份清单的时代结束了：现在按出图模式分成两份（文生图 text2image / 改图
// image2image），各自独立、各 10 条上限；一条词条属于且只属于一份清单，同名的
// 两条可以各在一份清单里存着，互不合并。老数据没有条目级的 mode，一律归改图。
//
// 这一节全部走 HTTP：老数据怎么读回来、两份清单的名额怎么分别算、同一句怎么去重、
// 被拒绝时一个字都不写。

// 一份更早的版本写下的文件：没有 `title`，也没有条目级的 `mode`（那时候只有一份
// 清单，扁平 text 就够用了）。
fs.writeFileSync(
  FAVORITES,
  JSON.stringify(
    { version: 1, items: [{ id: 'old-1', text: '旧的一条', createdAt: 1 }] },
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
const byTitle = (list, title, mode) =>
  list.find((item) => item.title === title && (mode === undefined || item.mode === mode)) || null
const listOf = (mode) => favoriteItems().filter((item) => item.mode === mode)
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const rawBeforeGet = favoritesRaw()
response = await call('/favorites')
const oldRead = Array.isArray(response.json?.items) ? response.json.items : []
check('旧条目照常读出', oldRead.length === 1 && oldRead[0].id === 'old-1', JSON.stringify(oldRead))
check(
  '旧条目原样带 text 和 mode',
  oldRead[0]?.text === '旧的一条' && oldRead[0]?.mode === 'image2image',
  JSON.stringify(oldRead[0]),
)
check(
  '老数据没有 mode 时读回来是改图（文生图那份清单不会被凭空塞满）',
  oldRead.every((item) => item.mode === 'image2image'),
  JSON.stringify(oldRead.map((item) => [item.id, item.mode])),
)
check(
  '老数据的两版镜像也归到改图',
  sameJson(oldRead[0]?.texts, {
    h3: { text: '旧的一条', mode: 'image2image' },
    qwen: { text: '旧的一条', mode: 'image2image' },
  }),
  JSON.stringify(oldRead[0]?.texts),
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
  '文件里的条目正好是 id/title/mode/texts/text/createdAt',
  Boolean(onDisk) && Object.keys(onDisk).sort().join(',') === 'createdAt,id,mode,text,texts,title',
  JSON.stringify(onDisk),
)
check(
  '条目级的 mode 写在文件里（这是清单归属的权威）',
  onDisk?.mode === 'text2image' && sameJson(Object.keys(onDisk?.texts || {}), ['h3']),
  JSON.stringify(onDisk),
)
check(
  '版本上的 mode 是条目 mode 的镜像（永远相等）',
  onDisk?.texts?.h3?.mode === 'text2image' &&
    byText(favoriteItems(), '旧的一条')?.texts?.h3?.mode === 'image2image',
  JSON.stringify([onDisk?.texts, byText(favoriteItems(), '旧的一条')?.texts]),
)
const oldOnDisk = byText(favoriteItems(), '旧的一条')
check('旧条目在文件里仍然没有标题', Boolean(oldOnDisk) && !('title' in oldOnDisk), JSON.stringify(oldOnDisk))

response = await call('/favorites')
const reread = Array.isArray(response.json?.items) ? response.json.items : []
check('再读一次能读到这条', byText(reread, PROMPT)?.title === TITLE, JSON.stringify(byText(reread, PROMPT)))
check('旧条目还和新条目一起读出', Boolean(byText(reread, '旧的一条')), JSON.stringify(reread))

const countBeforeDuplicate = favoriteItems().length
response = await call('/favorites', { title: '另一个名字', text: PROMPT, mode: 'text2image' })
check('同一份清单里同一句再存一次返回 duplicate', response.json?.duplicate === true, response.text)
check(
  '重复的提示词没有新增条目',
  favoriteItems().length === countBeforeDuplicate,
  `${countBeforeDuplicate} → ${favoriteItems().length}`,
)
check('重复时原来的标题没被改掉', byText(favoriteItems(), PROMPT)?.title === TITLE, JSON.stringify(favoriteItems()))

// A saved prompt from before names existed has no title; typing that same
// wording again with a name is how the user gives it one.
response = await call('/favorites', { title: '补个名字', text: '旧的一条' })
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

// 同一句话在两份清单里各存一条：不合并、各自占各的名额。
response = await call('/favorites', { title: '同一句两份清单', text: PROMPT, mode: 'image2image' })
check('同一句在另一份清单里是另一条', response.status === 200 && !response.json?.merged && !response.json?.duplicate, response.text)
check(
  '两份清单里各有一条同文条目',
  favoriteItems().filter((item) => item.text === PROMPT).length === 2,
  JSON.stringify(favoriteItems().filter((item) => item.text === PROMPT).map((item) => [item.title, item.mode])),
)

// 同一个标题在两份清单里各存一条：合并键是「标题 + 清单」，所以这是两条，
// 各自占各的名额，互不合并。
response = await call('/favorites', { title: '双份同名', text: '文生图里的这句', mode: 'text2image' })
check('第一份清单里新建了一条', response.status === 200 && !response.json?.merged, response.text)
response = await call('/favorites', { title: '双份同名', text: '改图里的这句', mode: 'image2image' })
check('同一标题在另一份清单里是新建，不是并进那一条', response.status === 200 && !response.json?.merged, response.text)
check(
  '两条同名条目分别落在两份清单里（互不合并）',
  favoriteItems().filter((item) => item.title === '双份同名').length === 2 &&
    sameJson(
      favoriteItems()
        .filter((item) => item.title === '双份同名')
        .map((item) => item.mode)
        .sort(),
      ['image2image', 'text2image'],
    ),
  JSON.stringify(favoriteItems().filter((item) => item.title === '双份同名').map((item) => [item.title, item.mode])),
)
response = await call('/favorites', { title: '双份同名', text: '文生图里的这句改过', mode: 'text2image' })
check(
  '同一份清单里同标题再存仍然并进那一条',
  response.json?.merged === true && favoriteItems().filter((item) => item.title === '双份同名').length === 2,
  `${response.status} ${response.text}`,
)
check(
  '并进去只换掉了文生图那份的文案，改图那份一个字没动',
  byTitle(favoriteItems(), '双份同名', 'text2image')?.texts?.h3?.text === '文生图里的这句改过' &&
    byTitle(favoriteItems(), '双份同名', 'image2image')?.texts?.h3?.text === '改图里的这句',
  JSON.stringify(favoriteItems().filter((item) => item.title === '双份同名')),
)

// 上限按清单分别计：一路把文生图那份存到 10 条，第 11 条才该被拒；
// 此时改图那份还剩着名额，照样能存。
let text2imageNow = listOf('text2image').length
for (let index = text2imageNow; index < 10; index += 1) {
  response = await call('/favorites', { title: `文生图第${index + 1}条`, text: `文生图第${index + 1}条常用`, mode: 'text2image' })
  check(`文生图第 ${index + 1} 条也能存下`, response.status === 200, `${response.status} ${response.text}`)
}
check('文生图那份正好 10 条', listOf('text2image').length === 10, String(listOf('text2image').length))

const rawWhenFull = favoritesRaw()
response = await call('/favorites', { title: '文生图第十一条', text: '文生图第十一条常用', mode: 'text2image' })
check('文生图存满 10 条后再存被拒绝', response.status === 409, `${response.status} ${response.text}`)
check(
  '报错说清是「文生图」这份清单满了',
  String(response.json?.error || '').includes('文生图这份最多存 10 条') &&
    String(response.json?.error || '').includes('先删一条'),
  response.text,
)
check('被拒绝的第十一条没有写进文件', favoritesRaw() === rawWhenFull, 'favorites.json 被改写了')
response = await call('/favorites', { title: '改图还能存', text: '改图还能存的一句', mode: 'image2image' })
check(
  '文生图满了不影响改图那份（上限按清单分别计）',
  response.status === 200 && byText(favoriteItems(), '改图还能存的一句')?.mode === 'image2image',
  `${response.status} ${response.text}`,
)

// 反过来再验一次：改图满 10 条时，往文生图还能存第 1 条。用一份合成的
// favorites.json 造出「改图 10 条、文生图 0 条」，不靠前面攒出来的状态。
fs.writeFileSync(
  FAVORITES,
  JSON.stringify(
    {
      version: 2,
      items: Array.from({ length: 10 }, (_, index) => ({
        id: `many-${index + 1}`,
        title: `改图第${index + 1}条`,
        mode: 'image2image',
        texts: { h3: { text: `改图第${index + 1}句`, mode: 'image2image' } },
        createdAt: 100 + index,
      })),
    },
    null,
    2,
  ),
  'utf8',
)
check('合成文件里改图 10 条、文生图 0 条', listOf('image2image').length === 10 && listOf('text2image').length === 0, `${listOf('image2image').length}/${listOf('text2image').length}`)
const rawWhenImageFull = favoritesRaw()
response = await call('/favorites', { title: '改图第十一条', text: '改图第十一条常用', mode: 'image2image' })
check('改图存满 10 条后再存被拒绝', response.status === 409, `${response.status} ${response.text}`)
check(
  '报错说清是「改图」这份清单满了',
  String(response.json?.error || '').includes('改图这份最多存 10 条'),
  response.text,
)
check('被拒绝的那条没有写进文件', favoritesRaw() === rawWhenImageFull, 'favorites.json 被改写了')
response = await call('/favorites', { title: '文生图第一条', text: '文生图第一条常用', mode: 'text2image' })
check(
  '改图满 10 条时，往文生图还能存第 1 条',
  response.status === 200 && byText(favoriteItems(), '文生图第一条常用')?.mode === 'text2image',
  `${response.status} ${response.text}`,
)
check(
  '存完之后两份清单各是 10 条和 1 条',
  listOf('image2image').length === 10 && listOf('text2image').length === 1,
  `${listOf('image2image').length}/${listOf('text2image').length}`,
)

// ---------------------- 5.2) 一条词条里两个内容版本（H3 一份、Qwen 一份）+ 改标题
/*
 * 用户确认的模型：一条词条属于且只属于**一份清单**（文生图 / 改图），条内维护
 * H3 一份、Qwen 一份文案，各自可以有、可以没有。`texts[id].mode` 与扁平的
 * `text`/`mode` 都只是给安卓和旧客户端的兼容镜像——版本上的 mode 永远是条目
 * mode 的镜像，任何读逻辑都不许再按它判断归属。
 *
 * 这一节全部走 HTTP：老数据怎么读回来、第二次保存怎么并进同一条、改/删某一版、
 * 改标题撞车怎么拒，以及被拒绝时一个字都不写。用一份合成的 favorites.json 造出
 * 各种老形状（包括「版本上带 mode、条目上没有」的老文件）。
 */
const providerBeforeTexts = (await call('/settings')).json?.settings?.imageProvider || 'h3'
const textsOf = (item) => (item && item.texts) || {}

const MIXED_FILE = {
  version: 2,
  items: [
    // 老词条：只有扁平 text/mode（分两份清单之前唯一的存法）
    { id: 'old-flat', title: '老扁平的', text: '老扁平的这一句', mode: 'image2image', createdAt: 11 },
    // 更老：连扁平 mode 都没有 → 归改图
    { id: 'old-no-mode', title: '连 mode 都没有', text: '更老的一句', createdAt: 10 },
    // 条目带 mode，版本上那两个 mode 是历史遗留（互相还打架）→ 一律按条目
    {
      id: 'two-both',
      title: '两套都在',
      mode: 'text2image',
      texts: { qwen: { text: 'Qwen 那版', mode: 'image2image' }, h3: { text: 'H3 那版', mode: 'image2image' } },
      createdAt: 12,
    },
    // 条目上没有 mode、版本上带着（分两份清单那一版写的文件）→ 按版本上的归
    {
      id: 'version-mode',
      title: '版本上说是文生图',
      texts: { h3: { text: '版本上带过来的那句', mode: 'text2image' } },
      createdAt: 19,
    },
    // 只有 Qwen 那版：镜像文案必须跟着它，否则界面上那句是空的
    {
      id: 'only-qwen',
      title: '只有 Qwen',
      mode: 'image2image',
      texts: { qwen: { text: '只有 Qwen 的这句', mode: 'image2image' } },
      createdAt: 13,
    },
    // H3 那版是空文案：这一版没有话可发，丢掉
    {
      id: 'empty-h3',
      title: 'H3 是空的',
      mode: 'text2image',
      texts: { h3: { text: '   ', mode: 'text2image' }, qwen: { text: 'Qwen 顶上来', mode: 'image2image' } },
      createdAt: 14,
    },
    // 一个可用版本都没有：整条丢掉（和以前丢空 text 是同一条规矩）
    { id: 'no-version', title: '一个版本都没有', texts: {}, createdAt: 15 },
    // texts 写坏成字符串：退回老的扁平 text，不能因此让这条消失
    {
      id: 'texts-string',
      title: 'texts 写坏了',
      texts: 'h3',
      text: '写坏时退回这一句',
      mode: 'text2image',
      createdAt: 16,
    },
    // 混进第三个版本键：读磁盘时只认 h3 / qwen，别的键丢掉
    {
      id: 'unknown-key',
      title: '多了未知键',
      mode: 'image2image',
      texts: { h3: { text: '认得的' }, 'dall-e': { text: '不认得的' } },
      createdAt: 17,
    },
    // 没有名字的老条目：补名字那一组要用它（也没有 mode → 改图）
    { id: 'untitled', text: '没有名字的一句', createdAt: 18 },
  ],
}
fs.writeFileSync(FAVORITES, JSON.stringify(MIXED_FILE, null, 2), 'utf8')
const mixedRaw = favoritesRaw()

response = await call('/favorites')
const mixed = Array.isArray(response.json?.items) ? response.json.items : []
const entryOf = (id) => mixed.find((item) => item.id === id) || null
check(
  '老数据全部读得出来，只有一个版本都没有的那条被丢掉',
  mixed.length === MIXED_FILE.items.length - 1 && !entryOf('no-version'),
  JSON.stringify(mixed.map((item) => item.id)),
)
check(
  '只有扁平 text 的老条目：两套版本都填同一句',
  sameJson(textsOf(entryOf('old-flat')), {
    h3: { text: '老扁平的这一句', mode: 'image2image' },
    qwen: { text: '老扁平的这一句', mode: 'image2image' },
  }),
  JSON.stringify(entryOf('old-flat')),
)
check(
  '老扁平的条目镜像还是那一句',
  entryOf('old-flat')?.text === '老扁平的这一句' && entryOf('old-flat')?.mode === 'image2image',
  JSON.stringify(entryOf('old-flat')),
)
check(
  '连 mode 都没有的老条目读回来归改图',
  entryOf('old-no-mode')?.mode === 'image2image' && entryOf('old-no-mode')?.text === '更老的一句',
  JSON.stringify(entryOf('old-no-mode')),
)
check(
  '两版镜像都等于条目 mode（版本上打架的 mode 一律忽略）',
  sameJson(textsOf(entryOf('two-both')), {
    h3: { text: 'H3 那版', mode: 'text2image' },
    qwen: { text: 'Qwen 那版', mode: 'text2image' },
  }),
  JSON.stringify(entryOf('two-both')),
)
check(
  '两套版本的键顺序是 h3 在前（文件里也按这个写）',
  sameJson(Object.keys(textsOf(entryOf('two-both'))), ['h3', 'qwen']),
  JSON.stringify(Object.keys(textsOf(entryOf('two-both')))),
)
check(
  '镜像文案永远取 H3 那版',
  entryOf('two-both')?.text === 'H3 那版' && entryOf('two-both')?.mode === 'text2image',
  JSON.stringify(entryOf('two-both')),
)
check(
  '读盘时条目上没有 mode 就归改图（版本上的 mode 不许拿来判归属）',
  entryOf('version-mode')?.mode === 'image2image' &&
    entryOf('version-mode')?.texts?.h3?.mode === 'image2image',
  JSON.stringify(entryOf('version-mode')),
)
check(
  '只有 Qwen 版本时 texts 里只有一个键',
  sameJson(Object.keys(textsOf(entryOf('only-qwen'))), ['qwen']),
  JSON.stringify(Object.keys(textsOf(entryOf('only-qwen')))),
)
check(
  '只有 Qwen 版本时镜像文案取 Qwen 那份',
  entryOf('only-qwen')?.text === '只有 Qwen 的这句' && entryOf('only-qwen')?.mode === 'image2image',
  JSON.stringify(entryOf('only-qwen')),
)
check(
  '空版本被丢掉，Qwen 那份顶上来',
  sameJson(Object.keys(textsOf(entryOf('empty-h3'))), ['qwen']) &&
    entryOf('empty-h3')?.text === 'Qwen 顶上来' &&
    entryOf('empty-h3')?.mode === 'text2image',
  JSON.stringify(entryOf('empty-h3')),
)
check(
  'texts 写坏成字符串时退回老的扁平 text',
  entryOf('texts-string')?.text === '写坏时退回这一句' &&
    sameJson(Object.keys(textsOf(entryOf('texts-string'))), ['h3', 'qwen']),
  JSON.stringify(entryOf('texts-string')),
)
check(
  '读磁盘时只认 h3 / qwen，多余的版本键丢掉',
  sameJson(Object.keys(textsOf(entryOf('unknown-key'))), ['h3']),
  JSON.stringify(Object.keys(textsOf(entryOf('unknown-key')))),
)
check(
  '每条读回来都带 mode / texts / text 三样',
  mixed.every(
    (item) =>
      item.texts && typeof item.texts === 'object' && typeof item.text === 'string' &&
      (item.mode === 'text2image' || item.mode === 'image2image'),
  ),
  JSON.stringify(mixed.map((item) => Object.keys(item))),
)
check(
  '每一版的 mode 都等于自己条目的 mode',
  mixed.every((item) => Object.values(item.texts).every((version) => version.mode === item.mode)),
  JSON.stringify(mixed.map((item) => [item.id, item.mode, Object.values(item.texts).map((v) => v.mode)])),
)
check('读一次不改写文件', favoritesRaw() === mixedRaw, 'favorites.json 被读操作改写了')

// ---- 同标题第二次保存 = 同一份清单里这条词条的另一套服务版本，条目数不变
// 数的是「读得出来的条目」，不是磁盘上的原始条数：上面那份合成文件里有一条
// 一个版本都没有的老数据，它本来就不算一条。
const countBeforeFirst = mixed.length
response = await call('/favorites', { title: '双版本', text: 'H3 初版', mode: 'text2image', provider: 'h3' })
check('第一次保存新建一条（不是 merged）', response.status === 200 && !response.json?.merged, `${response.status} ${response.text}`)
check(
  '新建的这条只带刚存的那一个版本',
  sameJson(Object.keys(textsOf(byText(favoriteItems(), 'H3 初版'))), ['h3']),
  JSON.stringify(byText(favoriteItems(), 'H3 初版')),
)

response = await call('/favorites', { title: '双版本', text: 'Qwen 初版', mode: 'text2image', provider: 'qwen' })
const dual = (Array.isArray(response.json?.items) ? response.json.items : []).find((item) => item.title === '双版本') || null
check('同一份清单里同标题再存一次并进同一条（merged）', response.json?.merged === true, response.text)
check(
  '条目数只多了一条（上限按条算，不按版本算）',
  favoriteItems().length === countBeforeFirst + 1,
  `${countBeforeFirst} → ${favoriteItems().length}`,
)
check(
  '两个版本各自在自己的键下，镜像 mode 都等于条目 mode',
  sameJson(textsOf(dual), {
    h3: { text: 'H3 初版', mode: 'text2image' },
    qwen: { text: 'Qwen 初版', mode: 'text2image' },
  }),
  JSON.stringify(dual),
)
check('并进来之后镜像文案仍是 H3 那版', dual?.text === 'H3 初版' && dual?.mode === 'text2image', JSON.stringify(dual))

response = await call('/favorites', { title: '双版本', text: 'H3 改过', mode: 'text2image', provider: 'h3' })
const dualAfterOverwrite = favoriteItems().find((item) => item.title === '双版本') || null
check('同标题同服务再存仍然是 merged', response.json?.merged === true, response.text)
check('该版本文案被覆盖', dualAfterOverwrite?.texts?.h3?.text === 'H3 改过', JSON.stringify(dualAfterOverwrite))
check(
  '另一套服务的文案一个字没动',
  dualAfterOverwrite?.texts?.qwen?.text === 'Qwen 初版' && dualAfterOverwrite?.texts?.qwen?.mode === 'text2image',
  JSON.stringify(dualAfterOverwrite),
)
check(
  '两个版本都还在同一个标题下（没有多出一条）',
  favoriteItems().filter((item) => item.title === '双版本').length === 1,
  JSON.stringify(favoriteItems().map((item) => item.title)),
)

// ---- 新增：不写 provider 时跟着当前设置里的服务走
response = await call('/settings', { imageProvider: 'h3' })
check('先把出图服务切到 H3', response.json?.settings?.imageProvider === 'h3', response.text)
response = await call('/favorites', { title: '跟设置走 H3', text: '跟着 H3 的那句', mode: 'text2image' })
check(
  '不写 provider 时跟着当前服务（H3）',
  sameJson(Object.keys(textsOf(byText(favoriteItems(), '跟着 H3 的那句'))), ['h3']),
  JSON.stringify(byText(favoriteItems(), '跟着 H3 的那句')),
)
response = await call('/settings', { imageProvider: 'qwen' })
check('再把出图服务切到 Qwen', response.json?.settings?.imageProvider === 'qwen', response.text)
response = await call('/favorites', { title: '跟设置走 Qwen', text: '跟着 Qwen 的那句', mode: 'image2image' })
check(
  '切到 Qwen 后不写 provider 就是 Qwen 那版',
  sameJson(Object.keys(textsOf(byText(favoriteItems(), '跟着 Qwen 的那句'))), ['qwen']),
  JSON.stringify(byText(favoriteItems(), '跟着 Qwen 的那句')),
)
check(
  '跟着 Qwen 存下的那条镜像是 Qwen 版',
  byText(favoriteItems(), '跟着 Qwen 的那句')?.mode === 'image2image',
  JSON.stringify(byText(favoriteItems(), '跟着 Qwen 的那句')),
)

// ---- 新增：不认识的出图服务拒收，且一个字都不写
const rawBeforeBadProvider = favoritesRaw()
response = await call('/favorites', { title: '错的服务', text: '这一句', mode: 'text2image', provider: 'dall-e' })
check('未知出图服务时 400', response.status === 400, `${response.status} ${response.text}`)
check(
  '并说明只能选 H3-Image 或 Qwen-Image-2.1',
  String(response.json?.error || '').includes('H3-Image') && String(response.json?.error || '').includes('Qwen-Image-2.1'),
  response.text,
)
check('被拒绝的保存没有写盘', favoritesRaw() === rawBeforeBadProvider, 'favorites.json 被改写了')

// ---- 新增：同一份清单里同一句话（不同标题）沿用 duplicate / 补名字
const countBeforeDupe = favoriteItems().length
response = await call('/favorites', { title: '另一个名字', text: 'Qwen 初版', mode: 'text2image', provider: 'qwen' })
check('同一份清单里同一句再存返回 duplicate', response.json?.duplicate === true, response.text)
check('重复时没有新增条目', favoriteItems().length === countBeforeDupe, `${countBeforeDupe} → ${favoriteItems().length}`)
check(
  '重复时原来那条的两个版本都没动',
  sameJson(textsOf(favoriteItems().find((item) => item.title === '双版本')), {
    h3: { text: 'H3 改过', mode: 'text2image' },
    qwen: { text: 'Qwen 初版', mode: 'text2image' },
  }),
  JSON.stringify(favoriteItems().find((item) => item.title === '双版本')),
)

response = await call('/favorites', { title: '补个名字', text: '没有名字的一句' })
check('给没有标题的老条目补名字（不带 mode 也认得出它）', response.json?.renamed === true, response.text)
check(
  '补名字只补名字，两套文案原样不动',
  sameJson(textsOf(favoriteItems().find((item) => item.text === '没有名字的一句')), {
    h3: { text: '没有名字的一句', mode: 'image2image' },
    qwen: { text: '没有名字的一句', mode: 'image2image' },
  }),
  JSON.stringify(favoriteItems().find((item) => item.text === '没有名字的一句')),
)
check('补名字没有新增条目', favoriteItems().length === countBeforeDupe, `${countBeforeDupe} → ${favoriteItems().length}`)

// ---- 改一条里的某个版本 / 改标题 / 删掉某一版
const dualId = (favoriteItems().find((item) => item.title === '双版本') || {}).id || ''
const dualCreatedAt = (favoriteItems().find((item) => item.title === '双版本') || {}).createdAt
response = await call('/favorites/update', { id: dualId, provider: 'qwen', text: 'Qwen 改过' })
const afterTextUpdate = favoriteItems().find((item) => item.id === dualId) || null
check('改某一版的文案成功', response.status === 200, `${response.status} ${response.text}`)
check('Qwen 那版换了文案', afterTextUpdate?.texts?.qwen?.text === 'Qwen 改过', JSON.stringify(afterTextUpdate))
check('H3 那版一个字没动', afterTextUpdate?.texts?.h3?.text === 'H3 改过', JSON.stringify(afterTextUpdate))
check('标题没被顺手改掉', afterTextUpdate?.title === '双版本', JSON.stringify(afterTextUpdate))
check('保存时间没被刷新', afterTextUpdate?.createdAt === dualCreatedAt, JSON.stringify(afterTextUpdate?.createdAt))
check(
  '响应带回 { items, limit }',
  Array.isArray(response.json?.items) && response.json?.limit === 10,
  JSON.stringify({ limit: response.json?.limit }),
)
check('写盘之后没有留下临时文件', !fs.existsSync(`${FAVORITES}.scratch`), '留下了 favorites.json.scratch')

// 不支持跨清单移动：body 里带 mode 也不看。只给 mode 时说清「没说改什么」，
// 文案和归属一个字都不动。
const rawBeforeModeUpdate = favoritesRaw()
response = await call('/favorites/update', { id: dualId, provider: 'qwen', mode: 'image2image' })
check('只给 mode 时 400（这一版不搬清单）', response.status === 400, `${response.status} ${response.text}`)
check(
  '并说明要改的是文案或标题',
  String(response.json?.error || '').includes('没说要改哪一版'),
  response.text,
)
check('被拒的那次没写盘', favoritesRaw() === rawBeforeModeUpdate, 'favorites.json 被改写了')
// 带 mode 一起改文案：mode 被忽略，条目归属和两版镜像都不动。
response = await call('/favorites/update', { id: dualId, provider: 'qwen', text: 'Qwen 改过', mode: 'image2image' })
const afterTextWithMode = favoriteItems().find((item) => item.id === dualId) || null
check(
  '改文案时 body 里的 mode 被忽略，条目归属不变',
  afterTextWithMode?.mode === 'text2image' &&
    afterTextWithMode?.texts?.qwen?.mode === 'text2image' &&
    afterTextWithMode?.texts?.qwen?.text === 'Qwen 改过',
  JSON.stringify(afterTextWithMode),
)

// 给只有 H3 版本的那条补上 Qwen 版
const h3OnlyId = (favoriteItems().find((item) => item.title === '跟设置走 H3') || {}).id || ''
response = await call('/favorites/update', { id: h3OnlyId, provider: 'qwen', text: '后补的 Qwen 版' })
const h3OnlyAfter = favoriteItems().find((item) => item.id === h3OnlyId) || null
check(
  '给只有 H3 版本的条目补上 Qwen 那版',
  sameJson(Object.keys(textsOf(h3OnlyAfter)), ['h3', 'qwen']) && h3OnlyAfter?.texts?.qwen?.text === '后补的 Qwen 版',
  JSON.stringify(h3OnlyAfter),
)
check('补上 Qwen 版后镜像仍是 H3 那版', h3OnlyAfter?.text === '跟着 H3 的那句', JSON.stringify(h3OnlyAfter))

// 改标题不影响任何一个版本
response = await call('/favorites/update', { id: dualId, provider: 'h3', title: '改过的标题' })
const afterRename = favoriteItems().find((item) => item.id === dualId) || null
check('改标题成功', afterRename?.title === '改过的标题', JSON.stringify(afterRename))
check(
  '改标题时两个版本都还在、内容没变',
  sameJson(textsOf(afterRename), {
    h3: { text: 'H3 改过', mode: 'text2image' },
    qwen: { text: 'Qwen 改过', mode: 'text2image' },
  }),
  JSON.stringify(afterRename),
)
check(
  '改标题没有变成两条',
  favoriteItems().filter((item) => item.id === dualId).length === 1 && favoriteItems().filter((item) => item.title === '改过的标题').length === 1,
  JSON.stringify(favoriteItems().map((item) => item.title)),
)

// ---- 改标题撞车：同一份清单里不许重名
//
// 数据缺口补在这里：名字是用户在主界面上认出这条词条的唯一线索，两条同名就是
// 两条都认不出来。撞车要 409、要点出撞了哪条，而且文件一个字都不许变。
const renameTarget = favoriteItems().find((item) => item.title === '跟设置走 H3') || null
const rawBeforeClash = favoritesRaw()
response = await call('/favorites/update', { id: renameTarget?.id, title: '两套都在' })
check('改名撞同一份清单里的另一条时 409', response.status === 409, `${response.status} ${response.text}`)
check(
  '报错点出撞了哪条、在哪份清单',
  String(response.json?.error || '').includes('文生图这份清单里已经有一条叫「两套都在」的'),
  response.text,
)
check('被拒绝的改名一个字都没落盘', favoritesRaw() === rawBeforeClash, 'favorites.json 被改写了')
check(
  '撞车之后原来那条名字没变',
  favoriteItems().find((item) => item.id === renameTarget?.id)?.title === '跟设置走 H3',
  JSON.stringify(favoriteItems().find((item) => item.id === renameTarget?.id)),
)
// 同名在**另一份**清单里不算撞车：文生图里叫「夜色」不影响改图里也叫「夜色」。
response = await call('/favorites/update', { id: renameTarget?.id, title: '老扁平的' })
check(
  '改成另一份清单里已有的名字不算撞车',
  response.status === 200 &&
    favoriteItems().find((item) => item.id === renameTarget?.id)?.title === '老扁平的' &&
    favoriteItems().find((item) => item.id === renameTarget?.id)?.mode === 'text2image',
  `${response.status} ${response.text}`,
)
check(
  '另一份清单里那条同名条目还在（没被顺手改掉）',
  Boolean(byTitle(favoriteItems(), '老扁平的', 'image2image')),
  JSON.stringify(favoriteItems().filter((item) => item.title === '老扁平的')),
)
response = await call('/favorites/update', { id: renameTarget?.id, title: '跟设置走 H3' })
check('改回原名也成功（自己和自己不算撞车）', response.status === 200, `${response.status} ${response.text}`)

// 删掉某一版
response = await call('/favorites/update', { id: dualId, provider: 'qwen', remove: true })
const afterRemoveVersion = favoriteItems().find((item) => item.id === dualId) || null
check('删掉 Qwen 那版成功', response.status === 200, `${response.status} ${response.text}`)
check('只剩 H3 那版一个版本', sameJson(Object.keys(textsOf(afterRemoveVersion)), ['h3']), JSON.stringify(afterRemoveVersion))
check('删掉一个版本后这条词条还在', Boolean(afterRemoveVersion), JSON.stringify(afterRemoveVersion))

// 删到没有版本 → 400，且一个字都不写
const rawBeforeLastRemove = favoritesRaw()
response = await call('/favorites/update', { id: dualId, provider: 'h3', remove: true })
check('删到零个版本时 400', response.status === 400, `${response.status} ${response.text}`)
check(
  '并说明至少保留 H3 或 Qwen 其中一个版本',
  String(response.json?.error || '').includes('至少保留 H3 或 Qwen 其中一个版本'),
  response.text,
)
check('被拒绝的删除没有写盘', favoritesRaw() === rawBeforeLastRemove, 'favorites.json 被改写了')
check('这一条还在文件里', Boolean(favoriteItems().find((item) => item.id === dualId)), JSON.stringify(favoriteItems().map((item) => item.title)))

// 404 / 400 两种拒绝
response = await call('/favorites/update', { id: 'p-不存在的', provider: 'h3', text: '一句' })
check('找不到 id 时 404', response.status === 404, `${response.status} ${response.text}`)
check('404 是中文提示', /[\u4e00-\u9fa5]/.test(String(response.json?.error || '')), response.text)
const rawBeforeBadUpdates = favoritesRaw()
response = await call('/favorites/update', { id: dualId, provider: 'dall-e', text: '一句' })
check('未知 provider 时 400', response.status === 400, `${response.status} ${response.text}`)
check(
  '并说明只能选两套服务',
  String(response.json?.error || '').includes('H3-Image') && String(response.json?.error || '').includes('Qwen-Image-2.1'),
  response.text,
)
response = await call('/favorites/update', { id: dualId, text: '一句' })
check('没说改哪一版时 400', response.status === 400, `${response.status} ${response.text}`)
response = await call('/favorites/update', { id: dualId, provider: 'qwen', remove: true })
check('删一个本来就没有的版本时 400', response.status === 400, `${response.status} ${response.text}`)
response = await call('/favorites/update', { id: dualId, provider: 'h3' })
check('什么都没说时 400', response.status === 400, `${response.status} ${response.text}`)
check('并提示说清要改什么', String(response.json?.error || '').includes('没说要改哪一版'), response.text)
response = await call('/favorites/update', { id: dualId, provider: 'h3', text: '   ' })
check('把某一版改成空文案时 400', response.status === 400, `${response.status} ${response.text}`)
check('空文案照旧报提示词是空的', String(response.json?.error || '').includes('提示词是空的'), response.text)
check('这一串被拒的改写一个字都没落盘', favoritesRaw() === rawBeforeBadUpdates, 'favorites.json 被改写了')

// 写盘是原子的：让临时文件那条路径被一个目录占住，写必然失败，旧文件必须一字不变。
const rawBeforeAtomic = favoritesRaw()
fs.rmSync(`${FAVORITES}.scratch`, { recursive: true, force: true })
fs.mkdirSync(`${FAVORITES}.scratch`, { recursive: true })
response = await call('/favorites/update', { id: dualId, provider: 'h3', text: '写不进去的一句' })
check('写盘失败时返回 500', response.status === 500, `${response.status} ${response.text}`)
check('写盘失败时旧文件一个字没变', favoritesRaw() === rawBeforeAtomic, 'favorites.json 被改成了半截')
fs.rmSync(`${FAVORITES}.scratch`, { recursive: true, force: true })
check('清掉占位目录后没有留下临时文件', !fs.existsSync(`${FAVORITES}.scratch`), '留下了 favorites.json.scratch')

// ---- 2.4.0 之前写的文件：那层上的 mode 是「出图方式」的镜像，不是清单归属。
// 用户明确要求老数据全部归改图，所以按**文件自己的版本号**判断，不去猜那个 mode。
const LEGACY_FILE = {
  version: 1,
  items: [
    { id: 'legacy-t2i', title: '老文件里写着文生图', mode: 'text2image', text: '老文件里的一句', createdAt: 1 },
    { id: 'legacy-i2i', title: '老文件里写着改图', mode: 'image2image', text: '老文件里的另一句', createdAt: 2 },
    {
      id: 'legacy-texts',
      title: '老文件里两版都在',
      mode: 'text2image',
      texts: { h3: { text: 'H3 那版', mode: 'text2image' }, qwen: { text: 'Qwen 那版', mode: 'image2image' } },
      createdAt: 3,
    },
  ],
}
fs.writeFileSync(FAVORITES, JSON.stringify(LEGACY_FILE, null, 2), 'utf8')
const legacyFileRaw = favoritesRaw()
response = await call('/favorites')
// 迁移只发生在读的那一侧：这里要的是**接口读回来的形状**，不是磁盘上的原文。
const legacyItems = Array.isArray(response.json?.items) ? response.json.items : []
check(
  '没有清单版本号的旧文件：条目上写着文生图也一律归改图',
  legacyItems.length === 3 && legacyItems.every((item) => item.mode === 'image2image'),
  JSON.stringify(legacyItems.map((item) => [item.id, item.mode])),
)
check(
  '旧文件读进来时每版镜像也跟着条目归改图',
  legacyItems.every((item) => Object.values(textsOf(item)).every((version) => version.mode === 'image2image')),
  JSON.stringify(legacyItems.map((item) => [item.id, Object.values(textsOf(item)).map((version) => version.mode)])),
)
check('读旧文件不改写它（还是原来的字节）', favoritesRaw() === legacyFileRaw, 'favorites.json 被读操作改写了')
// 将来某个版本写出更高版本号的文件：按「已经懂清单」读，别把它分好的两份压平。
fs.writeFileSync(
  FAVORITES,
  JSON.stringify(
    {
      version: 3,
      items: [{ id: 'future-1', title: '将来的文件', mode: 'text2image', texts: { h3: { text: '将来的那句', mode: 'text2image' } }, createdAt: 5 }],
    },
    null,
    2,
  ),
  'utf8',
)
response = await call('/favorites')
check(
  '文件版本号比当前新时按清单读（不当作老文件压平成改图）',
  Array.isArray(response.json?.items) && response.json.items[0]?.mode === 'text2image',
  `${response.status} ${response.text}`,
)
fs.writeFileSync(FAVORITES, JSON.stringify(LEGACY_FILE, null, 2), 'utf8')
response = await call('/favorites', { title: '迁移之后新建的文生图', text: '迁移之后新建的一句', mode: 'text2image' })
const migratedFile = JSON.parse(favoritesRaw())
check('写一次之后文件带上清单版本号 2', migratedFile.version === 2, String(migratedFile.version))
check(
  '迁移之后新建的条目照旧能落进文生图（老数据归改图不等于以后不能分）',
  byText(favoriteItems(), '迁移之后新建的一句')?.mode === 'text2image',
  `${response.status} ${response.text}`,
)
check(
  '老条目写盘之后仍然留在改图',
  favoriteItems().filter((item) => String(item.id).startsWith('legacy-')).every((item) => item.mode === 'image2image'),
  JSON.stringify(favoriteItems().map((item) => [item.id, item.mode])),
)
// 收尾：换一份合成的 10 条（文生图那份正好满 10 条）放回去，后面的导出 / 导入
// 两节接着用。合成而不是保留上一节的结果，是为了让导出的条数断言不依赖上面
// 攒出来的状态。
const TEN_ON_DISK = {
  version: 2,
  items: Array.from({ length: 10 }, (_, index) => ({
    id: `t2i-${index + 1}`,
    title: `第${index + 1}条`,
    mode: 'text2image',
    texts: { h3: { text: `第${index + 1}条常用`, mode: 'text2image' } },
    createdAt: 200 + index,
  })),
}
fs.writeFileSync(FAVORITES, JSON.stringify(TEN_ON_DISK, null, 2), 'utf8')
response = await call('/settings', { imageProvider: providerBeforeTexts })
check('退出这一节时出图服务回到原样', response.json?.settings?.imageProvider === providerBeforeTexts, response.text)
check('退出这一节时又回到 10 条常用提示词', favoriteItems().length === 10, String(favoriteItems().length))

// 上限只拦「新建」：10 条满了，同标题再存照样并进那一条，不会变成 11 条。
response = await call('/favorites', { title: '第5条', text: '满了也能并进这一条', mode: 'text2image', provider: 'h3' })
check('10 条满了以后同标题再存仍然 merged', response.json?.merged === true, `${response.status} ${response.text}`)
check('满了并版本也没有变成 11 条', favoriteItems().length === 10, String(favoriteItems().length))
check(
  '第 5 条那一版被换掉，仍然只有一条（上限按条算）',
  sameJson(textsOf(favoriteItems().find((item) => item.title === '第5条')), {
    h3: { text: '满了也能并进这一条', mode: 'text2image' },
  }),
  JSON.stringify(favoriteItems().find((item) => item.title === '第5条')),
)

// ====================================== 6) 精修：一张图、一句原话、从头到尾

// 精修现在只收一张图、只发用户原文。这一节走真实链路：提交 → 队列 / 直连 → 落库
// → 画廊 / 历史 / 归档，每一处都得还是那句原话，也不能再冒出旧字段。
const ONE_REF = [{ dataUrl: PNG, role: 'subject' }]
const EDIT_TEXT = '把背景换成雨夜街景'

const queuedEdit = await call('/edit', { note: EDIT_TEXT, refs: ONE_REF })
check('队列模式下精修被受理', queuedEdit.status === 200 && Boolean(queuedEdit.json?.job?.id), queuedEdit.text)
check(
  '受理的任务里那句原话没被加工',
  queuedEdit.json?.job?.request?.prompt === EDIT_TEXT,
  JSON.stringify(queuedEdit.json?.job?.request),
)
const queuedEditJob = await waitFor(async () => {
  const job = await findJob(queuedEdit.json?.job?.id)
  return job && job.status === 'done' ? job : null
}, 20000)
check('队列模式下的精修完成', Boolean(queuedEditJob), JSON.stringify(queuedEditJob && queuedEditJob.status))

const queuedEditMeta = sidecarOf(queuedEditJob?.items?.[0]?.name)
check('队列落库的旁车写下的就是用户原话', queuedEditMeta?.prompt === EDIT_TEXT, JSON.stringify(queuedEditMeta))
check(
  '旁车里不再有预设 / 直发开关 / 用途 / 缺图这些旧字段',
  Boolean(queuedEditMeta) &&
    !('refRoles' in queuedEditMeta) &&
    !('presetId' in queuedEditMeta) &&
    !('verbatim' in queuedEditMeta) &&
    !('missing' in queuedEditMeta) &&
    !('note' in queuedEditMeta),
  Object.keys(queuedEditMeta || {}).join(','),
)
check(
  '旁车记下了参考图副本（对比图要用）',
  Array.isArray(queuedEditMeta?.refFiles) && queuedEditMeta.refFiles.length === 1,
  JSON.stringify(queuedEditMeta?.refFiles),
)
check('队列那条确实走的是队列落库', queuedEditMeta?.queueJobId === EDIT_TASK_ID, JSON.stringify(queuedEditMeta?.queueJobId))

// 文生图那一侧从来没有参考图，不能被这条改动捎带上字段。
const textRows = [...rowsByIndex(TASK_ID).values()].flat()
check(
  '文生图结果的旁车里没有参考图用途字段',
  textRows.length > 0 && textRows.every((meta) => !('refRoles' in meta)),
  JSON.stringify(textRows.map((meta) => meta.name)),
)

const legacySidecar = path.join(out, '20240101-090000-5.json')
const legacyRaw = fs.readFileSync(legacySidecar, 'utf8')

response = await call('/history')
const historyItems = Array.isArray(response.json?.items) ? response.json.items : []
const historyEdit = historyItems.find((item) => item.name === queuedEditMeta?.name)
check('/history 的精修条目也是那句原话', historyEdit?.prompt === EDIT_TEXT, JSON.stringify(historyEdit))
const historyText = historyItems.find((item) => item.name === textRows[0]?.name)
check(
  '/history 的文生图条目不补参考图字段',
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
// 归属与实际尺寸：新写的旁车有，老旁车没有——读的时候必须归一到 H3-Image，
// 否则画廊「按这张的参数重做」会把老图当成另一套服务做的。
check(
  '没有服务归属的老旁车读作 H3-Image',
  historyLegacy?.provider === 'h3',
  JSON.stringify(historyLegacy?.provider),
)
check(
  '老旁车没有实际尺寸时给空串（不是 undefined）',
  historyLegacy?.actualSize === '',
  JSON.stringify(historyLegacy?.actualSize),
)

// 直连模式是另一条写库的路，它也必须记住同一句话。
response = await call('/settings', { imageApiMode: 'sync' })
check(
  '切到直连模式',
  response.status === 200 && response.json?.settings?.imageApiMode === 'sync',
  `${response.status} ${response.text}`,
)

const directEdit = await call('/edit', { note: EDIT_TEXT, refs: ONE_REF })
check('直连模式下精修被受理', directEdit.status === 200 && Boolean(directEdit.json?.job?.id), directEdit.text)
check(
  '直连受理时也是那句原话',
  directEdit.json?.job?.request?.prompt === EDIT_TEXT,
  JSON.stringify(directEdit.json?.job?.request),
)
const directEditJob = await waitFor(async () => {
  const job = await findJob(directEdit.json?.job?.id)
  return job && job.status === 'done' ? job : null
}, 20000)
check('直连模式下的精修完成', Boolean(directEditJob), JSON.stringify(directEditJob && directEditJob.status))
const directEditMeta = sidecarOf(directEditJob?.items?.[0]?.name)
check('直连落库的旁车也是原话', directEditMeta?.prompt === EDIT_TEXT, JSON.stringify(directEditMeta))
check('直连那条确实走的是直连接口落库', directEditMeta?.queueJobId === '', JSON.stringify(directEditMeta?.queueJobId))

response = await call('/jobs')
const recent = Array.isArray(response.json?.recent) ? response.json.recent : []
check(
  '最近任务列表带着新字段照常返回',
  response.status === 200 && recent.length > 0,
  `${response.status} ${response.text.slice(0, 200)}`,
)
check(
  '刚做完的两条精修任务都在最近列表里',
  recent.some((job) => job.id === queuedEdit.json?.job?.id) && recent.some((job) => job.id === directEdit.json?.job?.id),
  JSON.stringify(recent.map((job) => job.id)),
)

response = await call(`/jobs/${encodeURIComponent(directEdit.json?.job?.id || '')}`)
check(
  '单张任务查询不因这次改动报错',
  response.status === 200 && response.json?.job?.id === directEdit.json?.job?.id,
  `${response.status} ${response.text.slice(0, 200)}`,
)
check(
  '任务视图里的 request 只剩回填要用的字段',
  ['mode', 'prompt', 'size', 'batch'].every((key) => key in (response.json?.job?.request || {})) &&
    !('presetId' in (response.json?.job?.request || {})) &&
    !('roles' in (response.json?.job?.request || {})) &&
    !('verbatim' in (response.json?.job?.request || {})) &&
    !('missing' in (response.json?.job?.request || {})),
  JSON.stringify(response.json?.job?.request),
)

// 归档是就地改写一条旁车，最容易把字段悄悄丢掉。
const archivable = directEditMeta?.name
response = await call('/archive', { name: archivable, archived: true })
check(
  '单张归档照常读到这条记录',
  response.status === 200 && response.json?.archived === true,
  `${response.status} ${response.text}`,
)
check('归档后原话没有丢', sidecarOf(archivable)?.prompt === EDIT_TEXT, JSON.stringify(sidecarOf(archivable)))
response = await call('/archive', { name: archivable, archived: false })
check(
  '取消归档后原话还在',
  response.status === 200 && sidecarOf(archivable)?.prompt === EDIT_TEXT,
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

// The durable record is what survives a restart. It has to carry the sentence
// that went out, or "填回面板" after a restart reopens an empty box; and it must
// never claim to be retryable — the submit body is gone.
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
  '磁盘记录存了这次发出去的那句话（重启后也能填回）',
  Boolean(taskRecord) && taskRecord.prompt === FAILED_PROMPT,
  JSON.stringify(taskRecord && { prompt: taskRecord.prompt }),
)
check(
  '磁盘记录里不再有预设 / 直发开关 / 用途 / 缺图字段',
  Boolean(taskRecord) &&
    !('presetId' in taskRecord) &&
    !('verbatim' in taskRecord) &&
    !('roles' in taskRecord) &&
    !('missing' in taskRecord) &&
    !('variant' in taskRecord),
  Object.keys(taskRecord || {}).join(','),
)

// A text prompt has no wording of its own, so the case that matters is an edit
// that never made it to the queue: its record must carry the sentence, or a
// restart reopens the requirement box empty.
const FAILED_EDIT_NOTE = '把背景换成海边'
const submitEdit = await call('/edit', {
  refs: [{ role: 'subject', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }],
  note: FAILED_EDIT_NOTE,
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
  '失败编辑的视图里带着那句原话',
  Boolean(failedEditJob) && failedEditJob.request?.prompt === FAILED_EDIT_NOTE,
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
  '失败编辑的磁盘记录存下了那句原话',
  Boolean(failedEditRecord) && failedEditRecord.prompt === FAILED_EDIT_NOTE,
  JSON.stringify(failedEditRecord && { prompt: failedEditRecord.prompt }),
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

// =========================== 8) 只剩两个场景：精修的新契约 + 五格模板

/**
 * /presets 这个端点已经没有了：产品只剩文生图与精修，没有「处理方式」可以选。
 * 它必须真的不在了，而不是返回一个空列表——客户端按 404 判断。
 */
const noPresets = await call('/presets')
check('/presets 已经不在了', noPresets.status === 404, `${noPresets.status} ${noPresets.text}`)
check(
  '找不到时说的是未知端点',
  String(noPresets.json?.error || '').includes('未知的 GET 端点'),
  noPresets.text,
)

// 精修只收一张图：两张必须被拒，而且拒得能看懂。
const twoRefs = await call('/edit', {
  refs: [
    { role: 'subject', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
    { role: 'scene', dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
  ],
  note: '把两张图合在一起',
  size: '1024x1024',
})
check('两张参考图被拒绝', twoRefs.status === 400, `${twoRefs.status} ${twoRefs.text}`)
check(
  '拒绝时说清精修一次只处理一张图',
  String(twoRefs.json?.error || '').includes('精修一次只处理一张图'),
  twoRefs.text,
)

// 没写要改什么也必须被拒——精修不存在「什么都不用说」的路径。
const emptyNote = await call('/edit', {
  refs: [{ dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }],
  note: '   ',
  size: '1024x1024',
})
check('空指令被拒绝', emptyNote.status === 400, `${emptyNote.status} ${emptyNote.text}`)
check(
  '空指令的提示是「先写下想让这张图怎么变」',
  String(emptyNote.json?.error || '').includes('先写下想让这张图怎么变'),
  emptyNote.text,
)

// 单图成功路径：请求里的 prompt 与用户写的一字不差，附带字段也没多出来。
const singleEdit = await call('/edit', {
  refs: [{ dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }],
  note: '把围巾换成红色针织款',
  size: '896x1216',
})
check('单张图能正常提交', singleEdit.status === 200 && Boolean(singleEdit.json?.job?.id), singleEdit.text)
check(
  '提交的提示词就是用户原话',
  singleEdit.json?.job?.request?.prompt === '把围巾换成红色针织款',
  JSON.stringify(singleEdit.json?.job?.request),
)
check(
  '请求里不再带预设 / 直发开关 / 用途 / 缺图字段',
  Boolean(singleEdit.json?.job?.request) &&
    !('presetId' in singleEdit.json.job.request) &&
    !('verbatim' in singleEdit.json.job.request) &&
    !('roles' in singleEdit.json.job.request) &&
    !('missing' in singleEdit.json.job.request) &&
    !('variant' in singleEdit.json.job.request),
  JSON.stringify(singleEdit.json?.job?.request),
)

// 提示词助手整条路已经删掉：POST /prompt 不再存在，请求带着旧字段也一样。
// 2.1.0 的最后一次调用者（面板上那两个按钮）也一起删了，所以这里是 404 而不是
// 一份还能用的回话——谁把端点加回来，这一条就红。
response = await call('/prompt', {
  mode: 'edit-instruction',
  idea: '围巾想换成红色针织的',
  presetId: 'bg-replace',
  roles: ['subject', 'background'],
})
check('/prompt 端点已不存在（404）', response.status === 404, `${response.status} ${response.text}`)
check(
  '404 说的是「未知的 POST 端点：prompt」',
  String(response.json?.error || '').includes('未知的 POST 端点：prompt'),
  response.text,
)
// 有人把它叫成「assist」：这个名字也一并确认不存在，免得只是改了路径名。
response = await call('/assist', { idea: '随便写一句' })
check('/assist 端点同样不存在（404）', response.status === 404, `${response.status} ${response.text}`)

// /capabilities 里不再有 LLM 那一栏：面板顶栏只报出图服务。
response = await call('/capabilities')
check('/capabilities 正常应答', response.status === 200, `${response.status} ${response.text}`)
check(
  '/capabilities 没有 LLM 字段',
  response.status === 200 &&
    !('llm' in (response.json || {})) &&
    Object.keys(response.json?.baseUrls || {}).sort().join(',') === 'image,sync',
  JSON.stringify({ keys: Object.keys(response.json || {}), baseUrls: response.json?.baseUrls }),
)

// 预览与提交同源：预览显示的就是将发出去的那句原话。
response = await call('/preview', { refs: [{ role: 'subject' }], note: '把围巾换成红色针织款' })
check(
  '预览回显的就是用户原文',
  response.status === 200 && response.json?.prompt === '把围巾换成红色针织款',
  response.text,
)
check('预览标记成图生图', response.json?.mode === 'image2image', String(response.json?.mode))
check(
  '预览也不再带预设字段',
  response.status === 200 && !('presetId' in (response.json || {})) && !('roles' in (response.json || {})),
  JSON.stringify(response.json),
)
response = await call('/preview', { refs: [{ role: 'subject' }, { role: 'scene' }], note: '合在一起' })
check('预览也拒绝两张图', response.status === 400, `${response.status} ${response.text}`)
response = await call('/preview', { refs: [{ role: 'subject' }], note: '' })
check('预览也拒绝空指令', response.status === 400, `${response.status} ${response.text}`)
response = await call('/preview', { refs: [] })
check('一张图都没有时返回 400', response.status === 400, `${response.status} ${response.text}`)
check(
  '文案说清没有图就走文生图',
  String(response.json?.error || '').includes('写一句话出图'),
  response.text,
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

// ===================================== 9) 参考图副本：每条保存路径都要有

/*
 * 现象（用户原话）：「对归档图片使用『继续改这张』后，生成图对比视图下找不到
 * 参考图了。」对比视图只认两样东西：结果旁车的 `refFiles`，或者任务目录里的
 * `ref-1.png`（宿主 /taskref 取回）。所以这两样任何一条断了，屏幕上都变成
 * 「这张没有原图：当时没留下原图副本」。
 *
 * 这一节把两条都钉住，其中 9.1 是这次真正红掉的那条：任务在服务端做完了、本机
 * 却没取回来，DSH 重启后自动接着取回——这条路拿到的结果，参考图副本也要在，
 * 而且 /file 与 /taskref 两条路都得取得到原图。
 */

/** 一个磁盘上的 JSON；不存在或读不动就是 null。 */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

const REF_FETCH = (root, name) => fetch(`${root}/file/${encodeURIComponent(String(name || ''))}`)

// ---- 9.1 重启后继续取回，结果旁边仍有原图副本

failEditStatus = true
const resumeEdit = await call('/edit', {
  prompt: '重启之后还要能对比',
  refs: [{ dataUrl: PNG }],
  size: '1024x1024',
  seed: 31,
})
const resumeId = resumeEdit.json?.job?.id || ''
check('重启那一节：精修被受理', resumeEdit.status === 200 && Boolean(resumeId), resumeEdit.text)

// 45 次连续读不到进度 = 插件认定的「待取回」；结果还在服务端，本机没有。
const waitUnretrieved = await waitFor(async () => {
  const job = await findJob(resumeId)
  return job && job.status === 'unretrieved' ? job : null
}, 60000)
check('重启那一节：任务以「待取回」收场', Boolean(waitUnretrieved), JSON.stringify(waitUnretrieved && waitUnretrieved.status))

const resumeRecordPath = path.join(home, '.glow', 'tasks', `${resumeId}.json`)
await waitFor(() => (fs.existsSync(resumeRecordPath) ? true : null), 5000)
const resumeRecord = readJson(resumeRecordPath)
const resumeRemoteId = String(resumeRecord?.remoteId || '')
check(
  '重启那一节：记录里留着服务端任务号',
  Boolean(resumeRemoteId) && editTasks.has(resumeRemoteId),
  JSON.stringify(resumeRecord && { remoteId: resumeRecord.remoteId, status: resumeRecord.status }),
)
check(
  '重启那一节：记录里 referenceFiles 有 1 项',
  Array.isArray(resumeRecord?.referenceFiles) && resumeRecord.referenceFiles.length === 1,
  JSON.stringify(resumeRecord && resumeRecord.referenceFiles),
)
const resumeTaskCopy = path.join(home, '.glow', 'tasks', resumeId, 'ref-1.png')
check('重启那一节：任务目录里确实存着那张参考图', fs.existsSync(resumeTaskCopy), resumeTaskCopy)

// 服务恢复。DSH 重启：同一个 HOME、同一个保存目录，一份新的插件实例——内存里的
// 任务没了，只有记录与任务目录还在。
failEditStatus = false
const second = await startInstance()
const base2 = second.base

// 插件自己启动时也会试一次，但用户手上真正有的是「继续取回」这个按钮；这里按
// 按钮走，正是页面会发出的那一次请求。
await waitFor(async () => {
  const probe = await call('/jobs', null, {}, base2).catch(() => null)
  return probe && probe.status === 200 ? probe : null
}, 10000)
const manualResume = await call('/jobs/resume', { id: resumeId }, {}, base2)
check(
  '重启那一节：重启后点「继续取回」被受理',
  manualResume.status === 200 && Boolean(manualResume.json?.job?.id),
  `${manualResume.status} ${manualResume.text.slice(0, 200)}`,
)

const collectedAfterRestart = await waitFor(async () => {
  const res = await call(`/jobs/${encodeURIComponent(resumeId)}`, null, {}, base2)
  const job = res.json?.job
  return job && job.status === 'done' && Array.isArray(job.items) && job.items.length > 0 ? job : null
}, 60000)
check(
  '重启那一节：重启后接着取回并完成',
  Boolean(collectedAfterRestart),
  JSON.stringify(collectedAfterRestart && collectedAfterRestart.status),
)

const resumedName = collectedAfterRestart?.items?.[0]?.name || ''
const resumedMeta = sidecarOf(resumedName)
const resumedRef = resumedMeta && Array.isArray(resumedMeta.refFiles) ? resumedMeta.refFiles[0] : ''
check('重启那一节：结果旁车记下了 refFiles', Boolean(resumedRef), JSON.stringify(resumedMeta && resumedMeta.refFiles))
check('重启那一节：参考图副本就写在结果旁边', Boolean(resumedRef) && exists(resumedRef), String(resumedRef))

const resumedRefFetch = await REF_FETCH(base2, resumedRef)
check(
  '重启那一节：对比视图能取回这张参考图（/file）',
  resumedRefFetch.status === 200 && String(resumedRefFetch.headers.get('content-type') || '').startsWith('image/png'),
  `${resumedRefFetch.status} ${resumedRefFetch.headers.get('content-type')}`,
)
const resumedTaskRefFetch = await fetch(`${base2}/taskref/${encodeURIComponent(resumeId)}/1`)
check(
  '重启那一节：本地任务号也能取回参考图（/taskref）',
  resumedTaskRefFetch.status === 200,
  String(resumedTaskRefFetch.status),
)
// 画廊回退用的是旁车里的 queueJobId，也就是服务端任务号；这条路必须真的通。
const resumedRemoteRefFetch = await fetch(`${base2}/taskref/${encodeURIComponent(resumeRemoteId)}/1`)
check(
  '重启那一节：服务端任务号也能取回参考图（/taskref 回退）',
  resumedRemoteRefFetch.status === 200,
  String(resumedRemoteRefFetch.status),
)

// ---- 9.2 归档 → 继续改这张 → 再精修，新结果的对比视图能取到参考图

// 这张结果本身带着参考图副本，归档只翻标记，副本与记录都该原样留着。
const sourceName = resumedName
const sourceMeta = sidecarOf(sourceName)
check(
  '归档那一节：拿来当素材的这张结果自己有参考图副本',
  Array.isArray(sourceMeta?.refFiles) && sourceMeta.refFiles.length === 1,
  JSON.stringify(sourceMeta && sourceMeta.refFiles),
)

response = await call('/archive', { name: sourceName, archived: true })
check('归档那一节：归档成功', response.status === 200 && response.json?.archived === true, response.text)
const archivedSource = await call('/history?limit=200&archived=1')
const archivedSourceItem = (archivedSource.json?.items || []).find((item) => item.name === sourceName)
check(
  '归档那一节：归档后记录里的参考图副本没丢',
  Array.isArray(archivedSourceItem?.refFiles) && archivedSourceItem.refFiles.length === 1,
  JSON.stringify(archivedSourceItem && archivedSourceItem.refFiles),
)

// 「继续改这张」就是从 /file 把这张图读回页面，再当作参考图提交。
const sourceBytes = await REF_FETCH(base, sourceName)
const sourceBuffer = Buffer.from(await sourceBytes.arrayBuffer())
const archivedAsRef = `data:image/png;base64,${sourceBuffer.toString('base64')}`

const fromArchive = await call('/edit', {
  prompt: '在归档的那张上继续改',
  refs: [{ dataUrl: archivedAsRef }],
  size: '1024x1024',
  seed: 32,
})
const fromArchiveId = fromArchive.json?.job?.id || ''
check('归档那一节：用归档图当参考图提交被受理', fromArchive.status === 200 && Boolean(fromArchiveId), fromArchive.text)

const fromArchiveJob = await waitFor(async () => {
  const job = await findJob(fromArchiveId)
  return job && job.status === 'done' && Array.isArray(job.items) && job.items.length > 0 ? job : null
}, 30000)
check('归档那一节：新任务完成', Boolean(fromArchiveJob), JSON.stringify(fromArchiveJob && fromArchiveJob.status))

const newName = fromArchiveJob?.items?.[0]?.name || ''
const newMeta = sidecarOf(newName)
const newRef = newMeta && Array.isArray(newMeta.refFiles) ? newMeta.refFiles[0] : ''
check('归档那一节：新结果旁车记下了 refFiles', Boolean(newRef), JSON.stringify(newMeta && newMeta.refFiles))
check('归档那一节：新结果旁边有 *.ref-1.png', Boolean(newRef) && exists(newRef), String(newRef))
check(
  '归档那一节：新结果的副本内容就是归档那张（端到端同一张图）',
  Boolean(newRef) && fs.readFileSync(path.join(out, newRef)).equals(sourceBuffer),
  `${newRef} 与 ${sourceName} 不一致`,
)

const newRefFetch = await REF_FETCH(base, newRef)
check(
  '归档那一节：对比视图能取回参考图（/file）',
  newRefFetch.status === 200 && String(newRefFetch.headers.get('content-type') || '').startsWith('image/png'),
  `${newRefFetch.status} ${newRefFetch.headers.get('content-type')}`,
)
const newTaskRefFetch = await fetch(`${base}/taskref/${encodeURIComponent(fromArchiveId)}/1`)
check(
  '归档那一节：本地任务号能取回参考图（/taskref）',
  newTaskRefFetch.status === 200,
  String(newTaskRefFetch.status),
)

second.server.close()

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
check(
  '导出正好是白名单那么多项设置',
  Object.keys(exportFile?.settings || {}).length === SETTINGS_FIELDS.length,
  JSON.stringify(Object.keys(exportFile?.settings || {})),
)
check(
  '导出里没有 LLM 三项',
  !('llmBaseUrl' in (exportFile?.settings || {})) &&
    !('llmModel' in (exportFile?.settings || {})) &&
    !('llmTimeoutMs' in (exportFile?.settings || {})),
  JSON.stringify(Object.keys(exportFile?.settings || {})),
)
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

/**
 * 导出/导入里每一条的镜像对不对：`text` / `mode` 必须等于「h3 那版，没有 h3
 * 才取 qwen 那版」。安卓只认这三个扁平键，镜像错了它读到的那句就是错的。
 */
function mirrorOk(item) {
  const texts = item && typeof item.texts === 'object' && item.texts ? item.texts : {}
  const keys = ['h3', 'qwen'].filter((id) => texts[id] && typeof texts[id].text === 'string' && texts[id].text)
  if (keys.length === 0) return false
  return item.text === texts[keys[0]].text && item.mode === texts[keys[0]].mode
}
check(
  '导出的每条都带 texts（两套文案的容器）',
  Array.isArray(exportFile?.favorites) &&
    exportFile.favorites.every((item) => item.texts && typeof item.texts === 'object' && !Array.isArray(item.texts)),
  JSON.stringify(exportFile?.favorites && exportFile.favorites.slice(0, 2)),
)
check(
  '导出的每条至少有一套文案（h3 或 qwen）',
  Array.isArray(exportFile?.favorites) &&
    exportFile.favorites.every((item) => ['h3', 'qwen'].some((id) => item.texts && item.texts[id])),
  JSON.stringify(exportFile?.favorites && exportFile.favorites.slice(0, 2)),
)
check(
  '导出的镜像 text/mode 跟着 H3 那版（没有 H3 才取 Qwen）',
  Array.isArray(exportFile?.favorites) && exportFile.favorites.every((item) => mirrorOk(item)),
  JSON.stringify(exportFile?.favorites && exportFile.favorites.slice(0, 2)),
)

// 一份从"另一台设备"拿来的文件：地址换掉、常用提示词只剩两条、还带一个
// 别处的保存目录。source 是 android —— 导入方不该要求它必须是 dsh。
const IMPORT_SETTINGS = {
  imageProvider: 'h3',
  imageApiMode: 'queue',
  imageBaseUrl: `${serviceUrl}/v2`,
  imageQwenBaseUrl: `${serviceUrl}/v2-qwen`,
  imageSyncBaseUrl: `${serviceUrl}/v2-sync`,
  outputDir: 'D:\\别的设备\\glow',
  imageTimeoutMs: 300000,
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
  '响应带回白名单里的各项设置',
  Object.keys(response.json?.settings || {}).length === SETTINGS_FIELDS.length &&
    response.json?.settings?.imageBaseUrl === IMPORT_SETTINGS.imageBaseUrl,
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
  settingsOnDisk?.imageBaseUrl === IMPORT_SETTINGS.imageBaseUrl &&
    settingsOnDisk?.imageTimeoutMs === IMPORT_SETTINGS.imageTimeoutMs,
  JSON.stringify(settingsOnDisk),
)
check(
  '导入把白名单里的每一项都写进了 settings.json',
  Object.keys(settingsOnDisk || {}).sort().join(',') === SETTINGS_FIELDS.slice().sort().join(','),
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
check(
  '只有扁平 text 的老文件：导入后两套版本都填同一句',
  JSON.stringify(importedItems[0]?.texts) ===
    JSON.stringify({
      h3: { text: '导入的原话一', mode: 'image2image' },
      qwen: { text: '导入的原话一', mode: 'image2image' },
    }),
  JSON.stringify(importedItems[0]?.texts),
)
check(
  '老文件导入后的镜像跟着 H3 那版',
  importedItems[0]?.text === '导入的原话一' && importedItems[0]?.mode === 'image2image',
  JSON.stringify(importedItems[0]),
)
check(
  '导入后磁盘上每条都只有 h3/qwen 两个版本键',
  importedItems.every((item) =>
    Object.keys(item.texts || {}).every((key) => key === 'h3' || key === 'qwen'),
  ),
  JSON.stringify(importedItems.map((item) => Object.keys(item.texts || {}))),
)

response = await call('/favorites')
check(
  '读接口拿到的是导入后的两条',
  response.json?.items?.length === 2 && response.json.items[0].title === '导入的一条',
  response.text,
)
check(
  '读接口回来的条目也带 texts 与镜像',
  (response.json?.items || []).every((item) => mirrorOk(item)),
  response.text,
)
response = await call('/settings')
check(
  '读设置拿到的是导入后的地址',
  response.json?.settings?.imageBaseUrl === IMPORT_SETTINGS.imageBaseUrl,
  response.text,
)

// ---- 新文件带 texts：条目归哪份清单看条目 mode；没有条目 mode 时借版本的
//（分两份清单之前那一版写的文件只有版本上这一处能读到归属），两版镜像一律
// 归一到条目 mode。
response = await call('/config/import', {
  ...IMPORT_FILE,
  favorites: [
    {
      title: '两套都在',
      mode: 'image2image',
      texts: {
        h3: { text: 'H3 那版', mode: 'text2image' },
        qwen: { text: 'Qwen 那版', mode: 'image2image' },
      },
    },
    { title: '只有 Qwen', texts: { qwen: { text: 'Qwen 那份', mode: 'image2image' } } },
    { title: '版本上说是文生图', texts: { h3: { text: '版本带过来的那句', mode: 'text2image' } } },
  ],
})
check('带 texts 的文件照样导入成功', response.status === 200, `${response.status} ${response.text}`)
const textsOnDisk = favoriteItemsOnDisk()
check(
  '导入按条目 mode 归清单，两版镜像都归一到它',
  JSON.stringify(textsOnDisk[0]?.texts) ===
    JSON.stringify({
      h3: { text: 'H3 那版', mode: 'image2image' },
      qwen: { text: 'Qwen 那版', mode: 'image2image' },
    }),
  JSON.stringify(textsOnDisk[0]?.texts),
)
check(
  '带 texts 的条目镜像文案跟着 H3 那版、mode 跟着条目',
  textsOnDisk[0]?.text === 'H3 那版' && textsOnDisk[0]?.mode === 'image2image',
  JSON.stringify(textsOnDisk[0]),
)
check(
  '只有 Qwen 版本的条目按原样落下，镜像取 Qwen 那份',
  JSON.stringify(Object.keys(textsOnDisk[1]?.texts || {})) === JSON.stringify(['qwen']) &&
    textsOnDisk[1]?.text === 'Qwen 那份' && textsOnDisk[1]?.mode === 'image2image',
  JSON.stringify(textsOnDisk[1]),
)
check(
  '没有条目 mode 时按版本上的 mode 归清单（老文件不丢归属）',
  textsOnDisk[2]?.mode === 'text2image' && textsOnDisk[2]?.texts?.h3?.mode === 'text2image',
  JSON.stringify(textsOnDisk[2]),
)

// ---- 1.x 导出的旧文件：多三个写提示词的键，仍然能导入，值被忽略
const OLD_FILE = {
  ...IMPORT_FILE,
  settings: {
    ...IMPORT_SETTINGS,
    llmBaseUrl: `${serviceUrl}/v2-llm`,
    llmModel: 'minimax-h3-image',
    llmTimeoutMs: 120000,
  },
}
response = await call('/config/import', OLD_FILE)
check('带 LLM 三项的 1.x 旧文件仍然 200', response.status === 200, `${response.status} ${response.text}`)
check(
  '旧文件里 LLM 三项被忽略，设置里只剩白名单那些项',
  Object.keys(response.json?.settings || {}).length === SETTINGS_FIELDS.length &&
    !('llmBaseUrl' in (response.json?.settings || {})) &&
    !('llmModel' in (response.json?.settings || {})) &&
    !('llmTimeoutMs' in (response.json?.settings || {})),
  JSON.stringify(response.json?.settings),
)
let oldFileOnDisk = null
try {
  oldFileOnDisk = JSON.parse(rawOf(SETTINGS_ON_DISK) || '{}')
} catch {
  /* 下面那条会指出来 */
}
check(
  '旧文件导入后磁盘上也没有 LLM 三项',
  oldFileOnDisk !== null &&
    !('llmBaseUrl' in oldFileOnDisk) &&
    !('llmModel' in oldFileOnDisk) &&
    !('llmTimeoutMs' in oldFileOnDisk),
  JSON.stringify(oldFileOnDisk),
)

// 被拒的文件一个字都不许写。
const settingsNow = rawOf(SETTINGS_ON_DISK)
const favoritesNow = rawOf(FAVORITES)
const REFUSED = [
  ['format 不是 glow-config', { ...IMPORT_FILE, format: 'glow-theme' }],
  ['版本号来自更新的版本', { ...IMPORT_FILE, version: 2 }],
  ['地址不是 http(s)', { ...IMPORT_FILE, settings: { ...IMPORT_SETTINGS, imageSyncBaseUrl: 'ftp://example.com' } }],
  ['常用提示词没有名字', { ...IMPORT_FILE, favorites: [{ text: '没有名字的一句' }] }],
  ['标题超过 40 个字', { ...IMPORT_FILE, favorites: [{ title: '长'.repeat(41), text: '一句' }] }],
  ['原话超过 2000 个字', { ...IMPORT_FILE, favorites: [{ title: '很长', text: '字'.repeat(2001) }] }],
  ['常用提示词不是列表', { ...IMPORT_FILE, favorites: { title: '不是列表' } }],
  // 一条词条里两个内容版本：只认 h3 / qwen 两个键，空版本和「一个版本都没有」
  // 都不收 —— 一份文件写错了键名，静默丢掉会让用户少一份文案还以为搬过来了。
  [
    'texts 里多了 h3/qwen 之外的版本键',
    { ...IMPORT_FILE, favorites: [{ title: '多了键', texts: { h3: { text: '一句' }, 'dall-e': { text: '另一句' } } }] },
  ],
  ['某套版本是空文案', { ...IMPORT_FILE, favorites: [{ title: '空版本', texts: { h3: { text: '   ' } } }] }],
  ['texts 不是对象', { ...IMPORT_FILE, favorites: [{ title: 'texts 写坏', texts: ['一句'] }] }],
  ['texts 里一个版本都没有', { ...IMPORT_FILE, favorites: [{ title: '没有版本', texts: {} }] }],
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
response = await call('/config/import', { ...IMPORT_FILE, settings: { ...IMPORT_SETTINGS, imageSyncBaseUrl: 'ftp://x' } })
check(
  '拒绝时点名是哪个设置项',
  String(response.json?.error || '').includes('imageSyncBaseUrl'),
  response.text,
)

// 版本键写错时点名是第几条、并写清只认 h3 / qwen。
response = await call('/config/import', {
  ...IMPORT_FILE,
  favorites: [
    { title: '好的', text: '一句' },
    { title: '多了键', texts: { h3: { text: '一句' }, 'dall-e': { text: '另一句' } } },
  ],
})
check('版本键写错时点名是第 2 条常用提示词', String(response.json?.error || '').includes('第 2 条常用提示词'), response.text)
check(
  '并写清只认 h3 / qwen（各自对应哪套服务）',
  String(response.json?.error || '').includes('h3') &&
    String(response.json?.error || '').includes('qwen') &&
    String(response.json?.error || '').includes('H3-Image') &&
    String(response.json?.error || '').includes('Qwen-Image-2.1'),
  response.text,
)
check('被拒的这份文件同样一个字都没写', rawOf(SETTINGS_ON_DISK) === settingsNow && rawOf(FAVORITES) === favoritesNow, '被拒绝的文件改写了磁盘')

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
  settings: { ...IMPORT_SETTINGS, imageTimeoutMs: 123000 },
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
  response.json?.settings?.imageTimeoutMs === IMPORT_SETTINGS.imageTimeoutMs,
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

// ==================================== 10) 归档箱读得完：一页 200，剩下的靠 offset
/*
 * 用户报的现象：「当前『归档箱』的图片好像未能显示全部，存在部分遗漏。」
 *
 * 根因在宿主：`listHistory` 对归档列表返回的是 `hidden.slice(0, limit)`，第 201
 * 张起被直接丢掉；页签上的数字用的却是全量计数。于是归档 250 张时，标签写 250、
 * 屏幕上只有 200，多出来的 50 张没有任何入口。
 *
 * 这一节用一个专门的保存目录造 250 条归档（每条一个合成 PNG + 旁车，createdAt
 * 递增），外加 3 张没归档的，逐条验分页：第一页 200、offset=200 拿到剩下 50、
 * 两页名字不重、并集正好 250、非法 offset 按 0、limit 超过 200 被夹到 200，
 * 排序仍是 createdAt 倒序，默认列表与「全部」也同样按 offset 切。
 */
const archiveOut = fs.mkdtempSync(path.join(os.tmpdir(), 'glow-guards-archive-'))
const ARCHIVE_TOTAL = 250
const ACTIVE_TOTAL = 3
const archiveNameOf = (index) => `page-${String(index).padStart(3, '0')}.png`
const liveNameOf = (index) => `live-${String(index).padStart(3, '0')}.png`

/** 一条合成记录：图片 + 旁车，和画廊读到的形状一样。 */
function writeSyntheticResult(name, meta) {
  fs.writeFileSync(path.join(archiveOut, name), PNG_BYTES)
  fs.writeFileSync(
    path.join(archiveOut, name.replace(/\.png$/, '.json')),
    JSON.stringify({ name, mode: 'text2image', size: '1024x1024', ...meta }, null, 2),
    'utf8',
  )
}

for (let index = 1; index <= ARCHIVE_TOTAL; index += 1) {
  // createdAt 递增：第 250 张最新，所以倒序之后第一页是 250 → 51。
  writeSyntheticResult(archiveNameOf(index), {
    prompt: `归档的第 ${index} 张`,
    createdAt: 1700000000000 + index * 1000,
    archived: true,
  })
}
for (let index = 1; index <= ACTIVE_TOTAL; index += 1) {
  writeSyntheticResult(liveNameOf(index), {
    prompt: `在用的第 ${index} 张`,
    // 比归档那一批都早：排在「全部」那份的末尾。
    createdAt: 1600000000000 + index * 1000,
    archived: false,
  })
}

// 这一节读的是一个干净的保存目录：设置里的「图片存在这里」就是给用户换目录用的，
// 这里走同一条接口，前面几节留下的作品一条都不会混进来。
const switchedTo = await call('/settings', { outputDir: archiveOut })
check(
  '归档分页：先把保存目录换到这个临时目录',
  switchedTo.status === 200 && switchedTo.json?.settings?.outputDir === archiveOut,
  `${switchedTo.status} ${switchedTo.text.slice(0, 200)}`,
)
const pagedGet = (query) => call(`/history${query}`)
const itemsOf = (res) => (Array.isArray(res.json?.items) ? res.json.items : [])
const firstPage = await pagedGet('?limit=200&archived=1')
const firstItems = itemsOf(firstPage)
check('归档分页：第一页拿到 200 条', firstItems.length === 200, String(firstItems.length))
check(
  '归档分页：计数仍是全量 250（页签写的那个数）',
  firstPage.json?.counts?.archived === ARCHIVE_TOTAL,
  JSON.stringify(firstPage.json?.counts),
)
check(
  '归档分页：活动计数照常给',
  firstPage.json?.counts?.active === ACTIVE_TOTAL,
  JSON.stringify(firstPage.json?.counts),
)
check(
  '归档分页：仍按 createdAt 倒序（第一张是最新的第 250 张）',
  firstItems[0]?.name === archiveNameOf(250),
  String(firstItems[0]?.name),
)
check(
  '归档分页：第一页最后一格是第 51 张（窗口不跳号）',
  firstItems[199]?.name === archiveNameOf(51),
  String(firstItems[199]?.name),
)

const secondPage = await pagedGet('?limit=200&archived=1&offset=200')
const secondItems = itemsOf(secondPage)
check('归档分页：offset=200 拿到剩下的 50 条', secondItems.length === 50, String(secondItems.length))
check(
  '归档分页：第二页从第 50 张接着往下',
  secondItems[0]?.name === archiveNameOf(50) && secondItems[49]?.name === archiveNameOf(1),
  `${secondItems[0]?.name} / ${secondItems[49]?.name}`,
)

const unionNames = firstItems.concat(secondItems).map((item) => String(item.name || ''))
const uniqueNames = [...new Set(unionNames)]
check('归档分页：两页的名字没有重复', uniqueNames.length === unionNames.length, `${uniqueNames.length} / ${unionNames.length}`)
check('归档分页：两页并集正好 250 条', uniqueNames.length === ARCHIVE_TOTAL, String(uniqueNames.length))
check(
  '归档分页：并集就是全部 250 张，一张不少',
  uniqueNames.slice().sort().join(',') ===
    Array.from({ length: ARCHIVE_TOTAL }, (_, index) => archiveNameOf(index + 1)).sort().join(','),
  `${uniqueNames.length} 张`,
)
check(
  '归档分页：读回来的每一条都真的在磁盘上',
  uniqueNames.every((name) => fs.existsSync(path.join(archiveOut, name))),
  '有名字在磁盘上找不到',
)

const badOffset = await pagedGet('?limit=200&archived=1&offset=abc')
check(
  '归档分页：非法 offset 按 0 处理（还是第一页）',
  badOffset.status === 200 &&
    itemsOf(badOffset).length === 200 &&
    itemsOf(badOffset)[0]?.name === firstItems[0]?.name,
  `${badOffset.status} ${itemsOf(badOffset).length}`,
)
const negativeOffset = await pagedGet('?limit=200&archived=1&offset=-5')
check(
  '归档分页：负数 offset 也按 0 处理',
  negativeOffset.status === 200 &&
    itemsOf(negativeOffset).length === 200 &&
    itemsOf(negativeOffset)[0]?.name === firstItems[0]?.name,
  `${negativeOffset.status} ${itemsOf(negativeOffset).length}`,
)
const missingOffset = await pagedGet('?limit=200&archived=1')
check(
  '归档分页：不给 offset 等于第一页',
  itemsOf(missingOffset).length === 200 && itemsOf(missingOffset)[0]?.name === firstItems[0]?.name,
  String(itemsOf(missingOffset).length),
)

const bigLimit = await pagedGet('?limit=999&archived=1')
check('归档分页：limit 超过 200 被夹到 200', itemsOf(bigLimit).length === 200, String(itemsOf(bigLimit).length))
const smallLimit = await pagedGet('?limit=10&archived=1&offset=100')
check(
  '归档分页：小窗口配 offset 也对（第 101 张起给 10 张）',
  itemsOf(smallLimit).length === 10 && itemsOf(smallLimit)[0]?.name === archiveNameOf(150),
  `${itemsOf(smallLimit).length} ${itemsOf(smallLimit)[0]?.name}`,
)

const beyond = await pagedGet('?limit=200&archived=1&offset=400')
check(
  '归档分页：offset 超过总数时给空列表而不是报错',
  beyond.status === 200 && itemsOf(beyond).length === 0 && beyond.json?.counts?.archived === ARCHIVE_TOTAL,
  `${beyond.status} ${itemsOf(beyond).length}`,
)

const activeSecond = await pagedGet('?limit=1&offset=1&archived=0')
check(
  '默认那份列表也按 offset 切（第二张在用图）',
  itemsOf(activeSecond).length === 1 && itemsOf(activeSecond)[0]?.name === liveNameOf(2),
  `${itemsOf(activeSecond).length} ${itemsOf(activeSecond)[0]?.name}`,
)
const allTail = await pagedGet('?limit=200&archived=all&offset=250')
check(
  '「全部」那份也按 offset 切（250 之后正好是在用的 3 张）',
  itemsOf(allTail).length === ACTIVE_TOTAL,
  String(itemsOf(allTail).length),
)

// 读回原来的保存目录，后面的收尾与「磁盘上的东西」仍按它算。
await call('/settings', { outputDir: out })
fs.rmSync(archiveOut, { recursive: true, force: true })

// =========== 11) 两套出图服务：H3-Image（:9742）与 Qwen-Image-2.1（:9745）
/*
 * 两套队列是同一份实现的独立副本，接口完全同形，差别只有：模型号、一次能出几张、
 * 能带几张参考图、给不给百分比（Qwen 给 null）、以及 Qwen 只有队列这一条路。
 *
 * 这一节钉住四件事：
 *   1. 服务可以选择、非法值要被拒，且被拒时不改用户的设置；
 *   2. capabilities 里两条队列各自探活——一条挂了另一条仍然 ok，接口不被拖住；
 *   3. Qwen 的任务即使设置里选着「直连」也只走队列，模型号与 n 按它自己的档案；
 *   4. 任务记住自己属于哪套服务、提交到哪个地址：中途换设置，在跑的那条仍然
 *      按自己的地址取回，落盘的 jobs.json / 任务记录里也写着这份归属。
 */

/** 假 Qwen 队列：只做真 HTTP，够走完「提交 → 轮询 → 取图」。 */
let qwenPhase = 'queued'
const qwenSubmits = []
const qwenTasks = new Set()
let qwenSeq = 0
const qwenService = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const url = req.url || ''
    if (req.method === 'GET' && url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'image-job-queue',
          queue: { queued: 3, running: 1 },
          upstream: { ok: true, model: 'qwen-image-2.1' },
        }),
      )
      return
    }
    if (req.method === 'POST' && /\/v1\/images\/jobs(\/edits)?$/.test(url)) {
      if (qwenFull) {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '300' })
        res.end(JSON.stringify({ detail: '队列已满' }))
        return
      }
      qwenSeq += 1
      const id = `qwen-task-${qwenSeq}`
      qwenSubmits.push({ path: url, body: Buffer.concat(chunks).toString('utf8') })
      qwenTasks.add(id)
      res.writeHead(202, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id, status: 'queued' }))
      return
    }
    if (req.method === 'POST' && /\/cancel$/.test(url)) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    if (req.method === 'GET' && /\/result\.png$/.test(url)) {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG_BYTES.length })
      res.end(PNG_BYTES)
      return
    }
    const match = /\/v1\/images\/jobs\/([A-Za-z0-9-]+)$/.exec(url)
    if (req.method === 'GET' && match) {
      const id = match[1]
      res.writeHead(200, { 'content-type': 'application/json' })
      if (qwenPhase === 'succeeded') {
        res.end(
          JSON.stringify({
            id,
            status: 'succeeded',
            seconds: 9,
            // 服务端把 1024x1024 归一成 768x1024：请求与实际出的尺寸必须分得开。
            data: [{ url: `${qwenUrl}/v1/images/jobs/${id}/result.png`, seed: 77, size: '768x1024' }],
          }),
        )
        return
      }
      if (qwenPhase === 'running') {
        // 正在跑：Qwen 只报「已经跑了多少秒」，没有百分比。
        res.end(JSON.stringify({ id, status: 'running', progress: { percent: null, elapsed_seconds: 12, queue_position: 0 } }))
        return
      }
      res.end(JSON.stringify({ id, status: 'queued', progress: { percent: null, elapsed_seconds: 0, queue_position: 2 } }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ detail: '没有这个端点' }))
  })
})
await new Promise((resolve) => qwenService.listen(0, '127.0.0.1', resolve))
const qwenUrl = `http://127.0.0.1:${qwenService.address().port}`

// ---- 11.1 服务可以选，非法值被拒且不改设置

response = await call('/settings', {
  imageProvider: 'qwen',
  imageApiMode: 'queue',
  imageBaseUrl: serviceUrl,
  imageQwenBaseUrl: qwenUrl,
  imageSyncBaseUrl: serviceUrl,
})
check(
  '切到 Qwen-Image-2.1 并被记住',
  response.status === 200 && response.json?.settings?.imageProvider === 'qwen',
  `${response.status} ${response.text.slice(0, 200)}`,
)
check(
  '两套队列地址各存各的',
  response.json?.settings?.imageBaseUrl === serviceUrl && response.json?.settings?.imageQwenBaseUrl === qwenUrl,
  JSON.stringify(response.json?.settings),
)
check('设置里带着白名单长度那么多项', Object.keys(response.json?.settings || {}).length === SETTINGS_FIELDS.length, String(Object.keys(response.json?.settings || {}).length))

response = await call('/settings', { imageProvider: 'dall-e' })
check('不认识的出图服务被拒（400）', response.status === 400, `${response.status} ${response.text}`)
check(
  '拒绝时点名 H3-Image 与 Qwen-Image-2.1',
  String(response.json?.error || '').includes('H3-Image') && String(response.json?.error || '').includes('Qwen-Image-2.1'),
  response.text,
)
response = await call('/settings')
check('被拒之后服务选择没有被改掉', response.json?.settings?.imageProvider === 'qwen', JSON.stringify(response.json?.settings?.imageProvider))

// ---- 11.2 capabilities：两套档案 + 两条队列各自探活

response = await call('/capabilities')
const caps = response.json || {}
check('/capabilities 正常应答', response.status === 200, `${response.status} ${response.text.slice(0, 200)}`)
check(
  '/capabilities 保留原有字段（limits / queuePolicy / baseUrls / mode / image）',
  Boolean(caps.limits) && Boolean(caps.queuePolicy) && Boolean(caps.baseUrls) &&
    caps.mode === 'queue' && Boolean(caps.image),
  JSON.stringify(Object.keys(caps)),
)
check('/capabilities 报出当前生效的服务', caps.provider === 'qwen' && caps.providerLabel === 'Qwen-Image-2.1', `${caps.provider} / ${caps.providerLabel}`)
const capsH3 = (caps.providers || []).find((entry) => entry.id === 'h3') || {}
const capsQwen = (caps.providers || []).find((entry) => entry.id === 'qwen') || {}
check(
  'providers 列出两套服务',
  Array.isArray(caps.providers) && caps.providers.length === 2 && caps.providers.map((entry) => entry.id).join(',') === 'h3,qwen',
  JSON.stringify((caps.providers || []).map((entry) => entry.id)),
)
check(
  'H3 档案：模型号 / 一次两张 / 16 张参考图 / 有百分比',
  capsH3.label === 'H3-Image' && capsH3.model === 'minimax-h3-image' &&
    capsH3.maxBatch === 2 && capsH3.maxReferences === 16 && capsH3.progressPercent === true,
  JSON.stringify(capsH3),
)
check(
  'Qwen 档案：模型号 / 一张 / 一张参考图 / 没有百分比',
  capsQwen.label === 'Qwen-Image-2.1' && capsQwen.model === 'qwen-image-2.1' &&
    capsQwen.maxBatch === 1 && capsQwen.maxReferences === 1 && capsQwen.progressPercent === false,
  JSON.stringify(capsQwen),
)
check(
  'providers 里带着各自的队列地址',
  capsH3.queueBaseUrl === serviceUrl && capsQwen.queueBaseUrl === qwenUrl,
  `${capsH3.queueBaseUrl} / ${capsQwen.queueBaseUrl}`,
)
check(
  'queues 两条各有一份探活结果（ok / queued / running / model / baseUrl）',
  Boolean(caps.queues?.h3) && Boolean(caps.queues?.qwen) &&
    ['ok', 'queued', 'running', 'model', 'baseUrl'].every((key) => key in caps.queues.h3) &&
    ['ok', 'queued', 'running', 'model', 'baseUrl'].every((key) => key in caps.queues.qwen),
  JSON.stringify(caps.queues),
)
check(
  '两条队列都活着时各自 ok，排队数各算各的',
  caps.queues?.h3?.ok === true && caps.queues?.qwen?.ok === true &&
    caps.queues?.qwen?.queued === 3 && caps.queues?.qwen?.running === 1 &&
    caps.queues?.h3?.queued === 0,
  JSON.stringify(caps.queues),
)
check(
  'queues 里各自的模型与地址',
  caps.queues?.qwen?.model === 'qwen-image-2.1' && caps.queues?.h3?.model === 'minimax-h3-image' &&
    caps.queues?.h3?.baseUrl === serviceUrl && caps.queues?.qwen?.baseUrl === qwenUrl,
  JSON.stringify(caps.queues),
)
check('可用性跟着探活结果走', capsH3.available === true && capsQwen.available === true, `${capsH3.available} / ${capsQwen.available}`)

// 一条探不到时，另一条必须照常说话；接口也不能被那一次失败拖住。
const deadQwen = `http://127.0.0.1:${await closedPort()}`
const deadStartedAt = Date.now()
response = await call('/settings', { imageQwenBaseUrl: deadQwen })
check(
  '把 Qwen 队列指到一个没人监听的端口',
  response.status === 200 && response.json?.settings?.imageQwenBaseUrl === deadQwen,
  `${response.status} ${response.text.slice(0, 200)}`,
)
response = await call('/capabilities')
const deadCaps = response.json || {}
check('一条队列连不上时 capabilities 仍正常应答', response.status === 200, `${response.status} ${response.text.slice(0, 200)}`)
check(
  '连不上的那条是 ok:false，计数给 0，模型仍是它自己的',
  deadCaps.queues?.qwen?.ok === false && deadCaps.queues?.qwen?.queued === 0 &&
    deadCaps.queues?.qwen?.running === 0 && deadCaps.queues?.qwen?.model === 'qwen-image-2.1',
  JSON.stringify(deadCaps.queues?.qwen),
)
check(
  '另一条（H3）仍然 ok，没有被带着一起变红',
  deadCaps.queues?.h3?.ok === true && deadCaps.providers?.find((entry) => entry.id === 'h3')?.available === true,
  JSON.stringify(deadCaps.queues?.h3),
)
check(
  'Qwen 在 providers 里标为不可用（只表示连不上）',
  deadCaps.providers?.find((entry) => entry.id === 'qwen')?.available === false,
  JSON.stringify(deadCaps.providers),
)
check('探不到的那次不拖住接口（3 秒内答完）', Date.now() - deadStartedAt <= 3000, `${Date.now() - deadStartedAt} ms`)

// ---- 11.3 Qwen 只有队列：设置里选着「直连」也一样走队列

response = await call('/settings', { imageApiMode: 'sync', imageQwenBaseUrl: qwenUrl })
check(
  '把出图方式设成直连（对 Qwen 没意义）',
  response.status === 200 && response.json?.settings?.imageApiMode === 'sync',
  `${response.status} ${response.text.slice(0, 200)}`,
)
qwenPhase = 'queued'
const qwenSubmitStart = qwenSubmits.length
const qwenGen = await call('/generate', { prompt: '雨夜的便利店门口', size: '1024x1024', n: 5 })
const qwenJobId = qwenGen.json?.job?.id || ''
check('直连模式下 Qwen 任务照常受理', qwenGen.status === 200 && Boolean(qwenJobId), qwenGen.text)
check('任务记下了归属是 Qwen', qwenGen.json?.job?.provider === 'qwen', JSON.stringify(qwenGen.json?.job?.provider))
check(
  '任务视图里的走法按 Qwen 自己的来（排队）',
  qwenGen.json?.job?.mode === 'queue',
  JSON.stringify(qwenGen.json?.job?.mode),
)
check('Qwen 的 n 被夹到 1', qwenGen.json?.job?.request?.batch === 1, JSON.stringify(qwenGen.json?.job?.request))

const qwenSubmit = await waitFor(() => (qwenSubmits.length > qwenSubmitStart ? qwenSubmits[qwenSubmitStart] : null), 20000)
check('Qwen 任务确实提交到了 Qwen 的队列', Boolean(qwenSubmit), JSON.stringify(qwenSubmits.slice(qwenSubmitStart)))
let qwenBody = {}
try {
  qwenBody = JSON.parse(qwenSubmit?.body || '{}')
} catch {
  qwenBody = {}
}
check('发给 Qwen 的模型号是 qwen-image-2.1', qwenBody.model === 'qwen-image-2.1', qwenSubmit?.body)
check('发给 Qwen 的 n 也是 1', qwenBody.n === 1, qwenSubmit?.body)
response = await call('/settings')
check('用户设置没有被偷偷改掉（仍是直连）', response.json?.settings?.imageApiMode === 'sync', JSON.stringify(response.json?.settings?.imageApiMode))

const qwenQueuedView = await waitFor(async () => {
  const job = await findJob(qwenJobId)
  // 排队位置来自服务端的一次状态读，所以等到它真的被读到为止。
  return job && job.status === 'queued' && job.queuePosition === 2 ? job : null
}, 20000)
check('Qwen 任务排队时进度是 null，不是 0', Boolean(qwenQueuedView) && qwenQueuedView.percent === null, JSON.stringify(qwenQueuedView && qwenQueuedView.percent))
check(
  '排队时按「前面还有几个」展示',
  Boolean(qwenQueuedView) && qwenQueuedView.queuePosition === 2,
  JSON.stringify(qwenQueuedView && qwenQueuedView.queuePosition),
)

// 落盘的快照也要写着归属：重启后接着问的必须是这条任务自己那套队列。
const qwenSnapshot = await waitFor(() => {
  const file = readJson(path.join(home, '.glow', 'jobs.json'))
  return (Array.isArray(file?.jobs) ? file.jobs : []).find((job) => job.id === qwenJobId) || null
}, 8000)
check(
  'jobs.json 里记着 provider 与提交时的地址',
  Boolean(qwenSnapshot) && qwenSnapshot.provider === 'qwen' && qwenSnapshot.baseUrl === qwenUrl,
  JSON.stringify(qwenSnapshot),
)

// ---- 11.4 换设置也不影响在跑的任务：它按自己的地址取回

response = await call('/settings', { imageQwenBaseUrl: deadQwen })
check(
  '任务还在跑，把 Qwen 地址改到没人监听的端口',
  response.status === 200 && response.json?.settings?.imageQwenBaseUrl === deadQwen,
  `${response.status} ${response.text.slice(0, 200)}`,
)
qwenPhase = 'running'
const qwenRunning = await waitFor(async () => {
  const job = await findJob(qwenJobId)
  return job && job.status === 'running' ? job : null
}, 20000)
check('Qwen 任务进入运行中', Boolean(qwenRunning), JSON.stringify(qwenRunning && qwenRunning.status))
check('运行中仍然没有百分比（null）', Boolean(qwenRunning) && qwenRunning.percent === null, JSON.stringify(qwenRunning && qwenRunning.percent))
check(
  '运行中改用「已跑多少秒」展示',
  Boolean(qwenRunning) && qwenRunning.modelSeconds === 12,
  JSON.stringify(qwenRunning && qwenRunning.modelSeconds),
)
qwenPhase = 'succeeded'
const qwenDone = await waitFor(async () => {
  const job = await findJob(qwenJobId)
  return job && job.status === 'done' ? job : null
}, 30000)
check(
  '设置换了之后，任务仍按自己的地址取回了结果',
  Boolean(qwenDone),
  JSON.stringify(qwenDone && { status: qwenDone.status, error: qwenDone.error }),
)
check(
  'Qwen 的结果真的落进了作品目录',
  Boolean(qwenDone) && Array.isArray(qwenDone.items) && qwenDone.items.length === 1 && exists(qwenDone.items[0].name),
  JSON.stringify(qwenDone && qwenDone.items),
)
check(
  '取回后重新按百分比收尾（这一张是 100）',
  Boolean(qwenDone) && qwenDone.percent === 100,
  JSON.stringify(qwenDone && qwenDone.percent),
)

// 侧车与任务视图：归属要落在作品旁边，尺寸要分「要求的」与「实际出的」。
const qwenSidecar = sidecarOf(qwenDone?.items?.[0]?.name)
check('Qwen 结果的侧车记下了归属', qwenSidecar?.provider === 'qwen', JSON.stringify(qwenSidecar?.provider))
check(
  '侧车把服务端回报的实际尺寸另存一份',
  qwenSidecar?.actualSize === '768x1024',
  JSON.stringify(qwenSidecar && { size: qwenSidecar.size, actualSize: qwenSidecar.actualSize }),
)
check(
  '侧车原来的 size 仍是服务端回报的那个（语义没变）',
  qwenSidecar?.size === '768x1024',
  JSON.stringify(qwenSidecar?.size),
)
check(
  '任务视图把要求的尺寸与实际尺寸分开',
  qwenDone.actualSize === '768x1024' && qwenDone.request?.size === '1024x1024',
  JSON.stringify({ actualSize: qwenDone.actualSize, request: qwenDone.request?.size }),
)
const qwenHistoryItem =
  ((await call('/history')).json?.items || []).find((item) => item.name === qwenDone?.items?.[0]?.name) || {}
check(
  '/history 的作品条目带上归属与实际尺寸',
  qwenHistoryItem.provider === 'qwen' && qwenHistoryItem.actualSize === '768x1024',
  JSON.stringify({ provider: qwenHistoryItem.provider, actualSize: qwenHistoryItem.actualSize }),
)

const qwenRecord = readJson(path.join(home, '.glow', 'tasks', `${qwenJobId}.json`))
check(
  '任务记录里也写着归属与地址',
  Boolean(qwenRecord) && qwenRecord.provider === 'qwen' && qwenRecord.baseUrl === qwenUrl,
  JSON.stringify(qwenRecord && { provider: qwenRecord.provider, baseUrl: qwenRecord.baseUrl }),
)
check(
  '任务记录把要求的尺寸与实际尺寸分开存',
  Boolean(qwenRecord) && qwenRecord.size === '1024x1024' && qwenRecord.actualSize === '768x1024',
  JSON.stringify(qwenRecord && { size: qwenRecord.size, actualSize: qwenRecord.actualSize }),
)
const qwenRecent = (await call('/jobs')).json?.recent || []
const qwenRecentView = qwenRecent.find((job) => job.id === qwenJobId) || {}
check('任务列表里也带着 provider', qwenRecentView.provider === 'qwen', JSON.stringify(qwenRecentView.provider))

// ---- 11.5 H3-Image 那一侧照旧：模型号不变，n 夹到 2

response = await call('/settings', { imageProvider: 'h3', imageApiMode: 'queue', imageQwenBaseUrl: qwenUrl })
check(
  '切回 H3-Image',
  response.status === 200 && response.json?.settings?.imageProvider === 'h3' && response.json?.settings?.imageApiMode === 'queue',
  `${response.status} ${response.text.slice(0, 200)}`,
)
const h3SubmitStart = submits.length
const h3Gen = await call('/generate', { prompt: '阳台上一排晒着的白衬衫', size: '1024x1024', n: 5 })
check('H3 任务照常受理', h3Gen.status === 200 && Boolean(h3Gen.json?.job?.id), h3Gen.text)
check('H3 的 n 被夹到 2', h3Gen.json?.job?.request?.batch === 2, JSON.stringify(h3Gen.json?.job?.request))
check('H3 任务的归属是 h3', h3Gen.json?.job?.provider === 'h3', JSON.stringify(h3Gen.json?.job?.provider))
const h3Submit = await waitFor(
  () => submits.slice(h3SubmitStart).find((entry) => /\/v1\/images\/jobs$/.test(entry.path)) || null,
  20000,
)
let h3Body = {}
try {
  h3Body = JSON.parse(h3Submit?.body || '{}')
} catch {
  h3Body = {}
}
check('发给 H3 的模型号仍是 minimax-h3-image', h3Body.model === 'minimax-h3-image', h3Submit?.body)
check('发给 H3 的 n 是 2', h3Body.n === 2, h3Submit?.body)
const h3JobId = h3Gen.json?.job?.id || ''
const h3Done = await waitFor(async () => {
  const job = await findJob(h3JobId)
  return job && job.status === 'done' ? job : null
}, 30000)
check('H3 任务仍能按队列走完', Boolean(h3Done), JSON.stringify(h3Done && { status: h3Done?.status, error: h3Done?.error }))
// 服务端没报尺寸时不能拿请求的去凑：要求的是 1024x1024，实际尺寸得老实说「不知道」。
check(
  '服务端没报尺寸时实际尺寸是空串',
  Boolean(h3Done) && h3Done.actualSize === '' && h3Done.items[0].size === '1024x1024',
  JSON.stringify(h3Done && { actualSize: h3Done.actualSize, size: h3Done.items?.[0]?.size }),
)
check(
  'H3 结果的侧车归属是 h3',
  sidecarOf(h3Done?.items?.[0]?.name)?.provider === 'h3',
  JSON.stringify(sidecarOf(h3Done?.items?.[0]?.name)?.provider),
)

// ---- 11.6 请求体可以指定这次用哪套服务，不必改设置

const qwenEditStart = qwenSubmits.length
const qwenEdit = await call('/edit', { note: '把背景换成雨夜街景', refs: ONE_REF, provider: 'qwen' })
check('请求体带 provider 时按它走', qwenEdit.status === 200 && qwenEdit.json?.job?.provider === 'qwen', qwenEdit.text)
check(
  '这一次没有改设置（设置里还是 H3）',
  (await call('/settings')).json?.settings?.imageProvider === 'h3',
  '设置被改了',
)
const qwenEditSubmit = await waitFor(() => (qwenSubmits.length > qwenEditStart ? qwenSubmits[qwenEditStart] : null), 20000)
check('这次精修提交到了 Qwen 的队列', Boolean(qwenEditSubmit), JSON.stringify(qwenSubmits.slice(qwenEditStart)))

// 只认一张参考图的服务不能被悄悄塞两张：哪怕请求体点名 Qwen，也走精修那条
// 「一次只处理一张」的规矩，而不是夹掉一张、让指令与实际不符。
const qwenTwoRefs = await call('/edit', {
  note: '把两张图合在一起',
  refs: [
    { dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}`, role: 'subject' },
    { dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}`, role: 'scene' },
  ],
  provider: 'qwen',
})
check('点名 Qwen 时两张参考图照样被拒', qwenTwoRefs.status === 400, `${qwenTwoRefs.status} ${qwenTwoRefs.text}`)
check(
  '拒绝时说的是精修一次只处理一张图',
  String(qwenTwoRefs.json?.error || '').includes('精修一次只处理一张图'),
  qwenTwoRefs.text,
)

response = await call('/generate', { prompt: '一句话', provider: 'sd' })
check('请求体里的非法 provider 同样返回 400', response.status === 400, `${response.status} ${response.text}`)
check(
  '拒绝时点名两套服务',
  String(response.json?.error || '').includes('H3-Image') && String(response.json?.error || '').includes('Qwen-Image-2.1'),
  response.text,
)

// ---- 11.7 两条队列各排各的：本地排队位置只数同一套服务的任务

/*
 * 用户口径：H3 与 Qwen 是两条独立队列，后提交的不会因为另一条在跑而等它。
 * 所以本地「第几个」的兜底也只能数同一套服务的任务，否则一条队列在等会让另一条
 * 的号码往后挪——看起来像被别人的任务堵住了。
 *
 * 造法：两条队列都回 429（满了），于是三条任务都停在「还没提交」的状态；
 * H3 一条、Qwen 两条，Qwen 的第二条必须是第 2 位，而不是把 H3 那条也算进去的第 3 位。
 */
h3Full = true
qwenFull = true
response = await call('/settings', { imageProvider: 'qwen', imageApiMode: 'queue', imageBaseUrl: serviceUrl, imageQwenBaseUrl: qwenUrl })
check(
  '两条队列都设成「满了」之前先把设置摆好',
  response.status === 200 && response.json?.settings?.imageProvider === 'qwen',
  `${response.status} ${response.text.slice(0, 200)}`,
)
const waitH3 = await call('/generate', { prompt: '占住 H3 的本地排队位', n: 1, provider: 'h3' })
const waitQwen1 = await call('/generate', { prompt: 'Qwen 排队一', n: 1 })
const waitQwen2 = await call('/generate', { prompt: 'Qwen 排队二', n: 1 })
check(
  '三条任务都受理了（各自停在本地的待提交状态）',
  [waitH3, waitQwen1, waitQwen2].every((res) => res.status === 200 && Boolean(res.json?.job?.id)),
  JSON.stringify([waitH3.status, waitQwen1.status, waitQwen2.status]),
)
const waitIds = {
  h3: waitH3.json?.job?.id || '',
  qwen1: waitQwen1.json?.job?.id || '',
  qwen2: waitQwen2.json?.job?.id || '',
}
const waitingFor = (id, position) =>
  waitFor(async () => {
    const job = await findJob(id)
    return job && job.status === 'queued' && job.queuePosition === position ? job : null
  }, 15000)

const queuedH3 = await waitingFor(waitIds.h3, 1)
check('H3 那条在 H3 这一队里是第 1 位', Boolean(queuedH3), JSON.stringify(queuedH3 && queuedH3.queuePosition))
const queuedQwen1 = await waitingFor(waitIds.qwen1, 1)
check('Qwen 的第 1 条是第 1 位（不把 H3 那条算进来）', Boolean(queuedQwen1), JSON.stringify(queuedQwen1 && queuedQwen1.queuePosition))
const queuedQwen2 = await waitingFor(waitIds.qwen2, 2)
check('Qwen 的第 2 条是第 2 位，不是第 3 位', Boolean(queuedQwen2), JSON.stringify(queuedQwen2 && queuedQwen2.queuePosition))
check(
  '两条队列的本地排队位置互不相干（各自从 1 开始）',
  queuedH3?.queuePosition === 1 && queuedQwen1?.queuePosition === 1 && queuedQwen2?.queuePosition === 2,
  JSON.stringify({
    h3: queuedH3?.queuePosition,
    qwen1: queuedQwen1?.queuePosition,
    qwen2: queuedQwen2?.queuePosition,
  }),
)
check(
  '排队位置只数本队列：Qwen 两条加起来正好是 1、2',
  queuedQwen1?.queuePosition === 1 && queuedQwen2?.queuePosition === 2 && queuedH3?.provider === 'h3',
  JSON.stringify({ h3: queuedH3?.queuePosition, qwen2: queuedQwen2?.queuePosition }),
)
h3Full = false
qwenFull = false

// capabilities 里的 queued / running 是各自 /health 的数，不能加总：这里两条
// 队列报的是不同的数，接口必须各给各的。
response = await call('/capabilities')
const capsQueues = response.json?.queues || {}
check(
  'capabilities 两条队列的排队数各取各的（没有加总）',
  response.status === 200 && capsQueues.qwen?.queued === 3 && capsQueues.qwen?.running === 1 && capsQueues.h3?.queued === 0,
  JSON.stringify(capsQueues),
)

// -------------------------------------------------------------------- 收尾
server.close()
service.close()
qwenService.close()
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(home, { recursive: true, force: true })

if (failed > 0) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
console.log(`Host 防护检查通过：${passed} 项断言全部成立`)
