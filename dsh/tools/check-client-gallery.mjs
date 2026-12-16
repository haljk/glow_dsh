/**
 * 右侧作品区（两栏页签 + 统一缩略图）与全屏画廊的行为检查。
 *
 * 这里跑的是 client.js 的真实客户端部分：模块工厂、`window.__ModuleLoader__`、
 * 打桩的 fetch、一个够用的假 React（useState/useRef/useMemo/useEffect）和假 DOM。
 * 断言读的是渲染出来的节点与状态，不是对源码做正则扫描——除了三条样式契约
 * （缩略图的固定比例、cover 裁切、右轨的绝对定位竖排），那三条本来就只存在于 CSS。
 *
 * 覆盖：
 *   A. 默认页签是「我的作品」；tablist/tab/tabpanel 语义、aria-selected、方向键切换。
 *   B. 两栏卡片缩略图容器同一个类名、同一个固定比例；图坏了也占住方框。
 *   C. 两栏各有自己的空态：还没有作品 / 归档箱是空的。
 *   D. 点卡片打开画廊：大图 + 缩略图带，点第 3 张换第 3 张，方向键翻页，Esc 关闭，
 *      打开时焦点进到查看器里。
 *   E. 动作移到右侧竖排；没有「在新窗口打开」；没有原图时不摆对比按钮。
 *   F. 归档仍然一键生效且不删除，删除仍然先问一句。
 *   G. 对比：有原图时默认就是「并排对比」；并排/滑动/只看结果互切且能切回；
 *      滑动对比的分界线在、能拖、左右方向键可微调、两图落在同一个矩形里；
 *      没有原图时那组按钮不出现，换成一句说明。
 *   H. 右轨：垂直居中（top 50% + translateY(-50%)）、高度封顶、内部滚动，
 *      页码在最上面且完整可读、随翻页更新，窄屏也不藏。
 *   I. 两张已完成作品对比：我的作品与归档箱都能进入对比选择、最多两张并显示顺序、
 *      跨页签保留选择、开始对比后并排 / 滑动复用同一套逻辑（缩放同步、分界线、关闭复位）。
 *
 *   node tools/check-client-gallery.mjs
 *
 * 失败时逐条打印 `FAIL 名称 — 证据` 并 exit 1。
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
    // 真 React 在提交阶段挂 ref，这里在造节点时就挂上：组件的 effect 里读
    // ref.current 时，假元素已经在，focus()/showModal() 才能被真的走一遍。
    if (props && props.ref) bindRef(props.ref)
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

// ---------------------------------------------------------------- ref stubs

/**
 * 真 React 里 ref 在 DOM 建好之后、effect 之前挂上去。这个假 DOM 没有提交
 * 阶段，所以用 getter 惰性给每个 ref 一个稳定的假元素：读 ref.current 时元素
 * 已经在，effect 里的 focus()/showModal() 就能被真的走一遍。
 */
const focusedElements = new Set()

function elementFor(ref) {
  let el = refElements.get(ref)
  if (el) return el
  const handlers = new Map()
  el = {
    open: false,
    scrollTop: 0,
    showModal() {
      this.open = true
    },
    close() {
      this.open = false
      this.emit('close')
    },
    focus() {
      focusedElements.add(this)
      this.focused = true
    },
    blur() {},
    scrollIntoView() {},
    scrollTo(options) {
      if (!options || options.top === undefined) {
        this.scrollTop = 0
        return
      }
      this.scrollTop = options.top
    },
    querySelector() {
      return null
    },
    setPointerCapture() {},
    addEventListener(type, fn) {
      const list = handlers.get(type) || []
      list.push(fn)
      handlers.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = handlers.get(type) || []
      handlers.set(type, list.filter((entry) => entry !== fn))
    },
    emit(type, event) {
      for (const fn of (handlers.get(type) || []).slice()) fn(event || {})
    },
  }
  refElements.set(ref, el)
  return el
}

const refElements = new WeakMap()

