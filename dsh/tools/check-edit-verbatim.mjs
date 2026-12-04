/**
 * 精修永远是直发：用户写的那句话原样出门。
 *
 * 产品只剩两个场景，精修只剩一条路——一张图 + 一句用户自己写的话，不加模板、
 * 不加职责句、不加保留句、不加计数句、不加封闭句，也不再有「直发开关」。
 *
 * 这个脚本不靠读代码证明它，而是真的跑一遍：假图像服务 + 临时 HOME，通过插件
 * 自己的 HTTP 路由提交，再从服务端收到的 multipart 里把 prompt 抠出来逐字比对。
 * 队列模式与直连模式各走一遍，因为两条路是两段落库代码。
 *
 *   node tools/check-edit-verbatim.mjs
 *
 * 任何一条断言不成立就退出码非零。
 */

import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

// The plugin reads ~/.glow/settings.json at activation, and that file wins over
// the config passed to apply(). The fake HOME has to exist *before* the module
// is imported, which is why this import is dynamic.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'glow-home-'))
process.env.USERPROFILE = home
process.env.HOME = home

const { apply } = await import(new URL('../index.js', import.meta.url).href)

/** A 1x1 PNG: the plugin only needs bytes it can decode as an image. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG.split(',')[1], 'base64')

const made = []
let captured = []
let serviceUrl = ''

// ------------------------------------------------------------------ 假服务
// One server answers both contracts: the async queue (`/v1/images/jobs/...`)
// and the blocking service (`/v1/images/edits`). Each POST is recorded so the
// prompt that actually went out can be compared with what the user typed.
const service = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8')
    const url = req.url || ''

    if (req.method === 'GET' && /\/result\.png$/.test(url)) {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG_BYTES.length })
      res.end(PNG_BYTES)
      return
    }
    if (req.method === 'GET' && /\/v1\/images\/jobs\//.test(url)) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'fake',
          status: 'succeeded',
          seconds: 12,
          data: [{ url: `${serviceUrl}/result.png` }],
        }),
      )
      return
    }
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, allow_4k: false }))
      return
    }

    // A submit. The queue takes multipart, the blocking service takes either
    // multipart (edits) or JSON (generations); only the prompt matters here.
    let prompt = null
    const field = /name="prompt"\r\n\r\n([\s\S]*?)\r\n--/.exec(text)
    if (field) {
      prompt = field[1]
    } else {
      try {
        prompt = JSON.parse(text).prompt ?? null
      } catch {
        prompt = null
      }
    }
    captured.push({ url, prompt })

    res.writeHead(200, { 'content-type': 'application/json' })
    if (/\/v1\/images\/edits$/.test(url)) {
      res.end(JSON.stringify({ data: [{ b64_json: PNG.split(',')[1] }], seconds: 9 }))
      return
    }
    res.end(JSON.stringify({ id: 'fake-' + captured.length, status: 'queued' }))
  })
})
await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve))
serviceUrl = `http://127.0.0.1:${service.address().port}`

// --------------------------------------------------------------- 启动一个实例

/** Boot the plugin on a throwaway host context and return its base URL. */
async function startApp(mode) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'glow-out-'))
  made.push(out)
  let handler = null
  const ctx = {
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
  }
  apply(ctx, {
    imageApiMode: mode,
    imageBaseUrl: serviceUrl,
    imageSyncBaseUrl: serviceUrl,
    llmBaseUrl: serviceUrl,
    llmModel: 'default_model',
    outputDir: out,
    imageTimeoutMs: 1800000,
    llmTimeoutMs: 180000,
    keepReferenceCopies: true,
  })
  if (!handler) throw new Error('插件没有注册路由，无法验证')

  const server = http.createServer((req, res) => handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  made.push(server)
  return { base: `http://127.0.0.1:${server.address().port}/api/glow`, out }
}

async function call(base, pathname, body) {
  const res = await fetch(base + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-glow': '1' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* a non-JSON answer is reported through the raw text */
  }
  return { status: res.status, json, text }
}

