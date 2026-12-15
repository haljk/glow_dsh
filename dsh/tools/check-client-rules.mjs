/**
 * Behaviour checks for client-only promises:
 *
 *   1. 按这张的参数重做 gives back the size the result was made with — a 3:4
 *      result does not come back as a square. The table lookup in `reuse` used
 *      to be overwritten by an unconditional `setRatio('1:1')` a few lines
 *      below it, so the restore looked right in the source and was wrong on
 *      screen.
 *   2. A history / favourites read that fails says so and offers 重试. It used
 *      to be caught into nothing, so a broken service looked exactly like "you
 *      have no pictures yet" — the worst possible reading for someone who
 *      thinks their work is gone.
 *   3. The left column's defaults — 最近记录 folded, 进行中 capped at three
 *      rows, 常用提示词 listed by name, and a two-step delete — are driven the
 *      same way, because each one is a claim about what a first-time user sees
 *      before clicking anything.
 *   4. 重做 fetches the photo of a finished edit back (the result's own copy,
 *      then the task's) — and when that copy is gone it says so instead of
 *      claiming the list is back.
 *   5. The viewer's bar offers 归档 and 删除, and 删除 still asks first: the
 *      menu must never be the place where a picture disappears on one click.
 *   6. A failed submit no longer takes every parameter with it: the record offers
 *      重试 (POST /jobs/retry, only when the service says it is retryable) and
 *      填回面板 (scenario, wording, size, switch, the photo back in the form) —
 *      and on a refusal, a dead copy or no recorded seed it says so instead of
 *      pretending.
 *   7. 文生图 keeps a direct-send path (the default) next to the five-box
 *      template: the switch decides whether the body carries `prompt` or
 *      `template`, and an all-empty template is refused with one sentence.
 *   8. 左栏只剩两个入口（写一句话出图 / 拿一张图精修），精修是默认；精修里
 *      没有预设、没有处理方式、没有「直发」勾选——**永远是直发**：body 只有
 *      一张图、用户原文、size、seed。图只有一张：再选/再贴是**换掉**，并说一句
 *      「已替换为这张图」。
 *   9. 常用提示词的下拉在输入框**上方**，块里没有「删掉」；要改的都在「管理常用
 *      提示词」浮层里，而那个浮层是**左右两栏**：顶部两份清单页签（文生图 / 改图，
 *      各带 N/10），左边只有名字（一行一条、选中项带 aria-current、下面一行两枚
 *      版本标签），右边用名字当标题、用版本页签切换两版文案；删除仍然先问一句；
 *      有没保存的改动就切条目 / 切清单 / 关窗 / Esc 时**先拦下确认**，默认焦点在
 *      「留下继续改」。顺序只记在本机（localStorage），关掉面板后下拉的顺序跟着变；
 *      窄屏改成上下堆叠，仍然先选后改。
 *  10. 那个浮层里还有几条专门的口径：
 *      · **「＋ 新增一条」是动作，不是列表里的一行**——它单独占左栏最上面一整行，
 *        虚线描边、读屏名字是「新增一条常用提示词」，样式和条目分得开（用户原话：
 *        跟条目太像了、根本不明显）。
 *      · **名字只占一行**（超出省略、全文在 title 里），条目高度统一；没维护的那一版
 *        也给空框，写下去再保存就是补上（不再有「补一份」按钮）。
 *      · **排序是长按拖拽**——每条左侧一个 ⠿ 把手（只有它带 touch-action: none，
 *        整条禁用会把手机上的列表滚动锁死），长按 240ms 才进拖拽态、期间移动
 *        8px 就当滚动；落点按布局中点算（不看 event.target），拖动时不挪节点、
 *        只画落点线，松手才 moveBefore 一次；Escape 取消并播报「已取消」。
 *        底部那对「上移 / 下移」保留为键盘与读屏的替代路径，Alt+↑/↓ 也能挪。
 *        列表整体只占一次 Tab，进去后 ↑↓/Home/End 换条目；播报区在列表外、只有一处。
 *        假 DOM 没有布局，所以指针那一层的判定抽成纯函数（planFavoriteMove /
 *        dropIndexAt / favoriteDropToIndex）逐条验，播报文案也在里面。
 *  11. 归档箱读得完 — 归档超过一页（200 张）时，页签上的 N 张必须真的都读得到：
 *      第一页 200、底部「加载更多」、点一下「追加」而不是替换、
 *      读的过程中按钮禁用并写「读取中…」、读到底按钮消失、「已显示 X / 共 N 张」
 *      跟着变，切页签与移出归档之后回到第一页重读（旧分页会和新条目错位）。
 *      以前宿主的归档列表是 `slice(0, limit)`：标签写 250、屏幕上只有 200，
 *      剩下 50 张没有任何入口——用户说的「图片未能显示全部」就是它。
 *  12. 常用提示词一条词条里**每个服务各存一版**（texts.h3 / texts.qwen），整条
 *      归在一份清单里（`mode` 是权威归属，缺了读作改图）：下拉只列「这份清单 +
 *      当前服务那一版」的条目、挑中填的是那一版原话、当前服务一条都没有时给空态；
 *      保存只存成当前服务的版本（请求带 provider 与 mode），同标题再存一次并成
 *      第二版而不是多出一条；管理面板用版本页签切两版，可改可单独删（先确认），
 *      没写的那版直接给空框，删到最后一版不让删（删掉这条就空了）。工作台下拉
 *      按模式过滤：文生图场景看不到改图条目。反向验证：去掉下拉的模式过滤 →
 *      6 条红；把「新增」的 mode 拿掉 → 3 条红并抛出；关掉未保存拦截 → 8 条红；
 *      让没写的那版也显示「删除这一版」→ 1 条红。
 *
 * All of them are driven through the real client half: the factory from `client.js`
 * is loaded against a small React runtime, a DOM stub and a fake plugin context,
 * then the panel is mounted and clicked. Nothing here is a source scan, because
 * the first two defects were greened by source scans before: the size line was
 * computed from state that had already been overwritten, and the swallow was a
 * single empty arrow function that any `/\.catch\(/`-style pattern would match.
 * The one text scan (色调 / 构图 / 机位 / 焦段 / 色温) is over rendered copy, with
 * the fake host's own wording kept neutral so it can only hit the panel's words.
 *
 * Everything the panel talks to is stubbed: the fetch below answers from a
 * table inside this file, so the run is offline, needs no plugin context and
 * writes nothing on disk.
 *
 *   node tools/check-client-rules.mjs
 *
 * Exits non-zero when an assertion fails.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

let passed = 0
let failed = 0
function check(name, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failed += 1
  console.error(`FAIL ${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

// --------------------------------------------------------------- tiny React

const effects = []
let currentInstance = null

function sameDeps(a, b) {
  if (!a || !b || a.length !== b.length) return false
  return a.every((value, index) => Object.is(value, b[index]))
}

function createReact() {
  function useState(initial) {
    const inst = currentInstance
    const slot = inst.cursor++
    if (!(slot in inst.state)) inst.state[slot] = typeof initial === 'function' ? initial() : initial
    const set = (value) => {
      inst.state[slot] = typeof value === 'function' ? value(inst.state[slot]) : value
      inst.dirty = true
    }
    return [inst.state[slot], set]
  }

  function useRef(initial) {
    const inst = currentInstance
    const slot = inst.cursor++
    if (!(slot in inst.refs)) inst.refs[slot] = { current: initial }
    return inst.refs[slot]
  }

  function useMemo(factory, deps) {
    const inst = currentInstance
    const slot = inst.cursor++
    if (!(slot in inst.memo) || !sameDeps(inst.memoDeps[slot], deps)) {
      inst.memo[slot] = factory()
      inst.memoDeps[slot] = deps
    }
    return inst.memo[slot]
  }

  function useEffect(fn, deps) {
    const inst = currentInstance
    const slot = inst.cursor++
    const run = !(slot in inst.effectDeps) || !sameDeps(inst.effectDeps[slot], deps)
    inst.effectDeps[slot] = deps
    if (run) effects.push({ inst, slot, fn })
  }

  function createElement(type, props, ...children) {
    const flat = []
    for (const child of children) {
      if (Array.isArray(child)) flat.push(...child.flat(Infinity))
      else if (child !== null && child !== undefined && child !== false) flat.push(child)
    }
    return { type, props: Object.assign({}, props, { children: flat.length <= 1 ? flat[0] : flat }) }
  }

  return {
    createElement,
    Fragment: Symbol('Fragment'),
    useState,
    useRef,
    useMemo,
    useCallback: (fn, deps) => useMemo(() => fn, deps),
    useEffect,
    useContext: () => undefined,
    useReducer: (reducer, initial) => useState(initial),
    useLayoutEffect: useEffect,
  }
}

const instances = new Map()

/** Render one instance, then run the effects it just registered. */
function render(Component, props, key = 'main') {
  let inst = instances.get(key)
  if (!inst) {
    inst = { state: {}, refs: {}, memo: {}, memoDeps: {}, effectDeps: {}, cleanups: {}, cursor: 0, dirty: false }
    instances.set(key, inst)
  }
  let guard = 0
  do {
    inst.dirty = false
    currentInstance = inst
    inst.cursor = 0
    inst.tree = Component(props)
    currentInstance = null
    let ran = 0
    while (effects.length > 0 && ran < 200) {
      const job = effects.shift()
      ran += 1
      if (job.inst !== inst) continue
      const previous = inst.cleanups[job.slot]
      if (typeof previous === 'function') previous()
      const cleanup = job.fn()
      inst.cleanups[job.slot] = typeof cleanup === 'function' ? cleanup : undefined
      if (job.inst.dirty) break
    }
    guard += 1
  } while (inst.dirty && guard < 20)
  return inst.tree
}

/** Visible text of a tree. The panel's stylesheet is not UI copy. */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!node.props) return ''
  if (node.type === 'style') return ''
  return textOf(node.props.children)
}

/**
 * Host-node view of a tree: function components are actually invoked (each with
 * its own hook slots), so assertions read the rendered buttons and text.
 */
function expand(node, prefix = 'n') {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return node
  if (Array.isArray(node)) return node.map((child, index) => expand(child, `${prefix}.${index}`))
  if (!node.props) return node
  if (typeof node.type === 'function') return expand(render(node.type, node.props, prefix), prefix)
  return {
    type: node.type,
    props: Object.assign({}, node.props, { children: expand(node.props.children, `${prefix}.c`) }),
  }
}

function findAll(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found)
    return found
  }
  if (!node.props) return found
  if (predicate(node)) found.push(node)
  findAll(node.props.children, predicate, found)
  return found
}

// ---------------------------------------------------------------- host stubs

// The panel only needs somewhere to register keyboard / clipboard listeners;
// nothing in this file fires them.
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
}

/**
 * An exported PDF page is a picture painted on a canvas. This fake DOM has no
 * real canvas, so here is the smallest one that lets the panel's own code run:
 * it records what was drawn and written, and hands a fixed fake JPEG back.
 *
 * A draw is recorded with the picture's source address and the rectangle it was
 * given, so the assertions can tell the original page from the result page and
 * measure how much of the sheet the picture took.
 */
const canvasPages = []
const downloads = []
const blobUrls = []

function fakeCanvas() {
  const canvas = {
    tagName: 'CANVAS',
    width: 300,
    height: 150,
    draws: [],
    texts: [],
    getContext(kind) {
      if (kind !== '2d') return null
      const context = {
        fillStyle: '#000000',
        font: '10px sans-serif',
        textBaseline: 'alphabetic',
        drawImage(image, dx, dy, dw, dh) {
          canvas.draws.push({
            src: String((image && image.src) || ''),
            w: Number(image && image.width) || 0,
            h: Number(image && image.height) || 0,
            dx,
            dy,
            dw,
            dh,
          })
        },
        fillRect() {},
        fillText(text, x, y) {
          canvas.texts.push({ text: String(text), x, y, font: this.font })
        },
        // Stable and predictable: ten pixels a character, so wrapping does not
        // depend on any real font.
        measureText(text) {
          return { width: String(text).length * 10 }
        },
        save() {},
        restore() {},
        scale() {},
        translate() {},
      }
      return context
    },
    toDataURL(type) {
      // Pasting a picture comes through here: a PNG header carrying the size.
      const bytes = pngBytes(canvas.width, canvas.height)
      return 'data:' + (type || 'image/png') + ';base64,' + Buffer.from(bytes).toString('base64')
    },
    toBlob(callback, type, quality) {
      const bytes = fakeJpeg()
      canvasPages.push({
        width: canvas.width,
        height: canvas.height,
        type,
        quality,
        texts: canvas.texts.slice(),
        // How many times the page asked for text: a page of pictures only is 0.
        fillTexts: canvas.texts.length,
        draws: canvas.draws.slice(),
        bytes,
      })
      setTimeout(() => {
        callback({
          type: type || 'image/jpeg',
          size: bytes.length,
          bytes,
          arrayBuffer: async () => bytes.slice().buffer,
        })
      }, 0)
    },
  }
  return canvas
}

/** A fixed fake JPEG: only the length and the opening bytes have to be stable. */
function fakeJpeg() {
  const bytes = new Uint8Array(200)
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0)
  return bytes
}

globalThis.document = {
  head: { appendChild() {} },
  body: { isConnected: true },
  activeElement: null,
  createElement(tag) {
    const name = String(tag).toUpperCase()
    if (name === 'CANVAS') return fakeCanvas()
    return {
      tagName: name,
      textContent: '',
      setAttribute() {},
      click() {
        // A download is one click on <a download>: record what was handed over.
        downloads.push({ href: this.href, download: this.download })
      },
      remove() {
        this.isConnected = false
      },
    }
  },
  querySelector: () => null,
}

globalThis.requestAnimationFrame = (fn) => {
  setTimeout(fn, 0)
  return 0
}

/**
 * 本机偏好：常用提示词的顺序存在 localStorage 里（宿主的接口没有"排序"）。
 * 这里给一个同样最小的实现，好用同一份断言证明"排完再进来顺序还在"。
 */
const localStore = new Map()
globalThis.localStorage = {
  getItem: (key) => (localStore.has(String(key)) ? localStore.get(String(key)) : null),
  setItem: (key, value) => {
    localStore.set(String(key), String(value))
  },
  removeItem: (key) => {
    localStore.delete(String(key))
  },
  clear: () => localStore.clear(),
}

/**
 * 重做 fetches a stored photo back and reads it through `FileReader` and an
 * `<img>`. Both are stubbed so the copy travels through the panel's own code:
 * the fake file is a PNG header (IHDR carries the size) and the stub `<img>`
 * reports the size it finds there — a copy that failed to load would read 0×0.
 */
function pngBytes(width, height) {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

/** The size a PNG header declares, or 0×0 when the bytes carry none. */
function pngSizeOfBytes(bytes) {
  const view = Buffer.from(bytes || new Uint8Array(0))
  if (view.length < 24 || view.toString('latin1', 12, 16) !== 'IHDR') return { w: 0, h: 0 }
  return { w: view.readUInt32BE(16), h: view.readUInt32BE(20) }
}

/** The size a data URL's PNG header declares, or 0×0 when it carries none. */
function pngSizeOf(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',')
  if (comma < 0) return { w: 0, h: 0 }
  return pngSizeOfBytes(Buffer.from(String(dataUrl).slice(comma + 1), 'base64'))
}

globalThis.FileReader = class {
  readAsDataURL(blob) {
    const bytes = Buffer.from(blob.bytes || new Uint8Array(0))
    this.result = 'data:' + (blob.type || 'image/png') + ';base64,' + bytes.toString('base64')
    setTimeout(() => {
      if (this.onload) this.onload()
    }, 0)
  }
}

globalThis.Image = class {
  constructor() {
    this.naturalWidth = 0
    this.naturalHeight = 0
  }

  set src(value) {
    const size = pngSizeOf(value)
    this.naturalWidth = size.w
    this.naturalHeight = size.h
    setTimeout(() => {
      if (this.onload) this.onload()
    }, 0)
  }
}

/**
 * The export packs its JPEGs into a Blob and downloads it through a blob: URL.
 * Neither exists here, so both are stubbed — and both keep what they were given,
 * so the assertions can read the bytes that would have reached the browser.
 */
globalThis.Blob = class {
  constructor(parts, options) {
    // A Blob takes bytes or text; the export hands over text, the PDF bytes.
    const list = (parts || []).map((part) =>
      part instanceof Uint8Array
        ? part
        : typeof part === 'string'
          ? new Uint8Array(Buffer.from(part, 'utf8'))
          : new Uint8Array(part),
    )
    const total = list.reduce((sum, part) => sum + part.length, 0)
    const bytes = new Uint8Array(total)
    let at = 0
    for (const part of list) {
      bytes.set(part, at)
      at += part.length
    }
    this.bytes = bytes
    this.size = total
    this.type = (options && options.type) || ''
  }

  async arrayBuffer() {
    return this.bytes.slice().buffer
  }
}

let blobSeq = 0
globalThis.URL.createObjectURL = (blob) => {
  blobSeq += 1
  const url = 'blob:fake/' + blobSeq
  blobUrls.push({ url, blob })
  return url
}
globalThis.URL.revokeObjectURL = (url) => {
  const entry = blobUrls.find((item) => item.url === url)
  if (entry) entry.revoked = true
}

/** Drawing needs the size first: read it off the fake PNG header. */
globalThis.createImageBitmap = async (blob) => {
  const size = pngSizeOfBytes(blob && blob.bytes)
  // The address rides along, so a drawn page can be traced back to its file.
  return { width: size.w, height: size.h, src: String((blob && blob.url) || ''), close() {} }
}

/**
 * The panel polls on an interval; nothing here should depend on wall-clock
 * time, so timers are neutralised. Promises alone drive state.
 *
 * The callbacks are kept, not dropped: one assertion needs to fire the panel's
 * own 2.5 s tick by hand, to prove the two queues ride along with the poll that
 * already existed instead of a second, dedicated queue timer.
 */
let timerId = 0
const intervalFns = []
globalThis.setInterval = (fn) => {
  timerId += 1
  if (typeof fn === 'function') intervalFns.push(fn)
  return timerId
}
globalThis.clearInterval = () => {}

// --------------------------------------------------------------- fake backend

/**
 * 和宿主同一份 capabilities 契约：两个服务（provider + providers）、两套队列
 * （queues），原来的 limits / 地址照旧还在——尺寸上限与 32 对齐仍然只从那里取。
 * 这里的数字是**假后端的**，正好用来证明界面没有把 2 / 1 写死在自己的代码里。
 */
const CAPABILITIES = {
  status: 200,
  body: {
    provider: 'h3',
    providers: [
      {
        id: 'h3', label: 'H3-Image', queueBaseUrl: 'http://127.0.0.1:9742', model: 'h3-image',
        maxBatch: 2, maxReferences: 1, progressPercent: true, available: true,
      },
      {
        id: 'qwen', label: 'Qwen-Image-2.1', queueBaseUrl: 'http://127.0.0.1:9745', model: 'qwen-image-2.1',
        maxBatch: 1, maxReferences: 1, progressPercent: false, available: true,
      },
    ],
    queues: {
      h3: { ok: true, queued: 0, running: 0, model: 'h3-image', baseUrl: 'http://127.0.0.1:9742' },
      qwen: { ok: true, queued: 2, running: 1, model: 'qwen-image-2.1', baseUrl: 'http://127.0.0.1:9745' },
    },
    image: { ok: true, mode: 'queue', maxEdge: 2048, multipleOf: 32 },
    imageTimeoutMs: 1800000,
  },
}
const SETTINGS = {
  status: 200,
  body: {
    settings: {
      imageProvider: 'h3',
      imageQwenBaseUrl: 'http://127.0.0.1:9745',
      imageApiMode: 'queue',
      imageBaseUrl: 'http://127.0.0.1:9742',
      imageSyncBaseUrl: 'http://127.0.0.1:9741',
      outputDir: '',
      imageTimeoutMs: 1800000,
      keepReferenceCopies: true,
    },
    defaults: {
      imageQwenBaseUrl: 'http://127.0.0.1:9745',
      imageBaseUrl: 'http://127.0.0.1:9742',
      imageSyncBaseUrl: 'http://127.0.0.1:9741',
    },
  },
}
const PRESETS = { status: 200, body: { presets: [], roles: [] } }
const JOBS = { status: 200, body: { active: [], recent: [] } }

/**
 * 设置的白名单：面板存下去的那一份必须**正好**是这几项。写完改一项只改这里，
 * 断言不会因为"写死 6 项"而把新增的两项当成多出来的键。
 */
const SETTING_KEYS = [
  'imageProvider', 'imageQwenBaseUrl',
  'imageApiMode', 'imageBaseUrl', 'imageSyncBaseUrl',
  'outputDir', 'imageTimeoutMs', 'keepReferenceCopies',
]

/**
 * 一份导出文件，和 Host 组装的那份同形：8 项设置 + 两条常用提示词（不带 id）。
 * 导出按钮拿到它之后必须原样写成文件，一个字段都不能自己补或删。
 */
const CONFIG_EXPORT = {
  status: 200,
  body: {
    format: 'glow-config',
    version: 1,
    exportedAt: '2026-12-03T19:05:00.000Z',
    source: 'dsh',
    settings: {
      imageProvider: 'h3',
      imageQwenBaseUrl: 'http://127.0.0.1:9745',
      imageApiMode: 'queue',
      imageBaseUrl: 'http://100.99.63.62:9742',
      imageSyncBaseUrl: 'http://100.99.63.62:9741',
      outputDir: '',
      imageTimeoutMs: 600000,
      keepReferenceCopies: true,
    },
    favorites: [
      { title: '换背景', text: '背景换成海边日落', mode: 'image2image' },
      { title: '夜色', text: '夜里霓虹的街道', mode: 'text2image' },
    ],
  },
}
/** 导入成功的回话：条数与「超上限被截掉几条」。 */
let CONFIG_IMPORT = { status: 200, body: { ok: true, settings: CONFIG_EXPORT.body.settings, favorites: { count: 2, truncated: 0 } } }
/** What POST /jobs/retry answers: a fresh queued task, or a refusal. */
let RETRY_REPLY = { status: 200, body: { job: { id: 'retried-1', status: 'queued' } } }

/** The three reads this file switches between per scenario. */
const replies = {
  history: { status: 200, body: { items: [], counts: { archived: 0 } } },
  archived: { status: 200, body: { items: [] } },
  favorites: { status: 200, body: { items: [] } },
}

const requests = []
const requestMethods = []
const posts = []

/**
 * A reference copy on disk, as the file / task routes serve it: 200 with PNG
 * bytes, or 500 when that copy is gone. `fail` names the copies that are gone,
 * so a partial restore can be driven as well.
 */
let copyReply = { status: 200, width: 640, height: 512, fail: [] }

/**
/**
 * 常用提示词的写接口，照宿主的规矩实现：一条词条里**每个服务存一版**
 * （texts.h3 / texts.qwen），`text` / `mode` 是 h3 的镜像。
 *
 *   POST /favorites        { title, text, mode, provider }  同标题 → 并成该服务那一版
 *   POST /favorites/update { id, title?, provider?, text?, mode?, remove? }
 *   POST /favorites/remove { id }                           整条删
 *
 * 这一份状态跟着 GET 一起变，所以「管理里补了 Qwen 版，关掉面板下拉里就有了」
 * 可以真的被走一遍，而不是靠手写回话。
 */
let favoriteSeq = 0

function favoriteItems() {
  const body = replies.favorites && replies.favorites.body
  return body && Array.isArray(body.items) ? body.items : []
}

/** 一条词条的两版；老形状（只有 text）当成 h3 那一版。 */
function favoriteTexts(item) {
  if (item && item.texts && typeof item.texts === 'object') return item.texts
  const text = String((item && item.text) || '')
  return text ? { h3: { text } } : {}
}

function favoriteTextOf(item, provider) {
  const version = favoriteTexts(item)[provider]
  return version ? String(version.text || '') : ''
}

function favoritesReply(items) {
  replies.favorites = { status: 200, body: { items, limit: 10 } }
  return replies.favorites
}

/** 条目的 mode 是权威归属；缺 mode 的老数据按宿主口径补成 image2image（改图）。 */
function favoriteModeOf(item) {
  return item && item.mode === 'text2image' ? 'text2image' : 'image2image'
}

/** 把 h3 那一版（没有就 qwen）镜像回 text；mode 是条目的，不是版本的。 */
function withMirror(item, texts) {
  const mirror = texts.h3 || texts.qwen || null
  return Object.assign({}, item, {
    texts,
    text: mirror ? String(mirror.text || '') : String(item.text || ''),
    mode: favoriteModeOf(item),
  })
}

function favoritesWrite(path, body) {
  const items = favoriteItems().slice()
  const provider = body.provider === 'qwen' ? 'qwen' : 'h3'
  if (path.endsWith('/favorites/remove')) {
    return favoritesReply(items.filter((item) => item.id !== body.id))
  }
  if (path.endsWith('/favorites/update')) {
    const at = items.findIndex((item) => item.id === body.id)
    if (at < 0) return { status: 404, body: { error: '找不到这条常用提示词' } }
    const item = items[at]
    const texts = Object.assign({}, favoriteTexts(item))
    if (body.remove) {
      const left = Object.keys(texts).filter((id) => String((texts[id] || {}).text || '').trim())
      if (left.length <= 1) {
        return { status: 400, body: { error: '最后一份版本不能单独删，要删就删整条' } }
      }
      delete texts[provider]
    } else if (body.text !== undefined) {
      const text = String(body.text || '').trim()
      if (!text) return { status: 400, body: { error: '这一版的内容不能空着' } }
      // 版本只存一句话：出图方式是整条的，不是这一版的。
      texts[provider] = { text }
    }
    let next = withMirror(item, texts)
    if (body.title !== undefined) {
      const title = String(body.title || '').trim()
      if (!title) return { status: 400, body: { error: '名字不能空着' } }
      if (items.some((row) => row.id !== item.id && String(row.title || '') === title)) {
        return { status: 409, body: { error: '已经有同名的一条了' } }
      }
      next = Object.assign({}, next, { title })
    }
    items[at] = next
    return favoritesReply(items)
  }
  // POST /favorites：同标题就把这段并成该服务的那一版
  const title = String(body.title || '').trim()
  const text = String(body.text || '').trim()
  if (!title) return { status: 400, body: { error: '先给这条起个名字' } }
  if (!text) return { status: 400, body: { error: '内容不能空着' } }
  const at = items.findIndex((item) => String(item.title || '') === title)
  if (at >= 0) {
    const item = items[at]
    const before = favoriteTextOf(item, provider)
    const texts = Object.assign({}, favoriteTexts(item), { [provider]: { text } })
    items[at] = withMirror(item, texts)
    const reply = favoritesReply(items)
    reply.body.merged = true
    reply.body.duplicate = before === text
    return reply
  }
  // 同一个内容换个标题再存＝重复：老规矩，不多出一条
  if (items.some((item) => Object.keys(favoriteTexts(item)).some((id) => favoriteTextOf(item, id) === text))) {
    return { status: 200, body: { items, limit: 10, duplicate: true } }
  }
  // 上限按「条」算，而且按清单分别计：另一份清单满了不影响这份。
  const mode = body.mode === 'text2image' ? 'text2image' : 'image2image'
  const sameList = items.filter((item) => favoriteModeOf(item) === mode)
  if (sameList.length >= 10) {
    return { status: 409, body: { error: '最多存 10 条，先删掉一条再存' } }
  }
  favoriteSeq += 1
  const created = withMirror(
    { id: 'p-' + favoriteSeq, title, mode },
    { [provider]: { text } },
  )
  items.unshift(created)
  return favoritesReply(items)
}

/** 一个查询参数的值；没有就是 null。 */
function queryParam(target, key) {
  const match = new RegExp('[?&]' + key + '=([^&#]*)').exec(String(target))
  return match ? decodeURIComponent(match[1]) : null
}

/**
 * 宿主是按窗口回答 /history 的：跳过 `offset` 条，最多给 `limit` 条（上限 200）。
 * 归档箱超过一页时正是靠它读下一页，所以这份假后端也照同一个口径切——不然
 * 「加载更多」读回来的还是第一页，这条断言就永远看不到真正的问题。
 */
function pageOf(reply, target) {
  const body = (reply && reply.body) || {}
  const items = Array.isArray(body.items) ? body.items : []
  const rawOffset = Number(queryParam(target, 'offset'))
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0
  const rawLimit = Number(queryParam(target, 'limit'))
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 200
  return {
    status: reply ? reply.status : 200,
    body: Object.assign({}, body, { items: items.slice(offset, offset + limit) }),
  }
}

globalThis.fetch = async (url, init) => {
  const target = String(url)
  requests.push(target)
  requestMethods.push(String((init && init.method) || 'GET').toUpperCase())
  // Writes are recorded whole: what the panel sends is part of the promise.
  if (init && init.body) {
    posts.push({
      url: target,
      body: JSON.parse(String(init.body)),
      method: String((init && init.method) || 'GET'),
    })
  }
  const method = String((init && init.method) || 'GET').toUpperCase()
  if (method === 'POST' && target.startsWith('/api/glow/favorites')) {
    const replyWrite = favoritesWrite(target, JSON.parse(String((init && init.body) || '{}')))
    return { ok: replyWrite.status === 200, status: replyWrite.status, text: async () => JSON.stringify(replyWrite.body || {}) }
  }
  let reply = { status: 200, body: {} }
  if (target.startsWith('/api/glow/history')) {
    if (/archived=all/.test(target)) {
      // 全部 is both lists together, the way the host route answers it.
      reply = {
        status: 200,
        body: {
          items: ((replies.history.body && replies.history.body.items) || []).concat(
            (replies.archived.body && replies.archived.body.items) || [],
          ),
          counts: replies.history.body && replies.history.body.counts,
        },
      }
    } else {
      reply = /archived=1/.test(target) ? replies.archived : replies.history
    }
    // 一页一段：带 offset 的请求拿到的是下一段，而不是整张表。
    reply = pageOf(reply, target)
  } else if (target.startsWith('/api/glow/favorites')) {
    reply = replies.favorites
  } else if (target.startsWith('/api/glow/capabilities')) {
    reply = CAPABILITIES
  } else if (target.startsWith('/api/glow/settings/test')) {
    // 测试连接：说清楚"哪台连上了"，界面就靠这句话回话。
    reply = { status: 200, body: { image: { ok: true, error: '', baseUrl: 'http://127.0.0.1:9745' } } }
  } else if (target.startsWith('/api/glow/settings')) {
    // 宿主存下来之后回的就是存下去的那一份。这里照同一个口径回话，于是
    // "面板里切了服务 → 设置里存住了 → 再读一次还是它"可以真的被走一遍。
    if (method === 'POST' && init && init.body) {
      const sent = JSON.parse(String(init.body))
      reply = {
        status: 200,
        body: {
          settings: Object.assign({}, SETTINGS.body.settings, sent),
          defaults: SETTINGS.body.defaults,
        },
      }
    } else {
      reply = SETTINGS
    }
  } else if (target.startsWith('/api/glow/config/export')) {
    reply = CONFIG_EXPORT
  } else if (target.startsWith('/api/glow/config/import')) {
    reply = CONFIG_IMPORT
  } else if (target.startsWith('/api/glow/presets')) {
    reply = PRESETS
  } else if (target.startsWith('/api/glow/prompt')) {
    // 2.1.0 起宿主没有这个端点了（模型不再替人写提示词）。这里照宿主答 404，
    // 万一界面还在偷偷调用，断言就会看见而不是被一份假回话兜住。
    reply = { status: 404, body: { error: '未知的 POST 端点：prompt' } }
  } else if (target.startsWith('/api/glow/jobs/retry')) {
    reply = RETRY_REPLY
  } else if (target.startsWith('/api/glow/jobs')) {
    reply = JOBS
  } else if (target.startsWith('/api/glow/preview')) {
    // 预览就是要发出去的那一段：这里故意用带 <Picture 1> 的原文，
    // 界面必须原样显示，而不是换成「图1」。
    reply = { status: 200, body: { prompt: '把 <Picture 1> 里的人放到 <Picture 2> 的沙滩上', presetId: '', references: 2, roles: [] } }
  } else if (target.startsWith('/api/glow/file/') || target.startsWith('/api/glow/taskref/')) {
    const gone = copyReply.status !== 200 || copyReply.fail.some((part) => target.includes(part))
    if (gone) return { ok: false, status: copyReply.status === 200 ? 500 : copyReply.status, text: async () => '{}' }
    const bytes = pngBytes(copyReply.width, copyReply.height)
    return {
      ok: true,
      status: 200,
      text: async () => '',
      blob: async () => ({ size: bytes.length, type: 'image/png', bytes, url: target }),
    }
  }
  const payload = JSON.stringify(reply.body || {})
  return { ok: reply.status === 200, status: reply.status, text: async () => payload }
}

// --------------------------------------------------------------- module load

const React = createReact()
let factory = null
window.__ModuleLoader__ = {
  load(entry) {
    factory = entry.factory
  },
}

vm.runInThisContext(source, { filename: 'client.js' })
check('client.js 注册了模块工厂', typeof factory === 'function')
if (typeof factory !== 'function') {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
const module = factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})

const dictionary = {}
const registrations = []
const pluginCleanups = []

const ctx = {
  effect(fn) {
    const cleanup = fn()
    pluginCleanups.push(cleanup)
    return () => {}
  },
  locale: {
    register(namespace, dictionaries) {
      Object.assign(dictionary, (dictionaries && dictionaries.zh) || {})
      return () => {}
    },
    subscribe: () => () => {},
    bind: () => (key, vars) => {
      const template = dictionary[key] === undefined ? key : dictionary[key]
      if (!vars) return template
      return String(template).replace(/\{(\w+)\}/g, (whole, name) =>
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
      )
    },
  },
  slots: {
    inject(key, callback) {
      callback()
      return () => {}
    },
    register(options, Component) {
      registrations.push({ options, Component })
      return () => {}
    },
  },
  layout: { selectPanel() {} },
}

module.apply(ctx)

const workbenchEntry = registrations.find((entry) => entry.options.name === 'main')
check('面板注册到了主区域', Boolean(workbenchEntry && typeof workbenchEntry.Component === 'function'))
if (!workbenchEntry) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
const Workbench = workbenchEntry.Component

/** The panel only uses the watcher's open/closed hand-off. */
const watch = {
  setPanelOpen() {},
  snapshot: () => [],
  dismiss() {},
  start() {},
  stop() {},
}

// ------------------------------------------------------------------- driving

/** One render pass, expanded to host nodes so assertions see real text. */
function paint() {
  const tree = expand(render(Workbench, {}, 'main'))
  // Child effects (dialogs, images) have no DOM here; dropping them keeps the
  // queue from growing across passes.
  effects.length = 0
  return tree
}

async function settle() {
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** Mount the panel from scratch: fresh hook storage, the same component. */
async function mount() {
  instances.clear()
  effects.length = 0
  let tree = paint()
  await settle()
  tree = paint()
  await settle()
  return paint()
}

/** 打开面板默认停在「拿一张图精修」；要写一句话出图就按一下那个场景卡。 */
async function mountIn(scenarioTitle) {
  let tree = await mount()
  if (scenarioTitle) {
    pressScenario(tree, scenarioTitle)
    tree = paint()
    await settle()
    tree = paint()
  }
  return tree
}

const mountText = () => mountIn('写一句话出图')
const mountRetouch = () => mountIn(null)

/** Click the button whose whole label is `label`; false when there is none. */
function press(tree, label) {
  const button = findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0]
  if (!button) return false
  button.props.onClick()
  return true
}

/** Click the button whose aria-label is `label`; false when there is none. */
function pressByLabel(tree, label) {
  const button = findAll(
    tree,
    (node) => node.type === 'button' && node.props['aria-label'] === label,
  )[0]
  if (!button) return false
  button.props.onClick()
  return true
}

/** 输出尺寸 that the panel shows under the fields. */
function sizeLineOf(tree) {
  const node = findAll(tree, (node) => node.props.className === 'mw-sizeline')[0]
  return node ? textOf(node) : ''
}

/** Every rendered node carrying exactly this class name. */
function rowsOf(tree, className) {
  return findAll(tree, (node) => node.props.className === className)
}

/** The section heading that contains `label`. */
function sectionOf(tree, label) {
  return findAll(tree, (node) => node.props.className === 'mw-sec' && textOf(node).includes(label))[0]
}

function buttonByText(tree, label) {
  return findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0]
}

function fieldByLabel(tree, label) {
  return findAll(
    tree,
    (node) => (node.type === 'input' || node.type === 'textarea') && node.props['aria-label'] === label,
  )[0]
}

function dialogOf(tree, labelledBy) {
  return findAll(
    tree,
    (node) => node.type === 'dialog' && node.props['aria-labelledby'] === labelledBy,
  )[0]
}

/** The scenario card whose text contains `title`. */
function pressScenario(tree, title) {
  const button = findAll(
    tree,
    (node) => node.type === 'button' &&
      String(node.props.className || '').includes('mw-scenario') &&
      textOf(node).includes(title),
  )[0]
  if (!button) return false
  button.props.onClick()
  return true
}

/**
 * 「直接发我写的完整指令」那个勾选。它已经被撤掉了，这个查找器留着，用来
 * 证明它真的不在——找得到它才是回归。
 */
function verbatimSwitchOf(tree) {
  const box = findAll(
    tree,
    (node) => node.props.className === 'mw-switch' && textOf(node).includes('直接发我写的完整指令'),
  )[0]
  return box ? findAll(box, (node) => node.type === 'input')[0] : undefined
}

const TABLE_RESULT = {
  name: 'tall.png',
  mode: 'text2image',
  size: '896x1216',
  prompt: '一只橘猫坐在窗台上',
  fileUrl: '/api/glow/file/tall.png',
  archived: false,
}

// ------------------------------------------- 缺陷 C：重做不能把尺寸改成方图

/** A history read that works, with one result. */
function historyWith(items) {
  replies.history = { status: 200, body: { items, counts: { archived: 0 } } }
}

replies.favorites = { status: 200, body: { items: [] } }
historyWith([TABLE_RESULT])

let tree = await mount()
check('历史读到了，界面没有显示成空', !textOf(tree).includes('还没有历史记录。'), textOf(tree).slice(0, 120))
check(
  '重做之前尺寸摘要还是默认的方图 + 高清档（说明下面这条不是白捡的）',
  sizeLineOf(tree).includes('1:1') && sizeLineOf(tree).includes('1536×1536'),
  sizeLineOf(tree),
)

check('卡片上有「按这张的参数重做」', press(tree, '按这张的参数重做'))
tree = paint()
check('重做后比例回到 3:4，没有被改成方图', sizeLineOf(tree).includes('3:4'), sizeLineOf(tree))
check('重做后尺寸仍是 896×1216', sizeLineOf(tree).includes('896×1216'), sizeLineOf(tree))
check('重做后没有退回 1024×1024', !sizeLineOf(tree).includes('1024×1024'), sizeLineOf(tree))
check('重做后清晰度回到「推荐」', sizeLineOf(tree).includes('推荐'), sizeLineOf(tree))

// A size that is not on the table still has to come back exactly.
historyWith([{ ...TABLE_RESULT, name: 'odd.png', size: '1088x1920' }])
tree = await mount()
press(tree, '按这张的参数重做')
tree = paint()
check('表外的尺寸按原样填回自定义尺寸', sizeLineOf(tree).includes('1088×1920'), sizeLineOf(tree))
check(
  '表外的尺寸会说明在用自定义尺寸',
  textOf(tree).includes('现在用的是自定义尺寸 1088×1920'),
  sizeLineOf(tree),
)

// No recorded size at all: the default square is the only sensible answer.
historyWith([{ name: 'old.png', mode: 'text2image', prompt: '很早以前的一张', fileUrl: '/api/glow/file/old.png' }])
tree = await mount()
press(tree, '按这张的参数重做')
tree = paint()
check(
  '没有记下尺寸时才回落到 1:1 / 高清档（1536×1536）',
  sizeLineOf(tree).includes('1:1') && sizeLineOf(tree).includes('1536×1536'),
  sizeLineOf(tree),
)

// The retouch branch keeps its own behaviour.
historyWith([{ ...TABLE_RESULT, name: 'edit.png', mode: 'image2image', note: '背景换成海边' }])
tree = await mount()
check('编辑类结果也有「按这张的参数重做」', press(tree, '按这张的参数重做'))
tree = paint()
check('修图结果重做后同样按 3:4 还原', sizeLineOf(tree).includes('3:4'), sizeLineOf(tree))
check('修图结果没有被算成「跟随原图」', !sizeLineOf(tree).includes('跟随原图'), sizeLineOf(tree))

// --------------------------------- 缺陷 D：读不到历史/常用时不能显示成「还没有」

replies.history = { status: 500, body: {} }
tree = await mount()
const historyFailText = textOf(tree)
check('读不到历史时说明读不到', historyFailText.includes('读不到历史：服务没有回应（500），稍后再试'), historyFailText.slice(0, 160))
check('读不到历史时不再显示「还没有历史记录」', !historyFailText.includes('还没有历史记录。'))
check('读不到历史时给了一个「重试」', findAll(tree, (node) => node.type === 'button' && textOf(node) === '重试').length === 1)

// 归档箱的行为不受影响：历史读失败时，归档还能单独切过去看。
replies.archived = {
  status: 200,
  body: { items: [{ ...TABLE_RESULT, name: 'archived.png', archived: true }] },
}
check('归档箱入口还在', press(tree, '归档箱（0）'))
await settle()
tree = paint()
check('历史读不到时，归档照样能切过去并列出内容', findAll(tree, (node) => node.props.className === 'mw-card').length === 1, textOf(tree).slice(0, 160))
check('切到归档箱后历史错误仍然在', textOf(tree).includes('读不到历史：服务没有回应（500），稍后再试'))
const archiveTabHere = findAll(
  tree,
  (node) => node.type === 'button' && node.props.role === 'tab' && textOf(node) === '归档箱（0）',
)[0]
check(
  '切到归档箱后那个页签是选中的',
  Boolean(archiveTabHere) && archiveTabHere.props['aria-selected'] === true,
  JSON.stringify(archiveTabHere && archiveTabHere.props['aria-selected']),
)
// 两栏之后没有「收起归档箱」这个折叠动作：页签就是唯一的开关。
check('没有「收起归档箱」这种折叠文案', !textOf(tree).includes('收起归档箱'))

// 重试能把历史读回来，并且把错误清掉。先点「我的作品」切回作品栏。
check('点「我的作品」页签切回作品栏', press(tree, '我的作品'))
tree = paint()
check(
  '切回作品页签后归档卡片不再显示',
  findAll(tree, (node) => node.props.className === 'mw-card').length === 0,
  String(findAll(tree, (node) => node.props.className === 'mw-card').length),
)
historyWith([TABLE_RESULT])
check('历史错误上有「重试」可点', press(tree, '重试'))
await settle()
tree = paint()
check('重试后历史读回来了（列表里有一张）', findAll(tree, (node) => node.props.className === 'mw-card').length === 1, textOf(tree).slice(0, 160))
check('重试成功后错误文案消失', !textOf(tree).includes('读不到历史'), textOf(tree).slice(0, 160))

replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
replies.archived = { status: 200, body: { items: [] } }
replies.favorites = { status: 500, body: {} }
tree = await mount()
const favoritesFailText = textOf(tree)
check('读不到常用提示词时说明读不到', favoritesFailText.includes('读不到常用提示词：服务没有回应（500），稍后再试'), favoritesFailText.slice(0, 160))
check(
  '读不到常用提示词时不显示成「还没存过」',
  !favoritesFailText.includes('存下几句常写的'),
)
check('读不到常用提示词时给了一个「重试」', findAll(tree, (node) => node.type === 'button' && textOf(node) === '重试').length === 1)

// 读回来的是名字：列表以标题示人，原话只在点进去时回到输入框。
replies.favorites = { status: 200, body: { items: [{ id: 'f1', title: '换成海边日落', text: '背景换成海边日落' }] } }
check('常用提示词错误上有「重试」可点', press(tree, '重试'))
await settle()
tree = paint()
check('重试后常用提示词读回来了（显示的是名字）', textOf(tree).includes('换成海边日落'), textOf(tree).slice(0, 160))
check('常用列表只露名字，不露原话', !textOf(tree).includes('背景换成海边日落'), textOf(tree).slice(0, 160))
check('重试后错误文案消失', !textOf(tree).includes('读不到常用提示词'))
check('常用提示词的计数也跟着更新', textOf(tree).includes('（1/10）'))

// ------------------------------- 左栏默认值：折叠、限量、默认勾选、名字、二次确认

/** Running jobs the way the backend reports them. */
function runningJobs(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: 'run-' + (index + 1),
    status: 'running',
    percent: (index + 1) * 10,
    note: '第 ' + (index + 1) + ' 个任务的要求',
    request: { prompt: '第 ' + (index + 1) + ' 个' },
  }))
}

function finishedJobs(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: 'done-' + (index + 1),
    status: 'done',
    note: '做完的第 ' + (index + 1) + ' 条',
    finishedAt: 1700000000000 + (index + 1) * 1000,
    items: [],
  }))
}

// ---- ① 最近记录默认折叠
JOBS.body = { active: [], recent: finishedJobs(2) }
replies.favorites = { status: 200, body: { items: [] } }
tree = await mount()
const recentRows = () => rowsOf(tree, 'mw-jobsrow').length
check('最近记录默认只露标题，记录行不铺开', recentRows() === 0, String(recentRows()))
check(
  '收起时标题右侧仍写着有几条',
  textOf(sectionOf(tree, '最近记录')).includes('共 2 条'),
  textOf(sectionOf(tree, '最近记录')),
)
check('最近记录的标题是可以点的按钮', press(tree, '最近记录'))
tree = paint()
check('点开之后记录行才出现', rowsOf(tree, 'mw-jobsrow').length === 2, String(rowsOf(tree, 'mw-jobsrow').length))
check('点开之后看得到每条记录的内容', textOf(tree).includes('做完的第 1 条'), textOf(tree).slice(0, 160))
check('再点一下就收回去', press(tree, '收起最近记录'))
tree = paint()
check('收起后记录行又不见了', rowsOf(tree, 'mw-jobsrow').length === 0, String(rowsOf(tree, 'mw-jobsrow').length))

JOBS.body = { active: runningJobs(1), recent: [] }
tree = await mount()
check('还没做完的任务照旧直接说一句，不套折叠', textOf(tree).includes('还没有做完的任务。'), textOf(tree).slice(0, 160))
check(
  '一条记录都没有时，标题不装成可展开的按钮',
  !findAll(tree, (node) => node.type === 'button' && textOf(node) === '最近记录').length,
  textOf(sectionOf(tree, '最近记录')),
)

// ---- ② 进行中默认最多 3 条
JOBS.body = { active: runningJobs(5), recent: [] }
tree = await mount()
check('进行中默认只渲染 3 行', rowsOf(tree, 'mw-job').length === 3, String(rowsOf(tree, 'mw-job').length))
check(
  '进行中标题右侧的「5 个」照旧写着',
  textOf(sectionOf(tree, '进行中')).includes('5 个'),
  textOf(sectionOf(tree, '进行中')),
)
check('多出来的给了一个「展开另外 2 个」', press(tree, '展开另外 2 个'))
tree = paint()
check('展开后 5 行都在', rowsOf(tree, 'mw-job').length === 5, String(rowsOf(tree, 'mw-job').length))
check('展开后看得到第 5 个任务', textOf(tree).includes('第 5 个任务的要求'))
check('展开后按钮变成「收起」', press(tree, '收起'))
tree = paint()
check('收起后回到 3 行', rowsOf(tree, 'mw-job').length === 3, String(rowsOf(tree, 'mw-job').length))

JOBS.body = { active: runningJobs(3), recent: [] }
tree = await mount()
check(
  '刚好 3 个时不给展开按钮',
  rowsOf(tree, 'mw-job').length === 3 && !buttonByText(tree, '收起'),
  textOf(tree).slice(0, 160),
)

// ---- ②b 顺序＝执行顺序：正在做的最上面，最后提交的沉到最底并被折叠
JOBS.body = {
  active: [
    { id: 'q-old', status: 'queued', createdAt: 1000, note: '最早提交的那条' },
    { id: 'q-mid', status: 'queued', createdAt: 2000, note: '中间提交的那条' },
    { id: 'r-now', status: 'running', createdAt: 1500, percent: 40, note: '正在做的那条' },
    { id: 'q-new', status: 'queued', createdAt: 3000, note: '最后提交的那条' },
  ],
  recent: [],
}
const openStart = requests.length
const methodStart = requestMethods.length
tree = await mount()
const openedRequests = requests.slice(openStart)
const openedMethods = requestMethods.slice(methodStart)
const refreshIndex = openedRequests.findIndex((target) => target.startsWith('/api/glow/jobs/refresh'))
check(
  '重新打开面板时先补拉一次任务状态',
  refreshIndex >= 0 && openedMethods[refreshIndex] === 'POST',
  JSON.stringify(openedRequests),
)
check(
  '面板不再发出任何取消请求',
  !requests.some((target) => target.includes('/jobs/cancel')),
  JSON.stringify(requests.filter((target) => target.includes('cancel'))),
)
check(
  '进行中（含排队中）的任务没有取消/不等了按钮',
  rowsOf(tree, 'mw-job').every((row) =>
    findAll(row, (node) => node.type === 'button').every((button) => !['取消', '不等了', '处理中…'].includes(textOf(button))),
  ),
  JSON.stringify(rowsOf(tree, 'mw-job').map((row) => textOf(row))),
)
const jobRowTexts = () => rowsOf(tree, 'mw-job').map((row) => textOf(row))
check(
  '正在做的那条排在最上面',
  jobRowTexts()[0]?.includes('正在做的那条'),
  JSON.stringify(jobRowTexts()),
)
check(
  '中间那两行按提交先后排（早的在上）',
  jobRowTexts()[1]?.includes('最早提交的那条') && jobRowTexts()[2]?.includes('中间提交的那条'),
  JSON.stringify(jobRowTexts()),
)
check(
  '最后提交的那条被折叠掉',
  !textOf(tree).includes('最后提交的那条'),
  textOf(tree).slice(0, 200),
)
press(tree, '展开另外 1 个')
tree = paint()
check(
  '展开后最后提交的那条在最底下',
  jobRowTexts()[3]?.includes('最后提交的那条'),
  JSON.stringify(jobRowTexts()),
)
JOBS.body = { active: [], recent: [] }

// ---- ③ 只剩两个入口，默认停在「拿一张图精修」，精修里永远是直发
JOBS.body = { active: [], recent: [] }
replies.favorites = { status: 200, body: { items: [], limit: 10 } }
tree = await mount()

function scenarioCards(node) {
  return findAll(
    node,
    (item) => item.type === 'button' && String(item.props.className || '').includes('mw-scenario'),
  )
}

/** 左栏表单那一块：对话框里的字不算"面板上写了什么"。 */
function fieldsBox(node) {
  return rowsOf(node, 'mw-fields')[0]
}

function fieldsText(node) {
  const box = fieldsBox(node)
  return box ? textOf(box) : ''
}

function fieldsButtons(node, label) {
  const box = fieldsBox(node)
  if (!box) return []
  return findAll(box, (item) => item.type === 'button' && textOf(item) === label)
}

check(
  '场景列表只剩两项',
  scenarioCards(tree).length === 2,
  scenarioCards(tree).map(textOf).join(' | '),
)
check(
  '两项正是「写一句话出图」和「拿一张图精修」',
  scenarioCards(tree).map((card) => textOf(card).includes('写一句话出图')).filter(Boolean).length === 1 &&
    scenarioCards(tree).map((card) => textOf(card).includes('拿一张图精修')).filter(Boolean).length === 1,
  scenarioCards(tree).map(textOf).join(' | '),
)
check(
  '「多张图合在一起」这个入口没有了',
  !textOf(tree).includes('多张图合在一起'),
  textOf(tree).slice(0, 200),
)
check(
  '打开面板默认选中「拿一张图精修」',
  scenarioCards(tree)[1].props['aria-pressed'] === true &&
    scenarioCards(tree)[0].props['aria-pressed'] === false,
  scenarioCards(tree).map((card) => card.props['aria-pressed']).join('/'),
)
check(
  '首次进来没有任何图时，提示写清「先选一张图」',
  Boolean(buttonByText(tree, '先选一张图')),
  textOf(tree).slice(0, 240),
)
check(
  '精修里没有「用一句话说个地方」「换成纯色底」这类预设选项',
  !['用一句话说个地方', '换成这张照片的背景', '换成纯色底', '证件照用的纯色底', '老照片修复',
    '转真实世界', '去掉路人或杂物'].some((word) => fieldsText(tree).includes(word)),
  fieldsText(tree).slice(0, 320),
)
check(
  '精修里没有「处理方式」这一段',
  !fieldsText(tree).includes('处理方式') && rowsOf(tree, 'mw-preset').length === 0,
  fieldsText(tree).slice(0, 240),
)
check(
  '精修里没有「直接发我写的完整指令」这个勾选',
  verbatimSwitchOf(tree) === undefined,
  String(Boolean(verbatimSwitchOf(tree))),
)
check(
  '也没有「① 选一个最接近的处理方式」这句',
  !textOf(tree).includes('选一个最接近的处理方式'),
)
check(
  '输入框的标签改成直发口径「想让这张图怎么变」',
  Boolean(fieldByLabel(tree, '想让这张图怎么变')),
  textOf(tree).slice(0, 240),
)
check(
  '输入框的占位是直发那句',
  String((fieldByLabel(tree, '想让这张图怎么变') || { props: {} }).props.placeholder) ===
    '例如：背景换成海边日落，保持原来的光线和肤色',
  String((fieldByLabel(tree, '想让这张图怎么变') || { props: {} }).props.placeholder),
)
check(
  '界面上不再出现「预设 / 模板 / 其余保持不变 / 五类材质 / 兜底」这类说明',
  !['预设', '模板', '其余保持不变', '五类材质', '兜底'].some((word) => textOf(tree).includes(word)),
  textOf(tree).slice(0, 360),
)
check(
  '精修里不再有「帮我写成精准的修改要求」这个按钮',
  !buttonByText(tree, '帮我写成精准的修改要求') && !textOf(tree).includes('帮我写成精准的修改要求'),
  textOf(tree).slice(0, 240),
)

// 切到写一句话出图：这边照旧是「按模板填」可选，与精修互不影响。
check('切到「写一句话出图」', pressScenario(tree, '写一句话出图'))
tree = paint()
check(
  '写一句话出图里仍有「你想画什么」',
  Boolean(fieldByLabel(tree, '你想画什么')),
  textOf(tree).slice(0, 200),
)
check(
  '精修面板上写的草稿不会跟着切过来',
  String((fieldByLabel(tree, '你想画什么') || { props: {} }).props.value) === '',
  String((fieldByLabel(tree, '你想画什么') || { props: {} }).props.value),
)

// ---- ④ 常用提示词按名字列出、按名字保存，下拉在输入框上方
replies.favorites = {
  status: 200,
  body: {
    items: [
      { id: 'f1', title: '海边日落', mode: 'text2image', texts: { h3: { text: '背景换成海边日落' } } },
      { id: 'f2', mode: 'text2image', texts: { h3: { text: '早先存的一句旧话' } } },
    ],
  },
}
localStore.clear()
tree = await mountText()
check('常用列表显示的是名字', textOf(tree).includes('海边日落'), textOf(tree).slice(0, 240))
check('常用列表不再显示提示词原话', !textOf(tree).includes('背景换成海边日落'))
check('没有名字的旧条目显示「未命名」', textOf(tree).includes('未命名'))
check('旧条目也不显示它的原话', !textOf(tree).includes('早先存的一句旧话'))
check('10 条上限的计数照旧', textOf(tree).includes('（2/10）'))

const promptInputLabel = '你想画什么'
const pickerTextOf = (node) => {
  const select = findAll(node, (item) => item.type === 'select' && item.props['aria-label'] === '常用提示词')[0]
  return select ? textOf(select) : ''
}
check(
  '常用提示词下拉框在输入框上方（先用 textOf 的位置判断）',
  textOf(tree).indexOf('选一条常用提示词…') >= 0 &&
    textOf(tree).indexOf('选一条常用提示词…') < textOf(tree).indexOf(promptInputLabel),
  String(textOf(tree).indexOf('选一条常用提示词…')) + ' / ' + String(textOf(tree).indexOf(promptInputLabel)),
)
check(
  '块里没有「删掉」按钮（删除收进管理面板）',
  fieldsButtons(tree, '删掉').length === 0 &&
    !findAll(fieldsBox(tree) || {}, (item) => item.props['aria-label'] === '删掉选中的常用提示词').length,
  fieldsText(tree).slice(0, 240),
)
check(
  '常用提示词区域有一个「管理常用提示词」',
  Boolean(buttonByText(tree, '管理常用提示词')),
  textOf(tree).slice(0, 200),
)

const titleField = fieldByLabel(tree, '给这条常用提示词起个名字')
check('保存区有一个起名字的输入框', Boolean(titleField))
check(
  '名字输入框旁边写着字数（按人眼一个字算）',
  Boolean(titleField) &&
    textOf(fieldsBox(tree)).includes('0 / 40') &&
    titleField.props.maxLength === undefined,
  textOf(fieldsBox(tree)),
)
// 上限不靠 maxLength 这个属性（它按字符串长度算，一个表情要算好几个字），
// 而是在 onChange 里按「人眼一个字」截断；粘进 50 个字也必须只留 40 个。
if (titleField) titleField.props.onChange({ target: { value: '名'.repeat(50) } })
tree = paint()
const longTitleField = fieldByLabel(tree, '给这条常用提示词起个名字')
check(
  '粘进 50 个字也只留下 40 个',
  Boolean(longTitleField) && String(longTitleField.props.value).length === 40,
  String(longTitleField && String(longTitleField.props.value).length),
)
// Back to an empty name for the next step.
if (longTitleField) longTitleField.props.onChange({ target: { value: '' } })
tree = paint()

const promptField = fieldByLabel(tree, promptInputLabel)
check('先写一句要存的提示词', Boolean(promptField), textOf(tree).slice(0, 240))
if (promptField) promptField.props.onChange({ target: { value: '一只猫在窗台' } })
tree = paint()
const blankTitleSave = buttonByText(tree, '把上面这句存为常用')
check(
  '写了提示词但没起名字时，保存按钮不可用',
  Boolean(blankTitleSave) && blankTitleSave.props.disabled === true,
  String(blankTitleSave && blankTitleSave.props.disabled),
)
const savesBefore = posts.filter((entry) => entry.url === '/api/glow/favorites').length
if (blankTitleSave) blankTitleSave.props.onClick()
await settle()
tree = paint()
check('没起名字就点保存，会说明先起名字', textOf(tree).includes('先给这条起个名字'), textOf(tree).slice(0, 240))
check(
  '没起名字时没有发出保存请求',
  posts.filter((entry) => entry.url === '/api/glow/favorites').length === savesBefore,
)

const namedField = fieldByLabel(tree, '给这条常用提示词起个名字')
if (namedField) namedField.props.onChange({ target: { value: '窗台猫' } })
tree = paint()
const namedSave = buttonByText(tree, '把上面这句存为常用')
check('起了名字之后保存按钮才可用', Boolean(namedSave) && namedSave.props.disabled === false)
if (namedSave) namedSave.props.onClick()
await settle()
tree = paint()
const savePost = posts.filter((entry) => entry.url === '/api/glow/favorites').pop()
check('保存时把名字发给了后端', Boolean(savePost) && savePost.body.title === '窗台猫', JSON.stringify(savePost && savePost.body))
check(
  '保存时原话和模式也在',
  Boolean(savePost) && savePost.body.text === '一只猫在窗台' && savePost.body.mode === 'text2image',
  JSON.stringify(savePost && savePost.body),
)
const clearedField = fieldByLabel(tree, '给这条常用提示词起个名字')
check('存成功后名字输入框清空', Boolean(clearedField) && clearedField.props.value === '', String(clearedField && clearedField.props.value))
check('存成功后列表里出现新名字', textOf(tree).includes('窗台猫'))
check('存成功后计数跟着涨', textOf(tree).includes('（3/10）'))
check('存成功后「先起名字」的提示收起', !textOf(tree).includes('先给这条起个名字'))

// 选中一条就把它填进输入框。
const favSelectOf = (node) => findAll(node, (item) => item.type === 'select' && item.props['aria-label'] === '常用提示词')[0]
if (favSelectOf(tree)) favSelectOf(tree).props.onChange({ target: { value: 'f1' } })
tree = paint()
const pickedInput = fieldByLabel(tree, promptInputLabel)
check(
  '选中一条就把它填进输入框',
  Boolean(pickedInput) && pickedInput.props.value === '背景换成海边日落',
  String(pickedInput && pickedInput.props.value),
)

// ---- ⑤ 管理常用提示词：顶部两份清单，左边是这一份的名字列表，右边编辑选中的那条
//
// 新结构：条目归在**一份清单**里（mode 是权威归属），两份清单各自计数上限；
// 左栏一行 = 名字 + 一行两枚版本标签；右栏 = 名字（当标题）+ 版本页签 + 正文。
replies.favorites = {
  status: 200,
  body: {
    items: [
      { id: 'f1', title: '海边日落', mode: 'text2image', texts: { h3: { text: '背景换成海边日落' } } },
      { id: 'f2', title: '早先那句', mode: 'text2image', texts: { h3: { text: '早先存的一句旧话' } } },
      { id: 'f3', title: '窗台猫', mode: 'text2image', texts: { h3: { text: '一只猫在窗台' } } },
      { id: 'f4', title: '换背景', mode: 'image2image', texts: { h3: { text: '背景换成纯色' } } },
    ],
  },
}
localStore.clear()
const removeCalls = () => requests.filter((url) => url.includes('/favorites/remove')).length
const favoriteOptionText = (node) => {
  const select = favSelectOf(node)
  return select ? findAll(select, (item) => item.type === 'option').map(textOf).join('/') : 'no select'
}
const classOf = (node) => String((node && node.props && node.props.className) || '')
const hasClass = (node, name) => classOf(node).split(/\s+/).indexOf(name) >= 0
const managerDialog = (node) => dialogOf(node, 'glow-fav-manage-title')
const favSplit = (node) => findAll(node, (item) => hasClass(item, 'mw-favsplit'))[0]
const favList = (node) => findAll(node, (item) => hasClass(item, 'mw-favlist'))[0]
const favEditor = (node) => findAll(node, (item) => hasClass(item, 'mw-favedit'))[0]
const favItems = (node) => findAll(node, (item) => hasClass(item, 'mw-favitems'))[0]
const favHead = (node) => findAll(node, (item) => hasClass(item, 'mw-favhead'))[0]
const favShell = (node) => findAll(node, (item) => hasClass(item, 'mw-favshell'))[0]
/** 「＋ 新增一条」这个动作入口：按读屏名字找，不按它长什么样找。 */
const favAdd = (node) =>
  findAll(node, (item) => item.type === 'button' && item.props['aria-label'] === '新增一条常用提示词')[0]
/** 左栏里的条目（一行一个：把手 + 名字 + 两枚版本标签），按屏幕上的先后。 */
const favRows = (node) => findAll(node, (item) => hasClass(item, 'mw-favitem') && item.props['data-favkey'] !== undefined)
/** 条目里那个可点的名字按钮——"选中这条"就是点它。 */
const favItemNodes = (node) =>
  findAll(node, (item) => item.type === 'button' && hasClass(item, 'mw-favlabel'))
const favNames = (node) => favItemNodes(node).map(textOf)
const favItem = (node, name) => favItemNodes(node).find((item) => textOf(item) === name)
/** 每条左侧的拖拽把手。 */
const favHandles = (node) => findAll(node, (item) => item.type === 'button' && hasClass(item, 'mw-favdrag'))
/** 一行两枚版本标签（H3 / Qwen 未设）。 */
const favChips = (node) => findAll(node, (item) => hasClass(item, 'mw-favchip'))
const favStatus = (node) => findAll(node, (item) => item.props.role === 'status' && hasClass(item, 'mw-sr'))[0]
const favNameInput = (node) => findAll(node, (item) => item.type === 'input' && item.props.id === 'glow-fav-name')[0]
const favTextInputFor = (node, provider) =>
  findAll(node, (item) => item.type === 'textarea' && item.props.id === 'glow-fav-text-' + provider)[0]
const favTextInput = (node) => favTextInputFor(node, 'h3')
const favAction = (node, label) => findAll(node, (item) => item.type === 'button' && textOf(item) === label)[0]
const favPosts = () => posts.filter((entry) => entry.url === '/api/glow/favorites').length
/** 顶部两份清单页签（按 data-favmode 找，不按第几个找）。 */
const favModeTab = (node, mode) =>
  findAll(node, (item) => item.type === 'button' && item.props['data-favmode'] === mode)[0]
/** 右栏的版本页签（h3 / qwen）。 */
const favVersionTab = (node, provider) =>
  findAll(node, (item) => item.type === 'button' && item.props['data-ver'] === provider)[0]
const favLeaveDialog = (node) => dialogOf(node, 'glow-fav-leave-title')
const favVersionDialog = (node) => dialogOf(node, 'glow-fav-version-title')

/**
 * 客户端样式表里的一个 @media 块（按选择器找，不按它排在第几个）。
 * 这个假 DOM 没有布局，窄屏堆叠只能靠规则本身钉住。
 */
function mediaBlocks(query) {
  const blocks = []
  const needle = '@media (' + query + ')'
  let at = source.indexOf(needle)
  while (at >= 0) {
    const open = source.indexOf('{', at)
    let depth = 0
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1
      else if (source[i] === '}') {
        depth -= 1
        if (depth === 0) {
          blocks.push(source.slice(open + 1, i))
          break
        }
      }
    }
    at = source.indexOf(needle, at + 1)
  }
  return blocks
}
const favNarrowCss = mediaBlocks('max-width: 640px').filter((body) => body.includes('.mw-favsplit')).join('\n')

tree = await mountText()
check('关着的时候没有管理面板', !managerDialog(tree))
check('点「管理常用提示词」能打开面板', press(tree, '管理常用提示词'))
await settle()
tree = paint()
const manager = managerDialog(tree)
check('管理面板打开了', Boolean(manager), textOf(tree).slice(0, 240))
check(
  '面板的标题是「管理常用提示词」',
  textOf(findAll(manager, (item) => item.type === 'h1')[0]).includes('管理常用提示词'),
  textOf(findAll(manager, (item) => item.type === 'h1')[0]),
)

// ---- 结构：左右两栏（左列表、右编辑），窄屏改成上下堆叠
const splitNode = favSplit(manager)
const splitKids = (splitNode && splitNode.props.children) || []
check(
  '浮层是左右两栏：左栏是列表、右栏是编辑',
  Boolean(splitNode) && Array.isArray(splitKids) && splitKids.length === 2 &&
    hasClass(splitKids[0], 'mw-favlist') && hasClass(splitKids[1], 'mw-favedit'),
  splitKids.map(classOf).join(' / '),
)
check(
  '两栏各自成组、各有一个名字（读屏分得清哪边是哪边）',
  Boolean(favList(manager)) && Boolean(favEditor(manager)) &&
    favList(manager).props.role === 'group' && favEditor(manager).props.role === 'group' &&
    favList(manager).props['aria-label'] === '常用提示词列表' &&
    favEditor(manager).props['aria-label'] === '编辑选中的常用提示词',
  classOf(favList(manager)) + ' / ' + classOf(favEditor(manager)),
)
const walked = findAll(manager, () => true)
check(
  'Tab 顺序天然是「先列表、后编辑」',
  walked.indexOf(favList(manager)) >= 0 &&
    walked.indexOf(favNameInput(manager)) > walked.indexOf(favList(manager)),
  String(walked.indexOf(favList(manager))) + ' / ' + String(walked.indexOf(favNameInput(manager))),
)
check(
  '宽屏是两栏：左边一列列表（232px），右边占剩下的宽度',
  /grid-template-columns:\s*minmax\(0,\s*232px\)\s+minmax\(0,\s*1fr\)/.test(cssBody('.mw-favsplit')),
  cssBody('.mw-favsplit'),
)
check(
  '窄屏（<640px）改成上下堆叠：列表在上、编辑在下',
  /grid-template-columns:\s*1fr\s*;/.test(favNarrowCss) && !/232px/.test(favNarrowCss),
  favNarrowCss,
)
check(
  '选中态不只靠颜色：左侧色条 + 填充 + 加粗',
  /border-inline-start-color/.test(cssBody('.mw-favitem.current')) &&
    /background/.test(cssBody('.mw-favitem.current')) &&
    /font-weight/.test(cssBody('.mw-favitem.current .mw-favlabel')),
  cssBody('.mw-favitem.current') + ' / ' + cssBody('.mw-favitem.current .mw-favlabel'),
)

// ---- 顶部两份清单页签：条数与上限按 mode 分别算
check(
  '顶部有两份清单页签：文生图 / 改图',
  Boolean(favModeTab(manager, 'text2image')) && Boolean(favModeTab(manager, 'image2image')) &&
    textOf(favModeTab(manager, 'text2image')).includes('文生图') &&
    textOf(favModeTab(manager, 'image2image')).includes('改图'),
  textOf(manager).slice(0, 160),
)
check(
  '计数按清单分别算：文生图 3/10、改图 1/10（不是四份加在一起）',
  textOf(favModeTab(manager, 'text2image')).includes('3/10') &&
    textOf(favModeTab(manager, 'image2image')).includes('1/10'),
  textOf(favModeTab(manager, 'text2image')) + ' / ' + textOf(favModeTab(manager, 'image2image')),
)
check(
  '页签的读屏名字带上条数与上限',
  favModeTab(manager, 'text2image').props['aria-label'] === '文生图，3 条，上限 10 条' &&
    favModeTab(manager, 'image2image').props['aria-label'] === '改图，1 条，上限 10 条',
  String(favModeTab(manager, 'text2image').props['aria-label']) + ' / ' +
    String(favModeTab(manager, 'image2image').props['aria-label']),
)
check(
  '打开时落在这场戏那份清单（写一句话出图 → 文生图）',
  favModeTab(manager, 'text2image').props['aria-selected'] === true &&
    favModeTab(manager, 'image2image').props['aria-selected'] === false,
  String(favModeTab(manager, 'text2image').props['aria-selected']) + ' / ' +
    String(favModeTab(manager, 'image2image').props['aria-selected']),
)
check(
  '两份清单是一组标准的 tablist（读屏知道这是页签）',
  findAll(manager, (item) => item.props.role === 'tablist' && item.props['aria-label'] === '按出图模式分两份清单').length === 1,
  textOf(manager).slice(0, 120),
)

// ---- 左栏只有名字；右栏跟着选中项换
check(
  '左栏一行一条，只有名字',
  favNames(tree).join('/') === '海边日落/早先那句/窗台猫',
  favNames(tree).join('/'),
)
const leftText = textOf(favList(tree))
check(
  '左栏不显示正文，只有名字',
  !leftText.includes('背景换成') && !leftText.includes('早先存的一句旧话') &&
    !leftText.includes('一只猫在窗台'),
  leftText,
)
check(
  '名字只占一行（超出省略）并把全文放在 title 里',
  favItem(tree, '海边日落').props.title === '海边日落' &&
    /white-space:\s*nowrap/.test(cssBody('.mw-favrowtitle')) &&
    /text-overflow:\s*ellipsis/.test(cssBody('.mw-favrowtitle')),
  cssBody('.mw-favrowtitle'),
)
check(
  '每条下面一行两枚版本标签：写了的那版实心、没写的写「未设」（6 枚 = 3 条 × 2 版）',
  favChips(favList(manager)).length === 6 &&
    favChips(favRows(manager)[0]).length === 2 &&
    favChips(favList(manager)).filter((chip) => hasClass(chip, 'on')).length === 3 &&
    favChips(favRows(manager)[0]).map(textOf).join('/') === 'H3/Qwen 未设',
  String(favChips(favList(manager)).length) + ' 枚 / 第一条 ' +
    favChips(favRows(manager)[0]).map(textOf).join('/'),
)
check(
  '行高统一：条目有固定的最小高度',
  /min-block-size:\s*50px/.test(cssBody('.mw-favitem')),
  cssBody('.mw-favitem'),
)
check(
  '打开时默认选中第一条，aria-current 在它身上',
  favItem(tree, '海边日落').props['aria-current'] === 'true' &&
    favItem(tree, '早先那句').props['aria-current'] === undefined,
  String(favItem(tree, '海边日落').props['aria-current']),
)
check(
  '列表只占一次 Tab：列表里只有一个元素能 Tab 进来',
  findAll(favItems(tree), (item) => item.props.tabIndex !== undefined && item.props.tabIndex !== -1).length === 1,
  findAll(favItems(tree), (item) => item.props.tabIndex !== undefined && item.props.tabIndex !== -1)
    .map(classOf).join('/'),
)
check(
  '工作台下拉的顺序和左栏一致（只列文生图这份清单）',
  favoriteOptionText(tree) === '选一条常用提示词…/海边日落/早先那句/窗台猫',
  favoriteOptionText(tree),
)
check(
  '右栏显示的是选中那条：名字 + 正文',
  favNameInput(tree).props.value === '海边日落' &&
    favTextInput(tree).props.value === '背景换成海边日落',
  String(favNameInput(tree).props.value) + ' / ' + String(favTextInput(tree).props.value),
)
check(
  '名字输入直接当标题：字数上限按人眼一个字算 + 实时计数',
  favNameInput(tree).props.maxLength === undefined &&
    textOf(favEditor(tree)).includes('4/40'),
  textOf(favEditor(tree)).slice(0, 120),
)
check(
  '表情符号算一个字：4 个家庭 emoji 的名字仍算 4 个字（不是 28 个）',
  (() => {
    const fam = '👨‍👩‍👧‍👦'
    favNameInput(tree).props.onChange({ target: { value: fam.repeat(4) } })
    tree = paint()
    const text = textOf(favEditor(tree))
    return text.includes('4/40')
  })(),
  textOf(favEditor(tree)).slice(0, 120),
)
check(
  '名字粘到 41 个表情时只留 40 个（按字形截，不会切半个）',
  (() => {
    const fam = '👨‍👩‍👧‍👦'
    favNameInput(tree).props.onChange({ target: { value: fam.repeat(41) } })
    tree = paint()
    const value = String(favNameInput(tree).props.value)
    return value === fam.repeat(40) && textOf(favEditor(tree)).includes('40/40')
  })(),
  textOf(favEditor(tree)).slice(0, 160),
)
// 恢复现场：后面的用例还要按原来的名字断言改名与重名。
favNameInput(tree).props.onChange({ target: { value: '海边日落' } })
tree = paint()
check(
  '右栏有版本页签（H3-Image / Qwen-Image-2.1），写了的那版标字数、没写的标「未设」',
  Boolean(favVersionTab(manager, 'h3')) && Boolean(favVersionTab(manager, 'qwen')) &&
    textOf(favVersionTab(manager, 'h3')).includes('H3-Image') &&
    textOf(favVersionTab(manager, 'h3')).includes('背景换成海边日落'.length + ' 字') &&
    textOf(favVersionTab(manager, 'qwen')).includes('未设'),
  textOf(favVersionTab(manager, 'h3')) + ' / ' + textOf(favVersionTab(manager, 'qwen')),
)
check(
  '正文只显示当前那一版的框，没维护的那版还没切过去',
  Boolean(favTextInputFor(tree, 'h3')) && !favTextInputFor(tree, 'qwen'),
  String(Boolean(favTextInputFor(tree, 'h3'))) + ' / ' + String(Boolean(favTextInputFor(tree, 'qwen'))),
)

// ---- 切清单：只显示那一份的条目，切回来还在
favModeTab(tree, 'image2image').props.onClick()
tree = paint()
check(
  '切到改图清单：左栏只显示改图的条目',
  favNames(tree).join('/') === '换背景',
  favNames(tree).join('/'),
)
check(
  '切到改图清单：右栏跟着换人',
  favNameInput(tree).props.value === '换背景' &&
    favTextInput(tree).props.value === '背景换成纯色',
  String(favNameInput(tree).props.value) + ' / ' + String(favTextInput(tree).props.value),
)
check(
  '切清单不动数据：改图那份只有 1 条',
  textOf(favModeTab(tree, 'image2image')).includes('1/10'),
  textOf(favModeTab(tree, 'image2image')),
)
favModeTab(tree, 'text2image').props.onClick()
tree = paint()
check(
  '切回文生图，三条都在、还选着第一条',
  favNames(tree).join('/') === '海边日落/早先那句/窗台猫' &&
    favItem(tree, '海边日落').props['aria-current'] === 'true',
  favNames(tree).join('/'),
)

// ---- 切版本页签：换到没写的那一版，直接给空框（写就是补上）
favVersionTab(tree, 'qwen').props.onClick()
tree = paint()
check(
  '点 Qwen 版页签：这一版的框出现，并且是空的',
  Boolean(favTextInputFor(tree, 'qwen')) &&
    favTextInputFor(tree, 'qwen').props.value === '',
  String(favTextInputFor(tree, 'qwen') && favTextInputFor(tree, 'qwen').props.value),
)
check(
  '没维护的那一版用占位文案说清「写一段、点保存就是补上这一版」',
  String(favTextInputFor(tree, 'qwen').props.placeholder).includes('写一段、点「保存修改」，就是给这条补上这一版'),
  String(favTextInputFor(tree, 'qwen').props.placeholder),
)
check(
  '没写的那一版没有「删除这一版」（写之前没有东西可删）',
  !findAll(favEditor(tree), (item) => item.type === 'button' && textOf(item) === '删除这一版').length,
  textOf(favEditor(tree)).slice(0, 200),
)
check(
  '版本页签的选中态跟着换',
  favVersionTab(tree, 'qwen').props['aria-selected'] === true &&
    favVersionTab(tree, 'h3').props['aria-selected'] === false,
  String(favVersionTab(tree, 'qwen').props['aria-selected']),
)
favVersionTab(tree, 'h3').props.onClick()
tree = paint()

// ---- 点第 2 条，右栏换成它的内容
favItem(tree, '早先那句').props.onClick()
tree = paint()
check(
  '点第 2 条之后当前项跟着换',
  favItem(tree, '早先那句').props['aria-current'] === 'true' &&
    favItem(tree, '海边日落').props['aria-current'] === undefined,
  String(favItem(tree, '早先那句').props['aria-current']),
)
check(
  '右栏显示第 2 条的内容',
  favTextInput(tree).props.value === '早先存的一句旧话' && favNameInput(tree).props.value === '早先那句',
  String(favNameInput(tree).props.value) + ' / ' + String(favTextInput(tree).props.value),
)

// ---- 改内容：走 /favorites/update 只改这一版，左栏标题不动、不多出一条
favItem(tree, '海边日落').props.onClick()
tree = paint()
const updateCalls = () => posts.filter((entry) => entry.url === '/api/glow/favorites/update').length
const lastUpdatePost = () => posts.filter((entry) => entry.url === '/api/glow/favorites/update').pop()
const updatesBeforeText = updateCalls()
favTextInput(tree).props.onChange({ target: { value: '背景换成黄昏的海边' } })
tree = paint()
check('只改了内容、还没点「保存修改」时不发请求', updateCalls() === updatesBeforeText, String(updateCalls() - updatesBeforeText))
check(
  '有未保存的改动时：版本页签上出现小圆点、底部状态行写清是哪一版',
  Boolean(findAll(favVersionTab(tree, 'h3'), (item) => hasClass(item, 'mw-favdot'))[0]) &&
    textOf(findAll(managerDialog(tree), (item) => hasClass(item, 'mw-favstatus'))[0]) === '有未保存的改动：H3 版',
  textOf(findAll(managerDialog(tree), (item) => hasClass(item, 'mw-favstatus'))[0]),
)
// 忙态：保存发出去还没回来时，所有会再发请求的按钮都点不动（连点不会发两次）。
favAction(tree, '保存修改').props.onClick()
const busyTree = paint()
check(
  '保存进行中：新增、保存、删除、两份清单页签、版本页签都禁用',
  favAdd(busyTree).props.disabled === true &&
    favAction(busyTree, '保存修改').props.disabled === true &&
    favAction(busyTree, '删除这条').props.disabled === true &&
    favModeTab(busyTree, 'image2image').props.disabled === true &&
    favVersionTab(busyTree, 'qwen').props.disabled === true,
  [
    String(favAdd(busyTree).props.disabled),
    String(favAction(busyTree, '保存修改').props.disabled),
    String(favAction(busyTree, '删除这条').props.disabled),
    String(favModeTab(busyTree, 'image2image').props.disabled),
    String(favVersionTab(busyTree, 'qwen').props.disabled),
  ].join('/'),
)
await settle()
tree = paint()
const contentPost = lastUpdatePost()
check(
  '改内容保存发的是 update：这一条的 id + provider + 新文案，不碰标题',
  Boolean(contentPost) && contentPost.body.id === 'f1' &&
    contentPost.body.provider === 'h3' && contentPost.body.text === '背景换成黄昏的海边' &&
    contentPost.body.title === undefined,
  JSON.stringify(contentPost && contentPost.body),
)
check(
  '改内容之后左栏名字不变、顺序不变、也没多出一条',
  favNames(tree).join('/') === '海边日落/早先那句/窗台猫',
  favNames(tree).join('/'),
)
check(
  '改内容之后右栏显示新内容，状态行写「已保存」',
  favTextInput(tree).props.value === '背景换成黄昏的海边' &&
    textOf(findAll(managerDialog(tree), (item) => hasClass(item, 'mw-favstatus'))[0]).includes('已保存'),
  String(favTextInput(tree).props.value) + ' / ' +
    textOf(findAll(managerDialog(tree), (item) => hasClass(item, 'mw-favstatus'))[0]),
)

// ---- 改名字：也是 /favorites/update，id 不变，所以顺序和座次都不动
favItem(tree, '早先那句').props.onClick()
tree = paint()
const updatesBeforeRename = updateCalls()
favNameInput(tree).props.onChange({ target: { value: '早先的话' } })
tree = paint()
favAction(tree, '保存修改').props.onClick()
await settle()
tree = paint()
const renamePost = lastUpdatePost()
check(
  '改名字发的是 update：只带 id 和新名字，不重发文案',
  updateCalls() === updatesBeforeRename + 1 &&
    Boolean(renamePost) && renamePost.body.id === 'f2' && renamePost.body.title === '早先的话' &&
    renamePost.body.text === undefined,
  JSON.stringify(renamePost && renamePost.body),
)
check(
  '重命名之后左栏名字变了',
  favNames(tree).join('/') === '海边日落/早先的话/窗台猫',
  favNames(tree).join('/'),
)
check(
  '重命名之后右栏的名字框就是新名字',
  favNameInput(tree).props.value === '早先的话',
  String(favNameInput(tree).props.value),
)

const updatesBeforeSecondRename = updateCalls()
const removesBeforeSecondRename = removeCalls()
favItem(tree, '窗台猫').props.onClick()
tree = paint()
favNameInput(tree).props.onChange({ target: { value: '窗边猫' } })
tree = paint()
favAction(tree, '保存修改').props.onClick()
await settle()
tree = paint()
const secondRenamePost = lastUpdatePost()
check(
  '已经有名字的条目改名：一次 update 就够了，不再「删旧 + 存新」',
  updateCalls() === updatesBeforeSecondRename + 1 &&
    removeCalls() === removesBeforeSecondRename &&
    Boolean(secondRenamePost) && secondRenamePost.body.id === 'f3' &&
    secondRenamePost.body.title === '窗边猫' &&
    secondRenamePost.body.provider === undefined,
  JSON.stringify(secondRenamePost && secondRenamePost.body) +
    ' / removes ' + String(removeCalls() - removesBeforeSecondRename),
)
check(
  '改名不会把这条顶到队首：左栏位置不变',
  favNames(tree).join('/') === '海边日落/早先的话/窗边猫',
  favNames(tree).join('/'),
)

// ---- 改名撞了同名：服务端 409 的原话原样显示在右栏提示区
favNameInput(tree).props.onChange({ target: { value: '海边日落' } })
tree = paint()
favAction(tree, '保存修改').props.onClick()
await settle()
tree = paint()
check(
  '改名撞同名时把服务端的 409 原话原样显示出来（不吞掉）',
  textOf(favEditor(tree)).includes('已经有同名的一条了'),
  textOf(favEditor(tree)).slice(0, 240),
)
favNameInput(tree).props.onChange({ target: { value: '窗边猫' } })
tree = paint()
check(
  '把名字改回去之后提示区不再显示那句错误',
  !textOf(favEditor(tree)).includes('已经有同名的一条了'),
  textOf(favEditor(tree)).slice(0, 200),
)

// ---- 排序：左栏底部一对按钮，作用于选中项（只在当前这份清单里挪）
favItem(tree, '海边日落').props.onClick()
tree = paint()
check(
  '选中第一条时「上移」是灰的',
  favAction(tree, '上移').props.disabled === true && favAction(tree, '下移').props.disabled === false,
  String(favAction(tree, '上移').props.disabled) + ' / ' + String(favAction(tree, '下移').props.disabled),
)
favItem(tree, '窗边猫').props.onClick()
tree = paint()
check(
  '选中最后一条时「下移」是灰的',
  favAction(tree, '下移').props.disabled === true && favAction(tree, '上移').props.disabled === false,
  String(favAction(tree, '上移').props.disabled) + ' / ' + String(favAction(tree, '下移').props.disabled),
)
favAction(tree, '上移').props.onClick()
tree = paint()
check(
  '选中的是最后一条，点「上移」把它往前挪了一位',
  favNames(tree).join('/') === '海边日落/窗边猫/早先的话',
  favNames(tree).join('/'),
)
const storedOrder = (() => {
  try {
    const parsed = JSON.parse(localStore.get('glow.favorites.order') || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
})()
check(
  '顺序写进了本机存储（四条各占一个座次，含另一份清单的那条）',
  storedOrder.length === 4,
  JSON.stringify(storedOrder),
)
check(
  '在文生图里挪动，改图那条的座次没被动到',
  storedOrder.indexOf('f4') === 3,
  JSON.stringify(storedOrder),
)
check(
  '下拉的顺序立刻跟着变',
  favoriteOptionText(tree) === '选一条常用提示词…/海边日落/窗边猫/早先的话',
  favoriteOptionText(tree),
)
favAction(tree, '下移').props.onClick()
tree = paint()
check(
  '「下移」也生效',
  favNames(tree).join('/') === '海边日落/早先的话/窗边猫',
  favNames(tree).join('/'),
)

// ---- 新增：右栏直接写，左栏不摆一行假的「新的一条」
const addBefore = favPosts()
favAdd(tree).props.onClick()
tree = paint()
check(
  '点「＋ 新增一条」左栏不出现假的「新的一条（还没保存）」',
  !textOf(favList(tree)).includes('新的一条（还没保存）'),
  textOf(favList(tree)),
)
check(
  '右栏进入编辑：名字和内容两个框都是空的',
  Boolean(favNameInput(tree)) && Boolean(favTextInput(tree)) &&
    favNameInput(tree).props.value === '' && favTextInput(tree).props.value === '',
  String(favNameInput(tree) && favNameInput(tree).props.value),
)
check(
  '新增时右栏的动作是「保存这条」',
  Boolean(favAction(tree, '保存这条')),
  textOf(favEditor(tree)).slice(0, 160),
)
favAction(tree, '保存这条').props.onClick()
await settle()
tree = paint()
check('没起名字时说明先起名字', textOf(tree).includes('先给这条起个名字'), textOf(tree).slice(0, 320))
check('没写名字时没有发出保存请求', favPosts() === addBefore, String(favPosts() - addBefore))

favNameInput(tree).props.onChange({ target: { value: '海边夜色' } })
tree = paint()
favTextInput(tree).props.onChange({ target: { value: '背景换成夜里的海边' } })
tree = paint()
favAction(tree, '保存这条').props.onClick()
await settle()
tree = paint()
const addPost = posts.filter((entry) => entry.url === '/api/glow/favorites').pop()
check(
  '新增发的是名字 + 内容，并且带上 mode（= 当前页签那份清单）',
  Boolean(addPost) && addPost.body.title === '海边夜色' &&
    addPost.body.text === '背景换成夜里的海边' &&
    addPost.body.mode === 'text2image' && addPost.body.provider === 'h3',
  JSON.stringify(addPost && addPost.body),
)
check(
  '新增之后左栏多了这条并选中它',
  favNames(tree).join('/') === '海边夜色/海边日落/早先的话/窗边猫' &&
    favItem(tree, '海边夜色').props['aria-current'] === 'true',
  favNames(tree).join('/'),
)
check(
  '新增之后这份清单的计数跟着涨（4/10），另一份不变',
  textOf(favModeTab(tree, 'text2image')).includes('4/10') &&
    textOf(favModeTab(tree, 'image2image')).includes('1/10'),
  textOf(favModeTab(tree, 'text2image')) + ' / ' + textOf(favModeTab(tree, 'image2image')),
)
check(
  '新增之后右栏编辑的就是这条新的',
  favNameInput(tree).props.value === '海边夜色' &&
    favTextInput(tree).props.value === '背景换成夜里的海边',
  String(favNameInput(tree).props.value),
)

// ---- 有改动没保存就切走：先拦下确认，默认焦点在「留下继续改」
favTextInput(tree).props.onChange({ target: { value: '临时改的，不保存' } })
tree = paint()
const postsBeforeSwitch = favPosts()
favItem(tree, '海边日落').props.onClick()
tree = paint()
const leaveDlg = favLeaveDialog(tree)
const leaveButtons = leaveDlg ? findAll(leaveDlg, (node) => node.type === 'button') : []
check(
  '有没保存的改动时切条目先拦下确认',
  Boolean(leaveDlg) && textOf(leaveDlg).includes('这条有改动还没保存'),
  textOf(leaveDlg),
)
check(
  '确认框两个按钮：「留下继续改」在前（带默认焦点）、「不保存，换过去」在后',
  leaveButtons.length === 2 && textOf(leaveButtons[0]) === '留下继续改' &&
    Boolean(leaveButtons[0].props.ref) && textOf(leaveButtons[1]) === '不保存，换过去',
  leaveButtons.map(textOf).join('/'),
)
check(
  '还没答之前没有换人',
  favItem(tree, '海边夜色').props['aria-current'] === 'true',
  String(favItem(tree, '海边夜色').props['aria-current']),
)
if (leaveButtons[0]) leaveButtons[0].props.onClick()
tree = paint()
check(
  '点「留下继续改」还停在原来那条，草稿还在',
  favItem(tree, '海边夜色').props['aria-current'] === 'true' &&
    favTextInput(tree).props.value === '临时改的，不保存',
  String(favTextInput(tree).props.value),
)
check('点「留下继续改」没有发请求', favPosts() === postsBeforeSwitch, String(favPosts() - postsBeforeSwitch))

favItem(tree, '海边日落').props.onClick()
tree = paint()
const leaveGo = findAll(favLeaveDialog(tree), (node) => node.type === 'button' && textOf(node) === '不保存，换过去')[0]
if (leaveGo) leaveGo.props.onClick()
tree = paint()
check(
  '点「不保存，换过去」才真的切过去',
  favItem(tree, '海边日落').props['aria-current'] === 'true' &&
    favNameInput(tree).props.value === '海边日落',
  String(favNameInput(tree).props.value),
)
check('切走时那份没保存的改动没有被悄悄发出去', favPosts() === postsBeforeSwitch, String(favPosts() - postsBeforeSwitch))

// ---- 切清单也要先拦下（草稿不跟着别人走）
favTextInput(tree).props.onChange({ target: { value: '再加一句' } })
tree = paint()
favModeTab(tree, 'image2image').props.onClick()
tree = paint()
const leaveMode = favLeaveDialog(tree)
check(
  '切清单也要先拦下，并且说清是「换到另一份清单」',
  Boolean(leaveMode) && textOf(leaveMode).includes('换到另一份清单之前先保存') &&
    textOf(leaveMode).includes('不保存，换清单'),
  textOf(leaveMode),
)
const stayMode = findAll(leaveMode || {}, (node) => node.type === 'button' && textOf(node) === '留下继续改')[0]
if (stayMode) stayMode.props.onClick()
tree = paint()
check(
  '留在原清单：页签还是文生图',
  favModeTab(tree, 'text2image').props['aria-selected'] === true,
  String(favModeTab(tree, 'text2image').props['aria-selected']),
)

// ---- Esc 也先拦下，不是直接关掉
favShell(tree).props.onKeyDown({ key: 'Escape', preventDefault() {} })
tree = paint()
check(
  '按 Esc 先弹确认（「不保存，关掉」），不是直接关掉',
  Boolean(favLeaveDialog(tree)) && textOf(favLeaveDialog(tree)).includes('不保存，关掉'),
  textOf(favLeaveDialog(tree)),
)
const stayEsc = findAll(favLeaveDialog(tree), (node) => node.type === 'button' && textOf(node) === '留下继续改')[0]
if (stayEsc) stayEsc.props.onClick()
tree = paint()
check('点「留下继续改」之后管理面板还开着', Boolean(managerDialog(tree)))
check(
  'Esc / 返回手势也走原生 cancel 事件（不支持 closedby 的浏览器同样被拦住）',
  /addEventListener\('cancel'/.test(source) && /onCancel: \(\) => \{/.test(source),
  'cancel 监听在 Modal 上',
)

// 把这份草稿丢掉，回到干净状态：再点一次别的条目并选「不保存」。
favItem(tree, '窗边猫').props.onClick()
tree = paint()
const leaveGo2 = findAll(favLeaveDialog(tree), (node) => node.type === 'button' && textOf(node) === '不保存，换过去')[0]
if (leaveGo2) leaveGo2.props.onClick()
tree = paint()

// ---- 删除：仍然先问一句，写明删的是哪一条，而且只删选中那条
const removesBeforeDelete = removeCalls()
favItem(tree, '早先的话').props.onClick()
tree = paint()
favAction(tree, '删除这条').props.onClick()
await settle()
tree = paint()
check('点「删除这条」没有直接删', removeCalls() === removesBeforeDelete, String(removeCalls() - removesBeforeDelete))
const favoriteDialog = dialogOf(tree, 'glow-fav-delete-title')
const favoriteDialogButtons = favoriteDialog ? findAll(favoriteDialog, (node) => node.type === 'button') : []
const favoriteDialogTitle = favoriteDialog ? findAll(favoriteDialog, (node) => node.type === 'h1')[0] : undefined
check(
  '删除先弹二次确认，写明删的是哪一条',
  textOf(favoriteDialog).includes('删掉「早先的话」以后'),
  textOf(favoriteDialog),
)
check(
  '对话框的标题是「要删掉这条常用提示词吗」',
  textOf(favoriteDialogTitle).includes('要删掉这条常用提示词吗'),
  textOf(favoriteDialogTitle),
)
check(
  '两个按钮是「不删了」和「删掉」，安全的那个在前且带默认焦点',
  favoriteDialogButtons.length === 2 &&
    textOf(favoriteDialogButtons[0]) === '不删了' &&
    Boolean(favoriteDialogButtons[0].props.ref) &&
    textOf(favoriteDialogButtons[1]) === '删掉',
  favoriteDialogButtons.map(textOf).join('/'),
)
if (favoriteDialogButtons[0]) favoriteDialogButtons[0].props.onClick()
await settle()
tree = paint()
check('点「不删了」仍然没有删', removeCalls() === removesBeforeDelete, String(removeCalls() - removesBeforeDelete))
check('点「不删了」对话框关掉', !textOf(tree).includes('删掉「早先的话」以后'))
check('点「不删了」左栏还是四条', favNames(tree).length === 4, favNames(tree).join('/'))

favAction(tree, '删除这条').props.onClick()
await settle()
tree = paint()
const confirmAgain = findAll(dialogOf(tree, 'glow-fav-delete-title'), (node) => node.type === 'button' && textOf(node) === '删掉')[0]
check('确认对话框可以再打开一次', Boolean(confirmAgain))
if (confirmAgain) confirmAgain.props.onClick()
await settle()
tree = paint()
check('点「删掉」才真的发删除请求', removeCalls() === removesBeforeDelete + 1, String(removeCalls() - removesBeforeDelete))
const removePost = posts.filter((entry) => entry.url === '/api/glow/favorites/remove').pop()
check(
  '删除请求带的是选中那条的 id（只删这一条）',
  Boolean(removePost) && removePost.body.id === 'f2',
  JSON.stringify(removePost && removePost.body),
)
check(
  '删掉之后左栏少一条，剩下的顺序不变',
  favNames(tree).join('/') === '海边夜色/海边日落/窗边猫',
  favNames(tree).join('/'),
)
check(
  '删掉之后右栏换到这份清单里的下一条，不停在已经不存在的条目上',
  !textOf(favEditor(tree)).includes('早先的话') &&
    String(favTextInput(tree) && favTextInput(tree).props.value) !== '早先存的一句旧话',
  String(favTextInput(tree) && favTextInput(tree).props.value),
)
check('删掉的那条不在下拉里了', !favoriteOptionText(tree).includes('早先的话'), favoriteOptionText(tree))

// ---- 关闭：下拉的顺序跟着左栏走；重挂载也还在（本机偏好）
press(tree, '关闭')
await settle()
tree = paint()
check('关掉面板后管理面板收起', !managerDialog(tree))
check(
  '关掉面板后左栏下拉的顺序跟着变',
  favoriteOptionText(tree) === '选一条常用提示词…/海边夜色/海边日落/窗边猫',
  favoriteOptionText(tree),
)

tree = await mountText()
check(
  '重新打开面板时顺序还是本机记下的那个',
  favoriteOptionText(tree) === '选一条常用提示词…/海边夜色/海边日落/窗边猫',
  favoriteOptionText(tree),
)

// ---- 空态：这份清单一格都没有时，左栏只留一句话、右栏给主按钮
replies.favorites = { status: 200, body: { items: [], limit: 10 } }
localStore.clear()
tree = await mountText()
press(tree, '管理常用提示词')
await settle()
tree = paint()
check(
  '一条都没有时左栏只留一句「这份清单还是空的」',
  textOf(favList(tree)).includes('这份清单还是空的'),
  textOf(favList(tree)),
)
check(
  '一条都没有时右栏只说明「这份清单还是空的」，不再重复一颗「＋ 新增一条」',
  textOf(favEditor(tree)).includes('这份清单还是空的') &&
    !favAction(favEditor(tree), '＋ 新增一条'),
  textOf(favEditor(tree)),
)
check(
  '一条都没有时右栏不假装有东西可改',
  !favNameInput(tree),
  textOf(favEditor(tree)),
)

// ---- 上限：一份清单满 10 条时，新增禁用并写清原因；另一份清单不受影响
const tenItems = Array.from({ length: 10 }, (_, index) => ({
  id: 'ten-' + (index + 1),
  title: '第 ' + (index + 1) + ' 条',
  mode: 'text2image',
  texts: { h3: { text: '第 ' + (index + 1) + ' 条的话' } },
}))
replies.favorites = { status: 200, body: { items: tenItems, limit: 10 } }
localStore.clear()
tree = await mountText()
check(
  '这份清单满了：按钮仍是「把上面这句存为常用」，上面写明「删一条才能再存」',
  textOf(tree).includes('把上面这句存为常用') &&
    textOf(tree).includes('这份清单已满 10 条，删一条才能再存'),
  textOf(tree).slice(0, 400),
)
press(tree, '管理常用提示词')
await settle()
tree = paint()
check(
  '这份清单满了：页签写 10/10，新增按钮禁用并说明原因',
  textOf(favModeTab(tree, 'text2image')).includes('10/10') &&
    favAdd(tree).props.disabled === true &&
    String(favAdd(tree).props.title).includes('已经满 10 条'),
  textOf(favModeTab(tree, 'text2image')) + ' / ' + String(favAdd(tree).props.title),
)
favModeTab(tree, 'image2image').props.onClick()
tree = paint()
check(
  '上限按清单分：切到改图那份，新增照样能点',
  favAdd(tree).props.disabled === false,
  String(favAdd(tree).props.disabled),
)

// ---- ⑥ 「＋ 新增一条」换了表现形式：它是动作，不是列表里的一行
//
// 用户原话：「这个『新增一条』样式跟下面的实际条目太相似了，根本不明显」。
// 所以它单独占左栏最上面一整行，做成描边虚线按钮；和条目既不同位置、也不同样式。
replies.favorites = {
  status: 200,
  body: {
    items: [
      { id: 'f1', title: '海边日落', mode: 'text2image', texts: { h3: { text: '背景换成海边日落' } } },
      { id: 'f2', title: '窗台猫', mode: 'text2image', texts: { h3: { text: '一只猫在窗台' } } },
      { id: 'f3', title: '换背景', mode: 'text2image', texts: { h3: { text: '背景换成纯色' } } },
    ],
    limit: 10,
  },
}
localStore.clear()
tree = await mountText()
press(tree, '管理常用提示词')
await settle()
tree = paint()
const addEntry = favAdd(tree)
const addInHead = favHead(tree) ? findAll(favHead(tree), (item) => item === addEntry).length : 0
const addInList = favItems(tree) ? findAll(favItems(tree), (item) => item === addEntry).length : 0
check(
  '「＋ 新增一条」是左栏自己的动作行，不在列表里（不占一行）',
  Boolean(addEntry) && addInHead === 1 && addInList === 0,
  '动作行 ' + String(addInHead) + ' / 列表 ' + String(addInList),
)
const favAddCss = cssBody('.mw-favadd')
const favItemCss = cssBody('.mw-favitem')
check(
  '「＋ 新增一条」有自己的一套样式（整行虚线按钮），不和条目同款',
  // 判据只管「它是一条整行的虚线动作、和条目不是一套」——颜色压多深是外观决定，
  // 这里不锁死色值；品牌色出现在 hover 上，仍能看出它是可点的动作。
  favAddCss.length > 0 && favAddCss !== favItemCss &&
    /width:\s*100%/.test(favAddCss) &&
    /border:\s*1px dashed/.test(favAddCss) &&
    /background:\s*none/.test(favAddCss) &&
    !hasClass(addEntry, 'mw-favitem'),
  favAddCss,
)
check(
  '「＋ 新增一条」的读屏名字是「新增一条常用提示词」',
  Boolean(addEntry) && addEntry.props['aria-label'] === '新增一条常用提示词',
  String(addEntry && addEntry.props['aria-label']),
)
check(
  '「＋ 新增一条」看得见是一个动作：图标 ＋ 加文字',
  textOf(addEntry).includes('新增') && textOf(addEntry).includes('＋'),
  textOf(addEntry),
)

// ---- ⑦ 排序改成长按拖拽：把手 + 长按阈值 + 布局中点落点 + 播报 + 键盘替代
const favTest = module.__test || {}
check(
  '长按阈值在 220–260ms 之间',
  Number(favTest.FAV_LONG_PRESS_MS) >= 220 && Number(favTest.FAV_LONG_PRESS_MS) <= 260,
  String(favTest.FAV_LONG_PRESS_MS),
)
check(
  '长按还没成立时，移动 8px 就算滚动/点击',
  Number(favTest.FAV_LONG_PRESS_SLOP) === 8,
  String(favTest.FAV_LONG_PRESS_SLOP),
)

const dragHandles = favHandles(tree)
check(
  '每条左侧都有一个拖拽把手，名字里带上是哪一条',
  dragHandles.length === 3 &&
    dragHandles.every((item) => String(item.props['aria-label']).indexOf('拖动排序') === 0) &&
    String(dragHandles[0].props['aria-label']).includes('海边日落'),
  dragHandles.map((item) => String(item.props['aria-label'])).join(' / '),
)
check(
  '把手同时接了指针按下和键盘两个入口',
  dragHandles.length > 0 &&
    typeof dragHandles[0].props.onPointerDown === 'function' &&
    typeof dragHandles[0].props.onKeyDown === 'function',
  dragHandles.length > 0
    ? typeof dragHandles[0].props.onPointerDown + ' / ' + typeof dragHandles[0].props.onKeyDown
    : 'no handle',
)
check(
  '整条也能按住拖（鼠标），手机上仍从把手起拖',
  favRows(tree).length === 3 &&
    favRows(tree).every((item) => typeof item.props.onPointerDown === 'function'),
  favRows(tree).map((item) => typeof item.props.onPointerDown).join('/'),
)
const handleCss = cssBody('.mw-favdrag')
check(
  '把手显示「可以抓」的手势光标',
  /cursor:\s*grab/.test(handleCss),
  handleCss,
)
check(
  '把手不许选中文字，Safari 的 -webkit- 前缀写在前面',
  /-webkit-user-select:\s*none/.test(handleCss) &&
    /(^|[^-])user-select:\s*none/.test(handleCss) &&
    handleCss.indexOf('-webkit-user-select') < handleCss.indexOf('user-select'),
  handleCss,
)
check(
  'touch-action: none 只在把手上：整条和列表都没禁，手机上还能滚',
  /touch-action:\s*none/.test(handleCss) &&
    !/touch-action:\s*none/.test(cssBody('.mw-favitem')) &&
    !/touch-action:\s*none/.test(cssBody('.mw-favitems')),
  handleCss + ' / item ' + cssBody('.mw-favitem') + ' / list ' + cssBody('.mw-favitems'),
)
check(
  '落点判定按布局中点：第一格上方 → 第 1 位',
  favTest.dropIndexAt([24, 64, 104], 10) === 0,
  String(favTest.dropIndexAt([24, 64, 104], 10)),
)
check(
  '落点判定按布局中点：第二格中点之后 → 第 3 位',
  favTest.dropIndexAt([24, 64, 104], 64) === 2,
  String(favTest.dropIndexAt([24, 64, 104], 64)),
)
check(
  '落点判定按布局中点：全在下面 → 落到末尾',
  favTest.dropIndexAt([24, 64, 104], 999) === 3,
  String(favTest.dropIndexAt([24, 64, 104], 999)),
)
check(
  '落点换算成落定后的位置：从前往后拖要少一格',
  favTest.favoriteDropToIndex(2, 0) === 1 && favTest.favoriteDropToIndex(3, 0) === 2,
  String(favTest.favoriteDropToIndex(2, 0)) + ' / ' + String(favTest.favoriteDropToIndex(3, 0)),
)
check(
  '落点换算成落定后的位置：从后往前拖不用减',
  favTest.favoriteDropToIndex(0, 2) === 0 && favTest.favoriteDropToIndex(1, 2) === 1,
  String(favTest.favoriteDropToIndex(0, 2)) + ' / ' + String(favTest.favoriteDropToIndex(1, 2)),
)
check(
  '自己那一格的两条边都算"没动"（不写存储、不播报）',
  favTest.favoriteDropToIndex(1, 1) === 1 && favTest.favoriteDropToIndex(2, 1) === 1,
  String(favTest.favoriteDropToIndex(1, 1)) + ' / ' + String(favTest.favoriteDropToIndex(2, 1)),
)
check(
  '拖动时不挪节点，只画落点线（data-drop + 固定定位的伪元素）',
  /\.mw-favitems\[data-drop\]::after/.test(source) &&
    /position:\s*fixed/.test(cssBody('.mw-favitems[data-drop]::after')) &&
    /pointer-events:\s*none/.test(cssBody('.mw-favitems[data-drop]::after')),
  cssBody('.mw-favitems[data-drop]::after'),
)
check(
  '拖动用 moveBefore 一次落位，不支持时退回 before()',
  /list\.moveBefore\(item, ref\)/.test(source) && /ref\.before\(item\)/.test(source),
  'moveBefore / before 都在源码里',
)
check(
  '拖动中可以按 Esc 取消：回到原位并播报「已取消」',
  /function onFavoriteDragKey/.test(source) &&
    /event\.key !== 'Escape'/.test(source) &&
    /setFavoriteMoveNotice\('已取消'\)/.test(source),
  'onFavoriteDragKey / 已取消',
)
check(
  '少动效的偏好下跳过滑动',
  /@media \(prefers-reduced-motion: reduce\) \{\s*\.mw-favitem \{ transition: none; \}/.test(source),
  cssBody('.mw-favitem'),
)

const favEntries = [
  { key: 'f1', title: '海边日落' },
  { key: 'f2', title: '窗台猫' },
  { key: 'f3', title: '换背景' },
]
const movedToEnd = favTest.planFavoriteMove(favEntries, 0, 2)
check(
  '把第一条拖到最后：顺序算对了',
  Boolean(movedToEnd) && movedToEnd.moved === true && movedToEnd.keys.join('/') === 'f2/f3/f1',
  JSON.stringify(movedToEnd && movedToEnd.keys),
)
check(
  '播报文案说清是哪条、挪到第几位',
  Boolean(movedToEnd) && movedToEnd.message === '「海边日落」移到第 3 位',
  String(movedToEnd && movedToEnd.message),
)
const movedToTop = favTest.planFavoriteMove(favEntries, 2, 0)
check(
  '从末尾拖到最前也算对了',
  Boolean(movedToTop) && movedToTop.keys.join('/') === 'f3/f1/f2' &&
    movedToTop.message === '「换背景」移到第 1 位',
  JSON.stringify(movedToTop),
)
const outOfRange = [
  favTest.planFavoriteMove(favEntries, -1, 1),
  favTest.planFavoriteMove(favEntries, 0, 9),
  favTest.planFavoriteMove(favEntries, 3, 0),
]
check(
  '越界不动：顺序不变、也不播报',
  outOfRange.every((plan) => plan && plan.moved === false && plan.message === '') &&
    outOfRange.every((plan) => plan.keys.join('/') === 'f1/f2/f3'),
  JSON.stringify(outOfRange.map((plan) => plan && plan.keys)),
)
const sameSlot = favTest.planFavoriteMove(favEntries, 1, 1)
check(
  '拖起来又放回原位：不算移动（不写存储、不播报）',
  Boolean(sameSlot) && sameSlot.moved === false && sameSlot.message === '' &&
    sameSlot.keys.join('/') === 'f1/f2/f3',
  JSON.stringify(sameSlot),
)

const storedFavoriteKeys = () => {
  try {
    const parsed = JSON.parse(localStore.get('glow.favorites.order') || '[]')
    return Array.isArray(parsed) ? parsed.join('/') : ''
  } catch {
    return ''
  }
}
// 拖动和「上移 / 下移」落到同一段逻辑：按钮点下去，顺序、存储、播报都要跟着动。
favItem(tree, '换背景').props.onClick()
tree = paint()
favAction(tree, '上移').props.onClick()
tree = paint()
check(
  '点「上移」之后顺序变了（拖动走的是同一段逻辑）',
  favNames(tree).join('/') === '海边日落/换背景/窗台猫',
  favNames(tree).join('/'),
)
check(
  '挪完立刻写进本机存储',
  storedFavoriteKeys() === 'f1/f3/f2',
  storedFavoriteKeys(),
)
const moveStatus = favStatus(tree)
check(
  '播报区说清「哪条、挪到第几位」',
  Boolean(moveStatus) && textOf(moveStatus) === '「换背景」移到第 2 位',
  textOf(moveStatus),
)
check(
  '播报区是视觉隐藏的 role="status"（不给列表本身加 aria-live）',
  Boolean(favStatus(manager)) &&
    /clip-path:\s*inset\(50%\)/.test(cssBody('.mw-sr')) &&
    !findAll(favItems(tree), (item) => item.props['aria-live'] !== undefined).length,
  cssBody('.mw-sr'),
)
check(
  '上移 / 下移两个按钮还在（键盘与读屏的替代路径，不能删）',
  Boolean(favAction(tree, '上移')) && Boolean(favAction(tree, '下移')),
  textOf(favList(tree)).slice(0, 120),
)
check(
  '整个列表只占一次 Tab：把手不进 Tab 顺序，只有选中那条的名字能 Tab 进来',
  favHandles(tree).every((item) => item.props.tabIndex === -1) &&
    favItemNodes(tree).filter((item) => item.props.tabIndex === 0).length === 1,
  favHandles(tree).map((item) => String(item.props.tabIndex)).join('/'),
)
check(
  '播报区在列表外，而且只有一处（不给列表本身挂 aria-live）',
  findAll(managerDialog(tree), (item) => item.props.role === 'status').length === 1 &&
    !findAll(favItems(tree), (item) => item.props['aria-live'] !== undefined).length,
  String(findAll(managerDialog(tree), (item) => item.props.role === 'status').length),
)

// 键盘：裸 ↑↓ 在列表里换条目（列表只占一次 Tab）；Alt+↓ 把这条往后挪一位。
const listBox = favItems(tree)
const beforeArrow = favNames(tree).join('/')
listBox.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
tree = paint()
check(
  '↑↓ 在列表里换条目（不用先 Tab 到每一条）',
  favNames(tree).join('/') === beforeArrow &&
    favItemNodes(tree).filter((item) => item.props['aria-current'] === 'true').length === 1 &&
    favItem(tree, '海边日落').props['aria-current'] === undefined,
  favItemNodes(tree).map((item) => String(item.props['aria-current'])).join('/'),
)
// 换回第一条，继续测「挪一位」。
favItems(tree).props.onKeyDown({ key: 'Home', preventDefault() {} })
tree = paint()

// 键盘：Alt+↓ 把这条往后挪一位；裸方向键留给读屏的浏览模式，不许抢。
const firstHandle = favHandles(tree)[0]
firstHandle.props.onKeyDown({ key: 'ArrowDown', altKey: true, preventDefault() {} })
tree = paint()
check(
  'Alt+↓ 把这一条往后挪了一位',
  favNames(tree).join('/') === '换背景/海边日落/窗台猫',
  favNames(tree).join('/'),
)
check('Alt+↓ 挪完也写进本机存储', storedFavoriteKeys() === 'f3/f1/f2', storedFavoriteKeys())
const bareOrder = favNames(tree).join('/')
favHandles(tree)[0].props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
tree = paint()
check(
  '不带修饰键的方向键不动顺序（留给读屏）',
  favNames(tree).join('/') === bareOrder,
  favNames(tree).join('/'),
)

// 已经在最前面的一条：再点「上移」不该动顺序、也不该改写本机存储。
const noopOrder = favNames(tree).join('/')
const noopStored = storedFavoriteKeys()
favItem(tree, '换背景').props.onClick()
tree = paint()
const topMove = favAction(tree, '上移')
check('最前面那条的「上移」是灰的', Boolean(topMove) && topMove.props.disabled === true, String(topMove && topMove.props.disabled))
if (topMove && !topMove.props.disabled) topMove.props.onClick()
tree = paint()
check(
  '在最前面还点「上移」：顺序和本机存储都不动',
  favNames(tree).join('/') === noopOrder && storedFavoriteKeys() === noopStored,
  favNames(tree).join('/') + ' / ' + storedFavoriteKeys(),
)

// 最后再确认一次：换掉样子之后，「＋ 新增一条」点下去右栏照样进入新增。
favAdd(tree).props.onClick()
tree = paint()
check(
  '点「＋ 新增一条」照样能进入新增（右栏是空的编辑区 + 「保存这条」）',
  Boolean(favNameInput(tree)) && favNameInput(tree).props.value === '' &&
    Boolean(favAction(tree, '保存这条')) &&
    !textOf(favList(tree)).includes('新的一条（还没保存）'),
  textOf(favEditor(tree)).slice(0, 160),
)

// 打开浮层时焦点落在第一条条目上（不是右上角的「关闭」）：这条约定写在
// FAV_OPEN_FOCUS 里，真正的 focus 调用挂在这个选择器上。
check(
  '打开浮层时焦点落在第一条条目上，而不是关闭按钮',
  (module.__test || {}).FAV_OPEN_FOCUS === '.mw-favitem.current .mw-favlabel' &&
    new RegExp('querySelector\\(FAV_OPEN_FOCUS\\)').test(source) &&
    !/autoFocus/.test(source.slice(source.indexOf('glow-fav-manage-title'), source.indexOf('glow-fav-manage-title') + 400)),
  String((module.__test || {}).FAV_OPEN_FOCUS),
)

// ------------------------------- 缺陷 E：重做要把那张图一起填回来

/** The one live toast, so a notice is judged on its own words. */
function toastText(tree) {
  const node = findAll(
    tree,
    (item) => String(item.props.className || '').split(/\s+/).includes('mw-toast'),
  )[0]
  return node ? textOf(node) : ''
}

function refRowCount(tree) {
  return rowsOf(tree, 'mw-ref').length
}

/** The images of the reference list, in the order the list shows them. */
function refThumbs(tree) {
  const box = rowsOf(tree, 'mw-refs')[0]
  return box ? findAll(box, (node) => node.type === 'img') : []
}

/**
 * Wait for a 重做 to finish: the copy travels fetch → FileReader → <img>, so
 * the chain is longer than one `settle()`. Fixed rounds rather than a poll on
 * the screen text, so a genuinely stuck restore fails loudly below.
 */
async function settleRefs(rounds = 24) {
  for (let round = 0; round < rounds; round += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** One finished edit, with the copy beside it. */
const EDIT_RESULT = {
  name: '20260101-7.png',
  mode: 'image2image',
  size: '896x1216',
  note: '把背景换成海边',
  // 有编号才测得出「重做不继承编号」这条：服务契约写明同编号会画出逐字节相同的图。
  seed: 8888,
  fileUrl: '/api/glow/file/20260101-7.png',
  archived: false,
  references: 1,
  refFiles: ['20260101-7.ref-1.png'],
}

copyReply = { status: 200, width: 640, height: 512, fail: [] }
JOBS.body = { active: [], recent: [] }
replies.favorites = { status: 200, body: { items: [] } }
replies.archived = { status: 200, body: { items: [] } }
historyWith([EDIT_RESULT])

tree = await mount()
check('重做之前参考图列表是空的（对照）', refRowCount(tree) === 0, String(refRowCount(tree)))
const redoTitle = buttonByText(tree, '按这张的参数重做')
check(
  '重做的按钮说明里现在也提参考图',
  Boolean(redoTitle) && String(redoTitle.props.title).includes('参考图'),
  String(redoTitle && redoTitle.props.title),
)
check('点「按这张的参数重做」', press(tree, '按这张的参数重做'))
await settleRefs()
tree = paint()
check('重做后参考图列表出现了 1 张', refRowCount(tree) === 1, String(refRowCount(tree)))
check(
  '取回的是作品旁边的那张副本，不是重新编的地址',
  requests.includes('/api/glow/file/20260101-7.ref-1.png'),
)
check(
  '取回的是真图片数据，不是占位',
  refThumbs(tree).length === 1 &&
    refThumbs(tree).every((thumb) => String(thumb.props.src).startsWith('data:image/png;base64,')),
  refThumbs(tree).map((thumb) => String(thumb.props.src).slice(0, 22)).join(' | '),
)
check(
  '精修里没有「用途」下拉（这张图就是「要修改的这张」）',
  !findAll(tree, (node) => node.type === 'select' && String(node.props['aria-label'] || '').includes('用来做什么')).length,
  textOf(tree).slice(0, 240),
)
check(
  '精修里不再出现「只参考构图与机位」「当作新背景」这类说法',
  !['只参考构图与机位', '只参考色调', '当作新背景', '当作新衣服', '只参考局部细节'].some((word) =>
    textOf(tree).includes(word)),
  textOf(tree).slice(0, 240),
)
check('这张仍写明是「要修改的这张」', textOf(tree).includes('要修改的这张'))
const redoNote = fieldByLabel(tree, '想让这张图怎么变')
check(
  '草稿回到了当时的要求',
  Boolean(redoNote) && redoNote.props.value === '把背景换成海边',
  String(redoNote && redoNote.props.value),
)
check('提示说参考图也一起填回来了', toastText(tree).includes('参考图') && toastText(tree).includes('填回来'), toastText(tree))

// 一条按新契约存下的记录（只有 prompt，没有 note）：草稿照样要回到那句话。
historyWith([{ ...EDIT_RESULT, name: 'by-prompt.png', note: '', prompt: '把天空换成晚霞' }])
tree = await mount()
press(tree, '按这张的参数重做')
await settleRefs()
tree = paint()
const promptOnlyNote = fieldByLabel(tree, '想让这张图怎么变')
check(
  '记录里只有原话（没有 note）时，草稿回到原话',
  Boolean(promptOnlyNote) && promptOnlyNote.props.value === '把天空换成晚霞',
  String(promptOnlyNote && promptOnlyNote.props.value),
)

// 取回失败不能把用户已经放进去的图擦掉：再点一次，这回副本没了。
historyWith([EDIT_RESULT])
copyReply = { status: 200, width: 640, height: 512, fail: [] }
tree = await mount()
press(tree, '按这张的参数重做')
await settleRefs()
tree = paint()
copyReply = { status: 500, width: 0, height: 0, fail: [] }
press(tree, '按这张的参数重做')
await settleRefs()
tree = paint()
check('副本没了时，已经放好的图还在', refRowCount(tree) === 1, String(refRowCount(tree)))
check('副本没了时照样如实说要重新选', toastText(tree).includes('需要你重新选一次'), toastText(tree))

// 一张都没取回来：说清楚，并且不冒充成功。
copyReply = { status: 500, width: 0, height: 0, fail: [] }
historyWith([EDIT_RESULT])
tree = await mount()
press(tree, '按这张的参数重做')
await settleRefs()
tree = paint()
check('取不回参考图时，提示说的是要重新选', toastText(tree).includes('需要你重新选一次'), toastText(tree))
check('取不回时没有声称参考图已填回来', !toastText(tree).includes('已把当时的参考图'), toastText(tree))
check('取不回时不凭空出现参考图', refRowCount(tree) === 0, String(refRowCount(tree)))
const goneNote = fieldByLabel(tree, '想让这张图怎么变')
check(
  '取不回参考图时，当时的要求照样填回来',
  Boolean(goneNote) && goneNote.props.value === '把背景换成海边',
  String(goneNote && goneNote.props.value),
)

// 没有作品旁的副本时，回退到任务目录里的副本（ref-1 起编）。
copyReply = { status: 200, width: 512, height: 512, fail: [] }
historyWith([{ ...EDIT_RESULT, name: 'old.png', refFiles: [], queueJobId: 'job-abc-123' }])
tree = await mount()
press(tree, '按这张的参数重做')
await settleRefs()
tree = paint()
check('没有作品副本时回退到任务目录的副本', requests.includes('/api/glow/taskref/job-abc-123/1'))
check('任务副本也真的回到了列表里', refRowCount(tree) === 1, String(refRowCount(tree)))

// 旧记录里有多张图：精修只用一张，所以只填第一张，并在提示里说明其余的没进来。
historyWith([{
  ...EDIT_RESULT,
  name: 'four.png',
  references: 4,
  refFiles: ['four.ref-1.png', 'four.ref-2.png', 'four.ref-3.png', 'four.ref-4.png'],
}])
tree = await mount()
press(tree, '按这张的参数重做')
await settleRefs()
tree = paint()
check('只有一张图的记录只填一张', refRowCount(tree) === 1, String(refRowCount(tree)))
check(
  '多出来的几张在提示里说明了（精修只用一张图）',
  toastText(tree).includes('精修只用一张图'),
  toastText(tree),
)

// 「重做」是一次新任务，不是复现：编号不能跟着回来。服务契约写着「同样的提示词 +
// 同一个编号 + 同一个尺寸 = 逐字节相同的图」，继承编号等于把刚否定掉的那张再画一遍。
function seedSelect(tree) {
  return findAll(
    tree,
    (node) =>
      node.type === 'select' &&
      findAll(node, (child) => child.type === 'option' && child.props.value === 'fixed').length === 1,
  )[0]
}

let seedBox = seedSelect(tree)
check('重做后编号是「每次不同」', Boolean(seedBox) && seedBox.props.value === 'random', String(seedBox && seedBox.props.value))
check(
  '重做把编号框清空了（原有固定值也不继承）',
  findAll(tree, (node) => node.type === 'input' && node.props.placeholder === '编号').every(
    (node) => String(node.props.value) === '',
  ),
  JSON.stringify(
    findAll(tree, (node) => node.type === 'input' && node.props.placeholder === '编号').map((node) => node.props.value),
  ),
)
check(
  '提示里说清编号不沿用',
  toastText(tree).includes('编号不沿用') || toastText(tree).includes('会重新画'),
  toastText(tree),
)
// 悬停说明也算用户可见文案：写「编号填回去」而实际清空，会在点之前先骗一次。
const redoHintButton = findAll(
  tree,
  (node) => node.type === 'button' && textOf(node) === '按这张的参数重做',
)[0]
check(
  '重做按钮的悬停说明不承诺编号会被填回',
  Boolean(redoHintButton) && !String(redoHintButton.props.title || '').replace(/\s/g, '').includes('编号填回去'),
  String(redoHintButton && redoHintButton.props.title),
)

// 连点：取回期间按钮不可点、提示在动，且只取一轮。
historyWith([EDIT_RESULT])
tree = await mount()
const redoButton = buttonByText(tree, '按这张的参数重做')
const copyCalls = () => requests.filter((url) => url.includes('/api/glow/file/20260101-7.ref-')).length
const beforeClicks = copyCalls()
check('连点之前按钮是能点的', Boolean(redoButton) && redoButton.props.disabled === false)
if (redoButton) redoButton.props.onClick()
tree = paint()
check(
  '取回期间按钮临时不可点',
  Boolean(buttonByText(tree, '按这张的参数重做')) && buttonByText(tree, '按这张的参数重做').props.disabled === true,
)
check('取回期间提示写着「正在取回参考图」', toastText(tree).includes('正在取回参考图'), toastText(tree))
const busyButton = buttonByText(tree, '按这张的参数重做')
if (busyButton) busyButton.props.onClick()
await settleRefs()
tree = paint()
check('加载期间连点只取一轮（还是 1 次请求）', copyCalls() - beforeClicks === 1, String(copyCalls() - beforeClicks))
check('连点之后列表里还是 1 张', refRowCount(tree) === 1, String(refRowCount(tree)))

// ------------------------------- 缺陷 F：查看器菜单里能归档、能删（要问一句）

function thumbButton(tree, index) {
  return findAll(
    tree,
    (node) => node.type === 'button' && String(node.props.className || '').split(/\s+/).includes('mw-thumbbtn'),
  )[index]
}

/** The viewer itself: the full-screen <dialog>, never the result cards. */
function viewerRoot(tree) {
  return findAll(
    tree,
    (node) => node.type === 'dialog' && String(node.props.className || '').split(/\s+/).includes('mw-viewer'),
  )[0]
}

/** The bottom bar of the viewer, where every action belongs. */
function viewerBar(tree) {
  const root = viewerRoot(tree)
  return root ? findAll(root, (node) => String(node.props.className || '').split(/\s+/).includes('mw-viewerbar'))[0] : undefined
}

/**
 * An action on the picture being viewed. Scoped to the viewer's own bar: the
 * cards behind it carry 归档 and 删除 with the same words.
 */
function menuItem(tree, label) {
  const bar = viewerBar(tree)
  if (!bar) return undefined
  return findAll(bar, (node) => (node.type === 'button' || node.type === 'a') && textOf(node) === label)[0]
}

const VIEW_A = {
  name: 'view-a.png',
  mode: 'text2image',
  size: '1024x1024',
  prompt: '海边的一张',
  fileUrl: '/api/glow/file/view-a.png',
  archived: false,
}
const VIEW_B = { ...VIEW_A, name: 'view-b.png', prompt: '山上的那张', fileUrl: '/api/glow/file/view-b.png' }
const deletePosts = () => posts.filter((entry) => entry.url === '/api/glow/delete').length
const archivePosts = () => posts.filter((entry) => entry.url === '/api/glow/archive').length

historyWith([VIEW_A, VIEW_B])
tree = await mount()
check('卡片缩略图可以点开', Boolean(thumbButton(tree, 0)))
if (thumbButton(tree, 0)) thumbButton(tree, 0).props.onClick()
tree = paint()
check('查看器打开了', textOf(tree).includes('滚轮或 + / − 缩放'), textOf(tree).slice(0, 120))
check('查看器底栏平铺着「归档」', Boolean(menuItem(tree, '归档')), viewerBar(tree) ? textOf(viewerBar(tree)) : 'no bar')
check('查看器底栏平铺着「删除」', Boolean(menuItem(tree, '删除')), viewerBar(tree) ? textOf(viewerBar(tree)) : 'no bar')
check(
  '底栏的两项都是真按钮（键盘也能用）',
  Boolean(menuItem(tree, '归档')) &&
    menuItem(tree, '归档').props.type === 'button' &&
    Boolean(menuItem(tree, '删除')) &&
    menuItem(tree, '删除').props.type === 'button',
)

// 全部平铺，不再折进「⋯」：多一次点击才找得到的东西，在大图里等于不存在。
const barText = viewerBar(tree) ? textOf(viewerBar(tree)) : ''
check(
  '底栏没有「⋯」折叠菜单',
  !findAll(tree, (node) => node.type === 'button' && (textOf(node) === '⋯' || node.props['aria-label'] === '更多操作'))
    .length,
)
check(
  '下载 / 归档 / 删除 都在右轨一次看得到',
  ['下载', '归档', '删除'].every((label) => Boolean(menuItem(tree, label))),
  barText,
)
check(
  '下载是个带 download 的链接，不是按钮',
  Boolean(menuItem(tree, '下载')) &&
    menuItem(tree, '下载').type === 'a' &&
    Boolean(menuItem(tree, '下载').props.download),
  JSON.stringify(menuItem(tree, '下载') && menuItem(tree, '下载').props),
)
check(
  '「在新窗口打开」已经从看图器里去掉',
  !menuItem(tree, '在新窗口打开') && !textOf(tree).includes('在新窗口打开'),
  barText,
)
check(
  '删除是按钮而不是链接，并带危险样式',
  Boolean(menuItem(tree, '删除')) &&
    menuItem(tree, '删除').type === 'button' &&
    String(menuItem(tree, '删除').props.className || '').includes('danger'),
  JSON.stringify(menuItem(tree, '删除') && menuItem(tree, '删除').props),
)
// 文案本身在变（归档↔移出归档、按实际像素看↔适应屏幕），就不能再叠 aria-pressed：
// 读屏会把「移出归档，已按下」这种自相矛盾的话念出来。
check(
  '会变文案的动作没有同时声明按下状态',
  Boolean(menuItem(tree, '归档')) &&
    !('aria-pressed' in menuItem(tree, '归档').props) &&
    Boolean(menuItem(tree, '按实际像素看')) &&
    !('aria-pressed' in menuItem(tree, '按实际像素看').props),
  JSON.stringify(menuItem(tree, '按实际像素看') && menuItem(tree, '按实际像素看').props),
)

const beforeMenuDelete = deletePosts()
if (menuItem(tree, '删除')) menuItem(tree, '删除').props.onClick()
tree = paint()
check('点底栏的「删除」没有直接删', deletePosts() === beforeMenuDelete, String(deletePosts() - beforeMenuDelete))
const deleteDialog = dialogOf(tree, 'glow-delete-title')
check(
  '点「删除」先弹二次确认',
  Boolean(deleteDialog) && textOf(deleteDialog).includes('会删掉这张图'),
  textOf(deleteDialog),
)
const deleteButtons = deleteDialog ? findAll(deleteDialog, (node) => node.type === 'button') : []
check(
  '确认框里安全的那个排在前面',
  deleteButtons.length === 2 && textOf(deleteButtons[0]) === '不删了' && textOf(deleteButtons[1]) === '删掉',
  deleteButtons.map(textOf).join('/'),
)
if (deleteButtons[1]) deleteButtons[1].props.onClick()
await settle()
tree = paint()
check('确认之后才真的发删除请求', deletePosts() === beforeMenuDelete + 1, String(deletePosts() - beforeMenuDelete))
const menuDeletePost = posts.filter((entry) => entry.url === '/api/glow/delete').pop()
check(
  '删除请求带的是查看器里这张的名字',
  Boolean(menuDeletePost) && menuDeletePost.body.name === 'view-a.png',
  JSON.stringify(menuDeletePost && menuDeletePost.body),
)

historyWith([VIEW_A, VIEW_B])
tree = await mount()
if (thumbButton(tree, 0)) thumbButton(tree, 0).props.onClick()
tree = paint()
const beforeArchive = archivePosts()
const beforeArchiveDelete = deletePosts()
check('打开的另一张同样有「归档」', Boolean(menuItem(tree, '归档')))
if (menuItem(tree, '归档')) menuItem(tree, '归档').props.onClick()
await settle()
tree = paint()
check('点「归档」发出了归档请求', archivePosts() === beforeArchive + 1, String(archivePosts() - beforeArchive))
const archivePost = posts.filter((entry) => entry.url === '/api/glow/archive').pop()
check(
  '归档请求带的是这张的名字和「收进归档」',
  Boolean(archivePost) && archivePost.body.name === 'view-a.png' && archivePost.body.archived === true,
  JSON.stringify(archivePost && archivePost.body),
)
check('归档没有顺手删掉任何东西', deletePosts() === beforeArchiveDelete, String(deletePosts() - beforeArchiveDelete))

// 归档掉唯一一张之后，查看器自己关掉：列表空了还开着就是一张已经不存在的图。
historyWith([VIEW_A])
tree = await mount()
if (thumbButton(tree, 0)) thumbButton(tree, 0).props.onClick()
tree = paint()
check('单张也能打开查看器', textOf(tree).includes('滚轮或 + / − 缩放'))
if (menuItem(tree, '归档')) menuItem(tree, '归档').props.onClick()
await settle()
tree = paint()
check('归档掉唯一一张后查看器关掉了', !textOf(tree).includes('滚轮或 + / − 缩放'), textOf(tree).slice(0, 120))

// 归档失败时菜单文案不能先翻：那会让界面说的和实际发生的事相反。
historyWith([VIEW_A, VIEW_B])
tree = await mount()
if (thumbButton(tree, 0)) thumbButton(tree, 0).props.onClick()
tree = paint()
replies.archive = { status: 500, body: {} }
if (menuItem(tree, '归档')) menuItem(tree, '归档').props.onClick()
await settle()
tree = paint()
check(
  '归档失败时菜单还写着「归档」',
  Boolean(menuItem(tree, '归档')) && !menuItem(tree, '移出归档'),
  viewerBar(tree) ? textOf(viewerBar(tree)) : 'no bar',
)
check('归档失败时查看器还开着', textOf(tree).includes('滚轮或 + / − 缩放'), textOf(tree).slice(0, 120))
replies.archive = { status: 200, body: { ok: true } }

// 还有别的图时，删掉这一张不应该把人踢出查看器。
historyWith([VIEW_A, VIEW_B])
tree = await mount()
if (thumbButton(tree, 0)) thumbButton(tree, 0).props.onClick()
tree = paint()
if (menuItem(tree, '删除')) menuItem(tree, '删除').props.onClick()
tree = paint()
const secondDialog = dialogOf(tree, 'glow-delete-title')
const secondButtons = secondDialog ? findAll(secondDialog, (node) => node.type === 'button') : []
if (secondButtons[1]) secondButtons[1].props.onClick()
await settle()
tree = paint()
check('删掉一张后还有人看，查看器留着', textOf(tree).includes('滚轮或 + / − 缩放'), textOf(tree).slice(0, 120))

// 删掉的是最后一张，查看器跟着关掉，不留在空白的大图上。
historyWith([VIEW_A])
tree = await mount()
if (thumbButton(tree, 0)) thumbButton(tree, 0).props.onClick()
tree = paint()
if (menuItem(tree, '删除')) menuItem(tree, '删除').props.onClick()
tree = paint()
const lastDialog = dialogOf(tree, 'glow-delete-title')
const lastButtons = lastDialog ? findAll(lastDialog, (node) => node.type === 'button') : []
if (lastButtons[1]) lastButtons[1].props.onClick()
await settle()
tree = paint()
check('删掉最后一张后查看器关掉了', !textOf(tree).includes('滚轮或 + / − 缩放'), textOf(tree).slice(0, 120))

// 归档其中一张、还有别的图时，查看器同样不该关，而且要看剩下那张。
historyWith([VIEW_A, VIEW_B])
tree = await mount()
if (thumbButton(tree, 1)) thumbButton(tree, 1).props.onClick()
tree = paint()
if (menuItem(tree, '归档')) menuItem(tree, '归档').props.onClick()
await settle()
tree = paint()
check('归档一张后查看器还开着', textOf(tree).includes('滚轮或 + / − 缩放'), textOf(tree).slice(0, 120))
// 归档的是打开的那一张（B），剩下的是 A —— 大图上不该再挂着已经归档的那张。
// 只看查看器里的图：列表卡片也有同名 src，混进来就测不出查看器在放哪一张。
const viewerNode = findAll(
  tree,
  (node) => node.type === 'dialog' && String(node.props.className || '').split(/\s+/).includes('mw-viewer'),
)[0]
const shownSrc = viewerNode
  ? findAll(viewerNode, (node) => node.props && typeof node.props.src === 'string' && node.props.src.includes('/api/glow/file/')).map(
      (node) => node.props.src,
    )
  : []
check(
  '归档后大图上显示的是剩下的那张',
  shownSrc.some((src) => src.includes('view-a.png')) && !shownSrc.some((src) => src.includes('view-b.png')),
  shownSrc.join(' | '),
)

// 已经归档的一张，菜单里给的是「移出归档」。
historyWith([{ ...VIEW_A, archived: true }])
tree = await mount()
if (thumbButton(tree, 0)) thumbButton(tree, 0).props.onClick()
tree = paint()
check(
  '已归档的这张，菜单里是「移出归档」',
  Boolean(menuItem(tree, '移出归档')),
  viewerBar(tree) ? textOf(viewerBar(tree)) : 'no bar',
)
const beforeUnarchive = archivePosts()
if (menuItem(tree, '移出归档')) menuItem(tree, '移出归档').props.onClick()
await settle()
tree = paint()
const unarchivePost = posts.filter((entry) => entry.url === '/api/glow/archive').pop()
check(
  '「移出归档」发的是 archive:false',
  archivePosts() === beforeUnarchive + 1 &&
    Boolean(unarchivePost) &&
    unarchivePost.body.archived === false,
  JSON.stringify(unarchivePost && unarchivePost.body),
)
check(
  '移出之后菜单里变回「归档」，不再说移出',
  Boolean(menuItem(tree, '归档')) && !menuItem(tree, '移出归档'),
  viewerBar(tree) ? textOf(viewerBar(tree)) : 'no bar',
)

// ------------------- 失败记录：能一键重试，也能把当时的参数填回面板
//
// A submit that failed used to take every parameter with it: the row said what
// went wrong and stopped there. The service keeps the request (and says whether
// it can be re-sent as it was), so the client owes the user two ways out of a
// failure — 重试 without retyping, and 填回面板 when it has to be changed first.

/** One failed record the way /jobs reports it — 新契约：一张图、原话、size、seed。 */
function failedJob(overrides) {
  const base = {
    id: 'f-1',
    status: 'failed',
    error: '没能连上队列服务 http://100.99.63.62:9742：connect ETIMEDOUT',
    createdAt: 1700000100000,
    finishedAt: 1700000100000,
    retryable: true,
    refUrls: ['/api/glow/taskref/f-1/1'],
    request: {
      mode: 'image2image',
      prompt: '把背景换成海边',
      note: '把背景换成海边',
      size: '896x1216',
      references: 1,
      seed: 8888,
    },
  }
  return Object.assign(base, overrides || {})
}

/** The 最近记录 row whose text contains `text`. */
function jobsRow(tree, text) {
  return findAll(tree, (node) => node.props.className === 'mw-jobsrow' && textOf(node).includes(text))[0]
}

/** One button with this exact label inside that row. */
function rowButton(tree, rowText, label) {
  const row = jobsRow(tree, rowText)
  if (!row) return undefined
  return findAll(row, (node) => node.type === 'button' && textOf(node) === label)[0]
}

const retryPosts = () => posts.filter((entry) => entry.url === '/api/glow/jobs/retry')
const copyCallsTo = (fragment) => requests.filter((url) => url.includes(fragment)).length

function openRecent(tree) {
  press(tree, '最近记录')
  return paint()
}

// 新契约下 request 里只有一张图、用户原文、size、seed；旧记录可能还带着
// presetId / verbatim / roles —— 面板现在一个都不看，也不会偷偷发出去。
replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
replies.archived = { status: 200, body: { items: [] } }
replies.favorites = { status: 200, body: { items: [] } }
copyReply = { status: 200, width: 640, height: 512, fail: [] }
RETRY_REPLY = { status: 200, body: { job: { id: 'retried-1', status: 'queued' } } }
JOBS.body = { active: [], recent: [failedJob()] }
const presetsReadsBefore = requests.filter((url) => url.includes('/presets')).length

// ---- ① 失败那行有两个入口，重试发的是这条记录的 id
tree = await openRecent(await mount())
check(
  '打开面板不再去读 /presets（预设整个撤掉了）',
  requests.filter((url) => url.includes('/presets')).length === presetsReadsBefore,
  String(requests.filter((url) => url.includes('/presets')).length - presetsReadsBefore),
)

const failRow = jobsRow(tree, '100.99.63.62')
check(
  '失败记录里仍然写着服务端给的原因',
  Boolean(failRow) && textOf(failRow).includes('connect ETIMEDOUT'),
  textOf(failRow),
)
check('失败记录上有「重试」', Boolean(rowButton(tree, '100.99.63.62', '重试')))
check('失败记录上有「填回面板」', Boolean(rowButton(tree, '100.99.63.62', '填回面板')))
const retryNode = rowButton(tree, '100.99.63.62', '重试')
const refillNode = rowButton(tree, '100.99.63.62', '填回面板')
check(
  '两个按钮都是 type=button，并带 title 与 aria-label',
  [retryNode, refillNode].every(
    (node) =>
      Boolean(node) &&
      node.props.type === 'button' &&
      String(node.props.title || '') !== '' &&
      String(node.props['aria-label'] || '') !== '',
  ),
  JSON.stringify([retryNode, refillNode].map((node) => node && node.props['aria-label'])),
)
check(
  '两个按钮与现有小按钮同一套样式',
  [retryNode, refillNode].every((node) => Boolean(node) && node.props.className === 'mw-btn tiny'),
  String(retryNode && retryNode.props.className),
)
check('重试按钮默认能点', Boolean(retryNode) && retryNode.props.disabled === false)

const beforeRetry = retryPosts().length
if (retryNode) retryNode.props.onClick()
tree = paint()
check(
  '点下去之后按钮临时不可点，避免连点',
  Boolean(rowButton(tree, '100.99.63.62', '重试中…')) &&
    rowButton(tree, '100.99.63.62', '重试中…').props.disabled === true,
  textOf(jobsRow(tree, '100.99.63.62')),
)
await settle()
tree = paint()
check(
  '点「重试」发出了一个请求',
  retryPosts().length === beforeRetry + 1,
  String(retryPosts().length - beforeRetry),
)
const retryPost = retryPosts().pop()
check(
  '重试请求是 POST，带的是这条记录的 id',
  Boolean(retryPost) && retryPost.method === 'POST' && retryPost.body.id === 'f-1',
  JSON.stringify(retryPost && { method: retryPost.method, body: retryPost.body }),
)
check('重试成功后有提示', toastText(tree).includes('已重新提交'), toastText(tree))
check(
  '重试之后按钮回到可点，不会是「重试中…」',
  Boolean(rowButton(tree, '100.99.63.62', '重试')) &&
    rowButton(tree, '100.99.63.62', '重试').props.disabled === false,
)

// ---- ② 409：这条不能原样重提，界面照说后端原话
RETRY_REPLY = {
  status: 409,
  body: { error: '这条不能原样重提了：可以从记录里把参数填回面板再提交' },
}
tree = await openRecent(await mount())
const refusedNode = rowButton(tree, '100.99.63.62', '重试')
if (refusedNode) refusedNode.props.onClick()
await settle()
tree = paint()
check('409 时把后端的原话显示出来', toastText(tree).includes('不能原样重提'), toastText(tree))
check('409 时没有假装重新提交成功', !toastText(tree).includes('已重新提交'), toastText(tree))
check(
  '409 之后按钮恢复可点',
  Boolean(rowButton(tree, '100.99.63.62', '重试')) &&
    rowButton(tree, '100.99.63.62', '重试').props.disabled === false,
)
RETRY_REPLY = { status: 200, body: { job: { id: 'retried-1', status: 'queued' } } }

// ---- ③ 填回面板：场景、原话、尺寸一起回来，图也一起回来
tree = await openRecent(await mount())
check(
  '对照：填回之前面板停在「写一句话出图」（默认是精修，这里先切过去）',
  pressScenario(tree, '写一句话出图') && Boolean(fieldByLabel(paint(), '你想画什么')),
  textOf(paint()).slice(0, 160),
)
tree = paint()
// 先手动把编号固定成 8888 再填回：面板默认本来就是「随机 + 空」，
// 不先固定的话，「填回后清空」这条断言等于白捡。编号在「更多设置」里。
function seedParts(node) {
  const select = findAll(
    node,
    (item) =>
      item.type === 'select' &&
      findAll(item, (child) => child.type === 'option' && child.props.value === 'fixed').length === 1,
  )[0]
  const input = findAll(node, (item) => item.type === 'input' && item.props.placeholder === '编号')[0]
  return { select, input }
}
if (!seedParts(tree).select) {
  press(tree, '更多设置（一般不用动）')
  tree = paint()
}
const pinSeed = seedParts(tree)
if (pinSeed.select) pinSeed.select.props.onChange({ target: { value: 'fixed' } })
tree = paint()
const pinInput = seedParts(tree).input
if (pinInput) pinInput.props.onChange({ target: { value: '8888' } })
tree = paint()
const pinnedSeed = seedParts(tree)
check(
  '对照：填回之前编号是固定的 8888',
  Boolean(pinnedSeed.select) && pinnedSeed.select.props.value === 'fixed' && String(pinnedSeed.input?.props.value) === '8888',
  JSON.stringify({ mode: pinnedSeed.select?.props.value, value: pinnedSeed.input?.props.value }),
)

const beforeRefillCopies = copyCallsTo('/api/glow/taskref/f-1/')
const fillNode = rowButton(tree, '100.99.63.62', '填回面板')
if (fillNode) fillNode.props.onClick()
tree = paint()
check(
  '填回期间按钮临时不可点',
  Boolean(rowButton(tree, '100.99.63.62', '填回中…')) &&
    rowButton(tree, '100.99.63.62', '填回中…').props.disabled === true,
  textOf(jobsRow(tree, '100.99.63.62')),
)
// A second click while the copies are still coming must not start a second round.
const busyFill = rowButton(tree, '100.99.63.62', '填回中…')
if (busyFill) busyFill.props.onClick()
await settleRefs()
tree = paint()

check('填回后切到「拿一张图精修」场景', Boolean(fieldByLabel(tree, '想让这张图怎么变')))
const refilledNote = fieldByLabel(tree, '想让这张图怎么变')
check(
  '当时的要求回到了草稿',
  Boolean(refilledNote) && refilledNote.props.value === '把背景换成海边',
  String(refilledNote && refilledNote.props.value),
)
check(
  '尺寸回到 3:4 / 896×1216',
  sizeLineOf(tree).includes('3:4') && sizeLineOf(tree).includes('896×1216'),
  sizeLineOf(tree),
)
check(
  '面板上没有留下任何处理方式（预设已经不存在）',
  rowsOf(tree, 'mw-preset').length === 0 && !textOf(tree).includes('处理方式'),
  textOf(tree).slice(0, 240),
)
check(
  '也没有「直接发」的勾选（永远是直发）',
  verbatimSwitchOf(tree) === undefined,
)

// ---- ④ 参考图：从 refUrls 取回那一张
check(
  '参考图是按这条记录自己的地址取回来的',
  requests.includes('/api/glow/taskref/f-1/1'),
)
check(
  '取回期间连点只取一轮（还是 1 次请求）',
  copyCallsTo('/api/glow/taskref/f-1/') - beforeRefillCopies === 1,
  String(copyCallsTo('/api/glow/taskref/f-1/') - beforeRefillCopies),
)
check('填回后参考图列表里有 1 张', refRowCount(tree) === 1, String(refRowCount(tree)))
check(
  '填进去的是真图片数据，不是占位',
  refThumbs(tree).length === 1 &&
    refThumbs(tree).every((thumb) => String(thumb.props.src).startsWith('data:image/png;base64,')),
  refThumbs(tree).map((thumb) => String(thumb.props.src).slice(0, 22)).join(' | '),
)
check('这张仍写明是「要修改的这张」', textOf(tree).includes('要修改的这张'))
check(
  '提示说清要求、参考图、尺寸都填回来了',
  toastText(tree).includes('填回面板') &&
    toastText(tree).includes('参考图') &&
    toastText(tree).includes('尺寸'),
  toastText(tree),
)

// ---- ④b 填回之后直接提交：body 就是「一张图 + 原话 + size + seed」
const refillEditsBefore = posts.filter((entry) => entry.url === '/api/glow/edit').length
press(tree, '开始修改')
await settle()
const refillEditPost = posts.filter((entry) => entry.url === '/api/glow/edit').pop()
check(
  '填回后一键就能再提交',
  posts.filter((entry) => entry.url === '/api/glow/edit').length === refillEditsBefore + 1,
  String(posts.filter((entry) => entry.url === '/api/glow/edit').length - refillEditsBefore),
)
check(
  '提交体只有一张图、原话、size、seed',
  Boolean(refillEditPost) &&
    refillEditPost.body.refs.length === 1 &&
    refillEditPost.body.prompt === '把背景换成海边' &&
    refillEditPost.body.size === '896x1216' &&
    refillEditPost.body.seed === undefined,
  JSON.stringify(refillEditPost && refillEditPost.body),
)
check(
  '提交体里没有 presetId / variant / verbatim / roles / missing',
  Boolean(refillEditPost) &&
    ['presetId', 'variant', 'verbatim', 'roles', 'missing', 'note'].every(
      (key) => refillEditPost.body[key] === undefined,
    ),
  JSON.stringify(refillEditPost && Object.keys(refillEditPost.body)),
)

// ---- ⑤ 编号：每次不同，旧编号不继承
const refilledSeed = seedSelect(tree)
check(
  '填回后编号是「每次不同」',
  Boolean(refilledSeed) && refilledSeed.props.value === 'random',
  String(refilledSeed && refilledSeed.props.value),
)
check(
  '编号框是空的（原来的 8888 不继承）',
  findAll(tree, (node) => node.type === 'input' && node.props.placeholder === '编号').every(
    (node) => String(node.props.value) === '',
  ),
  JSON.stringify(
    findAll(tree, (node) => node.type === 'input' && node.props.placeholder === '编号').map(
      (node) => node.props.value,
    ),
  ),
)
check('提示里说清编号不沿用', toastText(tree).includes('编号不沿用'), toastText(tree))

// ---- ⑥ 取回失败不能把面板里已有的内容清空
copyReply = { status: 500, width: 0, height: 0, fail: [] }
const refillAgain = rowButton(tree, '100.99.63.62', '填回面板')
if (refillAgain) refillAgain.props.onClick()
await settleRefs()
tree = paint()
check('副本全丢时，面板里已经放好的图还在', refRowCount(tree) === 1, String(refRowCount(tree)))
check(
  '副本全丢时如实说要重新选',
  toastText(tree).includes('参考图没能取回，需要重新选'),
  toastText(tree),
)
check('副本全丢时没有声称参考图已填回', !toastText(tree).includes('参考图、尺寸'), toastText(tree))
const keptNote = fieldByLabel(tree, '想让这张图怎么变')
check(
  '副本全丢时，当时的要求照样填回来',
  Boolean(keptNote) && keptNote.props.value === '把背景换成海边',
  String(keptNote && keptNote.props.value),
)

// ---- ⑦ 文生图的失败记录：描述与尺寸回来，没有参考图可填
copyReply = { status: 200, width: 640, height: 512, fail: [] }
JOBS.body = {
  active: [],
  recent: [
    failedJob({
      id: 't-1',
      error: '文生图那次没成功',
      refUrls: [],
      request: { mode: 'text2image', prompt: '一只橘猫坐在窗台上', size: '1024x1024', seed: 4242 },
    }),
  ],
}
tree = await openRecent(await mount())
const textFill = rowButton(tree, '文生图那次没成功', '填回面板')
if (textFill) textFill.props.onClick()
await settleRefs()
tree = paint()
const textBack = fieldByLabel(tree, '你想画什么')
check(
  '文生图的描述回到了草稿',
  Boolean(textBack) && textBack.props.value === '一只橘猫坐在窗台上',
  String(textBack && textBack.props.value),
)
check(
  '文生图的尺寸回到 1:1 / 1024×1024',
  sizeLineOf(tree).includes('1:1') && sizeLineOf(tree).includes('1024×1024'),
  sizeLineOf(tree),
)
check(
  '文生图没有参考图可填，就不冒充填回了图',
  toastText(tree).includes('描述') && !toastText(tree).includes('参考图'),
  toastText(tree),
)

// ---- ⑧ 只有失败的那一行有这么两个按钮
JOBS.body = {
  active: [],
  recent: [
    failedJob({ id: 'done-1', status: 'done', error: '跑完了的那条' }),
    failedJob({ id: 'cancel-1', status: 'canceled', error: '取消掉的那条' }),
    failedJob({ id: 'wait-1', status: 'unretrieved', error: '等着取回的那条', remoteId: 'r-1' }),
    failedJob({ id: 'f-2', error: '又一条没成功的' }),
  ],
}
tree = await openRecent(await mount())
check(
  '成功 / 取消 / 待取回的记录上没有「重试」',
  [ '跑完了的那条', '取消掉的那条', '等着取回的那条' ].every((text) => !rowButton(tree, text, '重试')),
  ['跑完了的那条', '取消掉的那条', '等着取回的那条'].map((text) => textOf(jobsRow(tree, text))).join(' | '),
)
check(
  '成功 / 取消 / 待取回的记录上没有「填回面板」',
  [ '跑完了的那条', '取消掉的那条', '等着取回的那条' ].every((text) => !rowButton(tree, text, '填回面板')),
)
check(
  '对照：同一屏里失败的那条两个按钮都在',
  Boolean(rowButton(tree, '又一条没成功的', '重试')) &&
    Boolean(rowButton(tree, '又一条没成功的', '填回面板')),
)
check(
  '待取回的那行照旧给「继续取回」',
  Boolean(rowButton(tree, '等着取回的那条', '继续取回')),
  textOf(jobsRow(tree, '等着取回的那条')),
)

// 服务端说不能原样重提，而且没留下请求：两个按钮都不该凭空出现。
JOBS.body = {
  active: [],
  recent: [failedJob({ id: 'f-3', error: '没有留下参数的那条', retryable: false, request: undefined })],
}
tree = await openRecent(await mount())
check(
  '不能原样重提、也没留下参数时，两个按钮都不出现',
  !rowButton(tree, '没有留下参数的那条', '重试') &&
    !rowButton(tree, '没有留下参数的那条', '填回面板'),
  textOf(jobsRow(tree, '没有留下参数的那条')),
)

// 旧版本写下的记录里 request 是空壳：没有东西可填，就不给入口去清空面板。
JOBS.body = {
  active: [],
  recent: [failedJob({ id: 'f-5', error: '旧版本留下的空记录', retryable: false, refUrls: [], request: {} })],
}
tree = await openRecent(await mount())
check(
  'request 只是空壳时不给「填回面板」',
  !rowButton(tree, '旧版本留下的空记录', '填回面板'),
  textOf(jobsRow(tree, '旧版本留下的空记录')),
)

// ---- ⑨ 连副本地址都没留下：说「没能取回」，不能说成填回来了
copyReply = { status: 200, width: 640, height: 512, fail: [] }
JOBS.body = {
  active: [],
  recent: [
    failedJob({
      id: 'f-4',
      error: '参考图丢了的那条',
      refUrls: [],
      request: {
        mode: 'image2image',
        note: '把天空换成晚霞',
        size: '1024x1024',
        presetId: '',
        verbatim: true,
        references: 2,
        roles: ['subject', 'scene'],
        seed: 777,
      },
    }),
  ],
}
tree = await openRecent(await mount())
const lostFill = rowButton(tree, '参考图丢了的那条', '填回面板')
if (lostFill) lostFill.props.onClick()
await settleRefs()
tree = paint()
check(
  '没有副本地址时如实说参考图没能取回',
  toastText(tree).includes('参考图没能取回，需要重新选'),
  toastText(tree),
)
check(
  '没有副本地址时没有声称参考图已填回来',
  !toastText(tree).includes('参考图、尺寸'),
  toastText(tree),
)
check('没有副本地址时列表里不会凭空出现图', refRowCount(tree) === 0, String(refRowCount(tree)))
const lostNote = fieldByLabel(tree, '想让这张图怎么变')
check(
  '旧记录只剩它自己的整段指令时，草稿照样回到那句话',
  Boolean(lostNote) && lostNote.props.value === '把天空换成晚霞',
  String(lostNote && lostNote.props.value),
)

// ------------------------------------------- 提交按钮固定在左列底部（样式契约）

// This fake DOM has no layout, so the scroll behaviour of the column cannot be
// measured here. What can be pinned is the rule that makes it work: the scroll
// belongs to the fields, not to the whole column — with the old rule the button
// sat at the end of a 404 px-wide scroll of every control and scrolled away.
function cssBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp('(?:^|[\\s,;])' + escaped + '\\s*\\{([^}]*)\\}').exec(source)
  return match ? match[1] : ''
}

const fieldsCss = cssBody('.mw-fields')
const controlsCss = cssBody('.mw-controls')
const footerCss = cssBody('.mw-footer')

check('表单区自己滚动（超出的部分不进按钮区）', /overflow-y:\s*auto/.test(fieldsCss), fieldsCss)
check('表单区在列里可以收缩，否则滚不起来', /min-height:\s*0/.test(fieldsCss), fieldsCss)
check('左列整体不滚动，按钮才留得住', !/overflow-y:\s*auto/.test(controlsCss) && /overflow:\s*hidden/.test(controlsCss), controlsCss)
check('底部按钮行不会被压扁', /flex:\s*none/.test(footerCss), footerCss)
// 链接默认 content-box、按钮默认 border-box：同一行混着放，差的就是 10px 高低。
check('查看器按钮把内边距算进高度，链接与按钮一样高', /box-sizing:\s*border-box/.test(cssBody('.mw-vbtn')), cssBody('.mw-vbtn'))

const narrowCss = (/@media \(max-width: 900px\) \{([\s\S]*?)\n\}/.exec(source) || [null, ''])[1]
check(
  '窄屏堆叠时按钮行吸在底部',
  /\.mw-footer\s*\{[^}]*position:\s*sticky[^}]*bottom:\s*0/.test(narrowCss),
  narrowCss.slice(0, 120),
)
check(
  '窄屏吸底不会把滚进来的控件藏在按钮后面',
  /scroll-padding-bottom:\s*\d+px/.test(narrowCss),
  narrowCss.slice(0, 120),
)

// ------------------------------- 批量导出：勾几张，拼成一个 PDF（手机上好翻）

/**
 * The export is the one promise that cannot be checked by looking at the screen:
 * what the user gets is a file. So the fake DOM above hands back a canvas, a
 * Blob and a blob: address, and the assertions below read the bytes that would
 * have reached the browser.
 */

/** Every result card, picking mode or not. */
function cardsOf(tree) {
  return findAll(tree, (node) => String(node.props.className || '').split(/\s+/).includes('mw-card'))
}

/** The checkboxes in the cards' top-left corners. */
function checkboxesOf(tree) {
  return findAll(tree, (node) => node.type === 'button' && node.props.role === 'checkbox')
}

/** The operation bar under the results. */
function batchBar(tree) {
  return findAll(tree, (node) => String(node.props.className || '').split(/\s+/).includes('mw-batchbar'))[0]
}

function batchText(tree) {
  const bar = batchBar(tree)
  return bar ? textOf(bar) : ''
}

/** A button inside the operation bar, by its exact label. */
function barButton(tree, label) {
  const bar = batchBar(tree)
  if (!bar) return undefined
  return findAll(bar, (node) => node.type === 'button' && textOf(node) === label)[0]
}

/**
 * The export runs fetch → blob → bitmap → canvas → toBlob → PDF → download, so
 * waiting a fixed number of turns would be a guess. Wait until the expected
 * number of files exists — a long pick is several files, each after a pause —
 * then give the download's own clean-up timer a turn to fire.
 */
async function settleExport(before, expect = 1, rounds = 4000) {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (blobUrls.length >= before + expect) {
      for (let quiet = 0; quiet < 3; quiet += 1) await new Promise((resolve) => setTimeout(resolve, 0))
      return
    }
  }
}

/** Page and image counts of a PDF, counted the way a reader walks it. */
function pdfCounts(bytes) {
  const text = Buffer.from(bytes).toString('latin1')
  return {
    text,
    pages: (text.match(/\/Type \/Page\b/g) || []).length,
    images: (text.match(/\/Subtype \/Image/g) || []).length,
  }
}

/**
 * Walk the cross-reference table the way a reader does: every `n` entry has to
 * point at the object it names. A wrong offset is the one defect that makes a
 * reader refuse the whole file, so it is measured instead of eyeballed.
 */
function pdfXrefProblem(text) {
  const start = Number((/startxref\s+(\d+)\s+%%EOF$/.exec(text) || [])[1])
  if (!Number.isFinite(start)) return 'startxref 读不出来'
  if (text.slice(start, start + 4) !== 'xref') return 'startxref 没指向 xref 表'
  const table = /^xref\s+0 (\d+)\s+([\s\S]*?)trailer/.exec(text.slice(start))
  if (!table) return 'xref 表读不出来'
  const count = Number(table[1])
  const rows = table[2].split('\n').filter((row) => row !== '')
  if (rows.length !== count) return 'xref 有 ' + rows.length + ' 行，应为 ' + count
  for (let id = 1; id < count; id += 1) {
    const row = rows[id]
    if (!/^\d{10} 00000 n $/.test(row)) return '第 ' + id + ' 行格式不对：' + JSON.stringify(row)
    const offset = Number(row.slice(0, 10))
    if (!text.startsWith(id + ' 0 obj', offset)) return '第 ' + id + ' 个对象的偏移量不对'
  }
  return ''
}

/**
 * Every stream declares the number of bytes a reader will skip. A `/Length` that
 * does not match the bytes is the other way to make a reader give up, so it is
 * measured too.
 */
function pdfStreamProblem(text) {
  const pattern = /\/Length (\d+) >>\nstream\n/g
  let match = pattern.exec(text)
  while (match) {
    const declared = Number(match[1])
    const start = match.index + match[0].length
    const end = text.indexOf('\nendstream', start)
    if (end < 0) return '有 stream 没有 endstream'
    if (end - start !== declared) return '声明 ' + declared + ' 字节，实际 ' + (end - start)
    match = pattern.exec(text)
  }
  return ''
}

/** Text drawn on every page, in the order the pages were painted. */
function paintedTexts() {
  return canvasPages.reduce((list, page) => list.concat(page.texts.map((entry) => entry.text)), [])
}

/** How many times the pages asked for text at all: pictures only means 0. */
function paintedTextCalls() {
  return canvasPages.reduce((sum, page) => sum + page.fillTexts, 0)
}

/** Which file each page drew, in page order; '' when a page drew nothing. */
function pageSources(pages = canvasPages) {
  return pages.map((page) => (page.draws[0] && page.draws[0].src) || '')
}

/** The n-th file of one export: its bytes, its download name and its pages. */
function fileAt(start, index) {
  const entry = blobUrls[start + index]
  const download = downloads[start + index]
  const bytes = (entry && entry.blob && entry.blob.bytes) || new Uint8Array(0)
  return {
    name: String((download && download.download) || ''),
    type: String((entry && entry.blob && entry.blob.type) || ''),
    href: String((download && download.href) || ''),
    bytes,
    pdf: pdfCounts(bytes),
  }
}

/**
 * The last file handed to the browser. An empty stand-in keeps a missing export
 * a clean failed assertion instead of a crash in the middle of the group.
 */
function lastBlob() {
  return blobUrls[blobUrls.length - 1] || {
    url: '',
    revoked: false,
    blob: { type: '', size: 0, bytes: new Uint8Array(0) },
  }
}

function lastDownload() {
  return downloads[downloads.length - 1] || { href: '', download: '' }
}

/** One plain result, made on a July afternoon so the date is timezone-proof. */
const EXPORT_CAT = {
  name: 'export-cat.png',
  mode: 'text2image',
  size: '1024x1024',
  prompt: '一只橘猫坐在窗台上',
  createdAt: Date.UTC(2026, 6, 15, 4, 0),
  seconds: 72,
  fileUrl: '/api/glow/file/export-cat.png',
  archived: false,
}
/** One edited result, with the original kept beside it. */
const EXPORT_SEA = {
  name: 'export-sea.png',
  mode: 'image2image',
  size: '896x1216',
  note: '把背景换成海边',
  createdAt: Date.UTC(2026, 6, 15, 5, 0),
  seconds: 156,
  fileUrl: '/api/glow/file/export-sea.png',
  archived: false,
  references: 1,
  refFiles: ['export-sea.ref-1.png'],
}

const fileReads = () => requests.filter((url) => url.startsWith('/api/glow/file/')).length

copyReply = { status: 200, width: 1200, height: 900, fail: [] }
JOBS.body = { active: [], recent: [] }
replies.favorites = { status: 200, body: { items: [] } }
replies.archived = { status: 200, body: { items: [] } }
historyWith([EXPORT_CAT, EXPORT_SEA])
canvasPages.length = 0
tree = await mount()

// ---- ① 进入勾选模式：每张卡片一个勾选框，点一下就是「已选 1 张」
const batchEntry = buttonByText(tree, '批量导出')
check('结果区标题行有「批量导出」', Boolean(batchEntry), textOf(tree).slice(0, 120))
check('没进入勾选模式时卡片上没有勾选框（对照）', checkboxesOf(tree).length === 0, String(checkboxesOf(tree).length))
if (batchEntry) batchEntry.props.onClick()
await settle()
tree = paint()
check(
  '进入勾选模式后每张卡片都有勾选框',
  checkboxesOf(tree).length === 2 && checkboxesOf(tree).length === cardsOf(tree).length,
  checkboxesOf(tree).length + ' 个勾选框 / ' + cardsOf(tree).length + ' 张卡片',
)
const firstBox = checkboxesOf(tree)[0]
check(
  '勾选框是 button[role=checkbox]',
  Boolean(firstBox) && firstBox.type === 'button' && firstBox.props.type === 'button' && firstBox.props.role === 'checkbox',
  String(firstBox && firstBox.props.role),
)
check('勾选框带 aria-checked=false', Boolean(firstBox) && firstBox.props['aria-checked'] === false, String(firstBox && firstBox.props['aria-checked']))
check('勾选框有中文标签「选中这张」', Boolean(firstBox) && firstBox.props['aria-label'] === '选中这张', String(firstBox && firstBox.props['aria-label']))
check('操作条默认写「已选 0 张」', batchText(tree).includes('已选 0 张'), batchText(tree))
check(
  '没选任何一张时「导出 PDF」禁用',
  Boolean(barButton(tree, '导出 PDF')) && barButton(tree, '导出 PDF').props.disabled === true,
  String(barButton(tree, '导出 PDF') && barButton(tree, '导出 PDF').props.disabled),
)
firstBox.props.onClick()
tree = paint()
check('点一下勾选框，操作条显示「已选 1 张」', batchText(tree).includes('已选 1 张'), batchText(tree))
check('勾上之后 aria-checked 变 true', checkboxesOf(tree)[0].props['aria-checked'] === true, String(checkboxesOf(tree)[0].props['aria-checked']))
check('勾上之后「导出 PDF」可以点', barButton(tree, '导出 PDF').props.disabled === false)

// ---- ② 勾选模式下点缩略图是选中，不是打开看图器
const secondThumb = thumbButton(tree, 1)
check('勾选模式下缩略图还在', Boolean(secondThumb))
if (secondThumb) secondThumb.props.onClick()
tree = paint()
check(
  '勾选模式下点缩略图不打开看图器',
  !textOf(tree).includes('滚轮或 + / − 缩放'),
  textOf(tree).slice(0, 160),
)
check('勾选模式下点缩略图是选中第二张', batchText(tree).includes('已选 2 张'), batchText(tree))

// ---- ③ 全选 / 清空
barButton(tree, '全选').props.onClick()
tree = paint()
check('「全选」选中当前范围的全部', batchText(tree).includes('已选 2 张'), batchText(tree))
check('「全选」后导出按钮可以点', barButton(tree, '导出 PDF').props.disabled === false)
barButton(tree, '清空').props.onClick()
tree = paint()
check('「清空」回到 0 张', batchText(tree).includes('已选 0 张'), batchText(tree))
check('「清空」后导出按钮禁用', barButton(tree, '导出 PDF').props.disabled === true)

// ---- ④ 导出两张（其中一张有参考图）：一页一张图 = 3 页，参考图排在那张结果前
barButton(tree, '全选').props.onClick()
tree = paint()
const readsBefore = fileReads()
const blobsBefore = blobUrls.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(blobsBefore)
tree = paint()
check('导出后退出勾选模式', !batchBar(tree), batchText(tree))
check('导出后提示「已导出 2 张，共 1 份」', toastText(tree).includes('已导出 2 张，共 1 份'), toastText(tree))
check(
  '每张结果图都请求了 /file/<名字>',
  requests.includes('/api/glow/file/export-cat.png') && requests.includes('/api/glow/file/export-sea.png'),
  requests.slice(-4).join(' '),
)
check('参考图也取回来了', requests.includes('/api/glow/file/export-sea.ref-1.png'), requests.slice(-4).join(' '))
check('一共取 3 次图（两张结果 + 一张参考）', fileReads() - readsBefore === 3, String(fileReads() - readsBefore))

const pdfBlob = lastBlob()
check('产生了一个 application/pdf 的 blob', Boolean(pdfBlob) && pdfBlob.blob.type === 'application/pdf', String(pdfBlob && pdfBlob.blob.type))
const pdfDownload = lastDownload()
check(
  '单份时文件名是「阁楼导出-YYYYMMDD-HHmm-N张.pdf」',
  Boolean(pdfDownload) && /^阁楼导出-\d{8}-\d{4}-2张\.pdf$/.test(pdfDownload.download),
  String(pdfDownload && pdfDownload.download),
)
check('文件名里带着张数', Boolean(pdfDownload) && pdfDownload.download.includes('2张'), String(pdfDownload && pdfDownload.download))
check('单份时文件名不带组号', Boolean(pdfDownload) && !pdfDownload.download.includes('组'), String(pdfDownload && pdfDownload.download))
check('下载用的是那个 blob 地址', Boolean(pdfDownload) && pdfDownload.href === pdfBlob.url, String(pdfDownload && pdfDownload.href))
check('下载完把 blob 地址撤掉了', Boolean(pdfBlob) && pdfBlob.revoked === true, String(pdfBlob && pdfBlob.revoked))

const pdf = pdfCounts(pdfBlob.blob.bytes)
check('PDF 以 %PDF- 开头', pdf.text.startsWith('%PDF-'), pdf.text.slice(0, 8))
check('PDF 以 %%EOF 结尾', pdf.text.endsWith('%%EOF'), pdf.text.slice(-8))
check('两张结果 + 一张参考页 = 3 页', pdf.pages === 3, String(pdf.pages))
check('3 页各带一张图（/Subtype /Image）', pdf.images === 3, String(pdf.images))
check('xref 的偏移量对得上每个对象', pdfXrefProblem(pdf.text) === '', pdfXrefProblem(pdf.text))
check('每个 stream 的 /Length 与实际字节一致', pdfStreamProblem(pdf.text) === '', pdfStreamProblem(pdf.text))
check('每页都带着 JPEG 字节', pdfBlob.blob.size > 3 * 200, String(pdfBlob.blob.size))

check('页面上一个文字都没画（fillText 调用 0 次）', paintedTextCalls() === 0, String(paintedTextCalls()))
check('画过的字符里也没有说明、日期或「原图 / 结果」', paintedTexts().length === 0, paintedTexts().join(' | '))
check(
  '每页只画一张图，没有别的',
  canvasPages.length === 3 && canvasPages.every((page) => page.draws.length === 1),
  canvasPages.map((page) => page.draws.length).join(' '),
)
const drawnOrder = pageSources()
check(
  '参考图那一页排在结果页前面',
  drawnOrder[1] === '/api/glow/file/export-sea.ref-1.png' && drawnOrder[2] === '/api/glow/file/export-sea.png',
  drawnOrder.join(' | '),
)
check(
  '没有参考图的那张只有结果这一页',
  drawnOrder[0] === '/api/glow/file/export-cat.png',
  drawnOrder.join(' | '),
)
check(
  '图片等比放大到「至少一边顶到页面边」',
  canvasPages.every((page) => {
    const draw = page.draws[0]
    return draw && (draw.dw === page.width || draw.dh === page.height)
  }),
  canvasPages.map((page) => {
    const draw = page.draws[0] || {}
    return draw.dw + '×' + draw.dh + ' in ' + page.width + '×' + page.height
  }).join(' '),
)
check(
  '图片居中：四周留白均分',
  canvasPages.every((page) => {
    const draw = page.draws[0]
    if (!draw) return false
    const centredX = Math.abs(draw.dx - (page.width - draw.dw) / 2) <= 1
    const centredY = Math.abs(draw.dy - (page.height - draw.dh) / 2) <= 1
    return centredX && centredY
  }),
  canvasPages.map((page) => {
    const draw = page.draws[0] || {}
    return draw.dx + ',' + draw.dy
  }).join(' '),
)
check(
  '图片没有超出页面（不裁切）',
  canvasPages.every((page) => {
    const draw = page.draws[0]
    return draw && draw.dw <= page.width && draw.dh <= page.height && draw.dx >= 0 && draw.dy >= 0
  }),
  canvasPages.map((page) => {
    const draw = page.draws[0] || {}
    return draw.dw + '×' + draw.dh
  }).join(' '),
)
check(
  '每页都是 A4 比例',
  canvasPages.every((page) => Math.abs(page.width / page.height - 595 / 842) < 0.01),
  canvasPages.map((page) => page.width + '×' + page.height).join(' '),
)
check(
  '手机看档的长边不超过 1600',
  canvasPages.every((page) => Math.max(page.width, page.height) <= 1600),
  canvasPages.map((page) => Math.max(page.width, page.height)).join(' '),
)
check(
  '每页都按 JPEG 0.82 压（不是 PNG，手机上才小）',
  canvasPages.every((page) => page.type === 'image/jpeg' && page.quality === 0.82),
  canvasPages.map((page) => page.type + '@' + page.quality).join(' '),
)

// ---- ④b 清晰度切到「原始」：页面栅格跟着变长边
canvasPages.length = 0
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
check(
  '默认清晰度是「手机看」',
  Boolean(barButton(tree, '手机看')) && barButton(tree, '手机看').props['aria-pressed'] === true,
  batchText(tree),
)
barButton(tree, '原始').props.onClick()
tree = paint()
check('可以切到「原始」', barButton(tree, '原始').props['aria-pressed'] === true, batchText(tree))
barButton(tree, '全选').props.onClick()
tree = paint()
const tierBefore = blobUrls.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(tierBefore)
check(
  '「原始」档的页面长边是 2560',
  canvasPages.length > 0 && canvasPages.every((page) => Math.max(page.width, page.height) === 2560),
  canvasPages.map((page) => page.width + '×' + page.height).join(' '),
)

// ---- ④c 有参考图和没参考图各一张：第 1 页参考图、第 2 页结果、第 3 页另一张的结果
canvasPages.length = 0
historyWith([EXPORT_SEA, EXPORT_CAT])
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
barButton(tree, '全选').props.onClick()
tree = paint()
const orderBefore = blobUrls.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(orderBefore)
const orderPdf = pdfCounts(lastBlob().blob.bytes)
const orderSources = pageSources()
check('一张有参考图 + 一张没有 → 共 3 页', orderPdf.pages === 3, String(orderPdf.pages))
check('第 1 页画的是参考图', orderSources[0] === '/api/glow/file/export-sea.ref-1.png', orderSources.join(' | '))
check('第 2 页画的是结果图', orderSources[1] === '/api/glow/file/export-sea.png', orderSources.join(' | '))
check('第 3 页才是另一张的结果', orderSources[2] === '/api/glow/file/export-cat.png', orderSources.join(' | '))

// ---- ⑤ 两张都没有参考图：2 页
canvasPages.length = 0
historyWith([
  EXPORT_CAT,
  { ...EXPORT_CAT, name: 'export-hill.png', fileUrl: '/api/glow/file/export-hill.png', prompt: '山上的那张' },
])
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
barButton(tree, '全选').props.onClick()
tree = paint()
const plainBefore = blobUrls.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(plainBefore)
const plain = pdfCounts(lastBlob().blob.bytes)
check('两张都没有参考图 → 2 页', plain.pages === 2, String(plain.pages))
check('两张都没有参考图 → 2 张图', plain.images === 2, String(plain.images))

// ---- ⑥ 有一张取不到：跳过它，其余照常导出
copyReply = { status: 200, width: 1200, height: 900, fail: ['export-sea.png'] }
canvasPages.length = 0
historyWith([EXPORT_CAT, EXPORT_SEA])
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
barButton(tree, '全选').props.onClick()
tree = paint()
const partialBefore = blobUrls.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(partialBefore)
tree = paint()
check('有图取不到时其余照常导出', toastText(tree).includes('已导出 1 张'), toastText(tree))
check('提示里说清有几张没取到', toastText(tree).includes('1 张没取到'), toastText(tree))
check('提示里点了那张的名字', toastText(tree).includes('export-sea.png'), toastText(tree))
check('整批没有因此失败（文件照样给了）', blobUrls.length > partialBefore, String(blobUrls.length - partialBefore))
const partial = pdfCounts(lastBlob().blob.bytes)
check('页数相应减少（只剩取到的那一张）', partial.pages === 1, String(partial.pages))
copyReply = { status: 200, width: 1200, height: 900, fail: [] }

// ---- ⑥b 归档超过一页时，导出要读全所有页（不能只拿第一页 200 张）
replies.archived = {
  status: 200,
  body: {
    items: Array.from({ length: 250 }, (_, index) => ({
      ...EXPORT_SEA,
      name: 'arch-page-' + index + '.png',
      fileUrl: '/api/glow/file/arch-page-' + index + '.png',
      archived: true,
    })),
  },
}
historyWith([EXPORT_CAT])
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
const pageFrom = requests.length
barButton(tree, '已归档').props.onClick()
await settle()
await settle()
tree = paint()
const pageCalls = requests.slice(pageFrom).filter((url) => url.includes('/history?') && url.includes('archived=1'))
check(
  '导出切到已归档时按页读（先 offset=0，再往后翻）',
  pageCalls.some((url) => /offset=0\b/.test(url)) && pageCalls.some((url) => /offset=200\b/.test(url)),
  pageCalls.join(' | '),
)
check(
  '翻到不满一页就停（250 张只读两页，不空转）',
  pageCalls.filter((url) => /offset=200\b/.test(url)).length === 1 &&
    !pageCalls.some((url) => /offset=400\b/.test(url)),
  pageCalls.join(' | '),
)

// ---- ⑦ 切范围：已选的不丢（按名字记账），已归档的也能选中并导出
replies.archived = {
  status: 200,
  body: {
    items: [{ ...EXPORT_SEA, name: 'archived-sea.png', fileUrl: '/api/glow/file/archived-sea.png', archived: true }],
  },
}
historyWith([EXPORT_CAT])
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
checkboxesOf(tree)[0].props.onClick()
tree = paint()
check('先在未归档里勾上一张', batchText(tree).includes('已选 1 张'), batchText(tree))
const rangeFrom = requests.length
barButton(tree, '已归档').props.onClick()
await settle()
tree = paint()
check(
  '切到「已归档」请求的是 archived=1',
  requests.slice(rangeFrom).some((url) => url.includes('/history?') && url.includes('archived=1')),
  requests.slice(rangeFrom).join(' '),
)
check(
  '切范围时带上了上限',
  requests.slice(rangeFrom).some((url) => url.includes('/history?') && /limit=\d+/.test(url)),
  requests.slice(rangeFrom).join(' '),
)
check('切范围后已选的那张仍然算数', batchText(tree).includes('已选 1 张'), batchText(tree))
barButton(tree, '全部').props.onClick()
await settle()
tree = paint()
check(
  '切到「全部」请求的是 archived=all',
  requests.slice(rangeFrom).some((url) => url.includes('archived=all')),
  requests.slice(rangeFrom).join(' '),
)
barButton(tree, '已归档').props.onClick()
await settle()
tree = paint()
barButton(tree, '全选').props.onClick()
tree = paint()
check('已归档的那张也能选进来', batchText(tree).includes('已选 2 张'), batchText(tree))
const archivedBefore = blobUrls.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(archivedBefore)
tree = paint()
check('归档的那张也真的取了图', requests.includes('/api/glow/file/archived-sea.png'), requests.slice(-4).join(' '))
check('一张未归档 + 一张已归档一起导出', toastText(tree).includes('已导出 2 张'), toastText(tree))
check(
  '跨范围导出照样把参考图排在结果前一页',
  pdfCounts(lastBlob().blob.bytes).pages === 3,
  String(pdfCounts(lastBlob().blob.bytes).pages),
)

// ---- ⑧ 51 张：全选不截断，导出时按 50 张一份切成两个文件
replies.archived = { status: 200, body: { items: [] } }
const many = []
for (let index = 0; index < 51; index += 1) {
  many.push({
    ...EXPORT_CAT,
    name: 'many-' + index + '.png',
    fileUrl: '/api/glow/file/many-' + index + '.png',
    prompt: '第 ' + (index + 1) + ' 张',
    createdAt: EXPORT_CAT.createdAt + index * 1000,
  })
}
historyWith(many)
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
barButton(tree, '全选').props.onClick()
tree = paint()
check('51 张全选后是「已选 51 张」，不再截断', batchText(tree).includes('已选 51 张'), batchText(tree))
check(
  '操作条上不再有「一次最多导出 / 已选前 50 张」这类话',
  !batchText(tree).includes('一次最多') && !batchText(tree).includes('已选前'),
  batchText(tree),
)
const manyReads = requests.filter((url) => url.startsWith('/api/glow/file/many-')).length
const manyBefore = blobUrls.length
const manyDownloads = downloads.length
barButton(tree, '导出 PDF').props.onClick()
tree = paint()
check('处理期间操作条上写着「正在导出 1/2 份」', batchText(tree).includes('正在导出 1/2 份'), batchText(tree))
check('处理期间写着这一份里的第几张「第 1/50 张」', batchText(tree).includes('第 1/50 张'), batchText(tree))
check(
  '处理期间导出按钮变成「正在导出…」且不能点',
  Boolean(barButton(tree, '正在导出…')) && barButton(tree, '正在导出…').props.disabled === true,
  String(barButton(tree, '正在导出…') && barButton(tree, '正在导出…').props.disabled),
)
check(
  '处理期间范围切换也禁用',
  Boolean(barButton(tree, '全部')) && barButton(tree, '全部').props.disabled === true,
  String(barButton(tree, '全部') && barButton(tree, '全部').props.disabled),
)
await settleExport(manyBefore, 2)
tree = paint()
const manyReadCount = requests.filter((url) => url.startsWith('/api/glow/file/many-')).length - manyReads
check('51 张的图全取回来了', manyReadCount === 51, String(manyReadCount))
check('两次下载都发生了', downloads.length - manyDownloads === 2, String(downloads.length - manyDownloads))
const groupOne = fileAt(manyBefore, 0)
const groupTwo = fileAt(manyBefore, 1)
check('第一份是 50 页', groupOne.pdf.pages === 50, String(groupOne.pdf.pages))
check('第二份是剩下的 1 页', groupTwo.pdf.pages === 1, String(groupTwo.pdf.pages))
check(
  '第一份文件名带「第1组共2组-50张」',
  /^阁楼导出-\d{8}-\d{4}-第1组共2组-50张\.pdf$/.test(groupOne.name),
  groupOne.name,
)
check(
  '第二份文件名带「第2组共2组-1张」',
  /^阁楼导出-\d{8}-\d{4}-第2组共2组-1张\.pdf$/.test(groupTwo.name),
  groupTwo.name,
)
check('两份文件名用的是同一个时间戳', groupOne.name.slice(0, 18) === groupTwo.name.slice(0, 18), groupOne.name + ' / ' + groupTwo.name)
check(
  '两份各自下载自己的 blob 地址',
  groupOne.href !== '' && groupTwo.href !== '' && groupOne.href !== groupTwo.href,
  groupOne.href + ' / ' + groupTwo.href,
)
check(
  '两份都是 application/pdf',
  groupOne.type === 'application/pdf' && groupTwo.type === 'application/pdf',
  groupOne.type + ' / ' + groupTwo.type,
)
check(
  '两份的 xref 偏移量都对得上',
  pdfXrefProblem(groupOne.pdf.text) === '' && pdfXrefProblem(groupTwo.pdf.text) === '',
  pdfXrefProblem(groupOne.pdf.text) + pdfXrefProblem(groupTwo.pdf.text),
)
check(
  '两份的 /Length 都与实际字节一致',
  pdfStreamProblem(groupOne.pdf.text) === '' && pdfStreamProblem(groupTwo.pdf.text) === '',
  pdfStreamProblem(groupOne.pdf.text) + pdfStreamProblem(groupTwo.pdf.text),
)
check('结束时提示是「已导出 51 张，共 2 份」', toastText(tree).includes('已导出 51 张，共 2 份'), toastText(tree))
check('提示里没有「超出」这类话', !toastText(tree).includes('超出'), toastText(tree))
check('提示里没有「一次最多」这类话', !toastText(tree).includes('一次最多'), toastText(tree))

// ---- ⑧b 120 张：切成 50 / 50 / 20 三份，组号与总组数都对得上
const crowd = []
for (let index = 0; index < 120; index += 1) {
  crowd.push({
    ...EXPORT_CAT,
    name: 'crowd-' + index + '.png',
    fileUrl: '/api/glow/file/crowd-' + index + '.png',
  })
}
historyWith(crowd)
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
barButton(tree, '全选').props.onClick()
tree = paint()
check('120 张全选也是「已选 120 张」', batchText(tree).includes('已选 120 张'), batchText(tree))
const crowdBefore = blobUrls.length
const crowdDownloads = downloads.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(crowdBefore, 3)
const crowdFiles = [fileAt(crowdBefore, 0), fileAt(crowdBefore, 1), fileAt(crowdBefore, 2)]
check('120 张切成 3 份、三次下载', downloads.length - crowdDownloads === 3, String(downloads.length - crowdDownloads))
check(
  '三份的页数是 50 / 50 / 20',
  crowdFiles.map((file) => file.pdf.pages).join('/') === '50/50/20',
  crowdFiles.map((file) => file.pdf.pages).join('/'),
)
check(
  '三份的文件名是「第1组共3组-50张」「第2组共3组-50张」「第3组共3组-20张」',
  crowdFiles.every((file, index) =>
    new RegExp('第' + (index + 1) + '组共3组-' + [50, 50, 20][index] + '张\\.pdf$').test(file.name)),
  crowdFiles.map((file) => file.name).join(' | '),
)

// ---- ⑨ 手动一张张勾到 51 张，其中一张取不到：照样分两份，缺的影响它那一份
// 手动勾选最容易悄悄吞东西，所以这里连页数、文件名里的张数都要对得上。
copyReply = { status: 200, width: 1200, height: 900, fail: ['many-0.png'] }
historyWith(many)
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
tree = paint()
for (let index = 0; index < many.length; index += 1) {
  const box = findAll(
    tree,
    (node) => node.type === 'button' && node.props.role === 'checkbox' && node.props['aria-label'] === '选中这张',
  )[index]
  if (box) box.props.onClick()
  tree = paint()
}
check('手动勾满 51 张', batchText(tree).includes('已选 51 张'), batchText(tree))
const manualBefore = blobUrls.length
const manualDownloads = downloads.length
barButton(tree, '导出 PDF').props.onClick()
await settleExport(manualBefore, 2)
tree = paint()
const manualOne = fileAt(manualBefore, 0)
const manualTwo = fileAt(manualBefore, 1)
check('缺的那张不进 PDF：第一份 49 页', manualOne.pdf.pages === 49, String(manualOne.pdf.pages))
check('第二份照常是 1 页', manualTwo.pdf.pages === 1, String(manualTwo.pdf.pages))
check('文件名按实际进去的张数写「第1组共2组-49张」', /第1组共2组-49张\.pdf$/.test(manualOne.name), manualOne.name)
check('两份都下载了', downloads.length - manualDownloads === 2, String(downloads.length - manualDownloads))
check('提示说清导出了 50 张、共 2 份', toastText(tree).includes('已导出 50 张，共 2 份'), toastText(tree))
check(
  '提示同时说清有 1 张没取到并点了名字',
  toastText(tree).includes('1 张没取到') && toastText(tree).includes('many-0.png'),
  toastText(tree),
)
check('提示里没有「超出上限」', !toastText(tree).includes('超出'), toastText(tree))
copyReply = { status: 200, width: 1200, height: 900, fail: [] }

// ============= 新界面：文生图可选的五格模板、精修永远是直发、一张图
//
// 这一版换掉两件事：精修里的预设、处理方式、选项框、「直发」开关全部撤掉，
// 写什么发什么；精修只用一张图，再选一次是换掉而不是追加。文生图那边的
// 「按模板填」还在（默认关＝写什么发什么），两条路互不影响。

/** 文生图的「按模板填」开关，按可见文字找。 */
function templateSwitchOf(tree) {
  const box = findAll(
    tree,
    (node) => node.props.className === 'mw-switch' && textOf(node).includes('按模板填'),
  )[0]
  return box ? findAll(box, (node) => node.type === 'input')[0] : undefined
}

function toggleTemplate(tree) {
  const input = templateSwitchOf(tree)
  if (!input || typeof input.props.onChange !== 'function') return false
  input.props.onChange({ target: { checked: !input.props.checked } })
  return true
}

/** 下拉按 aria-label 找：`fieldByLabel` 只管 input / textarea。 */
function selectByLabel(tree, label) {
  return findAll(tree, (node) => node.type === 'select' && node.props['aria-label'] === label)[0]
}

/** 历史卡上的「继续改这张」：把那张图放进参考图列表。 */
async function addRefFromCard(tree, index) {
  const buttons = findAll(tree, (node) => node.type === 'button' && textOf(node) === '继续改这张')
  const button = buttons[index]
  if (!button) return false
  button.props.onClick()
  await settleRefs()
  return true
}

function lastPost(path) {
  return posts.filter((entry) => entry.url === path).pop()
}

function postCount(path) {
  return posts.filter((entry) => entry.url === path).length
}

const TEMPLATE_LABELS = ['主角', '外观', '场景', '风格', '文字']
const BANNED_WORDS = ['色调', '构图', '机位', '焦段', '色温']

/** 界面自己写的文案里不该出现的专业词。 */
function bannedWordsIn(node) {
  const words = textOf(node)
  return BANNED_WORDS.filter((word) => words.includes(word))
}

/** 选一张图那件事：文件选择框是隐藏的 input，handle 一下就是"选了这张"。 */
function fileInputOf(tree) {
  return findAll(
    tree,
    (node) => node.type === 'input' && node.props['aria-label'] === '选择要修改的图',
  )[0]
}

/** 一张假的 PNG 文件：FileReader 读得动，`<img>` 也读得出宽高。 */
function pngFile(name, width, height) {
  const bytes = pngBytes(width, height)
  return { name, type: 'image/png', size: bytes.length, bytes }
}

async function pickImage(tree, file) {
  const input = fileInputOf(tree)
  if (!input || typeof input.props.onChange !== 'function') return false
  input.props.onChange({ target: { files: [file], value: '' } })
  await settleRefs()
  return true
}

JOBS.body = { active: [], recent: [] }
replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
replies.archived = { status: 200, body: { items: [] } }
replies.favorites = { status: 200, body: { items: [] } }
copyReply = { status: 200, width: 640, height: 512, fail: [] }

// ---- 新① 文生图默认是直发：五格不出现，body 里也没有 template
tree = await mountText()
const defaultTemplateSwitch = templateSwitchOf(tree)
check(
  '文生图有一个「按模板填」开关，默认是关的（写什么发什么）',
  Boolean(defaultTemplateSwitch) && defaultTemplateSwitch.props.checked === false,
  String(defaultTemplateSwitch && defaultTemplateSwitch.props.checked),
)
check(
  '默认直发时五格一格都不出现',
  TEMPLATE_LABELS.every(
    (label) => fieldByLabel(tree, label) === undefined && selectByLabel(tree, label) === undefined,
  ),
  TEMPLATE_LABELS.filter((label) => fieldByLabel(tree, label)).join('/'),
)
check('默认直发时还是原来那个输入框', Boolean(fieldByLabel(tree, '你想画什么')))
check(
  '默认直发时界面说清「写什么就发什么」',
  textOf(tree).includes('现在写什么就发什么，不加任何模板'),
  textOf(tree).slice(0, 200),
)
const directPrompt = fieldByLabel(tree, '你想画什么')
if (directPrompt) directPrompt.props.onChange({ target: { value: '一只戴墨镜的橘猫坐在窗台上' } })
tree = paint()
press(tree, '生成图片')
await settle()
const directPost = lastPost('/api/glow/generate')
check(
  '直发提交的 body 只有 prompt，没有 template',
  Boolean(directPost) && directPost.body.prompt === '一只戴墨镜的橘猫坐在窗台上' &&
    directPost.body.template === undefined,
  JSON.stringify(directPost && directPost.body),
)

// ---- 新② 打开模板：五格出现，标签正是「主角/外观/场景/风格/文字」
tree = await mountText()
check('能打开「按模板填」', toggleTemplate(tree))
tree = paint()
const templateLabels = findAll(
  tree,
  (node) => node.props.className === 'mw-label' && TEMPLATE_LABELS.includes(textOf(node)),
).map((node) => textOf(node))
check(
  '五格的标签正是「主角/外观/场景/风格/文字」',
  templateLabels.join('/') === TEMPLATE_LABELS.join('/'),
  templateLabels.join('/'),
)
check(
  '五格各有一个输入的地方',
  TEMPLATE_LABELS.every((label) => Boolean(fieldByLabel(tree, label)) || Boolean(selectByLabel(tree, label))),
  TEMPLATE_LABELS.filter((label) => fieldByLabel(tree, label) || selectByLabel(tree, label)).join('/'),
)
check('打开模板后原来的单个输入框收起（写什么发什么不留歧义）', fieldByLabel(tree, '你想画什么') === undefined)
check(
  '主角那一格的占位是产品给的那句',
  String((fieldByLabel(tree, '主角') || { props: {} }).props.placeholder) === '比如：一位在菜市场买花的阿姨',
  String((fieldByLabel(tree, '主角') || { props: {} }).props.placeholder),
)
const moodSelect = selectByLabel(tree, '风格')
check('「风格」是下拉，不是输入框', Boolean(moodSelect) && fieldByLabel(tree, '风格') === undefined)
check(
  '风格六项，默认「默认」',
  Boolean(moodSelect) &&
    findAll(moodSelect, (node) => node.type === 'option').map(textOf).join('/') === '默认/温暖/干净/高级/复古/明亮' &&
    moodSelect.props.value === '默认',
  moodSelect ? moodSelect.props.value : 'no select',
)

// ---- 新③ 五格全空：不能提交，并给出那句提示
const generateBeforeEmpty = postCount('/api/glow/generate')
press(tree, '生成图片')
await settle()
tree = paint()
check(
  '五格全空时给出「五格任填一格即可，或者关掉模板直接写一句话」',
  textOf(tree).includes('五格任填一格即可，或者关掉模板直接写一句话'),
  textOf(tree).slice(0, 240),
)
check('五格全空时没有发出提交', postCount('/api/glow/generate') === generateBeforeEmpty, String(postCount('/api/glow/generate') - generateBeforeEmpty))

// ---- 新④ 填了主角就能提交，body 里 template.hero 正确
const heroField = fieldByLabel(tree, '主角')
if (heroField) heroField.props.onChange({ target: { value: '一位在菜市场买花的阿姨' } })
tree = paint()
press(tree, '生成图片')
await settle()
tree = paint()
const templatePost = lastPost('/api/glow/generate')
check(
  '填了主角就能提交，template.hero 是那句话',
  Boolean(templatePost) && templatePost.body.template &&
    templatePost.body.template.hero === '一位在菜市场买花的阿姨',
  JSON.stringify(templatePost && templatePost.body),
)
check('打开模板时不带 prompt', Boolean(templatePost) && templatePost.body.prompt === undefined, JSON.stringify(templatePost && templatePost.body))
check(
  '空格子进去也是空的，没有替用户编内容',
  Boolean(templatePost) && templatePost.body.template.look === '' &&
    templatePost.body.template.scene === '' && templatePost.body.template.text === '',
  JSON.stringify(templatePost && templatePost.body.template),
)
check(
  '「风格」留在默认时不额外加风格',
  Boolean(templatePost) && templatePost.body.template.mood === '',
  JSON.stringify(templatePost && templatePost.body.template),
)
// 下拉真的接着走：选「温暖」再提交一次。
const moodAgain = selectByLabel(tree, '风格')
if (moodAgain) moodAgain.props.onChange({ target: { value: '温暖' } })
tree = paint()
press(tree, '生成图片')
await settle()
const warmPost = lastPost('/api/glow/generate')
check(
  '「风格」选「温暖」时 template.mood 是「温暖」',
  Boolean(warmPost) && warmPost.body.template && warmPost.body.template.mood === '温暖',
  JSON.stringify(warmPost && warmPost.body),
)

// ---- 反向验证：把模板开关的两半都走一遍，确认上面的断言不是恒真
tree = await mountText()
toggleTemplate(tree)
tree = paint()
const flipHero = fieldByLabel(tree, '主角')
check('反向：开关打开后五格才出现（关着的时候确实没有，所以新① 不是白捡）', Boolean(flipHero))
if (flipHero) flipHero.props.onChange({ target: { value: '短暂的测试' } })
tree = paint()
toggleTemplate(tree)
tree = paint()
check(
  '反向：关掉开关后五格跟着收起',
  TEMPLATE_LABELS.every(
    (label) => fieldByLabel(tree, label) === undefined && selectByLabel(tree, label) === undefined,
  ),
  textOf(tree).slice(0, 200),
)
const flipPrompt = fieldByLabel(tree, '你想画什么')
if (flipPrompt) flipPrompt.props.onChange({ target: { value: '换成一句话写的画面' } })
tree = paint()
press(tree, '生成图片')
await settle()
const flipPost = lastPost('/api/glow/generate')
check(
  '反向：关掉模板后同一个面板改发 prompt，且不带 template',
  Boolean(flipPost) && flipPost.body.prompt === '换成一句话写的画面' &&
    flipPost.body.template === undefined,
  JSON.stringify(flipPost && flipPost.body),
)

// ---- 新⑤ 精修：一张图 + 一句话，提交体就是这两样
tree = await mountRetouch()
check('精修里有选图的位置', Boolean(fileInputOf(tree)))
check('还没有图时列表是空的（对照）', refRowCount(tree) === 0, String(refRowCount(tree)))
check('点一下就能选图（按钮写着「先选一张图」）', Boolean(buttonByText(tree, '先选一张图')))
check('选第一张图', await pickImage(tree, pngFile('first.png', 900, 600)))
tree = paint()
check('选好之后列表里有一张', refRowCount(tree) === 1, String(refRowCount(tree)))
check('提示说清选好了', toastText(tree).includes('已选好这张图'), toastText(tree))
check(
  '放进来的是一张真图片数据，不是占位',
  refThumbs(tree).length === 1 &&
    String(refThumbs(tree)[0].props.src).startsWith('data:image/png;base64,'),
  refThumbs(tree).map((thumb) => String(thumb.props.src).slice(0, 22)).join(' | '),
)
check(
  '第一次放图时输出比例跟着原图走',
  sizeLineOf(tree).includes('跟随原图'),
  sizeLineOf(tree),
)

// ---- 新⑥ 单图限制：再选一次是换掉，不是追加，也不报错
const firstSizeLine = sizeLineOf(tree)
check('再选一张竖构图', await pickImage(tree, pngFile('second.png', 800, 1200)))
tree = paint()
check('选第二张之后列表里仍然只有 1 张', refRowCount(tree) === 1, String(refRowCount(tree)))
check('提示写的是「已替换为这张图」', toastText(tree).includes('已替换为这张图'), toastText(tree))
check('替换不是报错：屏幕上没有错误红块', !findAll(tree, (node) => node.props.className === 'mw-err').length, textOf(tree).slice(0, 240))
const replacedPixels = /(\d+)×(\d+)/.exec(sizeLineOf(tree)) || []
check(
  '换掉的是真的第二张：输出尺寸跟着变成竖版',
  Number(replacedPixels[1]) > 0 && Number(replacedPixels[1]) < Number(replacedPixels[2]) &&
    sizeLineOf(tree) !== firstSizeLine,
  sizeLineOf(tree) + ' ← 原来是 ' + firstSizeLine,
)

// ---- 新⑦ 提交：body 只有一张图 + 原话 + size + seed
const retouchNote = fieldByLabel(tree, '想让这张图怎么变')
check('精修里有一个「想让这张图怎么变」的输入框', Boolean(retouchNote))
if (retouchNote) retouchNote.props.onChange({ target: { value: '背景换成海边日落，保持原来的光线和肤色' } })
tree = paint()
// 空着不能提交，要先说一句话；有话说就发出去。
const editsBeforeRetouch = postCount('/api/glow/edit')
press(tree, '开始修改')
await settle()
tree = paint()
const retouchPost = lastPost('/api/glow/edit')
check(
  '精修的提交里只有一张图',
  Boolean(retouchPost) && Array.isArray(retouchPost.body.refs) && retouchPost.body.refs.length === 1,
  JSON.stringify(retouchPost && retouchPost.body && retouchPost.body.refs && retouchPost.body.refs.length),
)
check(
  '精修的提交里，原话原样在 prompt 里',
  Boolean(retouchPost) && retouchPost.body.prompt === '背景换成海边日落，保持原来的光线和肤色',
  JSON.stringify(retouchPost && retouchPost.body && retouchPost.body.prompt),
)
check(
  '精修的提交里有 size 和 seed 两个字段位（seed 未固定时不带）',
  Boolean(retouchPost) && /^\d+x\d+$/.test(String(retouchPost.body.size)) &&
    retouchPost.body.seed === undefined,
  JSON.stringify(retouchPost && { size: retouchPost.body.size, seed: retouchPost.body.seed }),
)
check(
  '提交体里没有 presetId / variant / verbatim / roles / missing',
  Boolean(retouchPost) &&
    ['presetId', 'variant', 'verbatim', 'roles', 'missing'].every((key) => retouchPost.body[key] === undefined),
  JSON.stringify(retouchPost && Object.keys(retouchPost.body)),
)
check('精修只发了一次', postCount('/api/glow/edit') === editsBeforeRetouch + 1, String(postCount('/api/glow/edit') - editsBeforeRetouch))

// 没有图、也没有话：两样都要拦，并说清楚缺哪一样。
tree = await mountRetouch()
const noImageEdits = postCount('/api/glow/edit')
press(tree, '开始修改')
await settle()
tree = paint()
check(
  '没有图时直接拦下，并指去「写一句话出图」',
  textOf(tree).includes('先选一张图') && textOf(tree).includes('写一句话出图') &&
    postCount('/api/glow/edit') === noImageEdits,
  textOf(tree).slice(0, 240),
)
check('选一张图', await pickImage(tree, pngFile('bare.png', 800, 800)))
tree = paint()
press(tree, '开始修改')
await settle()
tree = paint()
check(
  '有图但没写怎么变时也拦下',
  textOf(tree).includes('先说想让这张图怎么变') && postCount('/api/glow/edit') === noImageEdits,
  textOf(tree).slice(0, 240),
)

// ---- 新⑧ 预览：屏幕上看到的就是发出去的那段，`<Picture 1>` 不美化
const previewNote = fieldByLabel(tree, '想让这张图怎么变')
if (previewNote) previewNote.props.onChange({ target: { value: '把 <Picture 1> 里的人放到沙滩上' } })
tree = paint()
const previewBtn = buttonByText(tree, '看看会发出去什么')
check('有「看看会发出去什么」', Boolean(previewBtn))
if (previewBtn) previewBtn.props.onClick()
tree = paint()
const codeBox = findAll(tree, (node) => String(node.props.className || '') === 'mw-code')[0]
check(
  '预览原样显示 <Picture 1>，不换成「图1」',
  Boolean(codeBox) && textOf(codeBox).includes('<Picture 1>'),
  codeBox ? textOf(codeBox) : 'no preview',
)

// ---- 新⑨ 提示词助手已经整体删掉：模板里那两个入口、那次请求、那句回话
//
// 2.1.0 把「模型替人写提示词」整个拿掉了。面板上不该再有那两个按钮，也不该
// 再向 /prompt 发任何请求——哪怕框里写着字。下面两步把「没有」钉住：
// 一个是精修面板（上面那个 tree 就停在精修里），一个是文生图面板。
const promptPostsBefore = postCount('/api/glow/prompt')
check(
  '精修里没有「帮我写成精准的修改要求」',
  !buttonByText(tree, '帮我写成精准的修改要求'),
  textOf(tree).slice(0, 200),
)
check(
  '精修里也没有助手给的那句话和确认按钮',
  !textOf(tree).includes('助手给的写法') &&
    !buttonByText(tree, '用这条（会替换现在的文字）') &&
    !buttonByText(tree, '不要'),
  textOf(tree).slice(0, 240),
)
tree = await mountText()
check(
  '文生图里没有「写不出来？帮我写详细一点」',
  !buttonByText(tree, '写不出来？帮我写详细一点') && !textOf(tree).includes('正在帮你写'),
  textOf(tree).slice(0, 240),
)
check(
  '文生图里也没有「描述里想避免的东西」这个只给助手用的输入框',
  !textOf(tree).includes('描述里想避免的东西') && !textOf(tree).includes('想避免'),
  textOf(tree).slice(0, 240),
)
check(
  '两块面板都没有向 /prompt 发过请求',
  postCount('/api/glow/prompt') === promptPostsBefore,
  String(postCount('/api/glow/prompt') - promptPostsBefore),
)

// ---- 新⑩ 界面文字扫描：精修面板的自写文案里没有专业词
tree = await mountRetouch()
await pickImage(tree, pngFile('scan.png', 640, 480))
tree = paint()
check('扫描：精修面板', bannedWordsIn(tree).length === 0, bannedWordsIn(tree).join('/'))
check(
  '精修里也不再出现「只参考构图与机位」「当作新背景」这类说法',
  !['只参考构图与机位', '只参考色调', '当作新背景', '当作新衣服', '只参考局部细节'].some((word) =>
    textOf(tree).includes(word)),
  textOf(tree).slice(0, 320),
)

// ---- 新⑪ 常用提示词的位置：下拉在输入框上方，「存为常用」在输入框下方
replies.favorites = {
  status: 200,
  body: { items: [{ id: 'f1', title: '海边日落', text: '背景换成海边日落' }] },
}
tree = await mountRetouch()
const retouchText = fieldsText(tree)
check(
  '精修里下拉排在输入框上方',
  retouchText.indexOf('选一条常用提示词…') >= 0 &&
    retouchText.indexOf('选一条常用提示词…') < retouchText.indexOf('想让这张图怎么变'),
  String(retouchText.indexOf('选一条常用提示词…')) + ' / ' + String(retouchText.indexOf('想让这张图怎么变')),
)
check(
  '「存为常用」排在输入框下方（先写、再存）',
  retouchText.indexOf('想让这张图怎么变') < retouchText.indexOf('把上面这句存为常用'),
  String(retouchText.indexOf('想让这张图怎么变')) + ' / ' + String(retouchText.indexOf('把上面这句存为常用')),
)
check('输出尺寸排在常用提示词之后', retouchText.indexOf('输出尺寸') > retouchText.indexOf('常用提示词'))
check('「管理常用提示词」也在常用提示词这一段里', retouchText.indexOf('管理常用提示词') > 0)

// ---- 回到顶部：结果栏滚下去才浮出来，点一下回到顶部
tree = await mount()
check('在顶部时不显示「回到顶部」', !textOf(tree).includes('回到顶部'))
const resultsNode = findAll(tree, (node) => String(node.props.className || '') === 'mw-results')[0]
check('结果栏挂了滚动回调', Boolean(resultsNode) && typeof resultsNode.props.onScroll === 'function')
if (resultsNode) resultsNode.props.onScroll({ currentTarget: { scrollTop: 900 } })
tree = paint()
const backTop = buttonByText(tree, '↑ 回到顶部')
check('滚下去以后浮出「回到顶部」', Boolean(backTop))
const realQuery2 = document.querySelector
let scrollSpy2 = { scrollTop: 900 }
document.querySelector = (selector) => (selector === '.mw-results' ? scrollSpy2 : null)
if (backTop) backTop.props.onClick()
tree = paint()
check('点「回到顶部」把结果栏滚回 0', scrollSpy2.scrollTop === 0, String(scrollSpy2.scrollTop))
check('点完按钮自己收起', !textOf(tree).includes('回到顶部'))
document.querySelector = realQuery2

// ---- 尺寸表：3:4 的高清档是 1440×1920（产品指定），其余比例不变
tree = await mount()
pressScenario(tree, '写一句话出图')
tree = paint()
const sizeLineBtn = findAll(tree, (node) => String(node.props.className || '') === 'mw-sizeline')[0]
check('尺寸摘要那行能点开', Boolean(sizeLineBtn))
if (sizeLineBtn) sizeLineBtn.props.onClick()
tree = paint()
const clickChip = (label) => {
  const chip = findAll(
    tree,
    (node) => node.type === 'button' && String(node.props.className || '').includes('mw-chip') &&
      textOf(node).replace('✓ ', '') === label,
  )[0]
  if (chip) chip.props.onClick()
  return Boolean(chip)
}
check('点 3:4', clickChip('3:4'))
tree = paint()
check('点 高清', clickChip('高清'))
tree = paint()
check('3:4 高清档是 1440×1920', sizeLineOf(tree).includes('1440×1920'), sizeLineOf(tree))
press(tree, '完成')
tree = paint()
const textBox3to4 = fieldByLabel(tree, '你想画什么')
if (textBox3to4) textBox3to4.props.onChange({ target: { value: '一张竖版人像' } })
tree = paint()
press(tree, '生成图片')
await settle()
const posted3to4 = lastPost('/api/glow/generate')
check(
  '提交体里的 size 也是 1440x1920',
  Boolean(posted3to4) && posted3to4.body.size === '1440x1920',
  JSON.stringify(posted3to4 && posted3to4.body && posted3to4.body.size),
)
// ---- 归档箱：两栏页签接管原来的折叠区，条数写在页签上
const archiveMany = Array.from({ length: 10 }, (_, index) => ({
  name: 'arch-' + index + '.png',
  mode: 'text2image',
  prompt: '归档的第 ' + (index + 1) + ' 张',
  size: '1024x1024',
  fileUrl: '/api/glow/file/arch-' + index + '.png',
  archived: true,
}))
replies.history = { status: 200, body: { items: [], counts: { archived: 10 } } }
replies.archived = { status: 200, body: { items: archiveMany } }
tree = await mount()
check('归档箱页签上写着条数', textOf(tree).includes('归档箱（10）'), textOf(tree).slice(0, 120))
check('默认停在「我的作品」，归档卡片不出现', rowsOf(tree, 'mw-card').length === 0, String(rowsOf(tree, 'mw-card').length))
check(
  '页签上的数字与归档条数一致',
  replies.archived.body.items.length === 10 && textOf(tree).includes('归档箱（10）'),
  'items=' + replies.archived.body.items.length,
)
press(tree, '归档箱（10）')
await settle()
tree = paint()
check('切到归档箱后 10 张卡片都在', rowsOf(tree, 'mw-card').length === 10, String(rowsOf(tree, 'mw-card').length))
const tenTab = findAll(
  tree,
  (node) => node.type === 'button' && node.props.role === 'tab' && textOf(node) === '归档箱（10）',
)[0]
check(
  '归档箱页签此时是选中的',
  Boolean(tenTab) && tenTab.props['aria-selected'] === true,
  JSON.stringify(tenTab && tenTab.props['aria-selected']),
)
// 两栏之后没有「回到顶部」「收起归档」浮按钮：换页签本身就从顶部看起。
check('没有归档浮按钮工具条', rowsOf(tree, 'mw-floatbar').length === 0)
check('没有「收起归档」这个动作', !buttonByText(tree, '收起归档') && !textOf(tree).includes('收起归档'))

// 换栏从顶部看起：和原来「回到顶部」等价的新口径
const realQuery = document.querySelector
let scrollSpy = { scrollTop: 900 }
document.querySelector = (selector) => (selector === '.mw-results' ? scrollSpy : null)
check('点「我的作品」切回作品栏', press(tree, '我的作品'))
tree = paint()
check('切回时这一栏滚回 0', scrollSpy.scrollTop === 0, String(scrollSpy.scrollTop))
document.querySelector = realQuery
check('切回作品页签后归档卡片不再显示', rowsOf(tree, 'mw-card').length === 0, String(rowsOf(tree, 'mw-card').length))
check('切回后页签仍写着 10', textOf(tree).includes('归档箱（10）'))

// 条目不多时，页签的数字跟着服务端下发的条数走
replies.history = { status: 200, body: { items: [], counts: { archived: 3 } } }
replies.archived = { status: 200, body: { items: archiveMany.slice(0, 3) } }
tree = await mount()
check('归档箱只有 3 张时页签写 3', textOf(tree).includes('归档箱（3）'), textOf(tree).slice(0, 120))
press(tree, '归档箱（3）')
await settle()
tree = paint()
check('切过去正好 3 张卡片', rowsOf(tree, 'mw-card').length === 3, String(rowsOf(tree, 'mw-card').length))

// ---- 归档箱分页：超过一页（200 张）时，标签写着的 N 张必须真的都读得到
/**
 * 用户报的现象：「当前『归档箱』的图片好像未能显示全部，存在部分遗漏。」
 *
 * 宿主以前一次只给 200 张（第 201 张起被丢掉），而页签写的是全量条数：归档 250
 * 张时，标签写 250、屏幕上只有 200，剩下那 50 张没有任何入口。修法是两端一起
 * 分页：宿主认 offset，面板按页读、追加在已有卡片后面。
 *
 * 这一节把面板这一半钉住：第一页 200 张、底下有「加载更多」、点一下追加而不是
 * 替换、读的过程中按钮禁用并写「读取中…」、读到底按钮消失、「已显示 X / 共 N 张」
 * 跟着变、切页签与移出归档之后都回到第一页重读。
 */
const ARCHIVE_TOTAL = 250
const archivedMany = Array.from({ length: ARCHIVE_TOTAL }, (_, index) => ({
  name: 'page-' + index + '.png',
  mode: 'text2image',
  prompt: '归档分页的第 ' + (index + 1) + ' 张',
  size: '1024x1024',
  fileUrl: '/api/glow/file/page-' + index + '.png',
  archived: true,
}))
replies.history = { status: 200, body: { items: [], counts: { archived: ARCHIVE_TOTAL } } }
replies.archived = { status: 200, body: { items: archivedMany, counts: { archived: ARCHIVE_TOTAL } } }
/** 归档卡片上露出来的那张图的名字（卡片本身不写字，图上的 alt 就是它）。 */
const cardAlts = () =>
  findAll(tree, (node) => node.type === 'img' && String(node.props.alt || '').startsWith('归档分页的第'))
    .map((node) => String(node.props.alt))
tree = await mount()
check(
  '归档超过一页时，页签上写的仍是全量条数',
  textOf(tree).includes('归档箱（250）'),
  textOf(tree).slice(0, 140),
)
const pageOneFrom = requests.length
check('切到归档箱', press(tree, '归档箱（250）'))
await settle()
tree = paint()
check('第一页正好读到 200 张', rowsOf(tree, 'mw-card').length === 200, String(rowsOf(tree, 'mw-card').length))
check(
  '第一页请求问的是 offset=0',
  requests.slice(pageOneFrom).some((url) => url.includes('archived=1') && url.includes('offset=0')),
  requests.slice(pageOneFrom).join(' '),
)
/** 网格上方那行「已显示 X / 共 N 张」自己的字。 */
const archiveCountLineText = () => {
  const node = rowsOf(tree, 'mw-archcount')[0]
  return node ? textOf(node) : ''
}
check(
  '页面上写清「已显示 200 / 共 250 张」',
  archiveCountLineText() === '已显示 200 / 共 250 张',
  archiveCountLineText(),
)
const moreButton = buttonByText(tree, '加载更多')
check('底下给了一个「加载更多」', Boolean(moreButton), textOf(tree).slice(-200))

// 点下去，先看「读的过程中」那一眼：禁用 + 「读取中…」。
const pageTwoFrom = requests.length
if (moreButton) moreButton.props.onClick()
tree = paint()
const busyMore = findAll(tree, (node) => node.type === 'button' && textOf(node) === '读取中…')[0]
check(
  '读取下一页时按钮写着「读取中…」',
  Boolean(busyMore),
  textOf(tree).slice(-200),
)
check('读取下一页时按钮点不动', Boolean(busyMore) && busyMore.props.disabled === true, String(busyMore && busyMore.props.disabled))
await settle()
tree = paint()
check(
  '下一页的请求带的是 offset=200',
  requests.slice(pageTwoFrom).some((url) => url.includes('archived=1') && url.includes('offset=200')),
  requests.slice(pageTwoFrom).join(' '),
)
check(
  '读回来的是追加，不是替换（200 + 50 = 250 张）',
  rowsOf(tree, 'mw-card').length === 250,
  String(rowsOf(tree, 'mw-card').length),
)
check(
  '第一页的第一张还在（说明新的一页加在后面）',
  cardAlts().includes('归档分页的第 1 张'),
  cardAlts().slice(0, 2).join(' / '),
)
check(
  '第二页的第一张也进来了',
  cardAlts().includes('归档分页的第 201 张'),
  cardAlts().slice(-2).join(' / '),
)
check(
  '最后一页的最后一张也出现了',
  cardAlts().includes('归档分页的第 250 张'),
  cardAlts().slice(-2).join(' / '),
)
check(
  '读完写着「已显示 250 / 共 250 张」',
  archiveCountLineText() === '已显示 250 / 共 250 张',
  archiveCountLineText(),
)
check(
  '读完的结果由面板那一条播报说出来（不另挂 live region）',
  toastText(tree).includes('归档都读完了'),
  toastText(tree),
)
check(
  '读完之后「加载更多」消失',
  !findAll(tree, (node) => node.type === 'button' && textOf(node).startsWith('加载更多')).length,
  textOf(tree).slice(-200),
)

// 切走再切回来：重新从第一页拉，不把上一次读过的几页留着
// （新归档 / 新移出的条目会跟着错位）。
const backToArchiveFrom = requests.length
check('切回「我的作品」', press(tree, '我的作品'))
tree = paint()
check('切回后归档卡片不再显示', rowsOf(tree, 'mw-card').length === 0, String(rowsOf(tree, 'mw-card').length))
check('再切到归档箱', press(tree, '归档箱（250）'))
await settle()
tree = paint()
check(
  '切回来只渲染第一页 200 张（旧的多页不接着用）',
  rowsOf(tree, 'mw-card').length === 200,
  String(rowsOf(tree, 'mw-card').length),
)
check(
  '切回来问的还是第一页',
  requests.slice(backToArchiveFrom).some((url) => url.includes('archived=1') && url.includes('offset=0')),
  requests.slice(backToArchiveFrom).join(' '),
)
check(
  '切回来之后「加载更多」又出现了（还能继续往下读）',
  Boolean(buttonByText(tree, '加载更多')),
  textOf(tree).slice(-200),
)

// 移出归档之后同样回到第一页：那张图已经不在归档里，旧分页的偏移量就错位了。
const unarchiveFrom = requests.length
check('点第一张的「移出归档」', press(tree, '移出归档'))
await settle()
tree = paint()
check(
  '移出归档后重新从第一页读',
  requests.slice(unarchiveFrom).some((url) => url.includes('archived=1') && url.includes('offset=0')),
  requests.slice(unarchiveFrom).join(' '),
)
check(
  '移出归档后屏幕上仍是完整的第一页',
  rowsOf(tree, 'mw-card').length === 200,
  String(rowsOf(tree, 'mw-card').length),
)

// ------------------------------- 配置搬家：导出、预览、二次确认、真的导入

/**
 * 这一节从设置对话框里驱动：配置搬家的入口就在现有设置项下面。
 * 文件选择框在这里是一个真实节点（`type=file`），所以「选一个文件」就是把
 * 一份文本交给它的 onchange —— 和浏览器里选文件之后的路径完全一样。
 */
const importPosts = () => posts.filter((entry) => entry.url === '/api/glow/config/import')
const exportRequests = () => requests.filter((url) => url === '/api/glow/config/export')

function configInputOf(tree) {
  return findAll(
    tree,
    (node) => node.type === 'input' && node.props.type === 'file' && node.props.accept === 'application/json,.json',
  )[0]
}

/** 选好的文件：名字 + 读出文本的异步方法，和 File 一样。 */
function pickedFile(name, text) {
  return { name, text: async () => text }
}

/** 把一份文件交给选择框；返回是否交出去了。 */
function pickConfigFile(tree, file) {
  const input = configInputOf(tree)
  if (!input || typeof input.props.onChange !== 'function') return false
  input.props.onChange({ target: { files: [file], value: '' } })
  return true
}

/** 导出之后浏览器拿到的那份文件，按 UTF-8 读回来。 */
function lastDownloadText() {
  const entry = blobUrls[blobUrls.length - 1]
  return entry ? Buffer.from(entry.blob.bytes).toString('utf8') : ''
}

replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
replies.favorites = { status: 200, body: { items: [] } }
JOBS.body = { active: [], recent: [] }

let cfgTree = await mount()
check('顶栏有设置入口（齿轮）', pressByLabel(cfgTree, '设置'))
cfgTree = paint()
const settingsDialogNode = dialogOf(cfgTree, 'glow-settings-title')
check('设置对话框打开了', Boolean(settingsDialogNode))
const settingsText = settingsDialogNode ? textOf(settingsDialogNode) : ''
check('设置里还是那几项现有设置', settingsText.includes('保留参考图副本'), settingsText.slice(0, 80))
// 2.1.0 删掉了「模型替人写提示词」那一组：设置面板里不该再有它的地址和模型名。
check(
  '设置面板里没有「提示词服务地址」和「模型名」',
  !settingsText.includes('提示词服务地址') && !settingsText.includes('模型名'),
  settingsText.slice(0, 240),
)
check(
  '设置里也没有「想避免的东西」这类只给助手用的项',
  !settingsText.includes('想避免') && !settingsText.includes('写作助手'),
  settingsText.slice(0, 240),
)
// 存下去的那一份（POST /settings 的正文）也不该带着那三个键：面板里删了、
// 请求里还在，等于设置文件又被写回去一次。
const settingsPostsBefore = postCount('/api/glow/settings')
const saveSettingsBtn = buttonByText(settingsDialogNode, '保存并生效')
check('有「保存并生效」', Boolean(saveSettingsBtn))
if (saveSettingsBtn) saveSettingsBtn.props.onClick()
await settle()
cfgTree = paint()
const savedSettings = lastPost('/api/glow/settings')
check(
  '保存设置时发出去的正文里没有 LLM 三项',
  postCount('/api/glow/settings') === settingsPostsBefore + 1 &&
    Boolean(savedSettings) &&
    !('llmBaseUrl' in savedSettings.body) &&
    !('llmModel' in savedSettings.body) &&
    !('llmTimeoutMs' in savedSettings.body),
  JSON.stringify(savedSettings && savedSettings.body),
)
check(
  '保存的正文就是面板上那 8 项（按白名单长度，不写死数字）',
  Boolean(savedSettings) &&
    Object.keys(savedSettings.body).length === SETTING_KEYS.length &&
    Object.keys(savedSettings.body).sort().join(',') === SETTING_KEYS.slice().sort().join(','),
  JSON.stringify({
    got: savedSettings && Object.keys(savedSettings.body).sort(),
    want: SETTING_KEYS.slice().sort(),
  }),
)
check(
  '「配置」区块在现有设置项之后、重新检查服务之前',
  settingsText.includes('导出配置文件') &&
    settingsText.indexOf('保留参考图副本') < settingsText.indexOf('导出配置文件') &&
    settingsText.indexOf('导出配置文件') < settingsText.indexOf('重新检查服务'),
  settingsText.slice(0, 200),
)
const exportButton = buttonByText(settingsDialogNode, '导出配置文件')
const importButton = buttonByText(settingsDialogNode, '从文件导入')
check('有「导出配置文件」按钮', Boolean(exportButton))
check('有「从文件导入」按钮', Boolean(importButton))
check('两个按钮都带 aria-label', Boolean(exportButton && exportButton.props['aria-label']) && Boolean(importButton && importButton.props['aria-label']))
const configInput = configInputOf(settingsDialogNode)
check('文件选择是 accept=application/json,.json 的 input', Boolean(configInput))
check(
  '文件选择带 aria-label',
  Boolean(configInput) && configInput.props['aria-label'] === '选择配置文件',
  String(configInput && configInput.props['aria-label']),
)

// ---- 导出：拉 /config/export，用 <a download> 存成 glow-config-时间戳.json
const exportBefore = exportRequests().length
const downloadsBefore = downloads.length
if (exportButton) exportButton.props.onClick()
await settle()
cfgTree = paint()
check('导出请求打到了 /api/glow/config/export', exportRequests().length === exportBefore + 1, String(exportRequests().length - exportBefore))
check('导出多了一次下载', downloads.length === downloadsBefore + 1, String(downloads.length - downloadsBefore))
const exportDownload = downloads[downloads.length - 1] || {}
check(
  '导出的文件名是 glow-config-YYYYMMDD-HHmm.json',
  /^glow-config-\d{8}-\d{4}\.json$/.test(String(exportDownload.download)),
  String(exportDownload.download),
)
const exportedText = lastDownloadText()
check('导出的文件是两空格缩进', exportedText.startsWith('{\n  "format": "glow-config"'), exportedText.slice(0, 40))
check(
  '导出的文件带着 8 项设置（含两个服务）',
  exportedText.includes('"settings": {') &&
    exportedText.includes('"imageBaseUrl": "http://100.99.63.62:9742"') &&
    exportedText.includes('"imageProvider": "h3"') &&
    exportedText.includes('"imageQwenBaseUrl": "http://127.0.0.1:9745"') &&
    exportedText.includes('"keepReferenceCopies": true'),
  exportedText.slice(0, 200),
)
check(
  '导出的文件里没有 LLM 三项',
  !exportedText.includes('llmBaseUrl') && !exportedText.includes('llmModel') && !exportedText.includes('llmTimeoutMs'),
  exportedText.slice(0, 200),
)
check('导出的文件带着常用提示词', exportedText.includes('"favorites": ['), exportedText.slice(-120))
check('导出后提示「已导出配置文件」', toastText(cfgTree).includes('已导出配置文件'), toastText(cfgTree))

// ---- 选文件：先读进来看，不动任何东西
const importPostsBefore = importPosts().length
check('文件选择框接了 onchange', pickConfigFile(cfgTree, pickedFile('glow-config-20261203-1905.json', JSON.stringify(CONFIG_EXPORT.body))))
await settle()
cfgTree = paint()
check('选好文件后出现预览', textOf(cfgTree).includes('要导入的文件：glow-config-20261203-1905.json'), textOf(cfgTree).slice(0, 200))
check('预览写了导出时间', textOf(cfgTree).includes('导出时间：2026-12-'), textOf(cfgTree).slice(0, 240))
check('预览写了队列服务地址', textOf(cfgTree).includes('队列服务地址：http://100.99.63.62:9742'))
check('预览写了模型服务地址（回滚用）', textOf(cfgTree).includes('模型服务地址（回滚用）：http://100.99.63.62:9741'))
check(
  '预览里不再有提示词服务地址与模型名（这两项已经不存在）',
  !textOf(cfgTree).includes('提示词服务地址') && !textOf(cfgTree).includes('模型名：'),
  textOf(cfgTree).slice(0, 240),
)
check('预览写了常用提示词几条', textOf(cfgTree).includes('常用提示词：2 条'))
check('只是预览，还没有发导入请求', importPosts().length === importPostsBefore, String(importPosts().length - importPostsBefore))

// ---- 确认覆盖：先弹二次确认，点下去才写
const confirmCover = buttonByText(cfgTree, '确认覆盖')
check('预览上有「确认覆盖」', Boolean(confirmCover))
if (confirmCover) confirmCover.props.onClick()
cfgTree = paint()
check('点「确认覆盖」还没有发导入请求', importPosts().length === importPostsBefore, String(importPosts().length - importPostsBefore))
check(
  '二次确认写明会覆盖本机 8 项配置与 2 条常用提示词',
  textOf(cfgTree).includes('会覆盖本机 ' + SETTING_KEYS.length + ' 项配置与 2 条常用提示词'),
  textOf(cfgTree).slice(0, 320),
)
const importDialog = dialogOf(cfgTree, 'glow-config-import-title')
const importButtons = importDialog ? findAll(importDialog, (node) => node.type === 'button') : []
const importTitle = importDialog ? findAll(importDialog, (node) => node.type === 'h1')[0] : undefined
check('二次确认的标题挂在对话框上', textOf(importTitle).includes('要用这份文件覆盖本机配置吗'), textOf(importTitle))
check(
  '两个按钮是「不导入」和「覆盖本机配置」，安全那个在前',
  importButtons.length === 2 &&
    textOf(importButtons[0]) === '不导入' &&
    textOf(importButtons[1]) === '覆盖本机配置',
  importButtons.map(textOf).join('/'),
)
if (importButtons[0]) importButtons[0].props.onClick()
cfgTree = paint()
check('点「不导入」仍然没有发请求', importPosts().length === importPostsBefore)
check('点「不导入」确认对话框关掉', !textOf(cfgTree).includes('会覆盖本机 ' + SETTING_KEYS.length + ' 项配置'), textOf(cfgTree).slice(0, 260))
check('点「不导入」预览还在，可以再想一次', textOf(cfgTree).includes('要导入的文件：'))

const settingsReadsBefore = requests.filter((url) => url === '/api/glow/settings').length
const favoritesReadsBefore = requests.filter((url) => url === '/api/glow/favorites').length
const confirmCoverAgain = buttonByText(cfgTree, '确认覆盖')
if (confirmCoverAgain) confirmCoverAgain.props.onClick()
cfgTree = paint()
const importDialogAgain = dialogOf(cfgTree, 'glow-config-import-title')
const realConfirm = importDialogAgain
  ? findAll(importDialogAgain, (node) => node.type === 'button' && textOf(node) === '覆盖本机配置')[0]
  : null
check('二次确认可以再打开一次', Boolean(realConfirm))
if (realConfirm) realConfirm.props.onClick()
await settle()
cfgTree = paint()
const importPost = importPosts()[importPosts().length - 1]
check('点「覆盖本机配置」才真的发导入请求', importPosts().length === importPostsBefore + 1, String(importPosts().length - importPostsBefore))
check(
  '发出去的就是文件里那份内容',
  Boolean(importPost) &&
    importPost.body.format === 'glow-config' &&
    importPost.body.settings.imageBaseUrl === 'http://100.99.63.62:9742' &&
    importPost.body.favorites.length === 2,
  JSON.stringify(importPost && importPost.body && { format: importPost.body.format, favorites: importPost.body.favorites.length }),
)
check(
  '导入成功后重新读了设置',
  requests.filter((url) => url === '/api/glow/settings').length === settingsReadsBefore + 1,
  String(requests.filter((url) => url === '/api/glow/settings').length - settingsReadsBefore),
)
check(
  '导入成功后重新读了常用提示词',
  requests.filter((url) => url === '/api/glow/favorites').length === favoritesReadsBefore + 1,
  String(requests.filter((url) => url === '/api/glow/favorites').length - favoritesReadsBefore),
)
check('导入成功后提示「配置已导入」', toastText(cfgTree).includes('配置已导入'), toastText(cfgTree))
check('导入成功后预览收起来', !textOf(cfgTree).includes('要导入的文件：'), textOf(cfgTree).slice(0, 200))

// ---- 超上限：确认框只说「会进来多少」，丢掉的那几条写在下面
// 文件里 13 条、上限 10 条，所以二次确认要先说 10 条（而不是 13 条），再补一行说明
// 有 3 条不会进来——让人自己减一遍正是这一条要修掉的毛病。
const MANY_CONFIG = {
  ...CONFIG_EXPORT.body,
  favorites: Array.from({ length: 13 }, (_, index) => ({
    title: '第' + (index + 1) + '条',
    text: '第' + (index + 1) + '条原话',
    mode: 'text2image',
  })),
}
CONFIG_IMPORT = {
  status: 200,
  body: { ok: true, settings: CONFIG_EXPORT.body.settings, favorites: { count: 10, truncated: 3 } },
}
pickConfigFile(cfgTree, pickedFile('glow-config-很多条.json', JSON.stringify(MANY_CONFIG)))
await settle()
cfgTree = paint()
check('预览照实说文件里有 13 条', textOf(cfgTree).includes('常用提示词：13 条'), textOf(cfgTree).slice(0, 260))
const coverMany = buttonByText(cfgTree, '确认覆盖')
if (coverMany) coverMany.props.onClick()
cfgTree = paint()
check(
  '二次确认说的是会进来的 10 条，不是文件里的 13 条',
  textOf(cfgTree).includes('会覆盖本机 ' + SETTING_KEYS.length + ' 项配置与 10 条常用提示词'),
  textOf(cfgTree).slice(0, 340),
)
check(
  '二次确认没有先报 13 条',
  !textOf(cfgTree).includes('与 13 条常用提示词'),
  textOf(cfgTree).slice(0, 340),
)
const dialogMany = dialogOf(cfgTree, 'glow-config-import-title')
check(
  '下面一行写明丢掉了几条',
  Boolean(dialogMany) && textOf(dialogMany).includes('还有 3 条超过 10 条上限，不会进来'),
  textOf(dialogMany),
)
const confirmMany = dialogMany
  ? findAll(dialogMany, (node) => node.type === 'button' && textOf(node) === '覆盖本机配置')[0]
  : null
if (confirmMany) confirmMany.props.onClick()
await settle()
cfgTree = paint()
check('被截断时面板说明有几条没进来', textOf(cfgTree).includes('3 条没有进来'), textOf(cfgTree).slice(0, 320))

// ---- 坏文件：中文错误写在面板里，一个请求都不发
const badImportsBefore = importPosts().length
pickConfigFile(cfgTree, pickedFile('不是配置.json', '这不是 json'))
await settle()
cfgTree = paint()
check('不是 JSON 的文件在面板里说明白', textOf(cfgTree).includes('内容不是合法的 JSON'), textOf(cfgTree).slice(0, 260))
check('坏文件没有发导入请求', importPosts().length === badImportsBefore)

pickConfigFile(cfgTree, pickedFile('别人的.json', JSON.stringify({ format: 'glow-theme', version: 1, settings: {} })))
await settle()
cfgTree = paint()
check('format 不对的文件在面板里说明白', textOf(cfgTree).includes('不是阁楼的配置文件'), textOf(cfgTree).slice(0, 260))
check('format 不对时同样没有发请求', importPosts().length === badImportsBefore)

pickConfigFile(cfgTree, pickedFile('新版本.json', JSON.stringify({ format: 'glow-config', version: 2, settings: {} })))
await settle()
cfgTree = paint()
check(
  '更新版本的文件在面板里说明白',
  textOf(cfgTree).includes('这份文件来自更新的版本'),
  textOf(cfgTree).slice(0, 260),
)
check('版本不对时也没有发请求', importPosts().length === badImportsBefore)

// 服务端拒绝时，那句话也要落在面板里，而不是消失。
CONFIG_IMPORT = {
  status: 400,
  body: { error: '设置项 imageBaseUrl（队列服务地址）：服务地址不合法：nope' },
}
pickConfigFile(cfgTree, pickedFile('地址坏了.json', JSON.stringify(CONFIG_EXPORT.body)))
await settle()
cfgTree = paint()
const coverBad = buttonByText(cfgTree, '确认覆盖')
if (coverBad) coverBad.props.onClick()
cfgTree = paint()
const dialogBad = dialogOf(cfgTree, 'glow-config-import-title')
const confirmBad = dialogBad
  ? findAll(dialogBad, (node) => node.type === 'button' && textOf(node) === '覆盖本机配置')[0]
  : null
if (confirmBad) confirmBad.props.onClick()
await settle()
cfgTree = paint()
check(
  '服务端拒绝时把原话写在面板里',
  textOf(cfgTree).includes('设置项 imageBaseUrl（队列服务地址）：服务地址不合法：nope'),
  textOf(cfgTree).slice(0, 320),
)
CONFIG_IMPORT = {
  status: 200,
  body: { ok: true, settings: CONFIG_EXPORT.body.settings, favorites: { count: 2, truncated: 0 } },
}

// ---------------------------------------------- 图像服务：两个服务、两套队列
//
// 这一段管的是"一台还是两台"。宿主按 capabilities 同时报两个服务（h3 / qwen）和
// 两套队列（queues），界面要能选、能当场切、切完上限跟着换、两套队列同屏看得见，
// 并且把这次选择**写回设置**（不存 localStorage）。Qwen 只走队列、只报用时与排队
// 位次，`percent` 是 null——null 不是 0，写成 0% 就是在说"没动"。
//
// 每一条都写明"把行为改回去哪条会红"，改回去跑一遍就知道断言不是空的。

/** 服务选择用的胶囊（选中时文字前面带 ✓）。 */
function chipOf(tree, label) {
  return findAll(
    tree,
    (node) => node.type === 'button' &&
      String(node.props.className || '').includes('mw-chip') &&
      textOf(node).replace(/^✓\s*/, '') === label,
  )[0]
}

/**
 * 工作台里那一行服务选择（`.mw-provider`）。设置对话框里也有一组同名的胶囊，
 * 所以查工作台时必须圈在这一行里——否则"工作台有没有服务选择"会被对话框里的
 * 那两个胶囊冒充过去，断言就成了空的。
 */
function providerRowOf(tree) {
  return findAll(tree, (node) => String(node.props.className || '').includes('mw-provider'))[0]
}

function providerChipOf(tree, label) {
  const row = providerRowOf(tree)
  return row ? chipOf(row, label) : undefined
}

/** 顶栏胶囊（任务 / 两套队列 / 连接），按整段文字找。 */
function pillOf(tree, label) {
  return findAll(
    tree,
    (node) => node.type === 'button' &&
      String(node.props.className || '').includes('mw-pill') &&
      textOf(node) === label,
  )[0]
}

/** 找不到也不炸：让后面几条断言都能把自己的名字报出来。 */
function propsOf(node) {
  return (node && node.props) || {}
}

/** 「一次出几张」那组胶囊现在给了哪几个选项（去掉选中态的 ✓）。 */
function batchLabels(tree) {
  const group = findAll(
    tree,
    (node) => node.props.role === 'group' && node.props['aria-label'] === '一次出几张',
  )[0]
  if (!group) return []
  return findAll(group, (node) => node.type === 'button').map((node) => textOf(node).replace(/^✓\s*/, ''))
}

/** 任务行里那根 <progress>。 */
function progressOf(tree) {
  return findAll(tree, (node) => node.type === 'progress')[0]
}

const settingsPosts = () => posts.filter((entry) => entry.url === '/api/glow/settings')

// ---- ① 选择器渲染与切换：两个服务都在，点一下换过去，并且写回设置
JOBS.body = { active: [], recent: [] }
replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
replies.favorites = { status: 200, body: { items: [] } }
CAPABILITIES.body.queues.qwen.queued = 2
CAPABILITIES.body.queues.qwen.running = 1

let provTree = await mountText()
check(
  '工作台里有服务选择，两个服务都在（H3-Image / Qwen-Image-2.1）',
  Boolean(providerChipOf(provTree, 'H3-Image')) && Boolean(providerChipOf(provTree, 'Qwen-Image-2.1')),
  textOf(provTree).slice(0, 160),
)
// 改回去：把 providerRow 从布局里去掉，这条就红。
check(
  '默认选中设置里那一个（H3），选中态在 aria-pressed 上，不只靠颜色',
  Boolean(providerChipOf(provTree, 'H3-Image')) &&
    providerChipOf(provTree, 'H3-Image').props['aria-pressed'] === true &&
    providerChipOf(provTree, 'Qwen-Image-2.1').props['aria-pressed'] === false,
  JSON.stringify([
    providerChipOf(provTree, 'H3-Image') && providerChipOf(provTree, 'H3-Image').props['aria-pressed'],
    providerChipOf(provTree, 'Qwen-Image-2.1') && providerChipOf(provTree, 'Qwen-Image-2.1').props['aria-pressed'],
  ]),
)

const settingsPostsBeforePick = settingsPosts().length
const qwenChipInWorkbench = providerChipOf(provTree, 'Qwen-Image-2.1')
if (qwenChipInWorkbench) qwenChipInWorkbench.props.onClick()
await settle()
provTree = paint()
check(
  '点一下就切到 Qwen（选中态跟着走）',
  propsOf(providerChipOf(provTree, 'Qwen-Image-2.1'))['aria-pressed'] === true &&
    propsOf(providerChipOf(provTree, 'H3-Image'))['aria-pressed'] === false,
  textOf(provTree).slice(0, 160),
)
// 改回去：只 setProviderChoice 不 persistProvider，这条就红。
check(
  '切换写回了设置（POST /settings 带 imageProvider=qwen），不是只存在浏览器里',
  settingsPosts().length === settingsPostsBeforePick + 1 &&
    Boolean(lastPost('/api/glow/settings')) &&
    lastPost('/api/glow/settings').body.imageProvider === 'qwen',
  JSON.stringify(lastPost('/api/glow/settings') && lastPost('/api/glow/settings').body),
)
check(
  '写回设置时也是整份 8 项，不会把别的设置清空',
  Boolean(lastPost('/api/glow/settings')) &&
    Object.keys(lastPost('/api/glow/settings').body).length === SETTING_KEYS.length &&
    lastPost('/api/glow/settings').body.imageBaseUrl === 'http://127.0.0.1:9742',
  JSON.stringify(lastPost('/api/glow/settings') && Object.keys(lastPost('/api/glow/settings').body)),
)
// Qwen 自己的口径直接来自 capabilities（不是界面写死的 1 张 / 1 张）。
check(
  '选中 Qwen 时写明它只走队列，并把上限摊开（一次 1 张、参考图最多 1 张）',
  textOf(provTree).includes('Qwen 只走队列') && textOf(provTree).includes('一次 1 张、参考图最多 1 张'),
  textOf(provTree).slice(0, 260),
)

// ---- ② 上限跟随：H3 能出 2 张，切到 Qwen 只剩 1 张，且已选的 2 张被收回去
provTree = await mountText()
check(
  'H3 下「一次出几张」仍然有 1 张和 2 张（maxBatch＝2 来自 capabilities）',
  JSON.stringify(batchLabels(provTree)) ===
    JSON.stringify(['1 张', '2 张（更慢，但可以挑一张）']),
  JSON.stringify(batchLabels(provTree)),
)
const twoChip = findAll(
  provTree,
  (node) => node.type === 'button' && textOf(node).replace(/^✓\s*/, '') === '2 张（更慢，但可以挑一张）',
)[0]
if (twoChip) twoChip.props.onClick()
provTree = paint()
check('选成 2 张，摘要里也是 2 张（说明下面不是白捡的）', sizeLineOf(provTree).includes('2 张'), sizeLineOf(provTree))

providerChipOf(provTree, 'Qwen-Image-2.1').props.onClick()
await settle()
provTree = paint()
// 改回去：把 items 写死成 1 张 / 2 张，这条就红（Qwen 的 maxBatch 是 1）。
check(
  '切到 Qwen 后「一次出几张」只剩 1 张（不再给出一个选不出来的 2 张）',
  JSON.stringify(batchLabels(provTree)) === JSON.stringify(['1 张（这个服务一次只出 1 张）']),
  JSON.stringify(batchLabels(provTree)),
)
// 改回去：去掉那个 setBatch 的收敛，这条就红——2 张会跟着提交一起发出去。
check(
  '切过去时已经选的 2 张被收成 1 张（否则会按旧上限发出去）',
  sizeLineOf(provTree).includes('1 张') && !sizeLineOf(provTree).includes('2 张'),
  sizeLineOf(provTree),
)
check(
  '收回时明说一句「已把「2 张」改成 1 张」，不是悄悄改',
  textOf(provTree).includes('已把「2 张」改成 1 张'),
  textOf(provTree).slice(0, 320),
)

// ---- ③ 进度兼容 null：Qwen 报的 percent 是 null，不是 0
JOBS.body = {
  active: [{
    id: 'qwen-run-1', status: 'running', percent: null,
    // 宿主给的是 modelSeconds（Qwen 用它替代百分比），不是 elapsedSeconds：
    // 界面必须读这个字段，改回去读 createdAt 现算就只能得到 0 秒。
    modelSeconds: 105, queuePosition: 1, etaSeconds: 240,
    note: '海边的日落', provider: 'qwen', createdAt: 1700000000000,
  }],
  recent: [],
}
provTree = await mount()
const nullPercentRow = findAll(provTree, (node) => node.props.className === 'mw-job')[0]
check(
  '没有百分比时改说「已用 105 秒 · 本队列第 1 位」',
  Boolean(nullPercentRow) &&
    textOf(nullPercentRow).includes('已用 105 秒') &&
    textOf(nullPercentRow).includes('本队列第 1 位'),
  textOf(nullPercentRow),
)
// 改回去：percent 用 Number(job.percent)||0，这条就红（会写 0% 或 NaN%）。
check(
  '不写「0%」，也不写「NaN%」',
  Boolean(nullPercentRow) &&
    !textOf(nullPercentRow).includes('0%') &&
    !textOf(provTree).includes('NaN'),
  textOf(nullPercentRow),
)
// 改回去：progress 的 value 照旧传 0，这条就红（一条永远不动的空条）。
check(
  '进度条换成「不报百分比」的那一种：没有 value，读屏说清原因',
  Boolean(progressOf(provTree)) &&
    progressOf(provTree).props.value === undefined &&
    String(progressOf(provTree).props['aria-label']).includes('不报百分比') &&
    !String(progressOf(provTree).props['aria-label']).includes('0%'),
  JSON.stringify(progressOf(provTree) && progressOf(provTree).props),
)
// 改回去：顶栏聚合照旧把 null 当 0 平均，这条就红（「1 个任务 · 0%」）。
check(
  '顶栏聚合把不报百分比的任务算成「进行中」，不是 0%',
  textOf(provTree).includes('1 个任务 · 进行中'),
  textOf(provTree).slice(0, 120),
)

// 有百分比时维持现状：37% 仍然照旧显示。
JOBS.body = {
  active: [{ id: 'h3-run-1', status: 'running', percent: 37, provider: 'h3', note: '窗台上的猫' }],
  recent: [],
}
provTree = await mount()
const percentRow = findAll(provTree, (node) => node.props.className === 'mw-job')[0]
check(
  '报了百分比的服务照旧显示「37%」',
  Boolean(percentRow) && textOf(percentRow).includes('37%'),
  textOf(percentRow),
)
check(
  '有百分比时进度条仍然是真的值',
  Boolean(progressOf(provTree)) && progressOf(provTree).props.value === 37,
  JSON.stringify(progressOf(provTree) && progressOf(provTree).props),
)
check('有百分比时顶栏仍然算得出「1 个任务 · 37%」', textOf(provTree).includes('1 个任务 · 37%'), textOf(provTree).slice(0, 120))

// ---- ④ 两套队列同屏：当前选中那套高亮，另一套淡出但仍可见可点
JOBS.body = { active: [], recent: [] }
CAPABILITIES.body.queues.h3 = { ok: true, queued: 0, running: 0, model: 'h3-image', baseUrl: 'http://127.0.0.1:9742' }
CAPABILITIES.body.queues.qwen = { ok: true, queued: 2, running: 1, model: 'qwen-image-2.1', baseUrl: 'http://127.0.0.1:9745' }
provTree = await mount()
// 改回去：只画当前服务那一枚，这条就红。
check(
  '两套队列同屏：「H3 空闲 · 排队 0」和「Qwen 忙 · 排队 2」都在',
  Boolean(pillOf(provTree, 'H3 空闲 · 排队 0')) && Boolean(pillOf(provTree, 'Qwen 忙 · 排队 2')),
  textOf(provTree).slice(0, 200),
)
// 改回去：两枚都挂同一个类名，这条就红（分不出哪套是现在的）。
check(
  '当前这套高亮（on），另一套淡出（dim）但仍然是一枚可点的按钮',
  String(propsOf(pillOf(provTree, 'H3 空闲 · 排队 0')).className || '').includes('on') &&
    String(propsOf(pillOf(provTree, 'Qwen 忙 · 排队 2')).className || '').includes('dim') &&
    propsOf(pillOf(provTree, 'H3 空闲 · 排队 0'))['aria-pressed'] === true &&
    propsOf(pillOf(provTree, 'Qwen 忙 · 排队 2'))['aria-pressed'] === false &&
    typeof propsOf(pillOf(provTree, 'Qwen 忙 · 排队 2')).onClick === 'function',
  JSON.stringify([
    propsOf(pillOf(provTree, 'H3 空闲 · 排队 0')).className,
    propsOf(pillOf(provTree, 'Qwen 忙 · 排队 2')).className,
  ]),
)
// 数字必须来自 capabilities.queues：把队列改了，胶囊跟着变。
CAPABILITIES.body.queues.qwen.queued = 5
provTree = await mount()
check(
  '队列数字跟着 capabilities 走（改成排队 5，胶囊就是 5）',
  Boolean(pillOf(provTree, 'Qwen 忙 · 排队 5')),
  textOf(provTree).slice(0, 200),
)
CAPABILITIES.body.queues.qwen.queued = 2
provTree = await mount()
check(
  '改回来就是排队 2（说明上一条读的确实是 capabilities）',
  Boolean(pillOf(provTree, 'Qwen 忙 · 排队 2')),
  textOf(provTree).slice(0, 200),
)

// 队列状态跟着**已有的一拍**走：手工点一下面板自己注册的那个 2.5 秒回调，
// 必须发出一次 /capabilities（queues 在里面），而且不能多注册一个定时器。
// 改回去：队列另开一个 setInterval，这条就红（interval 数会多一个）。
const capsReadsBeforeTick = requests.filter((url) => url.startsWith('/api/glow/capabilities')).length
const intervalsBeforeTick = intervalFns.length
const tick = intervalFns[intervalFns.length - 1]
if (typeof tick === 'function') tick()
// 还没等回话的那一刻：安静的刷新不该把顶栏从「已连接」退回「检查中」——那会让
// 连接状态每 2.5 秒闪一次。改回去：quiet 参数不起作用，这条就红。
const tickingTree = paint()
check(
  '刷新队列的那一拍不把顶栏退回「检查中」',
  textOf(tickingTree).includes('已连接') && !textOf(tickingTree).includes('检查中'),
  textOf(tickingTree).slice(0, 120),
)
await settle()
provTree = paint()
check(
  '两套队列跟着现有的 2.5 秒轮询一起取，没有新增一个队列轮询',
  typeof tick === 'function' &&
    requests.filter((url) => url.startsWith('/api/glow/capabilities')).length === capsReadsBeforeTick + 1 &&
    intervalFns.length === intervalsBeforeTick,
  JSON.stringify({
    capsReads: requests.filter((url) => url.startsWith('/api/glow/capabilities')).length - capsReadsBeforeTick,
    intervals: intervalFns.length - intervalsBeforeTick,
  }),
)
check(
  '这一拍读完，两套队列仍然都在（状态区没被清空）',
  Boolean(pillOf(provTree, 'H3 空闲 · 排队 0')) && Boolean(pillOf(provTree, 'Qwen 忙 · 排队 2')),
  textOf(provTree).slice(0, 160),
)

if (pillOf(provTree, 'Qwen 忙 · 排队 2')) pillOf(provTree, 'Qwen 忙 · 排队 2').props.onClick()
await settle()
provTree = paint()
check(
  '点了 Qwen 那枚之后，高亮换到 Qwen 上',
  String(propsOf(pillOf(provTree, 'Qwen 忙 · 排队 2')).className || '').includes('on') &&
    String(propsOf(pillOf(provTree, 'H3 空闲 · 排队 0')).className || '').includes('dim'),
  JSON.stringify([
    propsOf(pillOf(provTree, 'Qwen 忙 · 排队 2')).className,
    propsOf(pillOf(provTree, 'H3 空闲 · 排队 0')).className,
  ]),
)

// ---- ④b 位次与等待只算**自己那条队列**：H3 和 Qwen 互不相干，一边在跑不会让
// 另一边等，所以任何「位次 / 前面还有几个」都不能把两条队列加在一起数。
JOBS.body = {
  active: [
    { id: 'h3-q', status: 'queued', queuePosition: 4, note: 'H3 排队的那张', provider: 'h3', createdAt: 1700000001000 },
    { id: 'qwen-q', status: 'queued', queuePosition: 1, note: 'Qwen 排队的那张', provider: 'qwen', createdAt: 1700000002000 },
  ],
  recent: [],
}
provTree = await mount()
const rowWithNote = (note) => rowsOf(provTree, 'mw-job').find((row) => textOf(row).includes(note))
// 改回去：位次用"本地列表里第几个"（跨队列数），这条就红。
check(
  '两条队列各排各的：H3 那张说「本队列前面还有 3 个」（来自它自己的 queuePosition）',
  Boolean(rowWithNote('H3 排队的那张')) &&
    textOf(rowWithNote('H3 排队的那张')).includes('本队列前面还有 3 个'),
  rowWithNote('H3 排队的那张') ? textOf(rowWithNote('H3 排队的那张')) : '(没有这一行)',
)
// 改回去：位次跨队列累加，这条就红（Qwen 那张会被算成第 5 位）。
check(
  '同一屏上 Qwen 那张说「本队列下一个就轮到」，没有被 H3 的任务挤到后面',
  Boolean(rowWithNote('Qwen 排队的那张')) &&
    textOf(rowWithNote('Qwen 排队的那张')).includes('本队列下一个就轮到'),
  rowWithNote('Qwen 排队的那张') ? textOf(rowWithNote('Qwen 排队的那张')) : '(没有这一行)',
)
// 两条排队任务各自的位次加起来会变成一个更大的数（4 + 1 - 2），屏幕上一句都不许出现。
check(
  '没有跨队列合计出来的位次（不出现「前面还有 3 个」之外的更大数字）',
  Boolean(rowWithNote('H3 排队的那张')) &&
    !textOf(rowWithNote('H3 排队的那张')).includes('本队列第 5 位') &&
    !/前面还有 [4-9]\d* 个/.test(textOf(provTree)),
  textOf(provTree).slice(0, 220),
)

// 两枚胶囊各数各的：一条排队 3、另一条排队 2，谁都不许加总成 5。
CAPABILITIES.body.queues.h3 = { ok: true, queued: 3, running: 1, model: 'h3-image', baseUrl: 'http://127.0.0.1:9742' }
CAPABILITIES.body.queues.qwen = { ok: true, queued: 2, running: 0, model: 'qwen-image-2.1', baseUrl: 'http://127.0.0.1:9745' }
JOBS.body = { active: [], recent: [] }
provTree = await mount()
// 改回去：胶囊用 queued 总和，这条就红。
check(
  '两枚队列胶囊各数各的：H3 排队 3、Qwen 排队 2，不加总成 5',
  Boolean(pillOf(provTree, 'H3 忙 · 排队 3')) &&
    Boolean(pillOf(provTree, 'Qwen 空闲 · 排队 2')) &&
    !textOf(provTree).includes('排队 5'),
  textOf(provTree).slice(0, 200),
)

// 顶栏总览可以跨队列合计（"我手上有几个任务"），但文案不能说它们在一条队伍里。
JOBS.body = {
  active: [
    { id: 'a1', status: 'running', percent: 40, provider: 'h3', note: 'H3 跑着的那张', createdAt: 1700000001000 },
    { id: 'a2', status: 'running', percent: null, provider: 'qwen', note: 'Qwen 跑着的第一张', createdAt: 1700000002000 },
    { id: 'a3', status: 'running', percent: null, provider: 'qwen', note: 'Qwen 跑着的第二张', createdAt: 1700000003000 },
  ],
  recent: [],
}
provTree = await mount()
const totalPill = pillOf(provTree, '3 个任务 · 40%')
check(
  '顶栏总览仍然跨队列合计（3 个任务），百分比只按报了百分比的那个算',
  Boolean(totalPill),
  textOf(provTree).slice(0, 160),
)
// 改回去：总览文案写成「3 个任务排队中」，这条就红。
check(
  '总览文案不暗示它们在同一条队伍里（不带「排队」，也没有「第 N 位」）',
  Boolean(totalPill) &&
    !textOf(totalPill).includes('排队') &&
    !textOf(totalPill).includes('位'),
  totalPill ? textOf(totalPill) : '(没有这枚胶囊)',
)
// 改回去：提示写回「会自动排队」，这条就红。
check(
  '提交按钮下的提示写明各排各的队（按各自的服务排队）',
  textOf(provTree).includes('会按各自的服务排队') && !textOf(provTree).includes('会自动排队'),
  textOf(provTree).slice(0, 200),
)

// ---- ⑤ 提交带服务：精修与文生图都要带 provider
JOBS.body = { active: [], recent: [failedJob({ provider: 'qwen' })] }
copyReply = { status: 200, width: 640, height: 512, fail: [] }
provTree = await openRecent(await mount())
const refillBtn = rowButton(provTree, '100.99.63.62', '填回面板')
if (refillBtn) refillBtn.props.onClick()
await settleRefs()
provTree = paint()
// 改回去：fillFromJob 不还原 provider，这条就红（面板还是 H3）。
check(
  '填回面板还原那条任务用的服务（Qwen）',
  Boolean(providerChipOf(provTree, 'Qwen-Image-2.1')) &&
    providerChipOf(provTree, 'Qwen-Image-2.1').props['aria-pressed'] === true,
  textOf(provTree).slice(0, 200),
)
const editsBeforeProvider = postCount('/api/glow/edit')
press(provTree, '开始修改')
await settle()
check(
  '精修提交带着 provider=qwen',
  postCount('/api/glow/edit') === editsBeforeProvider + 1 &&
    Boolean(lastPost('/api/glow/edit')) &&
    lastPost('/api/glow/edit').body.provider === 'qwen',
  JSON.stringify(lastPost('/api/glow/edit') && lastPost('/api/glow/edit').body),
)

// 文生图这一路：按这张的参数重做 → 服务一起回来 → 提交也带着它
// size 记的是当时要求的 896x1216，服务端实际回的是 832x1216——卡片要显示实际的。
const REDO_ITEM = {
  name: 'qwen-tall.png',
  mode: 'text2image',
  size: '896x1216',
  actualSize: '832x1216',
  prompt: '海边日落下的白房子',
  fileUrl: '/api/glow/file/qwen-tall.png',
  archived: false,
  provider: 'qwen',
}
replies.history = { status: 200, body: { items: [REDO_ITEM], counts: { archived: 0 } } }
JOBS.body = { active: [], recent: [] }
provTree = await mountText()
const redoBtn = buttonByText(provTree, '按这张的参数重做')
check('作品卡片上有「按这张的参数重做」', Boolean(redoBtn))
if (redoBtn) redoBtn.props.onClick()
await settleRefs()
provTree = paint()
// 改回去：fillReuse 不还原 provider，这条就红。
check(
  '按这张重做还原那条结果用的服务（Qwen）',
  Boolean(providerChipOf(provTree, 'Qwen-Image-2.1')) &&
    providerChipOf(provTree, 'Qwen-Image-2.1').props['aria-pressed'] === true,
  textOf(provTree).slice(0, 200),
)
const generatesBeforeProvider = postCount('/api/glow/generate')
press(provTree, '生成图片')
await settle()
check(
  '文生图提交也带着 provider=qwen',
  postCount('/api/glow/generate') === generatesBeforeProvider + 1 &&
    Boolean(lastPost('/api/glow/generate')) &&
    lastPost('/api/glow/generate').body.provider === 'qwen',
  JSON.stringify(lastPost('/api/glow/generate') && lastPost('/api/glow/generate').body),
)

// ---- ⑥ 作品显示尺寸：优先用服务端回来的实际尺寸（data[].size）
const cardMeta = findAll(provTree, (node) => node.props.className === 'mw-meta')[0]
// 改回去：显示 item.size（当时要求的 896x1216），这条就红。
check(
  '卡片显示服务端实际尺寸 832×1216，而不是当时要求的 896×1216',
  Boolean(cardMeta) && textOf(cardMeta).includes('832×1216') && !textOf(cardMeta).includes('896×1216'),
  textOf(cardMeta),
)
// 宿主说了：取不到实际尺寸时 `actualSize` 是空串（老作品也是）。这时要退回记录的
// size，不能变成一片空白。改回去：`item.actualSize || ''`（空串不回退），这条就红。
replies.history = {
  status: 200,
  body: {
    items: [{
      name: 'old-one.png',
      mode: 'text2image',
      size: '1024x1024',
      actualSize: '',
      prompt: '一张老作品',
      fileUrl: '/api/glow/file/old-one.png',
      archived: false,
      provider: 'h3',
    }],
    counts: { archived: 0 },
  },
}
provTree = await mountText()
const oldCardMeta = findAll(provTree, (node) => node.props.className === 'mw-meta')[0]
check(
  '取不到实际尺寸（actualSize 是空串）时退回记录的 1024×1024，不留空白',
  Boolean(oldCardMeta) && textOf(oldCardMeta).includes('1024×1024'),
  textOf(oldCardMeta),
)
replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }

// ---- ⑦ 设置页：能选服务、能填 Qwen 队列地址，选 Qwen 时「出图方式」不可选
provTree = await mount()
pressByLabel(provTree, '设置')
provTree = paint()
const provDialog = dialogOf(provTree, 'glow-settings-title')
check('设置对话框打开了（服务选择在里面）', Boolean(provDialog))
check(
  '设置里有「用哪个服务出图」两个选项',
  Boolean(provDialog) && Boolean(chipOf(provDialog, 'H3-Image')) && Boolean(chipOf(provDialog, 'Qwen-Image-2.1')),
  provDialog ? textOf(provDialog).slice(0, 200) : '',
)
const qwenChipInDialog = provDialog ? chipOf(provDialog, 'Qwen-Image-2.1') : null
if (qwenChipInDialog) qwenChipInDialog.props.onClick()
provTree = paint()
const qwenDialog = dialogOf(provTree, 'glow-settings-title')
const dialogText = qwenDialog ? textOf(qwenDialog) : ''
// 改回去：不认 qwenOnly，这两个胶囊还是可点的，这条就红。
check(
  '选 Qwen 后「出图方式」两个胶囊都不可选，并写明 Qwen 只走队列',
  Boolean(qwenDialog) &&
    Boolean(chipOf(qwenDialog, '后台排队（推荐）')) &&
    chipOf(qwenDialog, '后台排队（推荐）').props.disabled === true &&
    Boolean(chipOf(qwenDialog, '直连出图（旧方式）')) &&
    chipOf(qwenDialog, '直连出图（旧方式）').props.disabled === true &&
    dialogText.includes('Qwen 只走队列'),
  dialogText.slice(0, 260),
)
// 改回去：地址框只认 imageBaseUrl，这条就红（就填不到 Qwen 的 9745）。
check(
  '设置里有「Qwen 队列地址」这一栏，并且是它自己的字段',
  Boolean(qwenDialog) && Boolean(fieldByLabel(qwenDialog, 'Qwen 队列地址')),
  dialogText.slice(0, 260),
)
const qwenAddr = qwenDialog ? fieldByLabel(qwenDialog, 'Qwen 队列地址') : null
if (qwenAddr) qwenAddr.props.onChange({ target: { value: 'http://100.99.63.62:9745' } })
provTree = paint()
const saveQwen = buttonByText(dialogOf(provTree, 'glow-settings-title'), '保存并生效')
if (saveQwen) saveQwen.props.onClick()
await settle()
provTree = paint()
const savedQwen = lastPost('/api/glow/settings')
check(
  '保存时把 imageProvider / imageQwenBaseUrl 一起存下去，并且仍然是 8 项',
  Boolean(savedQwen) &&
    savedQwen.body.imageProvider === 'qwen' &&
    savedQwen.body.imageQwenBaseUrl === 'http://100.99.63.62:9745' &&
    savedQwen.body.imageApiMode === 'queue' &&
    Object.keys(savedQwen.body).length === SETTING_KEYS.length,
  JSON.stringify(savedQwen && savedQwen.body),
)

// ------------------------------------ 队列标签（任务 / 作品 / 归档）与删除当场消失
//
// A. 任务卡与记录行写清"这条任务当初提交到哪条队列"：来源是 `job.providerLabel`
//    （缺了按 `job.provider` 兜底），跟着**任务自己**的归属走，不跟当前设置走。
// B. 作品卡与归档箱的卡片用同一套短标签（H3 / Qwen）。归档箱是分页读的，标签
//    跟着每一条自己的 provider，所以读第二页也不会写错。
// C. 从归档箱删一张要当场消失。以前删除只过滤了 `results`，而归档箱的列表是另一个
//    state `archivedItems`，作品集的「历史」那一栏来自 `history`——所以那张图要等
//    下次进页签、或者等 `refreshHistory` 回来才消失（用户报的"点了删除还在"）。

/** 服务短标签（`.mw-svc`），按出现顺序给文字。 */
function svcTextOf(scope) {
  return findAll(scope, (node) => String(node.props.className || '') === 'mw-svc').map((node) => textOf(node))
}

/** 屏幕上有没有这张图（按文件地址找 <img>）：卡片上不写名字，只有图。 */
function hasImage(tree, url) {
  return findAll(tree, (node) => node.type === 'img' && node.props.src === url).length > 0
}

/** 走完"点删除 → 确认删掉"这条路。 */
async function deleteThrough(cardLabel) {
  const card = cardsOf(provTree)[cardLabel]
  const button = card
    ? findAll(card, (node) => node.type === 'button' && textOf(node) === '删除')[0]
    : null
  if (!button) return false
  button.props.onClick()
  provTree = paint()
  const dialog = dialogOf(provTree, 'glow-delete-title')
  const confirm = dialog
    ? findAll(dialog, (node) => node.type === 'button' && textOf(node) === '删掉')[0]
    : null
  if (confirm) confirm.props.onClick()
  await settle()
  provTree = paint()
  return true
}

// ---- ① 任务行：标签跟任务自己走，不跟设置走
SETTINGS.body.settings.imageProvider = 'qwen' // 现在设置里选的是 Qwen
JOBS.body = {
  active: [
    {
      id: 'h3-run', status: 'running', percent: 30, note: 'H3 正在做的那张',
      provider: 'h3', providerLabel: 'H3-Image', createdAt: 1700000001000,
    },
    {
      id: 'qwen-queued', status: 'queued', queuePosition: 2, note: 'Qwen 排队的那张',
      provider: 'qwen', providerLabel: 'Qwen-Image-2.1', createdAt: 1700000002000,
    },
  ],
  recent: [{
    id: 'h3-failed', status: 'failed', error: '提交没成功', note: 'H3 失败的那张',
    provider: 'h3', providerLabel: 'H3-Image', finishedAt: 1700000003000,
    request: { mode: 'text2image', prompt: 'H3 失败的那张' },
  }],
}
replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
replies.archived = { status: 200, body: { items: [] } }
provTree = await mount()
// 改回去：标签改成"当前设置的那一个"，这条就红（设置是 qwen，会写成 Qwen）。
check(
  '正在跑 / 排队的两条任务各写自己那条队列（H3、Qwen），不跟设置里的 Qwen 一起变成 Qwen',
  JSON.stringify(rowsOf(provTree, 'mw-job').map((row) => svcTextOf(row)[0] || '')) ===
    JSON.stringify(['H3', 'Qwen']),
  JSON.stringify(rowsOf(provTree, 'mw-job').map((row) => svcTextOf(row)[0] || '')),
)
check(
  '工作台的服务选择此刻确实是 Qwen（说明上一条不是白捡的）',
  Boolean(providerChipOf(provTree, 'Qwen-Image-2.1')) &&
    providerChipOf(provTree, 'Qwen-Image-2.1').props['aria-pressed'] === true,
  '服务选择没跟上设置',
)
// 记录行（失败 / 已生成）也要写清它当初排的是哪条队列。
// 改回去：只给"进行中"加标签，这条就红。
press(provTree, '最近记录')
provTree = paint()
const failedRec = rowsOf(provTree, 'mw-jobsrow')[0]
check(
  '失败记录行也带它自己的队列标签（H3）',
  Boolean(failedRec) && JSON.stringify(svcTextOf(failedRec)) === JSON.stringify(['H3']),
  failedRec ? textOf(failedRec) : '(没有记录行)',
)
// 宿主没给 providerLabel 时按 provider 兜底。
JOBS.body = {
  active: [{ id: 'no-label', status: 'running', percent: 10, provider: 'qwen', note: '没有标签字段的任务' }],
  recent: [],
}
provTree = await mount()
// 改回去：只认 providerLabel，这条就红（会一个标签都不显示）。
check(
  '宿主没给 providerLabel 时按 provider 兜底（qwen → Qwen）',
  JSON.stringify(svcTextOf(rowsOf(provTree, 'mw-job')[0] || provTree)) === JSON.stringify(['Qwen']),
  JSON.stringify(svcTextOf(provTree)),
)

// ---- ② 作品卡与归档箱卡片：同一套短标签，跟着每条作品自己的归属
SETTINGS.body.settings.imageProvider = 'h3'
const CARD_H3 = {
  name: 'label-h3.png', mode: 'text2image', size: '1024x1024', actualSize: '',
  provider: 'h3', providerLabel: 'H3-Image', prompt: 'H3 出的那张',
  fileUrl: '/api/glow/file/label-h3.png', archived: false,
}
const CARD_QWEN = {
  ...CARD_H3, name: 'label-qwen.png', prompt: 'Qwen 出的那张',
  fileUrl: '/api/glow/file/label-qwen.png', provider: 'qwen', providerLabel: undefined,
}
JOBS.body = { active: [], recent: [] }
replies.history = { status: 200, body: { items: [CARD_H3, CARD_QWEN], counts: { archived: 0 } } }
provTree = await mount()
// 改回去：卡片不显示服务标签，这条就红（两张都是空的）。
check(
  '作品卡各写各的队列（H3 / Qwen），和任务卡是同一套短标签',
  JSON.stringify(cardsOf(provTree).map((card) => svcTextOf(card)[0] || '')) ===
    JSON.stringify(['H3', 'Qwen']),
  JSON.stringify(cardsOf(provTree).map((card) => svcTextOf(card)[0] || '')),
)

// 归档箱分页：第一页 200 张都是 H3，第二页那张是 Qwen——标签得跟着每一条走。
const LABEL_ARCHIVE_TOTAL = 201
const archivedAll = Array.from({ length: LABEL_ARCHIVE_TOTAL }, (_, index) => ({
  ...CARD_H3,
  name: 'arch-' + index + '.png',
  prompt: '归档第 ' + index + ' 张',
  fileUrl: '/api/glow/file/arch-' + index + '.png',
  archived: true,
}))
archivedAll[LABEL_ARCHIVE_TOTAL - 1] = {
  ...archivedAll[LABEL_ARCHIVE_TOTAL - 1],
  name: 'arch-200-qwen.png',
  provider: 'qwen',
  providerLabel: 'Qwen-Image-2.1',
}
replies.history = { status: 200, body: { items: [], counts: { archived: LABEL_ARCHIVE_TOTAL } } }
replies.archived = { status: 200, body: { items: archivedAll } }
provTree = await mount()
check('归档箱入口写着 201 张', press(provTree, '归档箱（201）'))
await settle()
provTree = paint()
check('第一页读到 200 张（分页照旧）', cardsOf(provTree).length === 200, String(cardsOf(provTree).length))
check(
  '归档箱第一页的卡片也带标签（H3）',
  JSON.stringify(svcTextOf(cardsOf(provTree)[0])) === JSON.stringify(['H3']),
  JSON.stringify(svcTextOf(cardsOf(provTree)[0] || provTree)),
)
const moreArchive = buttonByText(provTree, '加载更多')
check('第二页有「加载更多」', Boolean(moreArchive))
if (moreArchive) moreArchive.props.onClick()
await settle()
provTree = paint()
// 改回去：标签用"当前设置的服务"或第一页的归属，这条就红（会写成 H3）。
check(
  '第二页那张写着自己的队列（Qwen），不跟着第一页的 H3',
  cardsOf(provTree).length === 201 &&
    JSON.stringify(svcTextOf(cardsOf(provTree)[200])) === JSON.stringify(['Qwen']),
  JSON.stringify(cardsOf(provTree).slice(-1).map((card) => svcTextOf(card))),
)

// ---- ③ 从归档箱删一张：当场少一张，计数同步，作品集不受影响
const ARCH_ONE = { ...CARD_H3, name: 'trash-a.png', prompt: 'A 张', fileUrl: '/api/glow/file/trash-a.png', archived: true }
const ARCH_TWO = { ...CARD_H3, name: 'trash-b.png', prompt: 'B 张', fileUrl: '/api/glow/file/trash-b.png', archived: true }
const ARCH_THREE = { ...CARD_H3, name: 'trash-c.png', prompt: 'C 张', fileUrl: '/api/glow/file/trash-c.png', archived: true }
const WORKS_ONE = { ...CARD_H3, name: 'keep-me.png', prompt: '作品集里的那张', fileUrl: '/api/glow/file/keep-me.png', archived: false }
replies.history = { status: 200, body: { items: [WORKS_ONE], counts: { archived: 3 } } }
replies.archived = { status: 200, body: { items: [ARCH_ONE, ARCH_TWO, ARCH_THREE] } }
provTree = await mount()
check('切到归档箱（3 张）', press(provTree, '归档箱（3）'))
await settle()
provTree = paint()
check('归档箱里确实是 3 张（说明下面不是白捡的）', cardsOf(provTree).length === 3, String(cardsOf(provTree).length))
// 服务端那边删完之后全量条数就少一张。
replies.history = { status: 200, body: { items: [WORKS_ONE], counts: { archived: 2 } } }
replies.archived = { status: 200, body: { items: [ARCH_ONE, ARCH_THREE] } }
check('点第二张的「删除」并确认', await deleteThrough(1))
// 改回去：删完只过滤 results、不碰 archivedItems，这条就红（屏幕上还是 3 张）。
check(
  '删完当场只剩 2 张，不用重新进页签',
  cardsOf(provTree).length === 2,
  String(cardsOf(provTree).length),
)
check(
  '被删的那张图从屏幕上消失了，别的那张还在',
  !hasImage(provTree, '/api/glow/file/trash-b.png') && hasImage(provTree, '/api/glow/file/trash-c.png'),
  'trash-b 还在：' + String(hasImage(provTree, '/api/glow/file/trash-b.png')),
)
// 改回去：不同步 archivedCount，这条就红（页签还写 3、下面还写共 3 张）。
check(
  '计数同步：页签写「归档箱（2）」，下面写「已显示 2 / 共 2 张」',
  textOf(provTree).includes('归档箱（2）') && textOf(provTree).includes('已显示 2 / 共 2 张'),
  textOf(provTree).slice(0, 200),
)
// 从归档箱删除不许动作品集。
check('点「我的作品」切回作品栏', press(provTree, '我的作品'))
provTree = paint()
check(
  '从归档箱删一张不影响作品集（那张还在）',
  cardsOf(provTree).length === 1 && hasImage(provTree, '/api/glow/file/keep-me.png'),
  String(cardsOf(provTree).length) + ' 张作品',
)

// ---- ④ 作品集里删一张：历史那一次读不回来也要当场消失
const WORKS_TWO = { ...WORKS_ONE, name: 'keep-two.png', prompt: '作品集里的第二张', fileUrl: '/api/glow/file/keep-two.png' }
replies.history = { status: 200, body: { items: [WORKS_ONE, WORKS_TWO], counts: { archived: 0 } } }
replies.archived = { status: 200, body: { items: [] } }
provTree = await mount()
check('作品集里两张（说明下面不是白捡的）', cardsOf(provTree).length === 2, String(cardsOf(provTree).length))
// 删完之后 host 那一次「读历史」读不回来：只剩本地过滤能让它当场消失。
replies.history = { status: 500, body: {} }
check('点第一张的「删除」并确认', await deleteThrough(0))
// 改回去：不过滤 history，这条就红（屏幕上还是 2 张）。
check(
  '作品集删完当场只剩 1 张（历史没读回来也不影响）',
  cardsOf(provTree).length === 1,
  String(cardsOf(provTree).length),
)
replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
SETTINGS.body.settings.imageProvider = 'h3'
JOBS.body = { active: [], recent: [] }

// ---------------- 常用提示词：一条两版文案（texts）+ 一份清单（mode）
//
// 一条词条里两套文案：同一个标题，H3 一份、Qwen 一份，下拉按当前服务取对应那份；
// 保存只存成当前服务那一版，同标题再存一次就并成第二版。整条归在**一份清单**
// （文生图 / 改图），下拉与管理工作台都按 mode 过滤。

const TWO_VERSION = {
  id: 'v1',
  title: '海边日落',
  mode: 'text2image',
  texts: {
    h3: { text: 'H3 版：海边日落，保持原来的光线' },
    qwen: { text: 'Qwen 版：海边日落，短一点' },
  },
  text: 'H3 版：海边日落，保持原来的光线',
}
const ONLY_H3 = {
  id: 'v2',
  title: '只有 H3 的一条',
  mode: 'text2image',
  texts: { h3: { text: '只写了 H3 的那句' } },
  text: '只写了 H3 的那句',
}
const ONLY_QWEN = {
  id: 'v3',
  title: '只有 Qwen 的一条',
  mode: 'text2image',
  texts: { qwen: { text: '只写了 Qwen 的那句' } },
  text: '',
}
/** 升级前的老条目：只有一句原话，没有 texts。 */
const OLD_SHAPE = { id: 'v4', title: '升级前的老条目', text: '老条目只有一句原话', mode: 'text2image' }
/** 改图那份清单里的一条：文生图的下拉不该看见它。 */
const EDIT_ONLY = {
  id: 'v5',
  title: '改图的一条',
  mode: 'image2image',
  texts: { h3: { text: '改图用的那句' } },
  text: '改图用的那句',
}

/** 换一份常用提示词；写接口会就地改这一份，所以每个场景都拿新的深拷贝。 */
function setFavoritesFixture(items) {
  replies.favorites = {
    status: 200,
    body: { items: items.map((item) => JSON.parse(JSON.stringify(item))), limit: 10 },
  }
}

/** 从下拉里挑一条（value 是 favoriteKey，这里就是 id）。 */
function pickFavorite(node, key) {
  const select = favSelectOf(node)
  if (!select) return false
  select.props.onChange({ target: { value: key } })
  return true
}

const favShape = module.__test || {}
check(
  '只有 text 的老形状当成「两版同文」——升级后不会从某个服务的下拉里消失',
  favShape.favoriteVersionOf({ text: '一句老话', mode: 'image2image' }, 'h3').text === '一句老话' &&
    favShape.favoriteVersionOf({ text: '一句老话', mode: 'image2image' }, 'qwen').text === '一句老话',
  JSON.stringify(favShape.favoriteVersionOf({ text: '一句老话' }, 'qwen')),
)
check(
  '空白的那一版算「没写」，不算一版空文案',
  favShape.favoriteVersionOf({ texts: { qwen: { text: '   ' } } }, 'qwen') === null,
  JSON.stringify(favShape.favoriteVersionOf({ texts: { qwen: { text: '   ' } } }, 'qwen')),
)
check(
  '两版的顺序固定 H3 → Qwen',
  favShape.favoriteVersionList({}).map((each) => each.id).join('/') === 'h3/qwen',
  favShape.favoriteVersionList({}).map((each) => each.id).join('/'),
)
check(
  '条目的 mode 是权威归属：缺 mode 的老数据读作「改图」，文生图的不受影响',
  favShape.favoriteModeOf({ mode: 'text2image' }) === 'text2image' &&
    favShape.favoriteModeOf({}) === 'image2image' &&
    favShape.favoriteModeOf({ texts: { h3: { text: '一句', mode: 'text2image' } } }) === 'image2image',
  JSON.stringify([
    favShape.favoriteModeOf({ mode: 'text2image' }),
    favShape.favoriteModeOf({}),
    favShape.favoriteModeOf({ texts: { h3: { text: '一句', mode: 'text2image' } } }),
  ]),
)
check(
  '场景决定清单：写一句话出图 → 文生图，拿一张图精修 → 改图',
  favShape.favoriteModeForScene('text') === 'text2image' &&
    favShape.favoriteModeForScene('retouch') === 'image2image',
  String(favShape.favoriteModeForScene('text')) + ' / ' + String(favShape.favoriteModeForScene('retouch')),
)
check(
  '条数按清单分别算：3 条里只有 1 条是改图',
  favShape.favoriteModeCount(
    [{ mode: 'text2image' }, { mode: 'text2image' }, { mode: 'image2image' }],
    'text2image',
  ) === 2 &&
    favShape.favoriteModeCount(
      [{ mode: 'text2image' }, { mode: 'text2image' }, { mode: 'image2image' }],
      'image2image',
    ) === 1,
  'ok',
)

// ---- ① 下拉只列「这份清单 + 当前服务写了那一版」的条目；挑中填的也是那一版
SETTINGS.body.settings.imageProvider = 'h3'
setFavoritesFixture([TWO_VERSION, ONLY_H3, ONLY_QWEN, OLD_SHAPE, EDIT_ONLY])
localStore.clear()
tree = await mountText()
check(
  'H3 下只列有 H3 版的条目（只有 Qwen 版的那条不出现）',
  favoriteOptionText(tree) === '选一条常用提示词…/海边日落/只有 H3 的一条/升级前的老条目',
  favoriteOptionText(tree),
)
check(
  '下拉只列文生图这份清单：改图那条不出现（工作台下拉按模式过滤）',
  !favoriteOptionText(tree).includes('改图的一条'),
  favoriteOptionText(tree),
)
check(
  '升级前的老条目照样在两个服务的下拉里（两版同文）',
  favoriteOptionText(tree).includes('升级前的老条目'),
  favoriteOptionText(tree),
)
check('这份清单的计数按条算（4 条文生图；改图那条不算）', textOf(tree).includes('（4/10）'), textOf(tree).slice(0, 200))
check(
  '保存区写清这段存成哪一版',
  textOf(tree).includes('这段只存成 H3-Image 的版本'),
  textOf(tree).slice(0, 260),
)

pickFavorite(tree, 'v1')
tree = paint()
check(
  '选中后填进框里的是 H3 那一版的原话',
  String(fieldByLabel(tree, '你想画什么').props.value) === 'H3 版：海边日落，保持原来的光线',
  String(fieldByLabel(tree, '你想画什么').props.value),
)

// ---- ② 切服务：下拉立刻换一批，同一条填的是另一版
providerChipOf(tree, 'Qwen-Image-2.1').props.onClick()
await settle()
tree = paint()
check(
  '切到 Qwen 之后下拉随之变（只列有 Qwen 版的）',
  favoriteOptionText(tree) === '选一条常用提示词…/海边日落/只有 Qwen 的一条/升级前的老条目',
  favoriteOptionText(tree),
)
check(
  '保存区的说明也跟着换成 Qwen',
  textOf(tree).includes('这段只存成 Qwen-Image-2.1 的版本'),
  textOf(tree).slice(0, 260),
)
pickFavorite(tree, 'v1')
tree = paint()
check(
  '同一条在 Qwen 下填的是 Qwen 那一版，不是 H3 那句',
  String(fieldByLabel(tree, '你想画什么').props.value) === 'Qwen 版：海边日落，短一点',
  String(fieldByLabel(tree, '你想画什么').props.value),
)

// ---- ③ 一条都没有对应版本时：写明原因，不显示成空白
setFavoritesFixture([ONLY_H3])
tree = await mountText()
providerChipOf(tree, 'Qwen-Image-2.1').props.onClick()
await settle()
tree = paint()
check(
  '当前服务一条都没有时给空态文案（不是空白、不报错）',
  textOf(tree).includes('还没有 Qwen-Image-2.1 版'),
  textOf(tree).slice(0, 400),
)
check('空态里没有那个空下拉', !favSelectOf(tree), String(Boolean(favSelectOf(tree))))
check(
  '这条空态不是「一条都没存」那句——两种空态分得开',
  !textOf(tree).includes('存下几句常写的'),
  textOf(tree).slice(0, 300),
)

// ---- ④ 保存：带 provider + mode；同标题第二次保存并成第二版，不多出一条
setFavoritesFixture([])
localStore.clear()
tree = await mountText()
fieldByLabel(tree, '你想画什么').props.onChange({ target: { value: 'H3 写的一句' } })
fieldByLabel(tree, '给这条常用提示词起个名字').props.onChange({ target: { value: '海边夜色' } })
tree = paint()
buttonByText(tree, '把上面这句存为常用').props.onClick()
await settle()
tree = paint()
const firstSavePost = posts.filter((entry) => entry.url === '/api/glow/favorites').pop()
check(
  '保存时带 provider（H3 下存的就是 h3 那一版）和 mode（= 文生图这份清单）',
  Boolean(firstSavePost) && firstSavePost.body.provider === 'h3' &&
    firstSavePost.body.text === 'H3 写的一句' && firstSavePost.body.mode === 'text2image',
  JSON.stringify(firstSavePost && firstSavePost.body),
)
check('第一条存下去之后是 1 条', textOf(tree).includes('（1/10）'), textOf(tree).slice(0, 200))

providerChipOf(tree, 'Qwen-Image-2.1').props.onClick()
await settle()
tree = paint()
fieldByLabel(tree, '你想画什么').props.onChange({ target: { value: 'Qwen 写的一句' } })
fieldByLabel(tree, '给这条常用提示词起个名字').props.onChange({ target: { value: '海边夜色' } })
tree = paint()
buttonByText(tree, '把上面这句存为常用').props.onClick()
await settle()
tree = paint()
const mergePost = posts.filter((entry) => entry.url === '/api/glow/favorites').pop()
check(
  '第二次保存带的是 provider=qwen',
  Boolean(mergePost) && mergePost.body.provider === 'qwen' && mergePost.body.text === 'Qwen 写的一句',
  JSON.stringify(mergePost && mergePost.body),
)
check(
  '同标题第二次保存没有多出一条（还是 1 条），而且当场说明并成了两版',
  textOf(tree).includes('（1/10）') && textOf(tree).includes('同名条目已经有了一版'),
  textOf(tree).slice(0, 400),
)

// ---- ⑤ 管理面板：版本页签、改某一版、删某一版（带确认）、最后一版不让删
press(tree, '管理常用提示词')
await settle()
tree = paint()
const versionRow = favRows(tree)[0]
check(
  '左栏这条的两枚版本标签都是「写着」的状态',
  Boolean(versionRow) && String(textOf(versionRow)).includes('H3') &&
    String(textOf(versionRow)).includes('Qwen') && !String(textOf(versionRow)).includes('未设'),
  String(versionRow && textOf(versionRow)),
)
check(
  '右栏两个版本页签都在：写了的那版标字数，没写的标「未设」',
  Boolean(favVersionTab(tree, 'h3')) && Boolean(favVersionTab(tree, 'qwen')) &&
    textOf(favVersionTab(tree, 'h3')).includes('H3 写的一句'.length + ' 字') &&
    textOf(favVersionTab(tree, 'qwen')).includes('Qwen 写的一句'.length + ' 字'),
  textOf(favVersionTab(tree, 'h3')) + ' / ' + textOf(favVersionTab(tree, 'qwen')),
)
favVersionTab(tree, 'qwen').props.onClick()
tree = paint()
check(
  '切到 Qwen 版：框里是 Qwen 那一版的原话',
  String((favTextInputFor(tree, 'qwen') || { props: {} }).props.value) === 'Qwen 写的一句',
  String((favTextInputFor(tree, 'qwen') || { props: {} }).props.value),
)
const updatesAll = () => posts.filter((entry) => entry.url === '/api/glow/favorites/update')
if (favTextInputFor(tree, 'qwen')) {
  favTextInputFor(tree, 'qwen').props.onChange({ target: { value: 'Qwen 版改过的' } })
}
tree = paint()
favAction(tree, '保存修改').props.onClick()
await settle()
tree = paint()
const versionPost = updatesAll().pop()
check(
  '改某一版只发这一版的 update：id + provider=qwen + 新文案',
  Boolean(versionPost) && versionPost.body.provider === 'qwen' &&
    versionPost.body.text === 'Qwen 版改过的' && versionPost.body.title === undefined,
  JSON.stringify(versionPost && versionPost.body),
)
favVersionTab(tree, 'h3').props.onClick()
tree = paint()
check(
  '改完 H3 那一版一个字没动（两版互不牵连）',
  String((favTextInputFor(tree, 'h3') || { props: {} }).props.value) === 'H3 写的一句',
  String((favTextInputFor(tree, 'h3') || { props: {} }).props.value),
)
favVersionTab(tree, 'qwen').props.onClick()
tree = paint()
check(
  '改完右栏还停在 Qwen 版，框里是新内容',
  String((favTextInputFor(tree, 'qwen') || { props: {} }).props.value) === 'Qwen 版改过的',
  String((favTextInputFor(tree, 'qwen') || { props: {} }).props.value),
)

// 「删除这一版」：小字链接，点下去先确认，默认焦点在「不删了」。
const versionEntryKey = String(favRows(tree)[0].props['data-favkey'])
const delQwen = findAll(
  favEditor(tree),
  (node) => node.type === 'button' && node.props['aria-label'] === '删掉这一条的 Qwen-Image-2.1 版',
)[0]
check(
  '写过的版本有「删除这一版」，而且和正文在一起（小字链接）',
  Boolean(delQwen) && textOf(delQwen) === '删除这一版' && hasClass(delQwen, 'mw-favlink'),
  textOf(favEditor(tree)).slice(0, 200),
)
const updatesBeforeVersionDelete = updatesAll().length
if (delQwen) delQwen.props.onClick()
await settle()
tree = paint()
const versionDialog = favVersionDialog(tree)
const versionDialogButtons = versionDialog ? findAll(versionDialog, (node) => node.type === 'button') : []
check(
  '删这一版先弹确认：写明只删这一版、另一版和名字都不动',
  textOf(versionDialog).includes('只删这一版的文案，另一版和这条的名字都不动'),
  textOf(versionDialog),
)
check(
  '确认框两个按钮：「不删了」在前（带默认焦点）、「删掉这一版」在后',
  versionDialogButtons.length === 2 &&
    textOf(versionDialogButtons[0]) === '不删了' &&
    Boolean(versionDialogButtons[0].props.ref) &&
    textOf(versionDialogButtons[1]) === '删掉这一版',
  versionDialogButtons.map(textOf).join('/'),
)
check('还没确认时没有发删除请求', updatesAll().length === updatesBeforeVersionDelete, String(updatesAll().length - updatesBeforeVersionDelete))
if (versionDialogButtons[0]) versionDialogButtons[0].props.onClick()
await settle()
tree = paint()
check(
  '点「不删了」没有删，两版都还在',
  updatesAll().length === updatesBeforeVersionDelete &&
    String(textOf(favRows(tree)[0])).includes('Qwen'),
  String(textOf(favRows(tree)[0])),
)
favVersionTab(tree, 'qwen').props.onClick()
tree = paint()
const delQwenAgain = findAll(
  favEditor(tree),
  (node) => node.type === 'button' && node.props['aria-label'] === '删掉这一条的 Qwen-Image-2.1 版',
)[0]
if (delQwenAgain) delQwenAgain.props.onClick()
await settle()
tree = paint()
const confirmVersion = findAll(favVersionDialog(tree), (node) => node.type === 'button' && textOf(node) === '删掉这一版')[0]
if (confirmVersion) confirmVersion.props.onClick()
await settle()
tree = paint()
const removeVersionPost = updatesAll().pop()
check(
  '点「删掉这一版」才发 update + provider + remove',
  Boolean(removeVersionPost) && removeVersionPost.body.provider === 'qwen' &&
    removeVersionPost.body.remove === true && removeVersionPost.body.id === versionEntryKey,
  JSON.stringify(removeVersionPost && removeVersionPost.body),
)
check(
  '删掉之后右栏换回 H3 版，Qwen 页签写「未设」',
  favVersionTab(tree, 'qwen').props['data-empty'] === 'true' &&
    String((favTextInputFor(tree, 'h3') || { props: {} }).props.value) === 'H3 写的一句',
  textOf(favEditor(tree)).slice(0, 240),
)
const delH3 = findAll(
  favEditor(tree),
  (node) => node.type === 'button' && node.props['aria-label'] === '删掉这一条的 H3-Image 版',
)[0]
check(
  '只剩一版时「删除这一版」不可用（不许把这条删成空卡片）',
  Boolean(delH3) && delH3.props.disabled === true,
  JSON.stringify(delH3 && delH3.props.disabled),
)
check(
  '删掉的那一版在左栏标签上随之变成「未设」',
  String(textOf(favRows(tree)[0])).includes('未设'),
  String(textOf(favRows(tree)[0])),
)

press(tree, '关闭')
await settle()
tree = paint()
check(
  '关掉面板：Qwen 下没有这一版了，回到空态而不是空白',
  textOf(tree).includes('还没有 Qwen-Image-2.1 版'),
  textOf(tree).slice(0, 400),
)

// ---- ⑥ 新建时带的 mode = 当前页签那份清单（不是挑来那版的老归属）
SETTINGS.body.settings.imageProvider = 'h3'
setFavoritesFixture([TWO_VERSION])
localStore.clear()
tree = await mountText()
pickFavorite(tree, 'v1')
tree = paint()
fieldByLabel(tree, '给这条常用提示词起个名字').props.onChange({ target: { value: '海边日落' } })
tree = paint()
buttonByText(tree, '把上面这句存为常用').props.onClick()
await settle()
tree = paint()
const modePost = posts.filter((entry) => entry.url === '/api/glow/favorites').pop()
check(
  '从文生图这份清单存回去：请求里的 mode 是 text2image',
  Boolean(modePost) && modePost.body.mode === 'text2image' && modePost.body.provider === 'h3',
  JSON.stringify(modePost && modePost.body),
)

// 改图场景下新建，mode 就是 image2image（两份清单各自独立）。
setFavoritesFixture([])
localStore.clear()
setFavoritesFixture([])
tree = await mountRetouch()
press(tree, '管理常用提示词')
await settle()
tree = paint()
check(
  '从精修这边打开，管理面板落在「改图」这份清单',
  favModeTab(tree, 'image2image').props['aria-selected'] === true &&
    favModeTab(tree, 'text2image').props['aria-selected'] === false,
  String(favModeTab(tree, 'image2image').props['aria-selected']),
)
favAdd(tree).props.onClick()
tree = paint()
favNameInput(tree).props.onChange({ target: { value: '改图的一条' } })
tree = paint()
favTextInput(tree).props.onChange({ target: { value: '把背景换成纯色' } })
tree = paint()
favAction(tree, '保存这条').props.onClick()
await settle()
tree = paint()
const editModePost = posts.filter((entry) => entry.url === '/api/glow/favorites').pop()
check(
  '改图这份清单里新建：请求里的 mode 是 image2image',
  Boolean(editModePost) && editModePost.body.mode === 'image2image' &&
    editModePost.body.title === '改图的一条',
  JSON.stringify(editModePost && editModePost.body),
)

// ---- ⑦ 没有那一版时：同一个空框写下去就是补上（不再有「补一份」按钮）
SETTINGS.body.settings.imageProvider = 'h3'
setFavoritesFixture([ONLY_H3])
localStore.clear()
tree = await mountText()
press(tree, '管理常用提示词')
await settle()
tree = paint()
favVersionTab(tree, 'qwen').props.onClick()
tree = paint()
check(
  '没写的那一版页签写「未设」',
  String(textOf(favVersionTab(tree, 'qwen'))).includes('未设'),
  textOf(favVersionTab(tree, 'qwen')),
)
check(
  '没写的那一版也直接给一个空框（不用先点「补一份」）',
  Boolean(favTextInputFor(tree, 'qwen')) &&
    String(favTextInputFor(tree, 'qwen').props.value) === '' &&
    String(favTextInputFor(tree, 'qwen').props.placeholder).includes('写一段、点「保存修改」，就是给这条补上这一版'),
  String(favTextInputFor(tree, 'qwen') && favTextInputFor(tree, 'qwen').props.placeholder),
)
check(
  '「补一份」这个按钮已经删掉',
  !findAll(favEditor(tree), (node) => node.type === 'button' && textOf(node) === '补一份').length &&
    !textOf(favEditor(tree)).includes('补一份'),
  textOf(favEditor(tree)).slice(0, 220),
)
const updatesBeforeFill = updatesAll().length
if (favTextInputFor(tree, 'qwen')) {
  favTextInputFor(tree, 'qwen').props.onChange({ target: { value: '补上的 Qwen 版' } })
}
tree = paint()
favAction(tree, '保存修改').props.onClick()
await settle()
tree = paint()
const fillPost = updatesAll().pop()
check(
  '补的那一版发的是 update（provider=qwen），H3 那一版不跟着变',
  updatesAll().length === updatesBeforeFill + 1 && Boolean(fillPost) &&
    fillPost.body.provider === 'qwen' && fillPost.body.text === '补上的 Qwen 版',
  JSON.stringify(fillPost && fillPost.body),
)
favVersionTab(tree, 'h3').props.onClick()
tree = paint()
check(
  '补完之后 H3 版的原话一个字没动',
  String((favTextInputFor(tree, 'h3') || { props: {} }).props.value) === '只写了 H3 的那句',
  String((favTextInputFor(tree, 'h3') || { props: {} }).props.value),
)
check(
  '补完左栏两枚标签都变成「写着」的状态',
  Boolean(favRows(tree)[0]) && !String(textOf(favRows(tree)[0])).includes('未设'),
  String(favRows(tree)[0] && textOf(favRows(tree)[0])),
)
press(tree, '关闭')
await settle()
tree = paint()
providerChipOf(tree, 'Qwen-Image-2.1').props.onClick()
await settle()
tree = paint()
check(
  '补完之后 Qwen 下也看得见这条了（不用回管理里点第二次）',
  favoriteOptionText(tree).includes('只有 H3 的一条'),
  favoriteOptionText(tree),
)

// ============ 2.5.0：作品栏分页、查看结果、导出上限、最近记录展开
//
// 一次交付四样东西，都是为了同一个毛病：屏幕上的数字和真实的东西对不上。
//   ① 我的作品只读 60 张、没有计数行、没有翻页——第 61 张起永远看不见；
//   ② 任务记录的「查看结果」只在那 60 张里按名字找，老任务点了没反应；
//   ③ 批量导出/全选最多读 4000 张，超出静默不导；
//   ④ 「共 N 条」写着 40、列表只画 12 行，多出来的没有入口。
// 每一条都配一个反向断言：把行为改回去，对应断言必须变红。

/** 全屏画廊那层 dialog。 */
function viewerOf(tree) {
  return findAll(
    tree,
    (node) => node.type === 'dialog' && String(node.props.className || '').split(/\s+/).includes('mw-viewer'),
  )[0]
}

/** 网格上方那行「已显示 X / 共 N 张」自己的字。 */
function worksCountText() {
  const node = rowsOf(tree, 'mw-archcount')[0]
  return node ? textOf(node) : ''
}

// ---- ① 作品多于首屏：60 张 + 计数行 + 加载更多
const WORKS_TOTAL = 250
const worksMany = Array.from({ length: WORKS_TOTAL }, (_, index) => ({
  name: 'work-' + index + '.png',
  mode: 'text2image',
  prompt: '作品分页的第 ' + (index + 1) + ' 张',
  size: '1024x1024',
  fileUrl: '/api/glow/file/work-' + index + '.png',
  archived: false,
}))
replies.history = {
  status: 200,
  body: { items: worksMany, counts: { active: WORKS_TOTAL, archived: 0 } },
}
replies.archived = { status: 200, body: { items: [], counts: { active: WORKS_TOTAL, archived: 0 } } }
JOBS.body = { active: [], recent: [] }
tree = await mount()
check(
  '作品多于首屏时，第一屏仍是 60 张（打开面板不为全目录等）',
  rowsOf(tree, 'mw-card').length === 60,
  String(rowsOf(tree, 'mw-card').length),
)
check(
  '作品栏写清「已显示 60 / 共 250 张」',
  worksCountText() === '已显示 60 / 共 250 张',
  worksCountText(),
)
const worksMore = buttonByText(tree, '加载更多')
check('作品栏底下给了「加载更多」', Boolean(worksMore), textOf(tree).slice(-160))
const worksPageFrom = requests.length
if (worksMore) worksMore.props.onClick()
tree = paint()
const busyWorksMore = findAll(tree, (node) => node.type === 'button' && textOf(node) === '读取中…')[0]
check(
  '读下一页时按钮写「读取中…」并且点不动',
  Boolean(busyWorksMore) && busyWorksMore.props.disabled === true,
  String(busyWorksMore && busyWorksMore.props.disabled),
)
await settle()
tree = paint()
check(
  '下一页问的是 offset=60（首屏读了多少条就往后跳多少条）',
  requests.slice(worksPageFrom).some(
    (url) => url.includes('/history?') && url.includes('archived=0') && /offset=60\b/.test(url),
  ),
  requests.slice(worksPageFrom).join(' '),
)
check(
  '读回来是追加：250 张全都在',
  rowsOf(tree, 'mw-card').length === 250,
  String(rowsOf(tree, 'mw-card').length),
)
check(
  '计数跟着走到「已显示 250 / 共 250 张」',
  worksCountText() === '已显示 250 / 共 250 张',
  worksCountText(),
)
check(
  '读完之后「加载更多」消失',
  !findAll(tree, (node) => node.type === 'button' && textOf(node) === '加载更多').length,
  textOf(tree).slice(-160),
)
check(
  '读完由面板那一条播报说出来',
  toastText(tree).includes('作品都读完了'),
  toastText(tree),
)

// 作品没超过一屏时不许出现「加载更多」，也不许把计数说成还有剩。
replies.history = {
  status: 200,
  body: {
    items: worksMany.slice(0, 3),
    counts: { active: 3, archived: 0 },
  },
}
tree = await mount()
check(
  '作品只有 3 张时写「已显示 3 / 共 3 张」',
  worksCountText() === '已显示 3 / 共 3 张',
  worksCountText(),
)
check(
  '作品只有 3 张时没有「加载更多」',
  !findAll(tree, (node) => node.type === 'button' && textOf(node) === '加载更多').length,
  textOf(tree).slice(-160),
)

// 「本机留 N 条」的 N 跟着宿主走（/jobs 的 recordLimit），不是前端写死的 200。
JOBS.body = { active: [], recent: finishedJobs(1), recordLimit: 180 }
tree = await mount()
check(
  '「本机留 N 条」的 N 取宿主下发的 recordLimit',
  textOf(sectionOf(tree, '最近记录')).includes('本机留 180 条'),
  textOf(sectionOf(tree, '最近记录')),
)

// 归档/删除/新结果之后回到第一页重读：列表变了还接着用旧偏移量就会漏张。
replies.history = {
  status: 200,
  body: { items: worksMany, counts: { active: WORKS_TOTAL, archived: 0 } },
}
JOBS.body = { active: [], recent: [] }
tree = await mount()
buttonByText(tree, '加载更多').props.onClick()
await settle()
tree = paint()
check('重读之前先读到底（250 张）', rowsOf(tree, 'mw-card').length === 250, String(rowsOf(tree, 'mw-card').length))
press(tree, '归档')
await settle()
await settle()
tree = paint()
check(
  '归档之后回到第一页重读（60 张）',
  rowsOf(tree, 'mw-card').length === 60,
  String(rowsOf(tree, 'mw-card').length),
)
check(
  '回到第一页后计数也回到「已显示 60 / 共 250 张」',
  worksCountText() === '已显示 60 / 共 250 张',
  worksCountText(),
)

// ---- ② 查看结果：排在首屏之外、或已归档的图也要打得开
replies.history = {
  status: 200,
  body: { items: worksMany, counts: { active: WORKS_TOTAL, archived: 0 } },
}
JOBS.body = {
  active: [],
  recent: [
    {
      id: 'done-deep',
      status: 'done',
      note: '很久以前画的那张',
      finishedAt: 1700000000000,
      items: [{ name: 'work-200.png' }],
    },
  ],
}
tree = await mount()
press(tree, '最近记录')
tree = paint()
const deepFrom = requests.length
const viewDeep = buttonByText(tree, '查看结果')
check('记录上有「查看结果」', Boolean(viewDeep), textOf(tree).slice(0, 200))
if (viewDeep) viewDeep.props.onClick()
await settle()
tree = paint()
check(
  '点「查看结果」会按名字往下翻（不再只认首屏 60 张）',
  requests
    .slice(deepFrom)
    .some((url) => url.includes('/history?') && url.includes('archived=all') && /offset=200\b/.test(url)),
  requests.slice(deepFrom).join(' '),
)
check('翻到之后画廊真的打开了', Boolean(viewerOf(tree)), textOf(tree).slice(0, 200))
check(
  '画廊打开的是那一页里的这张（第 1 / 50 张）',
  textOf(viewerOf(tree) || { props: {} }).includes('第 1 / 50 张'),
  textOf(viewerOf(tree) || { props: {} }).slice(0, 160),
)

// 图真的没了：如实说一声，而不是点了没反应。
JOBS.body = {
  active: [],
  recent: [
    {
      id: 'done-gone',
      status: 'done',
      note: '那张已经删掉的',
      finishedAt: 1700000000000,
      items: [{ name: 'gone.png' }],
    },
  ],
}
tree = await mount()
press(tree, '最近记录')
tree = paint()
const viewGone = buttonByText(tree, '查看结果')
if (viewGone) viewGone.props.onClick()
await settle()
tree = paint()
check(
  '图找不到时明说「这张已经不在了」',
  toastText(tree).includes('这张已经不在了'),
  toastText(tree),
)
check('图找不到时不假装打开画廊', !viewerOf(tree), textOf(tree).slice(0, 160))

// ---- ③ 导出/全选的 4000 张上限：说清"还有多少没读到"
const BATCH_TOTAL = 420
const batchMany = Array.from({ length: BATCH_TOTAL }, (_, index) => ({
  name: 'batch-' + index + '.png',
  mode: 'text2image',
  prompt: '导出上限的第 ' + (index + 1) + ' 张',
  size: '1024x1024',
  fileUrl: '/api/glow/file/batch-' + index + '.png',
  archived: false,
}))
// 服务端说这个范围有 5000 张，一次只读得到 420 条就断页（真实上限是 20 页 × 200）。
replies.history = {
  status: 200,
  body: { items: batchMany, counts: { active: 5000, archived: 0 } },
}
JOBS.body = { active: [], recent: [] }
tree = await mount()
buttonByText(tree, '批量导出').props.onClick()
await settle()
await settle()
tree = paint()
check(
  '操作条上的计数带分母：「已选 0 张 / 共 420 张」',
  batchText(tree).includes('已选 0 张 / 共 420 张'),
  batchText(tree),
)
check(
  '范围里还有没读到的张数时，操作条明说还剩多少、这次只能导多少',
  batchText(tree).includes('还有 4580 张没读到') && batchText(tree).includes('只能导前 420 张'),
  batchText(tree),
)
check(
  '读不完时提醒按「未归档 / 已归档」分开导',
  batchText(tree).includes('分开导'),
  batchText(tree),
)

// ---- ④ 最近记录：12 行 + 「展开另外 N 条」
replies.history = { status: 200, body: { items: [], counts: { active: 0, archived: 0 } } }
JOBS.body = { active: [], recent: finishedJobs(20) }
tree = await mount()
press(tree, '最近记录')
tree = paint()
check(
  '最近记录先只铺 12 行',
  rowsOf(tree, 'mw-jobsrow').length === 12,
  String(rowsOf(tree, 'mw-jobsrow').length),
)
check(
  '标题同时写清「共 20 条」和「本机留 200 条」',
  textOf(sectionOf(tree, '最近记录')).includes('共 20 条') &&
    textOf(sectionOf(tree, '最近记录')).includes('本机留 200 条'),
  textOf(sectionOf(tree, '最近记录')),
)
const expandMore = buttonByText(tree, '展开另外 8 条')
check('多出来的 8 条有「展开另外 8 条」这个入口', Boolean(expandMore), textOf(tree).slice(-200))
if (expandMore) expandMore.props.onClick()
tree = paint()
check(
  '展开后 20 条都看得见（不是丢在磁盘里）',
  rowsOf(tree, 'mw-jobsrow').length === 20,
  String(rowsOf(tree, 'mw-jobsrow').length),
)
const collapseMore = buttonByText(tree, '收起另外 8 条')
check('展开后可以再收起来', Boolean(collapseMore), textOf(tree).slice(-200))
if (collapseMore) collapseMore.props.onClick()
tree = paint()
check(
  '收起后回到 12 行',
  rowsOf(tree, 'mw-jobsrow').length === 12,
  String(rowsOf(tree, 'mw-jobsrow').length),
)

// ============ 2.5.1：2000 字看得见、按人眼一个字算、模板文案与行为对齐
//
// 三件事：
//   ① 指令框超 2000 字过去是静默截断、框边一个字都不写，用户不知道边界在哪；
//   ② 40 / 2000 这两个数，界面按字符串长度算、后端按字素算，带表情的名字会被提前切掉；
//   ③ 面板写着「空格子不会带上去」「至少写一句主角」，与真实行为正好相反（手册写的是对的）。

// ---- ① 字数就在输入框下面
replies.history = { status: 200, body: { items: [], counts: { active: 0, archived: 0 } } }
JOBS.body = { active: [], recent: [] }
tree = await mountIn('写一句话出图')
check(
  '文生图指令框下面写着「0 / 2000」',
  textOf(tree).includes('0 / 2000'),
  textOf(tree).slice(0, 200),
)
check(
  '指令框不再用 maxLength（它按字符串长度算，会把表情算成好几个字）',
  fieldByLabel(tree, '你想画什么').props.maxLength === undefined,
  String(fieldByLabel(tree, '你想画什么').props.maxLength),
)
// 2000 个汉字再加一个表情：只截到 2000 个字，且不把表情切成半个。
const FAMILY = '👨‍👩‍👧‍👦'
fieldByLabel(tree, '你想画什么').props.onChange({ target: { value: '画'.repeat(2000) + FAMILY } })
tree = paint()
check(
  '写到 2001 个字时只留 2000 个（按人眼一个字算）',
  String(fieldByLabel(tree, '你想画什么').props.value) === '画'.repeat(2000),
  String(fieldByLabel(tree, '你想画什么').props.value).length + ' 个字符',
)
// 500 个家庭 emoji = 500 个字（字符串长度 3500）：按字符串算会在 250 个处就停。
fieldByLabel(tree, '你想画什么').props.onChange({ target: { value: FAMILY.repeat(500) } })
tree = paint()
check(
  '500 个家庭 emoji 算 500 个字，不会被提前截断',
  String(fieldByLabel(tree, '你想画什么').props.value) === FAMILY.repeat(500) &&
    textOf(tree).includes('500 / 2000'),
  textOf(tree).slice(0, 200),
)

// ---- ② 「加点风格」也按同一个上限收口，并说一声
fieldByLabel(tree, '你想画什么').props.onChange({ target: { value: '画'.repeat(1998) } })
tree = paint()
press(tree, '电影感')
tree = paint()
check(
  '快到上限时再加风格词，会明说「已经到 2000 字上限」',
  toastText(tree).includes('已经到 2000 字上限'),
  toastText(tree),
)
check(
  '加完之后不会超过 2000 个字',
  String(fieldByLabel(tree, '你想画什么').props.value).length <= 2000,
  String(fieldByLabel(tree, '你想画什么').props.value).length + ' 个字符',
)

// ---- ③ 精修框也有字数
tree = await mountIn(null)
check(
  '精修指令框下面也写着「0 / 2000」',
  textOf(tree).includes('0 / 2000'),
  textOf(tree).slice(0, 200),
)
fieldByLabel(tree, '想让这张图怎么变').props.onChange({ target: { value: FAMILY.repeat(1200) } })
tree = paint()
check(
  '精修框：1200 个家庭 emoji 算 1200 个字，照样不截',
  String(fieldByLabel(tree, '想让这张图怎么变').props.value) === FAMILY.repeat(1200),
  String(fieldByLabel(tree, '想让这张图怎么变').props.value).length + ' 个字符',
)

// ---- ④ 模板两句文案与真实行为对齐
tree = await mountIn('写一句话出图')
check('能打开「按模板填」', toggleTemplate(tree))
tree = paint()
check(
  '说明改成「空着的格子会按常识补齐」（与后端和用户手册一致）',
  textOf(tree).includes('空着的格子会按常识补齐') && !textOf(tree).includes('空格子不会带上去'),
  textOf(tree).slice(0, 260),
)
check(
  '标签改成「五格任填一格即可」（后端判据就是任填一格）',
  textOf(tree).includes('五格任填一格即可'),
  textOf(tree).slice(0, 260),
)

// ============ 2.5.2：被收口的参数都说一声、选图与粘贴走同一条路
//
// 四件事，都是「系统替用户改了值，但一个字都不说」：
//   ① 12 MB 的照片选文件时被直接退回，而粘贴同一张却能进（粘贴会缩到 2048）；
//   ② 切到 Qwen 时「2 张」被改成 1 张，只改不说；
//   ③ 编号填 -5 或 12.7，提交时被悄悄当成随机/取整；
//   ④ 设置里清空地址、把等待填成 0，保存后都被换成默认值，也不说。

// ---- ① 大图不再直接退回：先压缩，压完仍超才拒
replies.history = { status: 200, body: { items: [], counts: { active: 0, archived: 0 } } }
JOBS.body = { active: [], recent: [] }
tree = await mountIn(null)
const bigPhoto = { name: 'big.png', type: 'image/png', size: 12 * 1024 * 1024, bytes: pngBytes(4000, 3000) }
const pickedBig = await pickImage(tree, bigPhoto)
tree = paint()
check(
  '12 MB 的图能被选进来（不再「先压缩一下再选」直接退回）',
  pickedBig && !toastText(tree).includes('超过 8 MB'),
  toastText(tree),
)
check(
  '选进来时说明「已自动压缩到 …」',
  toastText(tree).includes('已自动压缩'),
  toastText(tree),
)
check(
  '选进来的图确实在面板里（预览框有图）',
  findAll(tree, (node) => node.type === 'img' && String(node.props.src || '').startsWith('data:image/png')).length > 0,
  textOf(tree).slice(0, 200),
)

// ---- ② 编号填错的当场提示（不等到提交后被悄悄改掉）
tree = await mountIn('写一句话出图')
if (!seedParts(tree).select) {
  press(tree, '更多设置（一般不用动）')
  tree = paint()
}
seedParts(tree).select.props.onChange({ target: { value: 'fixed' } })
tree = paint()
seedParts(tree).input.props.onChange({ target: { value: '-5' } })
tree = paint()
check(
  '编号填负数时框下面说「要填 0 或正整数」',
  textOf(tree).includes('编号要填 0 或正整数'),
  textOf(tree).slice(-200),
)
seedParts(tree).input.props.onChange({ target: { value: '12.7' } })
tree = paint()
check(
  '编号填小数时框下面说清会按 12 处理',
  textOf(tree).includes('会按 12 处理'),
  textOf(tree).slice(-200),
)
seedParts(tree).input.props.onChange({ target: { value: '8888' } })
tree = paint()
check(
  '编号填对之后那句提示消失',
  !textOf(tree).includes('编号要填 0 或正整数') && !textOf(tree).includes('会按 12 处理'),
  textOf(tree).slice(-200),
)

// ---- ③ 设置：清空地址 / 等待填 0，保存后明确说被换成了默认值
tree = await mount()
pressByLabel(tree, '设置')
await settle()
tree = paint()
const settingsNode = dialogOf(tree, 'glow-settings-title')
check('设置对话框打开', Boolean(settingsNode))
const settingInputs = settingsNode ? findAll(settingsNode, (node) => node.type === 'input') : []
const queueField = settingInputs.find((node) => String(node.props.value || '') === 'http://127.0.0.1:9742')
check('找到队列地址输入框', Boolean(queueField), JSON.stringify(settingInputs.map((node) => String(node.props.value || ''))))
if (queueField) queueField.props.onChange({ target: { value: '' } })
tree = paint()
const saveBtn = buttonByText(dialogOf(tree, 'glow-settings-title') || tree, '保存并生效')
if (saveBtn) saveBtn.props.onClick()
await settle()
tree = paint()
check(
  '清空地址后保存：明说「已用默认地址（不是断开连接）」',
  toastText(tree).includes('已用默认地址') && toastText(tree).includes('不是断开'),
  toastText(tree),
)

// 等待时长只在「直连出图」下出现：切过去再把它填成 0。
const syncChip = buttonByText(dialogOf(tree, 'glow-settings-title') || tree, '直连出图（旧方式）')
check('设置里能切到「直连出图」', Boolean(syncChip))
if (syncChip) syncChip.props.onClick()
await settle()
tree = paint()
const syncDialog = dialogOf(tree, 'glow-settings-title') || tree
const timeoutField = findAll(syncDialog, (node) => node.type === 'input' && node.props.type === 'number')[0]
check('切到直连后出现「一次请求最多等多久」', Boolean(timeoutField), textOf(syncDialog).slice(0, 200))
if (timeoutField) timeoutField.props.onChange({ target: { value: '0' } })
tree = paint()
const saveBtn2 = buttonByText(dialogOf(tree, 'glow-settings-title') || tree, '保存并生效')
if (saveBtn2) saveBtn2.props.onClick()
await settle()
tree = paint()
check(
  '等待填 0 后保存：明说「已按默认 30 分钟保存」',
  toastText(tree).includes('30 分钟'),
  toastText(tree),
)

// 负数：真正的落点是宿主夹到最少 1 分钟，文案不能再说成「留空」。
const timeoutAgain = findAll(
  dialogOf(tree, 'glow-settings-title') || tree,
  (node) => node.type === 'input' && node.props.type === 'number',
)[0]
check('保存后还能接着改等待时长', Boolean(timeoutAgain))
if (timeoutAgain) timeoutAgain.props.onChange({ target: { value: '-5' } })
tree = paint()
const saveBtnNeg = buttonByText(dialogOf(tree, 'glow-settings-title') || tree, '保存并生效')
if (saveBtnNeg) saveBtnNeg.props.onClick()
await settle()
tree = paint()
check(
  '等待填负数后保存：说「只认 1–120 分钟，已按 1 分钟保存」，不说成留空',
  toastText(tree).includes('只认 1–120 分钟') &&
    toastText(tree).includes('已按 1 分钟') &&
    !toastText(tree).includes('留空'),
  toastText(tree),
)

// Qwen 自己的队列地址留空也要说一句：客户端不先把默认地址补上，宿主收到空串会
// 悄悄换成默认地址，界面却什么都不说（验收时抓到的同类静默改值）。
const qwenAddrChip = buttonByText(dialogOf(tree, 'glow-settings-title') || tree, 'Qwen-Image-2.1')
check('设置里能切到 Qwen', Boolean(qwenAddrChip))
if (qwenAddrChip) qwenAddrChip.props.onClick()
await settle()
tree = paint()
const qwenAddrDialog = dialogOf(tree, 'glow-settings-title') || tree
const qwenAddrField = findAll(
  qwenAddrDialog,
  (node) => node.type === 'input' && node.props['aria-label'] === 'Qwen 队列地址',
)[0]
check('切到 Qwen 后能改它的队列地址', Boolean(qwenAddrField), textOf(qwenAddrDialog).slice(0, 200))
if (qwenAddrField) qwenAddrField.props.onChange({ target: { value: '' } })
tree = paint()
const qwenAddrSave = buttonByText(dialogOf(tree, 'glow-settings-title') || tree, '保存并生效')
if (qwenAddrSave) qwenAddrSave.props.onClick()
await settle()
tree = paint()
check(
  'Qwen 地址留空后保存：明说「Qwen 地址留空，已用默认地址」',
  toastText(tree).includes('Qwen 地址留空') && toastText(tree).includes('默认地址'),
  toastText(tree),
)

SETTINGS.body.settings.imageProvider = 'h3'
setFavoritesFixture([])
localStore.clear()
// ---------------------------------------------------------------------- 收尾

if (failed > 0) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
console.log(`界面规则检查通过：${passed} 项断言全部成立`)
// A three-second toast timer is still armed; the assertions are done.
process.exit(0)