function bindRef(ref) {
  if (!ref || typeof ref !== 'object' || ref.__galleryHarnessRef) return
  Object.defineProperty(ref, 'current', {
    configurable: true,
    get: () => elementFor(ref),
    set: () => {},
  })
  ref.__galleryHarnessRef = true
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
  bindRef(node.props.ref)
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

const windowListeners = new Map()

globalThis.window = {
  addEventListener(type, fn) {
    const list = windowListeners.get(type) || []
    list.push(fn)
    windowListeners.set(type, list)
  },
  removeEventListener(type, fn) {
    const list = windowListeners.get(type) || []
    windowListeners.set(type, list.filter((entry) => entry !== fn))
  },
}

/** Fire a window-level keydown, the way a real key press reaches the panel. */
function pressWindowKey(key) {
  const event = {
    key,
    prevented: false,
    preventDefault() {
      this.prevented = true
    },
  }
  for (const fn of (windowListeners.get('keydown') || []).slice()) fn(event)
  return event
}

globalThis.document = {
  head: { appendChild() {} },
  body: { isConnected: true },
  activeElement: null,
  createElement(tag) {
    const name = String(tag).toUpperCase()
    return {
      tagName: name,
      textContent: '',
      setAttribute() {},
      click() {},
      remove() {},
    }
  },
  querySelector: () => null,
}

globalThis.requestAnimationFrame = (fn) => {
  setTimeout(fn, 0)
  return 0
}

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

let timerId = 0
globalThis.setInterval = () => {
  timerId += 1
  return timerId
}
globalThis.clearInterval = () => {}

// --------------------------------------------------------------- fake backend

const CAPABILITIES = {
  status: 200,
  body: {
    image: { ok: true, mode: 'queue', maxEdge: 2048, multipleOf: 32 },
    imageTimeoutMs: 1800000,
  },
}
const SETTINGS = {
  status: 200,
  body: {
    settings: {
      imageApiMode: 'queue',
      imageBaseUrl: 'http://127.0.0.1:9742',
      imageSyncBaseUrl: 'http://127.0.0.1:9741',
      outputDir: '',
      imageTimeoutMs: 1800000,
      keepReferenceCopies: true,
    },
    defaults: {
      imageBaseUrl: 'http://127.0.0.1:9742',
      imageSyncBaseUrl: 'http://127.0.0.1:9741',
    },
  },
}
const PRESETS = { status: 200, body: { presets: [], roles: [] } }
const JOBS = { status: 200, body: { active: [], recent: [] } }

const replies = {
  history: { status: 200, body: { items: [], counts: { archived: 0 } } },
  archived: { status: 200, body: { items: [] } },
  favorites: { status: 200, body: { items: [] } },
}

const requests = []
const posts = []

globalThis.fetch = async (url, init) => {
  const target = String(url)
  requests.push(target)
  if (init && init.body) {
    posts.push({
      url: target,
      body: JSON.parse(String(init.body)),
      method: String((init && init.method) || 'GET'),
    })
  }
  let reply = { status: 200, body: {} }
  if (target.startsWith('/api/glow/history')) {
    reply = /archived=1/.test(target) ? replies.archived : replies.history
  } else if (target.startsWith('/api/glow/favorites')) {
    reply = replies.favorites
  } else if (target.startsWith('/api/glow/capabilities')) {
    reply = CAPABILITIES
  } else if (target.startsWith('/api/glow/settings')) {
    reply = SETTINGS
  } else if (target.startsWith('/api/glow/presets')) {
    reply = PRESETS
  } else if (target.startsWith('/api/glow/jobs')) {
    reply = JOBS
  } else if (target.startsWith('/api/glow/archive')) {
    reply = { status: 200, body: { ok: true } }
  } else if (target.startsWith('/api/glow/delete')) {
    reply = { status: 200, body: { ok: true } }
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

const ctx = {
  effect(fn) {
    fn()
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
const watch = {
  setPanelOpen() {},
  snapshot: () => [],
  dismiss() {},
  start() {},
  stop() {},
}

// ------------------------------------------------------------------- driving

function paint() {
  const tree = expand(render(Workbench, {}, 'main'))
  effects.length = 0
  return tree
}

async function settle() {
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

async function mount() {
  instances.clear()
  effects.length = 0
  paint()
  await settle()
  paint()
  await settle()
  return paint()
}

function findByClass(tree, className) {
  return findAll(
    tree,
    (node) => String(node.props.className || '').split(/\s+/).includes(className),
  )
}

function buttonByText(tree, label) {
  return findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0]
}

function tabByText(tree, label) {
  return findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab' && textOf(node) === label)[0]
}

function tablistOf(tree) {
  return findAll(tree, (node) => node.props.role === 'tablist')[0]
}

function tabpanelOf(tree) {
  return findAll(tree, (node) => node.props.role === 'tabpanel')[0]
}

function cardList(tree) {
  return findByClass(tree, 'mw-card')
}

function thumbButtons(tree) {
  return findAll(
    tree,
    (node) => node.type === 'button' && String(node.props.className || '').split(/\s+/).includes('mw-thumbbtn'),
  )
}

function thumbs(tree) {
  return findByClass(tree, 'mw-thumb')
}

function viewerOf(tree) {
  return findAll(
    tree,
    (node) => node.type === 'dialog' && String(node.props.className || '').split(/\s+/).includes('mw-viewer'),
  )[0]
}

function viewerRail(tree) {
  const root = viewerOf(tree)
  return root
    ? findAll(root, (node) => String(node.props.className || '').split(/\s+/).includes('mw-viewerbar'))[0]
    : undefined
}

function railButton(tree, label) {
  const rail = viewerRail(tree)
  if (!rail) return undefined
  return findAll(rail, (node) => node.type === 'button' && textOf(node) === label)[0]
}

function stripOf(tree) {
  const root = viewerOf(tree)
  return root ? findAll(root, (node) => String(node.props.className || '').split(/\s+/).includes('mw-strip'))[0] : undefined
}

function stripThumbs(tree) {
  const strip = stripOf(tree)
  return strip ? findAll(strip, (node) => node.type === 'button') : []
}

function bigImageOf(tree) {
  const root = viewerOf(tree)
  return root
    ? findAll(root, (node) => node.type === 'img' && String(node.props.className || '').split(/\s+/).includes('mw-viewerimg'))[0]
    : undefined
}

function cssBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp('(?:^|[\\s,;])' + escaped + '\\s*\\{([^}]*)\\}').exec(source)
  return match ? match[1] : ''
}

const WORK_ITEMS = ['晨光.png', '山间的雾.png', '雨后的街道.png', '海边的窗台.png'].map((name, index) => ({
  name,
  mode: 'text2image',
  size: index === 3 ? '896x1216' : '1024x1024',
  prompt: '第 ' + (index + 1) + ' 张的描述',
  fileUrl: '/api/glow/file/' + encodeURIComponent(name),
  archived: false,
}))
const ARCHIVED_ITEMS = ['旧的稿子.png', '去年的海报.png'].map((name) => ({
  name,
  mode: 'image2image',
  size: '1024x1024',
  prompt: '归档的那张',
  fileUrl: '/api/glow/file/' + encodeURIComponent(name),
  archived: true,
}))

function worksWith(items) {
  replies.history = { status: 200, body: { items, counts: { archived: ARCHIVED_ITEMS.length } } }
}

// ---------------------------------------- A. 两栏页签：默认「我的作品」与键盘切换

replies.archived = { status: 200, body: { items: ARCHIVED_ITEMS } }
worksWith(WORK_ITEMS)
let tree = await mount()

const tablist = tablistOf(tree)
check('右侧有 role="tablist" 的页签条', Boolean(tablist), textOf(tree).slice(0, 120))
check('页签条有可读名字', Boolean(tablist && tablist.props['aria-label'] === '作品'), JSON.stringify(tablist && tablist.props['aria-label']))
const tabs = findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab')
check('一共两个页签', tabs.length === 2, String(tabs.length))
check('第一个页签是「我的作品」', Boolean(tabs[0]) && textOf(tabs[0]) === '我的作品', tabs[0] ? textOf(tabs[0]) : 'none')
check(
  '第二个页签带归档条数',
  Boolean(tabs[1]) && textOf(tabs[1]) === '归档箱（2）',
  tabs[1] ? textOf(tabs[1]) : 'none',
)
check('默认选中「我的作品」', Boolean(tabs[0]) && tabs[0].props['aria-selected'] === true, JSON.stringify(tabs[0] && tabs[0].props['aria-selected']))
check('归档箱默认没被选中', Boolean(tabs[1]) && tabs[1].props['aria-selected'] === false, JSON.stringify(tabs[1] && tabs[1].props['aria-selected']))
check(
  '默认页签是可 Tab 进入的那一个（roving tabindex）',
  Boolean(tabs[0]) && tabs[0].props.tabIndex === 0 && tabs[1].props.tabIndex === -1,
  JSON.stringify([tabs[0] && tabs[0].props.tabIndex, tabs[1] && tabs[1].props.tabIndex]),
)

const worksPanel = tabpanelOf(tree)
check('内容区有 role="tabpanel"', Boolean(worksPanel), textOf(tree).slice(0, 120))
check(
  '内容区由当前页签命名',
  Boolean(worksPanel) && worksPanel.props['aria-labelledby'] === 'glow-tab-works',
  JSON.stringify(worksPanel && worksPanel.props['aria-labelledby']),
)
check('默认只列出「我的作品」这一栏', cardList(tree).length === WORK_ITEMS.length, String(cardList(tree).length))
check('四张作品都有缩略图按钮', thumbButtons(tree).length === WORK_ITEMS.length, String(thumbButtons(tree).length))
check(
  '每张卡片里恰好一个统一缩略图容器',
  cardList(tree).every((card) => findByClass(card, 'mw-thumb').length === 1),
  cardList(tree).map((card) => findByClass(card, 'mw-thumb').length).join(','),
)

// ---------------------------------------------- B. 缩略图：同一个类、同一个方框

const worksThumbClasses = thumbs(tree).map((node) => String(node.props.className || ''))
check(
  '作品栏的缩略图容器统一用 mw-thumb',
  worksThumbClasses.every((name) => name.split(/\s+/).includes('mw-thumb')),
  worksThumbClasses.join(' | '),
)
check(
  '缩略图不再按每张图的长宽各设各的比例',
  findAll(tree, (node) => node.type === 'img' && node.props.style && node.props.style.aspectRatio).length === 0,
  String(findAll(tree, (node) => node.type === 'img' && node.props.style && node.props.style.aspectRatio).length),
)
const thumbCss = cssBody('.mw-thumb')
check('缩略图容器写着固定宽高比', /aspect-ratio:\s*4\s*\/\s*5/.test(thumbCss), thumbCss)
const thumbImgCss = cssBody('.mw-thumbimg')
check('缩略图按 cover 裁切填满方框', /object-fit:\s*cover/.test(thumbImgCss), thumbImgCss)
check('缩略图失败时仍然占住方框', /\.mw-thumb \.mw-imgfallback\s*\{[^}]*position:\s*absolute/.test(source), '')

// 切到归档箱：同一套类名，条数跟着变
const archiveTab = tabByText(tree, '归档箱（2）')
check('归档箱页签可以点', Boolean(archiveTab))
if (archiveTab) archiveTab.props.onClick()
await settle()
tree = paint()
check('切到归档箱后它被选中', tabByText(tree, '归档箱（2）').props['aria-selected'] === true)
check('「我的作品」随即取消选中', tabByText(tree, '我的作品').props['aria-selected'] === false)
check(
  '内容区改由归档页签命名',
  tabpanelOf(tree).props['aria-labelledby'] === 'glow-tab-archive',
  JSON.stringify(tabpanelOf(tree).props['aria-labelledby']),
)
check('归档箱列出两条', cardList(tree).length === ARCHIVED_ITEMS.length, String(cardList(tree).length))
const archiveThumbClasses = thumbs(tree).map((node) => String(node.props.className || ''))
check(
  '两栏缩略图容器类名一致（尺寸统一）',
  archiveThumbClasses.length === ARCHIVED_ITEMS.length &&
    archiveThumbClasses.every((name) => name === 'mw-thumb') &&
    new Set(worksThumbClasses.concat(archiveThumbClasses)).size === 1,
  JSON.stringify([worksThumbClasses, archiveThumbClasses]),
)
check(
  '归档条目保留「移出归档」和「删除」',
  Boolean(buttonByText(cardList(tree)[0], '移出归档')) && Boolean(buttonByText(cardList(tree)[0], '删除')),
  textOf(cardList(tree)[0]).slice(0, 120),
)

// 方向键：焦点也跟着选中项走
tablistOf(tree).props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
tree = paint()
check('→ 键从归档箱绕回「我的作品」', tabByText(tree, '我的作品').props['aria-selected'] === true)
check(
  '方向键切换把焦点带到新页签',
  focusedElements.has(tabByText(tree, '我的作品').props.ref.current),
  '焦点没有落到「我的作品」上',
)
tablistOf(tree).props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} })
tree = paint()
check('← 键回到归档箱', tabByText(tree, '归档箱（2）').props['aria-selected'] === true)
tablistOf(tree).props.onKeyDown({ key: 'Home', preventDefault() {} })
tree = paint()
check('Home 键回到第一个页签', tabByText(tree, '我的作品').props['aria-selected'] === true)

// ------------------------------------------------ C. 两栏各自的空态，互不相同

replies.history = { status: 200, body: { items: [], counts: { archived: 0 } } }
replies.archived = { status: 200, body: { items: [] } }
tree = await mount()
const emptyNotices = findAll(tree, (node) => String(node.props.className || '').split(/\s+/).includes('mw-empty'))
const worksEmptyText = emptyNotices.length > 0 ? textOf(emptyNotices[0]) : ''
check('作品栏为空时说「还没有作品」', worksEmptyText.includes('还没有作品'), worksEmptyText || textOf(tree).slice(0, 160))
check('作品栏为空时不再出现另一栏的空态', !textOf(tree).includes('归档箱是空的'), textOf(tree).slice(0, 160))
tabByText(tree, '归档箱（0）').props.onClick()
await settle()
tree = paint()
const archiveEmpty = findAll(tree, (node) => String(node.props.className || '').split(/\s+/).includes('mw-empty'))
const archiveEmptyText = archiveEmpty.length > 0 ? textOf(archiveEmpty[0]) : ''
check('归档箱为空时说「归档箱是空的」', archiveEmptyText.includes('归档箱是空的'), archiveEmptyText || textOf(tree).slice(0, 160))
check('归档箱为空时不说「还没有作品」', !textOf(tree).includes('还没有作品'), textOf(tree).slice(0, 160))
check('两处空态是两句不同的话', Boolean(worksEmptyText) && Boolean(archiveEmptyText) && worksEmptyText !== archiveEmptyText)

// -------------------------------------------------- D. 画廊：大图 + 缩略图带

replies.archived = { status: 200, body: { items: ARCHIVED_ITEMS } }
worksWith(WORK_ITEMS)
tree = await mount()

const cardThumbs = thumbButtons(tree)
check('每张卡片都能点开', cardThumbs.length === WORK_ITEMS.length, String(cardThumbs.length))
cardThumbs[1].props.onClick()
tree = paint()
const viewer = viewerOf(tree)
check('点卡片打开了全屏画廊', Boolean(viewer), textOf(tree).slice(0, 120))
check(
  '画廊是原生 <dialog>（Esc 由浏览器关）',
  Boolean(viewer) && viewer.type === 'dialog',
  viewer ? viewer.type : 'none',
)
const big = bigImageOf(tree)
check('大图在，并且带着这张图的描述作为 alt', Boolean(big) && big.props.alt === WORK_ITEMS[1].prompt, big ? String(big.props.alt) : 'none')
check(
  '大图看的是点开的那一张（完整 contain，不再裁）',
  Boolean(big) && big.props.src === WORK_ITEMS[1].fileUrl,
  big ? String(big.props.src) : 'none',
)
const viewerImgCss = cssBody('.mw-viewerimg')
check('大图用 contain，裁切只发生在缩略图', /object-fit:\s*contain/.test(viewerImgCss), viewerImgCss)

const strip = stripOf(tree)
check('画廊下方有缩略图带', Boolean(strip), textOf(tree).slice(0, 120))
check('缩略图带里的张数等于列表张数', stripThumbs(tree).length === WORK_ITEMS.length, String(stripThumbs(tree).length))
check(
  '缩略图都是按钮，并带「第 N 张：文件名」',
  stripThumbs(tree).length === WORK_ITEMS.length &&
    stripThumbs(tree).every((node, index) =>
      (node.props['aria-label'] || '').includes('第 ' + (index + 1) + ' 张：') &&
        (node.props['aria-label'] || '').includes(WORK_ITEMS[index].name)),
  stripThumbs(tree).map((node) => node.props['aria-label']).join(' | '),
)
check(
  '当前这张有 aria-current',
  stripThumbs(tree).filter((node) => node.props['aria-current'] === 'true').length === 1 &&
    stripThumbs(tree)[1].props['aria-current'] === 'true',
  stripThumbs(tree).map((node) => String(node.props['aria-current'])).join(','),
)

stripThumbs(tree)[2].props.onClick()
tree = paint()
check(
  '点第 3 张缩略图，大图换成第 3 张',
  bigImageOf(tree).props.src === WORK_ITEMS[2].fileUrl,
  String(bigImageOf(tree).props.src),
)
check('选中态跟着移到第 3 张', stripThumbs(tree)[2].props['aria-current'] === 'true' && stripThumbs(tree)[1].props['aria-current'] !== 'true')

pressWindowKey('ArrowRight')
tree = paint()
check('→ 键切到下一张', bigImageOf(tree).props.src === WORK_ITEMS[3].fileUrl, String(bigImageOf(tree).props.src))
pressWindowKey('ArrowLeft')
tree = paint()
check('← 键切回上一张', bigImageOf(tree).props.src === WORK_ITEMS[2].fileUrl, String(bigImageOf(tree).props.src))

// -------- E. 右轨：竖排、无「在新窗口打开」；这一张没有原图，所以不摆对比按钮

const rail = viewerRail(tree)
check('动作条还在，并且是右侧竖排那一条', Boolean(rail), textOf(tree).slice(0, 120))
const railCss = cssBody('.mw-viewerbar')
check('右轨用绝对定位贴在右侧', /position:\s*absolute/.test(railCss) && /inset-inline-end:/.test(railCss), railCss)
check('右轨纵向排列', /flex-direction:\s*column/.test(railCss), railCss)
check('大图区给右轨留了位置，图不会被盖住', /\.mw-stage\s*\{[^}]*padding:\s*[^;]*140px/.test(source), '')
check(
  '右轨是半透明底（窄屏也能看见下面的图）',
  /background:\s*color-mix\(in oklab, Canvas 82%, transparent\)/.test(railCss),
  railCss,
)
const narrowCss = (/@media \(max-width: 640px\) \{([\s\S]*?)\n\}/.exec(source) || [null, ''])[1]
check(
  '窄屏右轨折成图标，文字只留给读屏',
  /\.mw-vglyph\s*\{\s*display:\s*inline/.test(narrowCss) && /\.mw-vlabel\s*\{[^}]*clip-path/.test(narrowCss),
  narrowCss.slice(0, 160),
)

check('保留「关闭」', Boolean(railButton(tree, '关闭')), rail ? textOf(rail) : 'no rail')
check('保留上一张 / 下一张', Boolean(railButton(tree, '上一张')) && Boolean(railButton(tree, '下一张')))
check('保留缩放（− / + 与百分比）', Boolean(railButton(tree, '−')) && Boolean(railButton(tree, '+')))
check('保留「按实际像素看」', Boolean(railButton(tree, '按实际像素看')), rail ? textOf(rail) : 'no rail')
const downloadLink = findAll(rail, (node) => node.type === 'a' && textOf(node) === '下载')[0]
check(
  '保留下载（带 download 的链接）',
  Boolean(downloadLink) && downloadLink.props.download === WORK_ITEMS[2].name,
  JSON.stringify(downloadLink && downloadLink.props),
)
check('保留「归档」', Boolean(railButton(tree, '归档')), rail ? textOf(rail) : 'no rail')
check('保留「删除」（危险样式）', Boolean(railButton(tree, '删除')) && String(railButton(tree, '删除').props.className).includes('danger'))
check('没有「在新窗口打开」', !textOf(tree).includes('在新窗口打开'), textOf(tree).slice(0, 200))
// WORK_ITEMS 都是写一句话画出来的，本来就没有原图：对比那一组按钮不出现。
check('这张没有原图：不出现并排对比 / 滑动对比', !textOf(tree).includes('并排对比') && !textOf(tree).includes('滑动对比'))
check(
  '没有原图时右轨里写清楚原因',
  Boolean(
    findAll(
      viewerRail(tree),
      (node) => String(node.props.className || '').split(/\s+/).includes('mw-vnoRef'),
    )[0],
  ) && textOf(viewerRail(tree)).includes('没有原图'),
  textOf(viewerRail(tree)).slice(0, 200),
)
check('没有原图时只显示一张大图', findAll(viewer, (node) => node.type === 'img' && String(node.props.className || '').includes('mw-viewerimg')).length === 1)

// 打开时焦点进到查看器里：关闭按钮是 initialFocus
const closeButton = railButton(tree, '关闭')
check('打开画廊后焦点落在「关闭」上', Boolean(closeButton) && focusedElements.has(closeButton.props.ref.current))

// ------------------------------------------- F. 删除问一句、归档一键但不删

const deletePosts = () => posts.filter((entry) => entry.url === '/api/glow/delete').length
const archivePosts = () => posts.filter((entry) => entry.url === '/api/glow/archive').length

const beforeDelete = deletePosts()
railButton(tree, '删除').props.onClick()
tree = paint()
check('点「删除」没有直接删', deletePosts() === beforeDelete, String(deletePosts() - beforeDelete))
const confirm = findAll(tree, (node) => node.type === 'dialog' && node.props['aria-labelledby'] === 'glow-delete-title')[0]
check('先弹二次确认', Boolean(confirm) && textOf(confirm).includes('会删掉这张图'), textOf(confirm || tree).slice(0, 120))
const confirmButtons = confirm ? findAll(confirm, (node) => node.type === 'button') : []
check('确认框里安全的那个排在前面', confirmButtons.length === 2 && textOf(confirmButtons[0]) === '不删了', confirmButtons.map(textOf).join('/'))
confirmButtons[1].props.onClick()
await settle()
tree = paint()
check('确认之后才真的删', deletePosts() === beforeDelete + 1, String(deletePosts() - beforeDelete))
const deletePost = posts.filter((entry) => entry.url === '/api/glow/delete').pop()
check('删的是画廊里这一张', Boolean(deletePost) && deletePost.body.name === WORK_ITEMS[2].name, JSON.stringify(deletePost && deletePost.body))

const beforeArchive = archivePosts()
check('归档之前画廊还开着', Boolean(viewerOf(tree)))
railButton(tree, '归档').props.onClick()
await settle()
tree = paint()
check('点「归档」发出了归档请求', archivePosts() === beforeArchive + 1, String(archivePosts() - beforeArchive))
check('归档没有顺手删掉东西', deletePosts() === beforeDelete + 1, String(deletePosts() - beforeDelete - 1))
check('归档后这张不再出现在缩略图带里', !stripThumbs(tree).some((node) => (node.props['aria-label'] || '').includes(WORK_ITEMS[2].name)))

// 移出归档：归档箱里打开，标签是「移出归档」
replies.archived = { status: 200, body: { items: ARCHIVED_ITEMS } }
tree = await mount()
tabByText(tree, '归档箱（2）').props.onClick()
await settle()
tree = paint()
thumbButtons(tree)[0].props.onClick()
tree = paint()
check('归档箱里的图也能打开画廊', Boolean(viewerOf(tree)))
check('已归档的那张写着「移出归档」', Boolean(railButton(tree, '移出归档')), viewerRail(tree) ? textOf(viewerRail(tree)) : 'no rail')

// -------------------------------------------------------------- Esc 关闭

const openDialog = viewerOf(tree)
check('画廊以原生对话框打开', Boolean(openDialog))
const dialogEl = openDialog && openDialog.props.ref ? openDialog.props.ref.current : null
check('对话框元素在，Esc 才有关闭的落点', Boolean(dialogEl) && typeof dialogEl.emit === 'function')
// 原生 <dialog> 收到 Esc 会关掉自己并派发 close；Modal 把它变成「收起查看器」。
if (dialogEl) dialogEl.emit('close')
tree = paint()
check('Esc（关闭对话框）之后画廊收起', !viewerOf(tree), textOf(tree).slice(0, 120))

// 关掉之后回到卡片按钮：卡片还在，能再次打开
check('关掉之后作品还在，可以再点开', thumbButtons(tree).length > 0)
thumbButtons(tree)[0].props.onClick()
tree = paint()
check('可以再次打开画廊', Boolean(viewerOf(tree)))

// ============== G. 对比：默认并排、三种方式互切、滑动分界线、无原图不摆按钮

const REF_ONE = '原图-1.png'
const REF_TWO = '原图-2.png'
const CMP_ITEMS = [
  {
    name: '改之前.png',
    mode: 'image2image',
    size: '1024x1024',
    prompt: '改之前的那张',
    fileUrl: '/api/glow/file/' + encodeURIComponent('改之前.png'),
    archived: false,
    refFiles: [REF_ONE],
  },
  {
    name: '改之后.png',
    mode: 'image2image',
    size: '896x1216',
    prompt: '改之后的那张',
    fileUrl: '/api/glow/file/' + encodeURIComponent('改之后.png'),
    archived: false,
    refFiles: [REF_ONE, REF_TWO],
  },
  {
    name: '凭空画的.png',
    mode: 'text2image',
    size: '1024x1024',
    prompt: '凭空画的那张',
    fileUrl: '/api/glow/file/' + encodeURIComponent('凭空画的.png'),
    archived: false,
  },
]

worksWith(CMP_ITEMS)
replies.archived = { status: 200, body: { items: [] } }
tree = await mount()
thumbButtons(tree)[0].props.onClick()
tree = paint()
check('有原图的那张能打开', Boolean(viewerOf(tree)))

function modeGroupOf(t) {
  const railNode = viewerRail(t)
  return railNode
    ? findAll(
        railNode,
        (node) => String(node.props.className || '').split(/\s+/).includes('mw-vcmpgroup'),
      )[0]
    : undefined
}

function modeButtonOf(t, label) {
  const group = modeGroupOf(t)
  return group ? findAll(group, (node) => node.type === 'button' && textOf(node) === label)[0] : undefined
}

function cmpColsOf(t) {
  const row = findByClass(t, 'mw-cmprow')[0]
  return row
    ? findAll(row, (node) => String(node.props.className || '').split(/\s+/).includes('mw-cmpcol'))
    : []
}

function wipeBoxOf(t) {
  return findByClass(t, 'mw-wipebox')[0]
}

function dividerOf(t) {
  return findAll(
    t,
    (node) =>
      node.props &&
      node.props.role === 'slider' &&
      String(node.props['aria-label'] || '').includes('分界线'),
  )[0]
}

const group = modeGroupOf(tree)
check('有原图时右轨出现一组「显示方式」按钮', Boolean(group), textOf(viewerRail(tree)).slice(0, 200))
check(
  '这一组是 role="group" 且带可读名字',
  Boolean(group) && group.props.role === 'group' && group.props['aria-label'] === '显示方式',
  JSON.stringify(group && { role: group.props.role, label: group.props['aria-label'] }),
)
check(
  '三种显示方式都在：并排 / 滑动 / 只看结果',
  ['并排对比', '滑动对比', '只看结果'].every((label) => Boolean(modeButtonOf(tree, label))),
  group ? textOf(group) : 'no group',
)

const defaultSide = modeButtonOf(tree, '并排对比')
check(
  '默认进入就是「并排对比」：选中态落在它上面',
  Boolean(defaultSide) && defaultSide.props['aria-pressed'] === true,
  JSON.stringify(defaultSide && defaultSide.props['aria-pressed']),
)
check(
  '选中态不是只靠颜色：还有 on 类、内描边与加粗',
  Boolean(defaultSide) &&
    String(defaultSide.props.className).split(/\s+/).includes('on') &&
    /box-shadow/.test(cssBody(".mw-vbtn[aria-pressed='true']")) &&
    /font-weight/.test(cssBody(".mw-vbtn[aria-pressed='true']")),
  defaultSide ? String(defaultSide.props.className) : 'none',
)
check(
  '默认不是滑动对比，也不是只看结果',
  modeButtonOf(tree, '滑动对比').props['aria-pressed'] === false &&
    modeButtonOf(tree, '只看结果').props['aria-pressed'] === false,
)

// 并排：参考图一列、结果一列
const cols = cmpColsOf(tree)
check('并排对比真的并排出两列', cols.length === 2, String(cols.length))
const colImgs = cols.map((col) => findAll(col, (node) => node.type === 'img')[0])
check(
  '左列放原图，右列放结果',
  Boolean(colImgs[0]) && colImgs[0].props.src === '/api/glow/file/' + encodeURIComponent(REF_ONE) &&
    Boolean(colImgs[1]) && colImgs[1].props.src === CMP_ITEMS[0].fileUrl,
  JSON.stringify(colImgs.map((node) => node && node.props.src)),
)
check(
  '两列各带一句说明（参考图 1 / 生成结果）',
  textOf(tree).includes('参考图 1') && textOf(tree).includes('生成结果'),
  textOf(viewerOf(tree)).slice(0, 200),
)
check(
  '并排时「按实际像素看」先禁用（对比看的是两张一起）',
  Boolean(railButton(tree, '按实际像素看')) && railButton(tree, '按实际像素看').props.disabled === true,
  JSON.stringify(railButton(tree, '按实际像素看') && railButton(tree, '按实际像素看').props.disabled),
)

// 并排放大（用户反馈：放大曾把整栏画框一起放大，结果压到左边原图）：
// 画幅大小不变，照片在各自栏内放大并被裁边；两栏同一倍率、同一平移量，看的是同一处。
const sidePlus = findAll(
  viewerRail(tree),
  (node) => node.type === 'button' && node.props['aria-label'] === '放大',
)[0]
check('并排状态有放大按钮可用', Boolean(sidePlus) && sidePlus.props.disabled !== true)
if (sidePlus) sidePlus.props.onClick()
tree = paint()
const sideColsZoomed = cmpColsOf(tree)
const sideFrames = sideColsZoomed.map((col) => findByClass(col, 'mw-zoom')[0])
const sideImgsZoomed = sideColsZoomed.map((col) => findAll(col, (node) => node.type === 'img')[0])
check(
  '并排放大：栏框本身不再带缩放/平移变换（左右画幅大小不变）',
  sideFrames.length === 2 &&
    sideFrames.every(
      (node) => Boolean(node) && !(node.props.style && /scale|translate/.test(String(node.props.style.transform || ''))),
    ),
  JSON.stringify(sideFrames.map((node) => node && node.props.style)),
)
check(
  '并排放大：放大落在照片上，两栏同一倍率（同一处同步放大）',
  sideImgsZoomed.length === 2 &&
    sideImgsZoomed.every((node) =>
      /translate\(0px, 0px\) scale\(1\.25\)/.test(String((node && node.props.style && node.props.style.transform) || '')),
    ) &&
    sideImgsZoomed[0].props.style.transform === sideImgsZoomed[1].props.style.transform,
  JSON.stringify(sideImgsZoomed.map((node) => node && node.props.style)),
)
const sideZoomCss = cssBody('.mw-cmpcol .mw-zoom')
check(
  '并排放大：每栏是一扇固定大小的窗，放大的照片裁在栏内（不侵占隔壁栏）',
  /overflow:\s*hidden/.test(sideZoomCss),
  sideZoomCss,
)
const sideStage = findByClass(tree, 'mw-stage')[0]
sideStage.props.onPointerDown({
  button: 0, pointerId: 7, clientX: 100, clientY: 100,
  currentTarget: { setPointerCapture() {} },
})
sideStage.props.onPointerMove({ pointerId: 7, clientX: 130, clientY: 108 })
tree = paint()
const sideImgsPanned = cmpColsOf(tree).map((col) => findAll(col, (node) => node.type === 'img')[0])
check(
  '并排放大后拖动：两栏照片一起平移同一距离（同一处同步看）',
  sideImgsPanned.length === 2 &&
    sideImgsPanned.every((node) =>
      /translate\(30px, 8px\) scale\(1\.25\)/.test(String((node.props.style || {}).transform || '')),
    ) &&
    sideImgsPanned[0].props.style.transform === sideImgsPanned[1].props.style.transform,
  JSON.stringify(sideImgsPanned.map((node) => node && node.props.style)),
)
findByClass(tree, 'mw-stage')[0].props.onPointerUp({ pointerId: 7, clientX: 130, clientY: 108 })
tree = paint()

// 滑动对比：分界线、同一矩形、方向键微调
modeButtonOf(tree, '滑动对比').props.onClick()
tree = paint()
check(
  '切到滑动对比：选中态移到它上面',
  modeButtonOf(tree, '滑动对比').props['aria-pressed'] === true &&
    modeButtonOf(tree, '并排对比').props['aria-pressed'] === false,
)
const divider = dividerOf(tree)
check('滑动对比有分界线（role="slider"）', Boolean(divider), textOf(viewerOf(tree)).slice(0, 160))
check(
  '分界线写着当前位置并说明方向键可用',
  Boolean(divider) &&
    divider.props['aria-valuenow'] === 50 &&
    divider.props['aria-valuemin'] === 0 &&
    divider.props['aria-valuemax'] === 100 &&
    String(divider.props['aria-label']).includes('方向键'),
  JSON.stringify(divider && divider.props),
)
const box = wipeBoxOf(tree)
const boxLayers = box ? findAll(box, (node) => node.type === 'img') : []
check('两张图落在同一个矩形里（同一个 wipebox）', Boolean(box) && boxLayers.length === 2, String(boxLayers.length))
const wipeCss = (/\.mw-wipebox img\s*\{([^}]*)\}/.exec(source) || [null, ''])[1]
check(
  '两层都铺满那个矩形，比例按结果对齐（cover 裁的是原图）',
  /position:\s*absolute/.test(wipeCss) && /object-fit:\s*cover/.test(wipeCss) && /inset:\s*0/.test(wipeCss),
  wipeCss,
)
const over = findByClass(tree, 'mw-wipeover')[0]
check(
  '上面那层只露出左边一半（分界线 50%）',
  Boolean(over) && String(over.props.style && over.props.style.clipPath) === 'inset(0 50% 0 0)',
  JSON.stringify(over && over.props.style),
)
const beforeArrows = stripThumbs(tree).findIndex((node) => node.props['aria-current'] === 'true')
const leftKey = pressWindowKey('ArrowLeft')
tree = paint()
check(
  '← 键把分界线往左挪 4%（不是翻页）',
  dividerOf(tree).props['aria-valuenow'] === 46 &&
    leftKey.prevented === true &&
    stripThumbs(tree).findIndex((node) => node.props['aria-current'] === 'true') === beforeArrows,
  String(dividerOf(tree).props['aria-valuenow']) + ' / prevented=' + String(leftKey.prevented),
)
pressWindowKey('ArrowRight')
tree = paint()
check('→ 键把分界线挪回来', dividerOf(tree).props['aria-valuenow'] === 50, String(dividerOf(tree).props['aria-valuenow']))

// 只看结果
modeButtonOf(tree, '只看结果').props.onClick()
tree = paint()
check(
  '切到只看结果：只剩一张大图',
  cmpColsOf(tree).length === 0 &&
    !wipeBoxOf(tree) &&
    findAll(tree, (node) => node.type === 'img' && String(node.props.className || '').includes('mw-viewerimg')).length === 1,
  String(findAll(tree, (node) => node.type === 'img').length),
)
check(
  '「只看结果」被选中、另外两个取消选中',
  modeButtonOf(tree, '只看结果').props['aria-pressed'] === true &&
    modeButtonOf(tree, '并排对比').props['aria-pressed'] === false &&
    modeButtonOf(tree, '滑动对比').props['aria-pressed'] === false,
)
check(
  '只看结果时「按实际像素看」恢复可用',
  Boolean(railButton(tree, '按实际像素看')) && railButton(tree, '按实际像素看').props.disabled === false,
  JSON.stringify(railButton(tree, '按实际像素看') && railButton(tree, '按实际像素看').props.disabled),
)

// 切回并排：三种方式能来回切
modeButtonOf(tree, '并排对比').props.onClick()
tree = paint()
check(
  '能切回并排对比',
  cmpColsOf(tree).length === 2 && modeButtonOf(tree, '并排对比').props['aria-pressed'] === true,
  String(cmpColsOf(tree).length),
)

// 缩略图带切换大图（对比布局下也照样换）
stripThumbs(tree)[1].props.onClick()
tree = paint()
check(
  '缩略图带能换大图：第二张是两张原图的那张',
  cmpColsOf(tree).length === 3 &&
    textOf(tree).includes('参考图 2') &&
    findAll(viewerOf(tree), (node) => node.type === 'img' && String(node.props.className || '').includes('mw-viewerimg'))
      .some((node) => node.props.src === CMP_ITEMS[1].fileUrl),
  String(cmpColsOf(tree).length),
)

// 没有原图的那张：对比按钮整组消失，换成一句说明
stripThumbs(tree)[2].props.onClick()
tree = paint()
check(
  '翻到没有原图的那张：对比按钮整组消失',
  !modeGroupOf(tree) && !textOf(tree).includes('并排对比') && !textOf(tree).includes('滑动对比'),
  textOf(viewerRail(tree)).slice(0, 200),
)
check(
  '并且说清楚「这张没有原图」',
  Boolean(findByClass(viewerRail(tree), 'mw-vnoRef')[0]) && textOf(viewerRail(tree)).includes('没有原图'),
  textOf(viewerRail(tree)).slice(0, 200),
)
check(
  '没有原图就回到只看结果（一张大图）',
  cmpColsOf(tree).length === 0 && !wipeBoxOf(tree) && Boolean(bigImageOf(tree)),
)

// 再翻回有原图的那张：对比自己回来，不用再点一次
stripThumbs(tree)[1].props.onClick()
tree = paint()
check(
  '翻回有原图的那张，对比自动恢复（不用再点一次）',
  Boolean(modeGroupOf(tree)) && modeButtonOf(tree, '并排对比').props['aria-pressed'] === true,
  modeGroupOf(tree) ? textOf(modeGroupOf(tree)) : 'no group',
)

// 从「只看结果」带着 1:1 切回并排：进对比时要把 1:1 状态关掉。
// 否则滚轮、缩放按钮与拖动都被旧状态挡住，键盘却还能放大（并排的缩放会一半失灵）。
modeButtonOf(tree, '只看结果').props.onClick()
tree = paint()
railButton(tree, '按实际像素看').props.onClick()
tree = paint()
modeButtonOf(tree, '并排对比').props.onClick()
tree = paint()
const plusAfterActual = findAll(
  viewerRail(tree),
  (node) => node.type === 'button' && node.props['aria-label'] === '放大',
)[0]
check(
  '从只看结果带 1:1 切回并排：退出按实际像素看（按钮文字回到「按实际像素看」）',
  Boolean(findByClass(tree, 'mw-cmprow')[0]) && cmpColsOf(tree).length >= 2 &&
    Boolean(railButton(tree, '按实际像素看')) &&
    !Boolean(railButton(tree, '适应屏幕')),
  JSON.stringify({ actualPixel: Boolean(railButton(tree, '按实际像素看')), fit: Boolean(railButton(tree, '适应屏幕')) }),
)
check(
  '从只看结果带 1:1 切回并排：缩放按钮可用（不被旧的 1:1 状态禁用）',
  Boolean(plusAfterActual) && plusAfterActual.props.disabled !== true &&
    Boolean(railButton(tree, '按实际像素看')) && railButton(tree, '按实际像素看').props.disabled === true,
  JSON.stringify({ plus: plusAfterActual && plusAfterActual.props.disabled }),
)

// 无原图那张被迫只看结果、开了 1:1，翻回有原图那张自动恢复并排时同样要关掉 1:1
stripThumbs(tree)[2].props.onClick()
tree = paint()
const actualOnForcedSingle = railButton(tree, '按实际像素看')
if (actualOnForcedSingle) actualOnForcedSingle.props.onClick()
tree = paint()
stripThumbs(tree)[1].props.onClick()
tree = paint()
const plusAfterRestore = findAll(
  viewerRail(tree),
  (node) => node.type === 'button' && node.props['aria-label'] === '放大',
)[0]
check(
  '翻回有原图自动恢复并排：退出 1:1（按钮文字回到「按实际像素看」）',
  Boolean(findByClass(tree, 'mw-cmprow')[0]) && cmpColsOf(tree).length >= 2 &&
    Boolean(railButton(tree, '按实际像素看')) &&
    !Boolean(railButton(tree, '适应屏幕')),
  JSON.stringify({ actualPixel: Boolean(railButton(tree, '按实际像素看')), fit: Boolean(railButton(tree, '适应屏幕')) }),
)
check(
  '翻回有原图自动恢复并排：缩放按钮可用且从 100% 起步',
  Boolean(plusAfterRestore) && plusAfterRestore.props.disabled !== true &&
    Boolean(railButton(tree, '按实际像素看')) && railButton(tree, '按实际像素看').props.disabled === true &&
    textOf(viewerRail(tree)).includes('100%'),
  plusAfterRestore ? textOf(viewerRail(tree)) : 'no zoom button',
)

// =========== H. 右轨：垂直居中、高度封顶、页码在最上面且完整可读

stripThumbs(tree)[1].props.onClick()
tree = paint()
const railNow = viewerRail(tree)
check(
  '右轨身上带「垂直居中」的标记类',
  Boolean(railNow) && String(railNow.props.className).split(/\s+/).includes('mw-vrail-center'),
  railNow ? String(railNow.props.className) : 'none',
)
const centerCss = cssBody('.mw-vrail-center')
check(
  '用 top:50% + translateY(-50%) 垂直居中',
  /inset-block-start:\s*50%/.test(centerCss) || /top:\s*50%/.test(centerCss),
  centerCss,
)
check('用 translateY(-50%) 把自己回拉一半', /translateY\(-50%\)/.test(centerCss), centerCss)
check(
  '高度封顶在可视区内（内容再多也不会顶出去）',
  /max-height:\s*calc\(100%\s*-\s*32px\)/.test(centerCss),
  centerCss,
)
const railCssNow = cssBody('.mw-viewerbar')
check(
  '超出的部分在右轨内部滚动，而不是被裁掉',
  /overflow-y:\s*auto/.test(railCssNow),
  railCssNow,
)
check(
  '不再用上下同时拉伸（那正是首尾被切掉的原因）',
  !/inset-block:/.test(railCssNow) && !/inset-block-start:[^;]*[;\s]+inset-block-end:/.test(railCssNow),
  railCssNow,
)
check('内边距上下左右一致，居中才是视觉居中', /padding:\s*8px\s*;/.test(railCssNow), railCssNow)

const pageNode = railNow && railNow.props ? railNow.props.children[0] : null
check(
  '页码是右轨里的第一件事',
  Boolean(pageNode) && String(pageNode.props.className).split(/\s+/).includes('mw-vpage'),
  pageNode ? String(pageNode.props.className) : 'none',
)
check(
  '页码完整可读（第 2 / 3 张）',
  Boolean(pageNode) && textOf(pageNode).includes('第 2 / 3 张'),
  pageNode ? textOf(pageNode) : 'none',
)
const pageCss = cssBody('.mw-vpage')
check('页码钉在轨道顶部，滚不走', /position:\s*sticky/.test(pageCss), pageCss)
check(
  '张数再多也不截断：不写 nowrap，也不用省略号',
  !/white-space:\s*nowrap/.test(pageCss) && !/text-overflow:\s*ellipsis/.test(pageCss),
  pageCss,
)
const narrowCssNow = (/@media \(max-width: 640px\) \{([\s\S]*?)\n\}/.exec(source) || [null, ''])[1]
check(
  '窄屏页码缩成「2 / 3」但绝不被藏掉',
  /\.mw-vpagefull\s*\{\s*display:\s*none/.test(narrowCssNow) &&
    /\.mw-vpageshort\s*\{\s*display:\s*inline/.test(narrowCssNow) &&
    !/\.mw-vpage\s*\{[^}]*display:\s*none/.test(narrowCssNow),
  narrowCssNow.slice(0, 200),
)
stripThumbs(tree)[0].props.onClick()
tree = paint()
check(
  '翻页之后页码跟着变（第 1 / 3 张）',
  textOf(viewerRail(tree).props.children[0]).includes('第 1 / 3 张'),
  textOf(viewerRail(tree).props.children[0]),
)

// =========== I. 两张已完成作品对比：作品集与归档箱都能选两张，沿用并排 / 滑动对比

function pairBarOf(t) {
  return findAll(
    t,
    (node) =>
      String(node.props.className || '').split(/\s+/).includes('mw-batchbar') &&
      node.props['aria-label'] === '对比两张作品',
  )[0]
}

function pairEntryOf(t) {
  return findAll(t, (node) => node.type === 'button' && textOf(node) === '对比两张')[0]
}

function buttonInNode(root, label) {
  return findAll(root, (node) => node.type === 'button' && textOf(node) === label)[0]
}

function pairChecksOf(t) {
  return cardList(t).map((card) => findAll(card, (node) => node.props.role === 'checkbox')[0])
}

// 两张作品对比的下沿要带模型标签与完整生成时间；给 I 节单独的合成记录（不改公共夹具）。
const pairWorks = WORK_ITEMS.map((item, index) => ({
  ...item,
  provider: index === 0 ? 'qwen' : 'h3',
  providerLabel: index === 0 ? 'Qwen-Image-2.1' : 'H3-Image',
  createdAt: new Date(2026, 11, 16, 13, 34, index).getTime(),
}))
const pairArchived = ARCHIVED_ITEMS.map((item, index) => ({
  ...item,
  provider: 'h3',
  providerLabel: 'H3-Image',
  createdAt: new Date(2026, 11, 16, 14, 5, index).getTime(),
}))

replies.archived = { status: 200, body: { items: pairArchived } }
worksWith(pairWorks)
tree = await mount()

const worksPairEntry = pairEntryOf(tree)
check('「我的作品」有「对比两张」入口', Boolean(worksPairEntry), textOf(tree).slice(0, 160))
if (worksPairEntry) worksPairEntry.props.onClick()
tree = paint()
const pairBar0 = pairBarOf(tree)
check(
  '进入对比选择：作品集底部出现对比操作条，写「已选 0 / 2 张」，「开始对比」先禁用',
  Boolean(pairBar0) && textOf(pairBar0).includes('已选 0 / 2 张') &&
    Boolean(buttonInNode(pairBar0, '开始对比')) &&
    buttonInNode(pairBar0, '开始对比').props.disabled === true,
  pairBar0 ? textOf(pairBar0) : 'no bar',
)
const pairChecks0 = pairChecksOf(tree)
check(
  '对比选择态：每张卡片有「选中用于对比」勾选框（角色 checkbox）',
  pairChecks0.length === WORK_ITEMS.length &&
    pairChecks0.every((node) => Boolean(node) && node.props['aria-label'] === '选中这张用于对比'),
  JSON.stringify(pairChecks0.map((node) => node && node.props['aria-label'])),
)

thumbButtons(tree)[0].props.onClick()
tree = paint()
thumbButtons(tree)[1].props.onClick()
tree = paint()
const pairBar2 = pairBarOf(tree)
check(
  '点两张作品：计数变成「已选 2 / 2 张」且「开始对比」可用',
  Boolean(pairBar2) && textOf(pairBar2).includes('已选 2 / 2 张') &&
    Boolean(buttonInNode(pairBar2, '开始对比')) &&
    buttonInNode(pairBar2, '开始对比').props.disabled === false,
  pairBar2 ? textOf(pairBar2) : 'no bar',
)
const pairChecks2 = pairChecksOf(tree)
check(
  '先选的标 1、后选的标 2（决定并排左右与滑动上下）',
  Boolean(pairChecks2[0]) && textOf(pairChecks2[0]) === '1' && pairChecks2[0].props['aria-checked'] === true &&
    Boolean(pairChecks2[1]) && textOf(pairChecks2[1]) === '2' && pairChecks2[1].props['aria-checked'] === true,
  JSON.stringify(pairChecks2.map(textOf)),
)
thumbButtons(tree)[2].props.onClick()
tree = paint()
check(
  '第三张不替换已选的两张：仍是 2 / 2，并提示一次只能对比两张',
  Boolean(pairBarOf(tree)) && textOf(pairBarOf(tree)).includes('已选 2 / 2 张') &&
    textOf(tree).includes('一次只能对比两张'),
  textOf(tree).slice(-180),
)

buttonInNode(pairBarOf(tree), '开始对比').props.onClick()
tree = paint()
const pairModal = findByClass(tree, 'mw-pairviewer')[0]
check(
  '点「开始对比」打开两张作品对比弹层',
  Boolean(pairModal) && pairModal.type === 'dialog' && Boolean(pairModal.props.ref) &&
    String(pairModal.props['aria-label'] || '').includes('对比'),
  JSON.stringify(pairModal && { label: pairModal.props['aria-label'], cls: pairModal.props.className }),
)
const pairSideCols = cmpColsOf(tree)
const pairSideImgs = pairSideCols.map((col) => findAll(col, (node) => node.type === 'img')[0])
check(
  '两张作品对比默认并排：左栏是第 1 张、右栏是第 2 张',
  pairSideCols.length === 2 && pairSideImgs.length === 2 &&
    Boolean(pairSideImgs[0]) && pairSideImgs[0].props.src === WORK_ITEMS[0].fileUrl &&
    Boolean(pairSideImgs[1]) && pairSideImgs[1].props.src === WORK_ITEMS[1].fileUrl,
  JSON.stringify(pairSideImgs.map((node) => node && node.props.src)),
)
const pairCaptions = findAll(
  viewerOf(tree),
  (node) => String(node.props.className || '').split(/\s+/).includes('mw-cmpcap'),
).map((node) => textOf(node))
check(
  '两张作品对比的说明带作品序号、模型标签与完整生成时间（如 作品 1 Qwen 2026-12-16 13:34:00）',
  pairCaptions.length === 2 &&
    pairCaptions[0] === '作品 1 Qwen 2026-12-16 13:34:00' &&
    pairCaptions[1] === '作品 2 H3 2026-12-16 13:34:01',
  JSON.stringify(pairCaptions),
)
check(
  '两张作品对比的说明不出现「参考图」与「只看结果」',
  !textOf(viewerOf(tree)).includes('参考图') && !textOf(viewerOf(tree)).includes('只看结果'),
  textOf(viewerOf(tree)).slice(0, 200),
)
check(
  '显示方式有并排与滑动两枚（并排默认选中）',
  Boolean(modeButtonOf(tree, '并排对比')) && modeButtonOf(tree, '并排对比').props['aria-pressed'] === true &&
    Boolean(modeButtonOf(tree, '滑动对比')) && modeButtonOf(tree, '滑动对比').props['aria-pressed'] === false &&
    !modeButtonOf(tree, '只看结果'),
  modeGroupOf(tree) ? textOf(modeGroupOf(tree)) : 'no group',
)
const pairPlus = findAll(
  viewerRail(tree),
  (node) => node.type === 'button' && node.props['aria-label'] === '放大',
)[0]
if (pairPlus) pairPlus.props.onClick()
tree = paint()
const pairImgsZoomed = cmpColsOf(tree).map((col) => findAll(col, (node) => node.type === 'img')[0])
check(
  '两张作品对比放大：两图同一倍率同步放大，栏框本身不带变换',
  Boolean(pairPlus) && pairImgsZoomed.length === 2 &&
    pairImgsZoomed.every((node) =>
      /^translate\(0px, 0px\) scale\(1\.25\)$/.test(String((node.props.style || {}).transform || '')),
    ) &&
    pairImgsZoomed[0].props.style.transform === pairImgsZoomed[1].props.style.transform &&
    cmpColsOf(tree).every((col) => {
      const frame = findByClass(col, 'mw-zoom')[0]
      return Boolean(frame) && !(frame.props.style && /scale|translate/.test(String(frame.props.style.transform || '')))
    }),
  JSON.stringify(pairImgsZoomed.map((node) => node && node.props.style)),
)

modeButtonOf(tree, '滑动对比').props.onClick()
tree = paint()
const pairWipeBox = wipeBoxOf(tree)
const pairWipeLayers = pairWipeBox ? findAll(pairWipeBox, (node) => node.type === 'img') : []
check(
  '两张作品对比的滑动方式：沿用同一矩形，第 1 张在上层、第 2 张在下层',
  Boolean(pairWipeBox) && pairWipeLayers.length === 2 &&
    pairWipeLayers[0].props.src === WORK_ITEMS[1].fileUrl &&
    pairWipeLayers[1].props.src === WORK_ITEMS[0].fileUrl,
  JSON.stringify(pairWipeLayers.map((node) => node.props.src)),
)
check(
  '切到滑动后选中态移到「滑动对比」，分界线位于 50%',
  modeButtonOf(tree, '滑动对比').props['aria-pressed'] === true &&
    Boolean(dividerOf(tree)) && dividerOf(tree).props['aria-valuenow'] === 50,
  JSON.stringify(dividerOf(tree) && dividerOf(tree).props['aria-valuenow']),
)
pressWindowKey('ArrowLeft')
tree = paint()
check(
  '两张作品对比里 ← 键只微调分界线（不翻页），到 46%',
  Boolean(dividerOf(tree)) && dividerOf(tree).props['aria-valuenow'] === 46,
  String(dividerOf(tree) && dividerOf(tree).props['aria-valuenow']),
)
pressWindowKey('ArrowRight')
tree = paint()
check(
  '→ 键把分界线挪回来',
  Boolean(dividerOf(tree)) && dividerOf(tree).props['aria-valuenow'] === 50,
  String(dividerOf(tree) && dividerOf(tree).props['aria-valuenow']),
)

railButton(tree, '关闭').props.onClick()
tree = paint()
check(
  '关闭两张作品对比后回到列表，并退出对比选择（操作条消失、勾选框消失）',
  !findByClass(tree, 'mw-pairviewer')[0] && !pairBarOf(tree) &&
    findAll(tree, (node) => node.props.role === 'checkbox').length === 0,
  textOf(tree).slice(0, 120),
)
pairEntryOf(tree).props.onClick()
tree = paint()
check(
  '再次进入对比选择时计数从 0 / 2 重新开始',
  Boolean(pairBarOf(tree)) && textOf(pairBarOf(tree)).includes('已选 0 / 2 张'),
  pairBarOf(tree) ? textOf(pairBarOf(tree)) : 'no bar',
)
buttonInNode(pairBarOf(tree), '取消').props.onClick()
tree = paint()
check('点「取消」退出对比选择', !pairBarOf(tree) && !pairEntryOf(tree).props['aria-pressed'])

// 归档箱同样能选两张对比
tabByText(tree, '归档箱（2）').props.onClick()
await settle()
tree = paint()
const archivePairEntry = pairEntryOf(tree)
check('归档箱也有「对比两张」入口', Boolean(archivePairEntry), textOf(tree).slice(0, 160))
if (archivePairEntry) archivePairEntry.props.onClick()
tree = paint()
check(
  '归档箱进入对比选择：操作条在归档栏出现',
  Boolean(pairBarOf(tree)) && textOf(pairBarOf(tree)).includes('已选 0 / 2 张'),
  pairBarOf(tree) ? textOf(pairBarOf(tree)) : 'no bar',
)
thumbButtons(tree)[0].props.onClick()
tree = paint()
thumbButtons(tree)[1].props.onClick()
tree = paint()
check(
  '归档箱选中两张后可以开始对比',
  Boolean(buttonInNode(pairBarOf(tree), '开始对比')) &&
    buttonInNode(pairBarOf(tree), '开始对比').props.disabled === false,
  pairBarOf(tree) ? textOf(pairBarOf(tree)) : 'no bar',
)
buttonInNode(pairBarOf(tree), '开始对比').props.onClick()
tree = paint()
const archivePairImgs = cmpColsOf(tree).map((col) => findAll(col, (node) => node.type === 'img')[0])
check(
  '归档箱的两张作品也按选择顺序并排对比',
  cmpColsOf(tree).length === 2 &&
    Boolean(archivePairImgs[0]) && archivePairImgs[0].props.src === ARCHIVED_ITEMS[0].fileUrl &&
    Boolean(archivePairImgs[1]) && archivePairImgs[1].props.src === ARCHIVED_ITEMS[1].fileUrl,
  JSON.stringify(archivePairImgs.map((node) => node && node.props.src)),
)
const archivePairCaptions = findAll(
  viewerOf(tree),
  (node) => String(node.props.className || '').split(/\s+/).includes('mw-cmpcap'),
).map((node) => textOf(node))
check(
  '归档箱两张作品对比的说明同样带模型与生成时间',
  archivePairCaptions.length === 2 &&
    archivePairCaptions[0] === '作品 1 H3 2026-12-16 14:05:00' &&
    archivePairCaptions[1] === '作品 2 H3 2026-12-16 14:05:01',
  JSON.stringify(archivePairCaptions),
)
modeButtonOf(tree, '滑动对比').props.onClick()
tree = paint()
const archiveWipeBox = wipeBoxOf(tree)
check(
  '归档箱的两张作品也能切到滑动对比（仍是同一矩形、上层第 1 张）',
  Boolean(archiveWipeBox) &&
    findAll(archiveWipeBox, (node) => node.type === 'img').length === 2 &&
    findAll(archiveWipeBox, (node) => node.type === 'img')[1].props.src === ARCHIVED_ITEMS[0].fileUrl,
  archiveWipeBox ? String(textOf(viewerRail(tree))) : 'no wipe box',
)
railButton(tree, '关闭').props.onClick()
tree = paint()

// 跨页签选两张：作品集选一张、归档箱选一张也能对比（选择跨页签保留）
tabByText(tree, '我的作品').props.onClick()
await settle()
tree = paint()
pairEntryOf(tree).props.onClick()
tree = paint()
thumbButtons(tree)[0].props.onClick()
tree = paint()
tabByText(tree, '归档箱（2）').props.onClick()
await settle()
tree = paint()
const crossBar1 = pairBarOf(tree)
check(
  '切到另一个页签后已选的那张仍保留（已选 1 / 2）',
  Boolean(crossBar1) && textOf(crossBar1).includes('已选 1 / 2 张'),
  crossBar1 ? textOf(crossBar1) : 'no bar',
)
thumbButtons(tree)[0].props.onClick()
tree = paint()
check(
  '在归档箱里再选一张凑够 2 / 2',
  Boolean(pairBarOf(tree)) && textOf(pairBarOf(tree)).includes('已选 2 / 2 张'),
  pairBarOf(tree) ? textOf(pairBarOf(tree)) : 'no bar',
)
buttonInNode(pairBarOf(tree), '开始对比').props.onClick()
tree = paint()
const crossImgs = cmpColsOf(tree).map((col) => findAll(col, (node) => node.type === 'img')[0])
check(
  '跨页签的两张作品也能并排对比（左：作品集那张、右：归档箱那张）',
  cmpColsOf(tree).length === 2 &&
    Boolean(crossImgs[0]) && crossImgs[0].props.src === WORK_ITEMS[0].fileUrl &&
    Boolean(crossImgs[1]) && crossImgs[1].props.src === ARCHIVED_ITEMS[0].fileUrl,
  JSON.stringify(crossImgs.map((node) => node && node.props.src)),
)
railButton(tree, '关闭').props.onClick()
tree = paint()

if (failed === 0) console.log(`作品画廊检查通过：${passed} 项断言全部成立`)
if (failed > 0) {
  console.error(`${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