/** Submits happen on the poller's next tick, not inside the request. */
async function waitFor(predicate, ms = 15000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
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

// 精修只收一张图，所以客户端不需要再说明「这张图是干什么用的」。
const REF = { dataUrl: PNG }
const OTHER_REF = { dataUrl: PNG }

const own = '把图1里的人放到图2的沙滩上，保持原来的光线和肤色'
// 直发一个字都不改：连「图1」也不换成 <Picture 1>（本机实测「图1」同样有效）。
const unchanged = own

/** Poll the gallery until an entry satisfying `predicate` shows up. */
async function waitForItem(base, predicate, ms = 20000) {
  let items = []
  const ok = await waitFor(async () => {
    const res = await call(base, '/history?limit=50&archived=0')
    items = (res.json && res.json.items) || []
    return items.some(predicate)
  }, ms)
  return { ok, items }
}

// ================================================================ 排队模式

const queueApp = await startApp('queue')

let response = await call(queueApp.base, '/edit', { refs: [REF], note: own, size: '1024x1024' })
check('精修请求被受理', response.status === 200, response.text)
check('队列收到提交', await waitFor(() => captured.length >= 1), `captured=${captured.length}`)
const first = captured.at(-1) || {}
check('提交走 edits 端点', String(first.url).includes('/v1/images/jobs/edits'), String(first.url))
check('prompt 就是用户原文，一个字都不改（含「图1」）', first.prompt === unchanged, String(first.prompt))
check('不叠加冻结清单', !String(first.prompt).includes('保持不变'), String(first.prompt))
check('不叠加「不增删物体」', !String(first.prompt).includes('不增加也不删除任何物体'), String(first.prompt))
check('不叠加角色句式', !String(first.prompt).includes('为主体'), String(first.prompt))
check('不叠加预设指令', !String(first.prompt).includes('把人物从原背景中干净地分离出来'), String(first.prompt))
check('不叠加底图句', !String(first.prompt).includes('为底图做局部编辑'), String(first.prompt))
check('不叠加「只取…不取…」', !String(first.prompt).includes('只取'), String(first.prompt))
check('不叠加人物计数句', !String(first.prompt).includes('头 1、躯干 1'), String(first.prompt))
check('不叠加光照兜底句', !String(first.prompt).includes('人物受光方向'), String(first.prompt))
check(
  '不叠加收尾的封闭句',
  !String(first.prompt).includes('画面不含任何文字、字母、数字与水印'),
  String(first.prompt),
)

// 「prompt」与「note」是同一个入口的两个名字，面板用哪个都能发。
captured = []
response = await call(queueApp.base, '/edit', { refs: [REF], prompt: own })
check('用 prompt 字段提交也被受理', response.status === 200, response.text)
check('prompt 字段的原文也一字不改', await waitFor(() => captured.length >= 1), `captured=${captured.length}`)
check('prompt 字段没有被改写', (captured.at(-1) || {}).prompt === unchanged, String((captured.at(-1) || {}).prompt))

// ------------------------------------------------- 一张图：多一张、少一句都拒

response = await call(queueApp.base, '/edit', { refs: [REF, OTHER_REF], note: own })
check('两张参考图被拒绝', response.status === 400, `${response.status} ${response.text}`)
check(
  '拒绝时说清精修一次只处理一张图',
  String(response.json?.error || '').includes('精修一次只处理一张图'),
  response.text,
)

response = await call(queueApp.base, '/edit', { refs: [REF], note: '   ' })
check('空指令被拒绝', response.status === 400, `${response.status} ${response.text}`)
check(
  '空指令的提示是「先写下想让这张图怎么变」',
  String(response.json?.error || '').includes('先写下想让这张图怎么变'),
  response.text,
)

response = await call(queueApp.base, '/edit', { refs: [REF] })
check('根本没写指令时也被拒绝', response.status === 400, `${response.status} ${response.text}`)

response = await call(queueApp.base, '/edit', { refs: [], note: own })
check('没有参考图时拒绝', response.status === 400, `${response.status} ${response.text}`)

// -------------------------------------------------------------- 预览与提交同源

response = await call(queueApp.base, '/preview', { refs: [REF], note: own })
check('预览回显的就是用户原文', response.status === 200 && response.json?.prompt === unchanged, response.text)
check(
  '预览里也没有任何一句模板话术',
  response.status === 200 && !/画面不含任何文字|人物受光方向|只取|为底图|保持不变/.test(String(response.json?.prompt)),
  response.text,
)
response = await call(queueApp.base, '/preview', { refs: [REF], prompt: own })
check('预览认 prompt 字段', response.status === 200 && response.json?.prompt === unchanged, response.text)
response = await call(queueApp.base, '/preview', { refs: [REF, OTHER_REF], note: own })
check('预览也拒两张图', response.status === 400, `${response.status} ${response.text}`)
response = await call(queueApp.base, '/preview', { refs: [REF], note: '  ' })
check('预览也拒空指令', response.status === 400, `${response.status} ${response.text}`)

// ------------------------------------------------------ 编号与「图」字原样保留

captured = []
response = await call(queueApp.base, '/edit', { refs: [REF], note: '把图9的背景换掉' })
check('越界编号的请求被受理', response.status === 200, response.text)
check('越界编号也提交了', await waitFor(() => captured.length >= 1), `captured=${captured.length}`)
check('越界编号原样保留，不臆造第二张图', (captured.at(-1) || {}).prompt === '把图9的背景换掉', String((captured.at(-1) || {}).prompt))

captured = []
response = await call(queueApp.base, '/edit', { refs: [REF], note: '地图1上的标记去掉' })
check('含「图」的词请求被受理', response.status === 200, response.text)
check('含「图」的词也提交了', await waitFor(() => captured.length >= 1), `captured=${captured.length}`)
check('含「图」的词不被误替换', (captured.at(-1) || {}).prompt === '地图1上的标记去掉', String((captured.at(-1) || {}).prompt))

// ------------------------------------------------------------------ 落库

const queueGallery = await waitForItem(queueApp.base, (item) => item.prompt === unchanged)
check('精修的结果落进了画廊', queueGallery.ok, JSON.stringify(queueGallery.items.map((i) => i.prompt)))
const savedItem = queueGallery.items.find((item) => item.prompt === unchanged)
check('画廊条目记下的就是那句原话', savedItem && savedItem.prompt === unchanged, String(savedItem && savedItem.prompt))
if (savedItem) {
  const sidecar = path.join(queueApp.out, String(savedItem.name).replace(/\.png$/, '.json'))
  let meta = {}
  try {
    meta = JSON.parse(fs.readFileSync(sidecar, 'utf8'))
  } catch {
    /* the assertion below reports it */
  }
  check('旁车里的 prompt 是用户原话', meta.prompt === unchanged, String(meta.prompt))
  check(
    '旁车里不再有直发开关、预设、用途、缺图这些字段',
    !('verbatim' in meta) && !('presetId' in meta) && !('refRoles' in meta) && !('missing' in meta) && !('note' in meta),
    Object.keys(meta).join(','),
  )
  check('旁车仍然留了参考图副本', Array.isArray(meta.refFiles) && meta.refFiles.length === 1, JSON.stringify(meta.refFiles))
}

// ================================================================ 直连模式

captured = []
const syncApp = await startApp('sync')
response = await call(syncApp.base, '/edit', { refs: [REF], note: own, size: '1024x1024' })
check('直连模式受理精修', response.status === 200, response.text)
check('直连模式收到提交', await waitFor(() => captured.length >= 1), `captured=${captured.length}`)
check('直连模式走 edits 直连端点', String((captured.at(-1) || {}).url).includes('/v1/images/edits'), String((captured.at(-1) || {}).url))
check('直连模式 prompt 也是原文', (captured.at(-1) || {}).prompt === unchanged, String((captured.at(-1) || {}).prompt))
check(
  '直连模式也不叠加兜底句与封闭句',
  !/画面不含任何文字|人物受光方向|只取|为底图|保持不变/.test(String((captured.at(-1) || {}).prompt)),
  String((captured.at(-1) || {}).prompt),
)

response = await call(syncApp.base, '/edit', { refs: [REF, OTHER_REF], note: own })
check('直连模式同样拒两张图', response.status === 400, `${response.status} ${response.text}`)

const syncGallery = await waitForItem(syncApp.base, (item) => item.prompt === unchanged)
check('直连模式结果也落库', syncGallery.ok, JSON.stringify(syncGallery.items.map((i) => i.prompt)))
const syncItem = syncGallery.items.find((item) => item.prompt === unchanged)
check('直连模式的画廊条目也是那句原话', syncItem && syncItem.prompt === unchanged, String(syncItem && syncItem.prompt))

// ------------------------------------------------------------------ 收尾

for (const item of made) {
  if (typeof item === 'function') continue
  if (typeof item.close === 'function') item.close()
  else if (typeof item === 'string') fs.rmSync(item, { recursive: true, force: true })
}
service.close()
fs.rmSync(home, { recursive: true, force: true })

if (failed > 0) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
console.log(`精修直发检查通过：${passed} 项断言全部成立`)
