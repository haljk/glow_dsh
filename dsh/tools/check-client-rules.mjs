/**
 * Behaviour checks for two client-only promises:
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
 *
 * Both are driven through the real client half: the factory from `client.js` is
 * loaded against a small React runtime, a DOM stub and a fake plugin context,
 * then the panel is mounted and clicked. Nothing here is a source scan, because
 * both defects were greened by source scans before: the size line was computed
 * from state that had already been overwritten, and the swallow was a single
 * empty arrow function that any `/\.catch\(/`-style pattern would match.
 *
 * Everything the panel talks to is stubbed: the fetch below answers from a
 * table inside this file, so the run is offline, needs no plugin context and
 * writes nothing on disk. It takes well under a second.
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

globalThis.document = {
  head: { appendChild() {} },
  body: { isConnected: true },
  activeElement: null,
  createElement(tag) {
    return {
      tagName: String(tag).toUpperCase(),
      textContent: '',
      setAttribute() {},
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
 * The panel polls on an interval; nothing here should depend on wall-clock
 * time, so timers are neutralised. Promises alone drive state.
 */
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
    llm: { ok: true },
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
      llmBaseUrl: 'http://127.0.0.1:9739',
      llmModel: 'default_model',
      outputDir: '',
      imageTimeoutMs: 1800000,
      keepReferenceCopies: true,
    },
    defaults: {
      imageBaseUrl: 'http://127.0.0.1:9742',
      imageSyncBaseUrl: 'http://127.0.0.1:9741',
      llmBaseUrl: 'http://127.0.0.1:9739',
    },
  },
}
const PRESETS = { status: 200, body: { presets: [], roles: [] } }
const JOBS = { status: 200, body: { active: [], recent: [] } }

/** The three reads this file switches between per scenario. */
const replies = {
  history: { status: 200, body: { items: [], counts: { archived: 0 } } },
  archived: { status: 200, body: { items: [] } },
  favorites: { status: 200, body: { items: [] } },
}

const requests = []

globalThis.fetch = async (url) => {
  const target = String(url)
  requests.push(target)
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

/** Click the button whose whole label is `label`; false when there is none. */
function press(tree, label) {
  const button = findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0]
  if (!button) return false
  button.props.onClick()
  return true
}

/** 输出尺寸 that the panel shows under the fields. */
function sizeLineOf(tree) {
  const node = findAll(tree, (node) => node.props.className === 'mw-sizeline')[0]
  return node ? textOf(node) : ''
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
  '重做之前尺寸摘要还是默认的方图（说明下面这条不是白捡的）',
  sizeLineOf(tree).includes('1:1') && sizeLineOf(tree).includes('1024×1024'),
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
  '没有记下尺寸时才回落到 1:1 / 1024×1024',
  sizeLineOf(tree).includes('1:1') && sizeLineOf(tree).includes('1024×1024'),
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
check('读不到历史时说明读不到', historyFailText.includes('读不到历史：HTTP 500'), historyFailText.slice(0, 160))
check('读不到历史时不再显示「还没有历史记录」', !historyFailText.includes('还没有历史记录。'))
check('读不到历史时给了一个「重试」', findAll(tree, (node) => node.type === 'button' && textOf(node) === '重试').length === 1)

// 归档箱的行为不受影响：历史读失败时，归档还能单独打开。
replies.archived = {
  status: 200,
  body: { items: [{ ...TABLE_RESULT, name: 'archived.png', archived: true }] },
}
check('归档箱入口还在', press(tree, '归档箱（0）'))
await settle()
tree = paint()
check('历史读不到时，归档照样能打开并列出内容', findAll(tree, (node) => node.props.className === 'mw-card').length === 1, textOf(tree).slice(0, 160))
check('打开归档之后历史错误仍然在', textOf(tree).includes('读不到历史：HTTP 500'))

// 重试能把历史读回来，并且把错误清掉。
check('归档箱可以收起', press(tree, '收起归档箱'))
tree = paint()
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
check('读不到常用提示词时说明读不到', favoritesFailText.includes('读不到常用提示词：HTTP 500'), favoritesFailText.slice(0, 160))
check(
  '读不到常用提示词时不显示成「还没存过」',
  !favoritesFailText.includes('存下几句常写的，下次点一下填回来。'),
)
check('读不到常用提示词时给了一个「重试」', findAll(tree, (node) => node.type === 'button' && textOf(node) === '重试').length === 1)

replies.favorites = { status: 200, body: { items: [{ id: 'f1', text: '背景换成海边日落' }] } }
check('常用提示词错误上有「重试」可点', press(tree, '重试'))
await settle()
tree = paint()
check('重试后常用提示词读回来了', textOf(tree).includes('背景换成海边日落'), textOf(tree).slice(0, 160))
check('重试后错误文案消失', !textOf(tree).includes('读不到常用提示词'))
check('常用提示词的计数也跟着更新', textOf(tree).includes('（1/5）'))

// ---------------------------------------------------------------------- 收尾

if (failed > 0) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
console.log(`界面规则检查通过：${passed} 项断言全部成立`)
// A three-second toast timer is still armed; the assertions are done.
process.exit(0)
