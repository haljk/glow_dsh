/**
 * Glow（阁楼） — Host half.
 *
 * One implementation, two halves: the browser half calls these operations over
 * `webServer` routes (`/api/glow/...`), so the workbench owns no
 * duplicated logic in the Client.
 *
 * Generations run as background jobs, never as one long HTTP request. A 2K
 * edit takes minutes; if the wait lived in the response, switching panels,
 * reloading the page, or any request timeout in between would throw the result
 * away.
 *
 * Since the queue service (`image-job-queue`, port 9742) exists, this plugin no
 * longer waits on the model: it submits a task (202 + job id), polls a status
 * endpoint, then downloads `result.png`. The queue owns serialisation and
 * persistence, so submitting never blocks and a DSH restart no longer loses a
 * running task — the job id is kept on disk and polling resumes. `imageApiMode`
 * stays switchable back to the old synchronous service (`:9741`) for rollback.
 *
 * Two queues run that same API: H3-Image (`:9742`) and Qwen-Image-2.1 (`:9745`).
 * They differ only in the model id and in what they accept, so each is described
 * by one profile in `IMAGE_PROVIDERS`, and every task remembers the provider and
 * the address it was submitted to — switching the setting mid-flight cannot send
 * a running task to the other service.
 *
 * What this file accepts is bounded by what the remote service actually
 * enforces — see docs/DETAIL.md for the probe results.
 */

import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'

/** Services this plugin needs; without them it stays inactive instead of throwing. */
export const inject = ['webServer']

/**
 * Credentials-free defaults that are safe to publish. The real service
 * addresses live in the user's own settings file, edited from the panel.
 */
const DEFAULTS = {
  /**
   * Which local image service the panel talks to. Both are the same queue
   * implementation, in two independent copies: `h3` is H3-Image (`:9742`),
   * `qwen` is Qwen-Image-2.1 (`:9745`). The model id and the limits are not
   * user settings — they are fixed per provider in `IMAGE_PROVIDERS`.
   */
  imageProvider: 'h3',
  /**
   * `queue` talks to the async job service (submit → poll → fetch), `sync`
   * talks to the original blocking service. The switch exists because a rollback
   * must be one setting, not a code change.
   */
  imageApiMode: 'queue',
  imageBaseUrl: 'http://127.0.0.1:9742',
  /** Qwen-Image-2.1's queue. Read only when `imageProvider` is `qwen`. */
  imageQwenBaseUrl: 'http://127.0.0.1:9745',
  /** The blocking service. Only used in `sync` mode, and to read its size caps. */
  imageSyncBaseUrl: 'http://127.0.0.1:9741',
  outputDir: '',
  routePrefix: '/api/glow',
  /**
   * How long one direct (`sync`) generation request may stay open. It is *not*
   * a budget for a queued task: the queue owns the wait, so a queued job is
   * followed until the service reports a final state, however long that takes.
   */
  imageTimeoutMs: 1800000,
  /** Keep the reference photos beside each result, so "before / after" survives. */
  keepReferenceCopies: true,
}

/** User settings live outside the repository, so they are never committed. */
const SETTINGS_DIR = path.join(os.homedir(), '.glow')
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'settings.json')
/** Unfinished job ids survive a restart here, so a running task is not lost. */
const JOBS_FILE = path.join(SETTINGS_DIR, 'jobs.json')

/** Fields the panel may change; `routePrefix` is fixed at load time. */
const EDITABLE_FIELDS = [
  'imageProvider',
  'imageApiMode',
  'imageBaseUrl',
  'imageQwenBaseUrl',
  'imageSyncBaseUrl',
  'outputDir',
  'imageTimeoutMs',
  'keepReferenceCopies',
]

/**
 * Queue client policy. Every request is short and a queued task has no total
 * time limit: what ends a queued job is the service's final state, or a failure
 * count high enough to prove the connection — not the clock.
 */
const QUEUE = {
  /** The service polls its own worker every 3 s; 4 s keeps us from queueing up. */
  pollIntervalMs: envInt('GLOW_POLL_MS', 4000),
  submitTimeoutMs: 30000,
  /**
   * The whole submit phase, not one request: a task that cannot reach the queue
   * gives up about this fast. Nothing else is bounded by it — a task the queue
   * accepted is followed for as long as the queue keeps it. Waiting for a full
   * queue is not a failure and does not spend this budget.
   */
  submitBudgetMs: envInt('GLOW_SUBMIT_BUDGET_MS', 30000),
  statusTimeoutMs: 20000,
  resultTimeoutMs: 180000,
  /** Our own concurrency cap — the service allows 64, but one app must not fill it. */
  maxPending: 20,
  /**
   * Tries inside that budget. Four second-scale tries ride out a blink; the
   * budget above is what really ends an unreachable queue.
   */
  maxSubmitAttempts: 4,
  /**
   * Consecutive unreadable status reads — at 4 s apart, ~3 min — before we stop
   * following a task. This budget is about the connection, not about the task
   * being too slow. Hitting it is not an ending for the task: the record keeps
   * the queue's own id, and `继续取回` asks again later.
   *
   * The same number also bounds how many times a finished image may fail to
   * download (see `markSucceeded`), because both are the same question: "is this
   * link still alive?"
   */
  maxStatusFailures: envInt('GLOW_STATUS_FAILURES', 45),
  defaultRetryAfterMs: 30000,
  retentionDays: 7,
}

/**
 * The three knobs above can be overridden from the environment so the checks in
 * `tools/` can drive the slow paths — 45 unreadable reads, 4 s apart, or a 30 s
 * submit budget — in a couple of seconds. All are unset in normal runs, where the
 * values above are the ones that ship. The floor matters: a stray `GLOW_POLL_MS=1`
 * on someone's machine would turn the poller into a request flood.
 */
function envInt(name, fallback, floor = 50) {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw >= floor ? Math.floor(raw) : fallback
}

function normalizeServiceUrl(value, fallback) {
  const raw = String(value === undefined || value === null ? '' : value).trim()
  if (!raw) return fallback
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new HttpError(400, `服务地址不合法：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, `服务地址必须是 http 或 https：${raw}`)
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** Merge one settings object over a base, validating every editable field. */
function resolveSettings(input, base = DEFAULTS) {
  const source = input && typeof input === 'object' ? input : {}
  const resolved = { ...base }
  resolved.imageProvider = resolveProvider(source.imageProvider, base.imageProvider)
  resolved.imageApiMode = resolveMode(source.imageApiMode, base.imageApiMode)
  resolved.imageBaseUrl = normalizeServiceUrl(source.imageBaseUrl, base.imageBaseUrl)
  resolved.imageQwenBaseUrl = normalizeServiceUrl(source.imageQwenBaseUrl, base.imageQwenBaseUrl)
  resolved.imageSyncBaseUrl = normalizeServiceUrl(source.imageSyncBaseUrl, base.imageSyncBaseUrl)
  if (source.outputDir !== undefined) resolved.outputDir = String(source.outputDir || '').trim()
  // Only a direct request has a deadline; a queued task waits as long as it must.
  resolved.imageTimeoutMs = clampInt(source.imageTimeoutMs, 60000, 7200000, base.imageTimeoutMs)
  resolved.keepReferenceCopies = toBool(source.keepReferenceCopies, base.keepReferenceCopies !== false)
  return resolved
}

function resolveMode(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  if (value === 'queue' || value === 'sync') return value
  throw new HttpError(400, `服务模式只能是 queue 或 sync（收到 "${value}"）`)
}

/**
 * Which of the two image services this task belongs to. The value that travels
 * (settings file, request body, task record) is the short id; the sentence the
 * user reads names the service, so an error never says "队列" and leave them
 * guessing which one.
 */
function resolveProvider(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const id = String(value).trim().toLowerCase()
  if (id === 'h3' || id === 'qwen') return id
  throw new HttpError(400, `出图服务只能选 H3-Image 或 Qwen-Image-2.1（收到 "${value}"）`)
}

/**
 * Same check, for data this plugin wrote itself: a record or a jobs.json entry
 * from an older version carries no provider, and an unreadable value must not
 * turn a resume into a 400. Anything unknown is the original H3-Image service.
 */
function storedProvider(value) {
  return String(value || '').trim().toLowerCase() === 'qwen' ? 'qwen' : 'h3'
}

/**
 * The two image services this plugin can talk to, fixed in code.
 *
 * Their HTTP contract is the same implementation in two copies — submit, poll,
 * cancel, fetch result, `/health`, `/v1/models`. What differs is the model id and
 * what each one accepts: H3-Image does up to two pictures from one to sixteen
 * reference photos and reports `progress.percent` as 0–100; Qwen-Image-2.1
 * accepts exactly one picture from exactly one reference photo and answers
 * `progress.percent: null`, so the panel has to read `elapsed_seconds` and
 * `queue_position` instead of a bar.
 *
 * The addresses are not in here: they are settings (`imageBaseUrl` for H3,
 * `imageQwenBaseUrl` for Qwen), resolved per task at submit time.
 */
const IMAGE_PROVIDERS = {
  h3: {
    id: 'h3',
    label: 'H3-Image',
    model: 'minimax-h3-image',
    maxBatch: 2,
    maxReferences: 16,
    /** H3-Image fills `progress.percent` with 0–100. */
    progressPercent: true,
  },
  qwen: {
    id: 'qwen',
    label: 'Qwen-Image-2.1',
    model: 'qwen-image-2.1',
    maxBatch: 1,
    maxReferences: 1,
    /** Qwen-Image-2.1 sends `null`: elapsed seconds and queue position only. */
    progressPercent: false,
  },
}

/** A provider's fixed facts by id, falling back to the original service. */
function providerProfile(id) {
  return IMAGE_PROVIDERS[storedProvider(id)]
}

/**
 * The percentage a status read really carries. Qwen answers `null` on purpose,
 * and `Number(null)` would turn "no percentage" into a confident 0 % — the panel
 * would claim the task had not started. `null` stays `null`, and the panel shows
 * elapsed seconds plus queue position instead.
 */
function percentFrom(progress) {
  const raw = progress && typeof progress === 'object' ? progress.percent : undefined
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  return Math.min(100, Math.max(0, Math.round(n)))
}

/**
 * A checkbox arrives as a real boolean, a hand-edited settings file may hold
 * `"false"`, and an untouched field is absent — all three must resolve the same
 * way, otherwise `"false"` would read as true and quietly keep copying files.
 */
function toBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const text = String(value).trim().toLowerCase()
  if (text === 'true' || text === '1' || text === 'yes' || text === 'on') return true
  if (text === 'false' || text === '0' || text === 'no' || text === 'off') return false
  return fallback
}

/**
 * Settings written before the queue existed point at the blocking service and
 * carry no mode. Moving them is safe because port 9741 is unambiguously the
 * synchronous one; the old address is kept as the rollback target.
 */
function migrateSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  if (source.imageApiMode === 'queue' || source.imageApiMode === 'sync') return source
  const next = { ...source, imageApiMode: DEFAULTS.imageApiMode }
  const url = String(source.imageBaseUrl || '').trim()
  if (!url) return next
  if (!next.imageSyncBaseUrl) next.imageSyncBaseUrl = url
  try {
    const parsed = new URL(url)
    if (parsed.port === '9741') {
      parsed.port = '9742'
      next.imageBaseUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
      next.migratedFrom = url
    }
  } catch {
    /* leave the value alone; resolveSettings reports it to the user */
  }
  return next
}

/** Bounds the image service enforces; verified by probe, not assumed. */
const IMAGE_LIMITS = {
  minEdge: 256,
  maxEdge: 2048,
  maxEdgeWith4k: 4096,
  multipleOf: 32,
  maxBatch: 2,
  maxReferences: 16,
  steps: 6,
  guidance: 1,
}

const MAX_BODY_BYTES = 96 * 1024 * 1024
const MEDIA_TYPES = { '.png': 'image/png', '.json': 'application/json; charset=utf-8' }
const JOB_HISTORY_LIMIT = 40

/**
 * Job statuses that are endings. `canceled` is a task the user stopped while the
 * service still could; `abandoned` is one that ran to the end but whose result
 * the user asked not to keep. Both are finished, neither is a failure.
 */
const TERMINAL_STATUSES = new Set(['done', 'failed', 'canceled', 'abandoned', 'unretrieved'])

/** How many finished task records are kept on disk before the oldest goes. */
const TASK_RECORD_LIMIT = 200

/**
 * `~/.glow/tasks/<id>.json` is one finished task, and `~/.glow/tasks/<id>/` holds
 * that task's own reference photos. Both live outside the output directory: the
 * gallery is the user's pictures, this is the plugin's own bookkeeping.
 */
const TASKS_DIR = path.join(SETTINGS_DIR, 'tasks')

function isTerminalStatus(status) {
  return TERMINAL_STATUSES.has(String(status || ''))
}

/**
 * A job id becomes a file name, so it is checked instead of trusted. The ids
 * this plugin mints (`job-<base36>-<random>`) pass; anything else -- `..`,
 * a slash, a drive letter -- is rejected before it reaches `path.join`.
 */
const TASK_ID_PATTERN = /^[a-z0-9-]{6,64}$/i

function safeTaskId(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim()
  return TASK_ID_PATTERN.test(raw) ? raw : ''
}

/** Reusable prompts the user keeps around; a small cap keeps the list scannable. */
const FAVORITES_FILE = 'favorites.json'
/**
 * 这份文件自己的版本号。2 起「条目上的 mode 就是它属于哪份清单」。
 *
 * 2.4.0 之前这一层里也有个 mode，但那是「h3 优先那一版的出图方式」的镜像，
 * 默认还是 text2image——同一个键、两种含义，从值上分辨不出来。用户对这次
 * 改造的要求是「老数据全部归改图」，所以按文件版本判断，而不是猜 mode：
 * 没有版本 2 标记的文件，里面每一条都算改图，哪怕它还留着旧的那个 mode。
 */
const FAVORITES_FILE_VERSION = 2
const MAX_FAVORITES = 10
/** A saved prompt is picked by its name, so the name has to fit one line. */
const MAX_FAVORITE_TITLE = 40
/**
 * A saved prompt is one sentence to reuse, not a document. The cap also keeps
 * a config file small enough that a person can open it and read it — which is
 * the whole reason the transfer is a file instead of a QR code.
 */
const MAX_FAVORITE_TEXT = 2000

/**
 * 一条常用提示词里可以有的两个内容版本。同一个标题下，H3-Image 一份文案、
 * Qwen-Image-2.1 一份文案，各自独立、各自带 mode，顺序固定 h3 在前：
 * 磁盘、接口响应、配置文件里都是这两个小写键，界面按同一份常量画两个编辑格，
 * 不在别处再抄一遍。
 */
const FAVORITE_PROVIDER_KEYS = ['h3', 'qwen']

/** `h3` / `qwen` 之外的键名，说人话就是「这是哪一套的出图文案」。 */
function favoriteProviderLabel(id) {
  return id === 'qwen' ? 'Qwen-Image-2.1' : 'H3-Image'
}

/**
 * 两份清单，各自独立、各 10 条上限：
 *
 *   - `text2image` 文生图：写一句话出图时用的常用提示词；
 *   - `image2image` 改图：拿一张图精修时用的常用提示词。
 *
 * 一条词条属于且只属于一份清单（`item.mode` 是权威归属），同名的两条可以各在一份
 * 清单里存着、互不影响，上限也各算各的。以前只有一份清单，老数据没有这个字段，
 * 一律归改图——用户确认过：文生图那份清单一上来越空越好，别把改图的词搬进去。
 */
const FAVORITE_MODES = ['text2image', 'image2image']
const DEFAULT_FAVORITE_MODE = 'image2image'

/** 清单位置说人话，用在报错里：「改图这份清单里已经有一条叫……」。 */
function favoriteModeLabel(mode) {
  return mode === 'text2image' ? '文生图' : '改图'
}

/**
 * 这条词条属于哪份清单。只有那两个值；认不出来（老数据压根没写、或写坏了）
 * 一律按改图——这是迁移口径，不是猜。
 */
function favoriteEntryMode(item) {
  return item?.mode === 'text2image' ? 'text2image' : DEFAULT_FAVORITE_MODE
}

/**
 * 存一条时请求里的 `mode`：只认那两个值，缺省或写错都按改图。老调用方（安卓与
 * 旧客户端）只发 `title` + `text`，它们发的东西本来都归改图。
 */
function readFavoriteModeLoose(value) {
  return value === 'text2image' ? 'text2image' : DEFAULT_FAVORITE_MODE
}

/**
 * 文件里的 `mode`：必须是那两个值之一，写错就拒。这里的代价不对称——放宽就是
 * 把一条文生图的词悄悄搬进改图清单，用户下次找不到它；拒收能让他改文件。
 * 返回空串表示文件里没写这一项。
 */
function readFavoriteModeStrict(value, where = '') {
  if (value === undefined || value === null || value === '') return ''
  if (value !== 'text2image' && value !== 'image2image') {
    throw new HttpError(400, `${where}mode 只能是 text2image 或 image2image（收到 "${value}"）`)
  }
  return value
}

/**
 * 导入时分桶用的归属探测：只看归属，不校验文案。哪份清单满了要丢掉一条，必须
 * 在逐条校验之前就定下来（契约：先截断、后校验），所以这里不能抛错。
 * 取值顺序和真正导入时一致：条目 mode → 任一版本上带的 mode → 改图。
 */
function probeFavoriteMode(raw) {
  const entry = raw?.mode
  if (entry === 'text2image' || entry === 'image2image') return entry
  const texts = raw?.texts
  if (texts && typeof texts === 'object' && !Array.isArray(texts)) {
    for (const id of FAVORITE_PROVIDER_KEYS) {
      const version = texts[id]
      if (!version || typeof version !== 'object' || Array.isArray(version)) continue
      if (version.mode === 'text2image' || version.mode === 'image2image') return version.mode
    }
  }
  return DEFAULT_FAVORITE_MODE
}

/**
 * What a transferred file says about itself. `format` is what tells a Glow file
 * apart from some other JSON picked by mistake, and `version` is what lets a
 * file written by a newer app be refused instead of half-read.
 *
 * The settings in the file are exactly the ones the panel may edit — see
 * `EDITABLE_FIELDS`. One list, so a setting cannot be added to the panel and
 * forgotten in the file (or the other way round). A file written by an older
 * version may carry more keys than this (2.0's `llmBaseUrl` / `llmModel` /
 * `llmTimeoutMs`); anything not on this list is ignored on import, which is how
 * a 1.x export still lands instead of being refused.
 */
const CONFIG_FORMAT = 'glow-config'
const CONFIG_VERSION = 1
const CONFIG_SOURCE = 'dsh'
const CONFIG_SETTINGS_FIELDS = EDITABLE_FIELDS

/** Address settings, said the way the panel says them, for error messages. */
const CONFIG_URL_LABELS = {
  imageBaseUrl: '队列服务地址',
  imageQwenBaseUrl: 'Qwen-Image-2.1 队列地址',
  imageSyncBaseUrl: '模型服务地址（回滚用）',
}

/**
 * A value as an error message shows it: `true` without quotes, a string with
 * them, `空` when the key is absent — so "收到 true" and "收到 \"1\"" say the
 * thing the file actually holds instead of what `Number()` made of it.
 */
function configValueText(value) {
  if (value === undefined) return '空'
  if (value === null) return 'null'
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * What the user counts as a character.
 *
 * A rare hanzi is two UTF-16 units, and a family emoji is four emoji joined by
 * three zero-width joiners — seven code points that everyone reads as *one*
 * character. Counting code points therefore told a user with 30 emoji in a
 * title that they had typed 210, and refused the title. `Intl.Segmenter` is
 * what knows better; without it the count falls back to code points, which is
 * the closest a plain JS runtime gets.
 */
const graphemeSegmenter = (() => {
  try {
    return typeof Intl === 'object' && typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null
  } catch {
    return null
  }
})()

function textLength(text) {
  const value = String(text === undefined || text === null ? '' : text)
  if (!graphemeSegmenter) return [...value].length
  let count = 0
  for (const entry of graphemeSegmenter.segment(value)) count += 1
  return count
}

/**
 * The first `max` characters of a string, counted the same way `textLength`
 * counts them — used to derive a name from a prompt without splitting an emoji
 * in half.
 */
function graphemePrefix(text, max) {
  const value = String(text === undefined || text === null ? '' : text)
  if (!graphemeSegmenter) return [...value].slice(0, max).join('')
  let kept = ''
  let count = 0
  for (const entry of graphemeSegmenter.segment(value)) {
    if (count >= max) break
    kept += entry.segment
    count += 1
  }
  return kept
}

/**
 * 一条常用提示词的两个内容版本，读成文件里唯一一种形状。
 *
 * 老数据只有一句扁平的 `text`（那时候还没分两套服务出图），所以：
 *   - 有条目带 `texts`：只认 `h3` / `qwen` 两个键，文案为空的版本丢掉；
 *   - 没有 `texts` 但有扁平 `text`：两套版本都填这一句 —— 老词条升级后，
 *     两套服务都还看得见它，内容一致；
 *   - 一个可用版本都不剩：这条没有内容，会被丢掉（和以前丢掉空 text 一样）。
 *
 * **版本上不再有自己的 `mode`**：一条词条属于哪份清单由条目说了算，两版的
 * 镜像一律等于条目 mode，由 `savedFavoriteShape` 统一写。所以这里只交出文案，
 * 任何读逻辑都不许再按版本 mode 判断（老数据里那些值直接忽略）。
 *
 * 返回的对象只含存在的版本，顺序固定 h3 在前。
 */
function favoriteTextVersions(item) {
  const versions = {}
  const raw = item?.texts
  const hasTexts = raw && typeof raw === 'object' && !Array.isArray(raw)
  if (hasTexts) {
    for (const id of FAVORITE_PROVIDER_KEYS) {
      const version = raw[id]
      // 写成字符串、数组、null 的版本一律当作没有：它没有一句能发出去的话。
      if (!version || typeof version !== 'object' || Array.isArray(version)) continue
      const text = String(version.text ?? '')
      if (!text.trim()) continue
      versions[id] = { text }
    }
    return versions
  }
  // 扁平的老词条：一句话，两套版本同文。
  const legacyText = String(item?.text ?? '')
  if (!legacyText.trim()) return versions
  for (const id of FAVORITE_PROVIDER_KEYS) versions[id] = { text: legacyText }
  return versions
}

/**
 * One saved prompt as the file keeps it, and as the panel reads it back. 读和写
 * 走同一个函数：`texts` 有三个入口（面板、导入、改文案），要是各写各的，
 * 磁盘上迟早出现第三种形状，下一次读的时候就得再猜一遍。
 *
 * `mode` 只有一个键，它同时是两件事：这条词条属于哪份清单（权威），以及安卓和
 * 旧客户端读的扁平镜像（它们只认 `text` / `mode` 三件套）。两件事本来就是同一个
 * 值，所以不是两份数据，也就没有对不上的可能。`texts[id].mode` 是留给只认老形状
 * 的读法的兼容镜像，值永远等于 `item.mode`。
 *
 * 镜像 `text` 永远等于「h3 版本优先，没有就取 qwen 版本」——它们读到的必须是
 * 用户最可能看到的那一版。没有可用版本时返回 `null`：一条没有内容的词条不该被
 * 写进文件。
 */
function savedFavoriteShape(item) {
  const versions = favoriteTextVersions(item)
  const keys = FAVORITE_PROVIDER_KEYS.filter((id) => versions[id])
  if (keys.length === 0) return null
  const mode = favoriteEntryMode(item)
  const shaped = {
    id: String(item?.id || ''),
    // Entries saved before titles existed keep no title at all, so the page can
    // show its own placeholder instead of a name nobody typed.
    ...(typeof item?.title === 'string' && item.title.trim() ? { title: item.title } : {}),
    mode,
    texts: {},
  }
  // 两版的 mode 是镜像，统一在这里写：别的入口都不必自己维护，也就不会出现
  // 「H3 那版写着文生图、条目其实在改图清单里」这种自相矛盾的文件。
  for (const id of keys) shaped.texts[id] = { text: versions[id].text, mode }
  shaped.text = versions[keys[0]].text
  shaped.createdAt = Number(item?.createdAt) || 0
  return shaped
}

/**
 * One prompt version, checked: the sentence only.
 *
 * 一条词条属于哪份清单是**条目**的事（见 `readFavoriteModeStrict`），版本不再带
 * mode，所以这里只管那句话本身：非空、不超过 2000 字。导入时和面板存一条时是
 * 同一套规矩，所以只有这一处。
 */
function readFavoriteVersion(text, where = '') {
  const value = String(text === undefined || text === null ? '' : text).trim()
  if (!value) throw new HttpError(400, `${where}提示词是空的`)
  if (textLength(value) > MAX_FAVORITE_TEXT) {
    throw new HttpError(400, `${where}提示词最多 ${MAX_FAVORITE_TEXT} 个字（收到 ${textLength(value)} 个字）`)
  }
  return { text: value }
}

/** The name of one saved prompt, checked. 两个版本共用一个标题。 */
function readFavoriteTitle(raw, where = '', fromFile = false) {
  const title = String(raw?.title ?? '').trim()
  if (!title) {
    throw new HttpError(
      400,
      fromFile ? `${where}这条没有名字（title 必填，最多 ${MAX_FAVORITE_TITLE} 个字）` : `${where}先给这条起个名字`,
    )
  }
  if (textLength(title) > MAX_FAVORITE_TITLE) {
    throw new HttpError(400, `${where}标题最多 ${MAX_FAVORITE_TITLE} 个字（收到 ${textLength(title)} 个字）`)
  }
  return title
}

/**
 * One saved prompt, checked. 存为常用 and the import file both come through
 * here, so a file this app wrote is never refused by this app: the rules (a
 * name that fits one line, text that is not empty, a mode from the same two
 * values) are written down once, in one place.
 *
 * 这里的 `mode` 是「这条属于哪份清单」，不是某套服务的模式；面板自己的按钮只会
 * 发那两个值，写错或没写都按改图（老调用方只发 title + text）。
 *
 * `label` is how an error names the entry it is about — "第 3 条常用提示词" for a
 * file, nothing for the panel's own button. `fromFile` changes one sentence:
 * "先给这条起个名字" is an instruction to someone holding a keyboard, which is
 * useless when the name arrived in a file with no title.
 */
function readFavoriteDraft(raw, options = {}) {
  const where = options.label ? `${options.label}：` : ''
  const title = readFavoriteTitle(raw, where, options.fromFile === true)
  const version = readFavoriteVersion(raw?.text, where)
  // 请求里的 mode 是放宽的：只认那两个值，缺省或写错都按改图（老调用方没有这个字段）。
  return { title, text: version.text, mode: readFavoriteModeLoose(raw?.mode) }
}

/**
 * One prompt out of a config file, checked into its versions.
 *
 * 优先读 `texts`（新文件）：里面只认 `h3` / `qwen` 两个键，别的键一律拒收并
 * 点名是第几条——写文件的那一端写错了键名，静默丢掉会让用户少一份文案还以为
 * 搬过来了。每套版本各自校验（空文案、字数），和面板存一条时同一套规矩。
 * 只有扁平 `text` 的老文件：两套版本都填这句话，老文件搬进来不丢内容。
 *
 * 条目归哪份清单（`mode`）取值顺序：条目自己的 `mode` → 任一版本上带的 `mode`
 * → 改图。第三档是给「以前存的老文件」兜底的：那时候还没有条目级的 mode，只有
 * 版本上各写各的；两个都没有就更老，一律按改图。非法值照旧拒收，不猜。
 */
function readImportedFavorite(raw, options = {}) {
  const where = options.label ? `${options.label}：` : ''
  const title = readFavoriteTitle(raw, where, options.fromFile === true)
  let mode = readFavoriteModeStrict(raw?.mode, where)
  const versions = {}
  const rawTexts = raw?.texts
  if (rawTexts !== undefined && rawTexts !== null) {
    if (typeof rawTexts !== 'object' || Array.isArray(rawTexts)) {
      throw new HttpError(400, `${where}texts 应为对象，里面放 h3 / qwen 两套文案`)
    }
    for (const key of Object.keys(rawTexts)) {
      if (!FAVORITE_PROVIDER_KEYS.includes(key)) {
        throw new HttpError(
          400,
          `${where}texts 里只认 h3 和 qwen 两个版本（收到 "${key}"）：h3 是 H3-Image、qwen 是 Qwen-Image-2.1`,
        )
      }
      const version = rawTexts[key]
      const versionWhere = `${where}${favoriteProviderLabel(key)}：`
      const versionMode = readFavoriteModeStrict(version?.mode, versionWhere)
      versions[key] = readFavoriteVersion(version?.text, versionWhere)
      // 条目自己没写 mode 时，才轮到版本上那个值（老文件只有这一处能读到归属）。
      if (!mode && versionMode) mode = versionMode
    }
    if (Object.keys(versions).length === 0) {
      throw new HttpError(400, `${where}texts 里至少要有一套文案（h3 或 qwen）`)
    }
  } else {
    // 老文件：一条扁平的话，两套版本同文。老形状里那个扁平的 mode 就是归属。
    const version = readFavoriteVersion(raw?.text, where)
    for (const id of FAVORITE_PROVIDER_KEYS) versions[id] = { text: version.text }
  }
  return { title, mode: mode || DEFAULT_FAVORITE_MODE, texts: versions }
}

/**
 * One config file as data: what it claims about itself, the editable settings,
 * and the prompts without their local ids. Pure, so the route has nothing left
 * to decide and a check can compare two files instead of two screens.
 *
 * `at` is the moment written into the file, injectable so an assertion can pin
 * the exact text instead of matching a pattern.
 */
function buildConfigExport(input = {}) {
  const data = input && typeof input === 'object' ? input : {}
  const settings = data.settings && typeof data.settings === 'object' ? data.settings : {}
  const favorites = Array.isArray(data.favorites) ? data.favorites : []
  const at = data.at instanceof Date ? data.at : new Date(Number(data.at) || Date.now())
  const exported = {}
  for (const field of CONFIG_SETTINGS_FIELDS) {
    // A field with no value would vanish from the JSON, and a file that is one
    // key short is not the file the Android side was told to expect.
    exported[field] = settings[field] === undefined ? DEFAULTS[field] : settings[field]
  }
  return {
    format: CONFIG_FORMAT,
    version: CONFIG_VERSION,
    exportedAt: at.toISOString(),
    source: CONFIG_SOURCE,
    settings: exported,
    favorites: favorites
      .map((item) => {
        const shaped = savedFavoriteShape(item)
        if (!shaped) return null
        const texts = {}
        for (const id of FAVORITE_PROVIDER_KEYS.filter((key) => shaped.texts[key])) {
          texts[id] = { text: shaped.texts[id].text, mode: shaped.texts[id].mode }
        }
        // An entry saved before names existed still has to travel. The file's
        // rule is "every prompt has a name", so its own first words become the
        // name; the wording itself is not touched.
        return {
          title: String(item?.title ?? '').trim() || graphemePrefix(shaped.text.trim(), MAX_FAVORITE_TITLE),
          // 这条词条属于哪份清单：导出文件里也带出去，导入端才不会把它搬错清单。
          mode: shaped.mode,
          // 两套文案各自一套；版本上的 mode 是兼容镜像，永远等于条目 mode。
          texts,
          // 镜像给安卓和旧客户端：它们只认这三个扁平键，读到的必须是 H3 那版
          // 文案（没有 H3 版本时才是 Qwen 那版）。
          text: shaped.text,
        }
      })
      .filter(Boolean),
  }
}

/**
 * A config file read into "what this machine would then have". Pure: it writes
 * nothing, so the very same bytes can be previewed, refused, or applied.
 *
 * Replacement, not merging: a setting the file leaves out goes back to the
 * documented default, so what one machine ends up with is decided by the file
 * alone — not by whatever it happened to hold before. `outputDir` is the one
 * exception, because it is the exporting machine's own folder.
 */
function applyConfigImport(payload, options = {}) {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
  const local = options.local && typeof options.local === 'object' ? options.local : DEFAULTS
  const at = Number(options.at) || Date.now()
  if (data.format !== CONFIG_FORMAT) {
    const got = data.format === undefined ? '空' : `"${data.format}"`
    throw new HttpError(400, `这份文件不是阁楼的配置（format 应为 "${CONFIG_FORMAT}"，收到 ${got}）`)
  }
  // `version` 必须是 JSON 数字整数。`Number(data.version)` 会把 `true` 和 `"1"` 都
  // 变成 1，读起来像「能对上」，其实是猜的——契约写的是整数，就只认整数。
  const version = data.version
  if (version === undefined || version === null) {
    throw new HttpError(400, '这份文件没有写版本号（version 应为整数 1），没法确认它和这一版对不对得上')
  }
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw new HttpError(
      400,
      `这份文件的 version 必须是整数（收到 ${configValueText(version)}）：` +
        `version 是文件格式的版本号，当前是 ${CONFIG_VERSION}`,
    )
  }
  if (version < 1) {
    throw new HttpError(400, `这份文件的 version 必须是整数，且从 1 开始（收到 ${version}）`)
  }
  if (version > CONFIG_VERSION) {
    throw new HttpError(
      400,
      `这份文件来自更新的版本（version 为 ${version}，这里最高认到 ${CONFIG_VERSION}），请先升级阁楼再导入`,
    )
  }
  if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
    throw new HttpError(400, '这份文件里没有设置项（settings 应为对象）')
  }
  // Addresses break first and are the hardest to spot by eye, so each one gets
  // an error that names the key the user would go and edit.
  for (const [field, label] of Object.entries(CONFIG_URL_LABELS)) {
    try {
      normalizeServiceUrl(data.settings[field], '')
    } catch (error) {
      throw new HttpError(400, `设置项 ${field}（${label}）：${error.message}`)
    }
  }
  const incoming = { ...data.settings }
  delete incoming.outputDir
  const resolved = resolveSettings(incoming, DEFAULTS)
  const settings = {}
  for (const field of CONFIG_SETTINGS_FIELDS) settings[field] = resolved[field]
  // Where this machine saves its pictures stays this machine's own choice: the
  // file's path is not this machine's, and resetting it to the built-in default
  // would move a gallery the user deliberately pointed somewhere.
  settings.outputDir = String(local.outputDir === undefined || local.outputDir === null ? '' : local.outputDir)

  const list = data.favorites === undefined ? [] : data.favorites
  if (!Array.isArray(list)) throw new HttpError(400, '这份文件里的常用提示词（favorites）应为列表')
  // 上限按清单分桶各算（文生图 10 条、改图 10 条），桶里各自保留文件里的先后顺序。
  //
  // 仍然是「先截断、后校验」：一份攒了 30 条的文件，被丢掉的那 10 条写得不对不该
  // 把整份文件退回去——它们本来就要丢。为了不校验被丢的条目，分桶只看归属
  // （条目 mode → 版本 mode → 改图），文案和标题等真的留下来的那些再逐条校验。
  const buckets = { text2image: 0, image2image: 0 }
  const kept = []
  list.forEach((raw, index) => {
    const mode = probeFavoriteMode(raw)
    if (buckets[mode] >= MAX_FAVORITES) return
    buckets[mode] += 1
    kept.push({ raw, index })
  })
  const dropped = list.length - kept.length
  const drafts = kept.map(({ raw, index }) => {
    // 报错点名的是「文件里的第几条」，所以序号按原文件位置算，不按留下来的顺序算。
    const label = `第 ${index + 1} 条常用提示词`
    return { label, ...readImportedFavorite(raw, { label, fromFile: true }) }
  })
  const items = []
  const seen = new Set()
  for (const draft of drafts) {
    // The panel never stores the same wording twice within one list; a file must
    // land on a state the panel could have produced itself. 去重也是按清单分开算：
    // 同一句话可以说「文生图这么写、改图这么写」，那是两份清单里的两条，不是重复。
    const shaped = savedFavoriteShape({
      // Ids are local and never travel: this machine mints its own, and the
      // index keeps them distinct even when one import fills the whole list.
      id: `p-${at.toString(36)}-${(items.length + 1).toString(36)}`,
      title: draft.title,
      mode: draft.mode,
      texts: draft.texts,
      createdAt: at,
    })
    if (!shaped) continue
    const key = `${shaped.mode}\u0000${shaped.text}`
    if (seen.has(key)) continue
    seen.add(key)
    items.push(shaped)
  }
  return { settings, items, favorites: { count: items.length, truncated: dropped } }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ------------------------------------------------------------- edit prompts

/**
 * 精修一次只处理一张图。几张图合在一起那个场景已经不做了，所以这不是
 * "最多几张"的上限，而是"就一张"的规矩。
 */
const MAX_EDIT_REFERENCES = 1

/** Drop anything that is not a reference object, so one bad entry cannot 500. */
function usableRefs(list) {
  return (Array.isArray(list) ? list : []).filter((ref) => ref && typeof ref === 'object')
}

/**
 * The one instruction a 精修 hands to the model.
 *
 * 精修永远是直发：用户写下的那段话原样发出，不加模板、不加职责句、不加保留句、
 * 不加计数句、不加封闭句，连「图1」也不改写成 <Picture 1>——那一样是改用户的原文。
 * 所以这里没有拼装，只有两道检查：有且只有一张图，用户确实写了话。
 */
function composeEditPrompt(input) {
  const refs = usableRefs(input.refs)
  // An edit needs something to edit. Saying "describe the person instead" used to
  // invite a path the service cannot take: there would be no picture to hand over.
  if (refs.length === 0) {
    throw new HttpError(400, '至少要放一张要修的图；只想用文字描述，请改用「写一句话出图」')
  }
  if (refs.length > MAX_EDIT_REFERENCES) {
    throw new HttpError(400, `精修一次只处理一张图：这次放了 ${refs.length} 张，请只留一张再试`)
  }
  // `prompt` 是新的名字，`note` 是面板原来的叫法；给一个就够，同时给了以
  // `prompt` 为准——不改名也能把话发出去。
  const source = input.prompt === undefined || input.prompt === null ? input.note : input.prompt
  const prompt = String(source === undefined || source === null ? '' : source).trim()
  if (!prompt) throw new HttpError(400, '先写下想让这张图怎么变')
  return { prompt, references: refs.length }
}

// ------------------------------------------------------------- text prompts

/** How a shape reads in a sentence: "3:4 竖版", not "896x1216". */
const RATIO_HINTS = [
  [1, 1, '1:1 方形'],
  [3, 4, '3:4 竖版'],
  [4, 3, '4:3 横版'],
  [2, 3, '2:3 竖版'],
  [3, 2, '3:2 横版'],
  [9, 16, '9:16 竖版'],
  [16, 9, '16:9 横版'],
  [21, 9, '21:9 横幅'],
]

function ratioLabel(size) {
  const match = /^(\d+)x(\d+)$/.exec(String(size || ''))
  if (!match) return '1:1 方形'
  const width = Number(match[1])
  const height = Number(match[2])
  if (!width || !height) return '1:1 方形'
  const want = width / height
  let best = RATIO_HINTS[0]
  let bestGap = Infinity
  for (const hint of RATIO_HINTS) {
    const gap = Math.abs(hint[0] / hint[1] - want)
    if (gap < bestGap) {
      best = hint
      bestGap = gap
    }
  }
  return best[2]
}

/**
 * A mood word turned into something the model can act on. The service does not
 * understand "氛围感", but it does understand which way the light falls.
 */
const MOOD_LIGHT = [
  [/(暖|温馨|温柔|黄昏|日落|阳光)/, '光线偏暖，画面明亮'],
  [/(冷|清冷|夜|蓝调|安静)/, '光线偏冷，画面安静'],
  [/(复古|怀旧|胶片|年代)/, '光线柔和，带一点年代感'],
  [/(清新|自然|干净|简洁|简约)/, '光线明亮均匀，画面干净'],
  [/(活力|明快|热闹|喜庆)/, '光线明亮，颜色饱满'],
]

function lightFor(mood) {
  const text = String(mood || '')
  for (const [pattern, sentence] of MOOD_LIGHT) {
    if (pattern.test(text)) return sentence
  }
  return '光线自然，画面明亮'
}

/**
 * The five boxes a non-technical user can fill for a brand-new picture: 主角 /
 * 外观 / 场景 / 风格 / 文字. The frame, the subject, the material, the light and
 * the lettering rule are all spelled out here, because this service has no
 * prompt enhancer to fill the gaps later.
 *
 * An empty box gets a plain, honest description instead of being dropped: an
 * empty box is one the model would otherwise fill in for itself.
 */
function composeTextPrompt(input) {
  const source = input && typeof input.template === 'object' && input.template ? input.template : {}
  const field = (key) => (typeof source[key] === 'string' ? source[key].trim() : '')
  // A box the user filled ends however they typed it; the sentence around it
  // owns the full stop, so a trailing one would double up.
  const tidy = (value) => value.replace(/[。；;，,\s]+$/u, '')
  const ratio = ratioLabel(input && input.size)
  const mood = tidy(field('mood'))
  const hero = tidy(field('hero')) || '一位自然真实的人物，正面朝向镜头，在画面中间完整呈现'
  const look = tidy(field('look')) || '外观自然真实，材质与细节看得清，皮肤与衣料的纹理自然'
  const scene = tidy(field('scene')) || '简洁的生活场景，背景干净，主体居于画面中间，光线从一侧照过来'
  const words = field('text')

  const parts = []
  parts.push(`生成一张${ratio}图片，用于${mood ? `${mood}风格的画面` : '日常分享'}。`)
  parts.push(`画面主体：${hero}。`)
  parts.push(`外观：${look}。`)
  parts.push(`场景：${scene}。${lightFor(mood)}。`)
  if (mood) parts.push(`风格：${mood}。`)
  if (words) {
    parts.push(
      `画面文字逐字为：‘${words}’，居中排布，字号为画面最大一级；以上引号内为画面全部文字，逐字准确呈现，不增字、不减字、不改字、不重复，不出现乱码与伪英文；除此以外画面不含任何文字、字母与数字。`,
    )
  } else {
    parts.push('画面不含任何文字、字母、数字与水印。')
  }
  return parts.join('')
}

function defaultOutputDir() {
  return path.join(os.homedir(), 'Pictures', 'glow')
}

class HttpError extends Error {
  constructor(status, message, detail) {
    super(message)
    this.status = status
    this.detail = detail
  }
}

/** Service error bodies are `{"detail":...}` or `{"error":{...}}`; surface either. */
function describeServiceError(text) {
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed.detail === 'string') return parsed.detail
    if (Array.isArray(parsed.detail)) {
      return parsed.detail.map((d) => `${(d.loc || []).join('.')}: ${d.msg}`).join('; ')
    }
    if (parsed.error) return parsed.error.message || JSON.stringify(parsed.error)
    return JSON.stringify(parsed).slice(0, 400)
  } catch {
    return String(text || '').slice(0, 400)
  }
}

function clampInt(value, min, max, fallback) {
  // Absent query parameters arrive as null and Number(null) is 0, which would
  // silently clamp to `min` instead of using the default.
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function parsePositiveInt(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const i = Math.trunc(n)
  return i >= 0 ? i : fallback
}

/** Snap an arbitrary edge to the service's grid and range. */
function snapEdge(value, maxEdge) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const snapped = Math.round(n / IMAGE_LIMITS.multipleOf) * IMAGE_LIMITS.multipleOf
  if (snapped < IMAGE_LIMITS.minEdge) return IMAGE_LIMITS.minEdge
  if (snapped > maxEdge) return maxEdge
  return snapped
}

function normalizeSize(input, allow4k = false) {
  const maxEdge = allow4k ? IMAGE_LIMITS.maxEdgeWith4k : IMAGE_LIMITS.maxEdge
  // Two shapes are legitimate: the panel sends "1024x1024", and a caller that
  // already works in pixels (a probe, a check) may hand over width and height.
  let raw = ''
  if (input && typeof input === 'object') {
    const width = Number(input.width)
    const height = Number(input.height)
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      raw = `${Math.round(width)}x${Math.round(height)}`
    }
  } else {
    raw = String(input || '').trim()
  }
  if (!raw) return { size: '1024x1024', width: 1024, height: 1024, adjusted: false }
  const match = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(raw)
  if (!match) {
    throw new HttpError(400, `尺寸格式应为 宽x高，例如 1024x1024（收到 "${raw}"）`)
  }
  let askWidth = Number(match[1])
  let askHeight = Number(match[2])
  // Clamp proportionally first. Clamping each edge on its own would turn a
  // 3024x4032 photo into a square, and the stored picture would come back
  // visibly stretched — the user asked for a shape, not for two numbers.
  const longest = Math.max(askWidth, askHeight)
  if (longest > maxEdge) {
    const scale = maxEdge / longest
    askWidth = askWidth * scale
    askHeight = askHeight * scale
  }
  const width = snapEdge(askWidth, maxEdge)
  const height = snapEdge(askHeight, maxEdge)
  const adjusted = String(width) !== match[1] || String(height) !== match[2]
  return { size: `${width}x${height}`, width, height, adjusted }
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function stamp() {
  const d = new Date()
  return (
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  )
}

/**
 * `20261203-1905` for the exported file's name: down to the minute, because the
 * same person may export twice in a row and two files should not overwrite each
 * other. Plain ASCII and no colon, so every device and every file manager
 * accepts it.
 */
function fileStamp(date) {
  const at = date instanceof Date ? date : new Date()
  return (
    `${at.getFullYear()}${pad2(at.getMonth() + 1)}${pad2(at.getDate())}` +
    `-${pad2(at.getHours())}${pad2(at.getMinutes())}`
  )
}

/** Reject anything that is not a bare basename of a file we serve. */
function safeEntryName(name) {
  const base = path.basename(String(name || ''))
  if (base !== name) return null
  if (!/^[A-Za-z0-9._-]+\.(png|json)$/.test(base)) return null
  return base
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, '参考图太大了（合计别超过 96 MB），换小一点的图再试'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJsonBody(req) {
  const raw = await readBody(req)
  if (raw.length === 0) return {}
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON')
  }
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  })
  res.end(body)
}

function decodeDataUrl(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''))
  if (!match) throw new HttpError(400, '参考图必须是 PNG/JPEG/WebP 的 base64 data URL')
  return { mediaType: match[1], bytes: Buffer.from(match[2], 'base64') }
}

/**
 * A generation can keep the server silent for several minutes. Node's built-in
 * `fetch` (undici) applies its own 300 s response-header timeout that no
 * AbortSignal can extend, which is exactly long enough to kill a reference-image
 * edit. `node:http` has no such default, so every long call goes through here
 * and its only limit is the explicit deadline below.
 */
function httpRequest({ method, url, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(url)
    } catch {
      reject(new HttpError(502, `地址不合法：${url}`))
      return
    }
    const isHttps = target.protocol === 'https:'
    const transport = isHttps ? https : http
    const req = transport.request(
      {
        method,
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        headers: { ...headers, ...(body ? { 'content-length': body.length } : {}) },
        // Held open while the server works; the deadline below is the real limit.
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }),
        )
        res.on('error', reject)
      },
    )
    req.on('timeout', () => req.destroy(new Error('图像服务长时间没有响应')))
    req.on('error', (error) => reject(error))
    if (body) req.write(body)
    req.end()
  })
}

/** Build a multipart body by hand; FormData is only available through fetch. */
function buildMultipart(fields, files) {
  const boundary = `----mwb${randomUUID().replace(/-/g, '')}`
  const parts = []
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(value)}\r\n`,
        'utf8',
      ),
    )
  }
  for (const file of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\n` +
          `Content-Type: ${file.contentType}\r\n\r\n`,
        'utf8',
      ),
    )
    parts.push(file.bytes)
    parts.push(Buffer.from('\r\n', 'utf8'))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

export function apply(ctx, config) {
  const inlineConfig = config && typeof config === 'object' ? config : {}

  /** Persisted, user-editable service settings; never part of the repo. */
  function readStoredSettings() {
    let parsed
    try {
      parsed = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
    } catch {
      return {}
    }
    const raw = parsed && typeof parsed === 'object' ? parsed : {}
    const migrated = migrateSettings(raw)
    if (migrated !== raw) {
      // Written back once, so the panel shows the real addresses next time.
      try {
        mkdirSync(SETTINGS_DIR, { recursive: true })
        writeFileSync(SETTINGS_FILE, JSON.stringify(migrated, null, 2), 'utf8')
      } catch {
        /* a read-only settings dir must not stop activation */
      }
    }
    return migrated
  }

  let stored = readStoredSettings()
  let cfg = buildConfig()
  let outputDir = resolveOutputDir()

  function buildConfig() {
    const base = { ...DEFAULTS }
    if (inlineConfig.routePrefix) base.routePrefix = String(inlineConfig.routePrefix)
    // A hand-edited settings file must never brick activation: fall back to the
    // patch config, then to the built-in defaults.
    try {
      const resolved = resolveSettings({ ...inlineConfig, ...stored }, base)
      resolved.routePrefix = base.routePrefix
      return resolved
    } catch {
      try {
        const resolved = resolveSettings(inlineConfig, base)
        resolved.routePrefix = base.routePrefix
        return resolved
      } catch {
        return base
      }
    }
  }

  function resolveOutputDir() {
    return cfg.outputDir ? path.resolve(String(cfg.outputDir)) : defaultOutputDir()
  }

  /** id -> job; finished jobs are pruned lazily so the client can still read them. */
  const jobs = new Map()
  let ticking = false
  let lastBusyNote = ''
  let lastQueueError = ''

  // --------------------------------------------------------------- settings

  function publicSettings() {
    return {
      settings: {
        imageProvider: cfg.imageProvider,
        imageApiMode: cfg.imageApiMode,
        imageBaseUrl: cfg.imageBaseUrl,
        imageQwenBaseUrl: cfg.imageQwenBaseUrl,
        imageSyncBaseUrl: cfg.imageSyncBaseUrl,
        outputDir: cfg.outputDir,
        imageTimeoutMs: cfg.imageTimeoutMs,
        keepReferenceCopies: cfg.keepReferenceCopies,
      },
      defaults: {
        imageProvider: DEFAULTS.imageProvider,
        imageApiMode: DEFAULTS.imageApiMode,
        imageBaseUrl: DEFAULTS.imageBaseUrl,
        imageQwenBaseUrl: DEFAULTS.imageQwenBaseUrl,
        imageSyncBaseUrl: DEFAULTS.imageSyncBaseUrl,
        imageTimeoutMs: DEFAULTS.imageTimeoutMs,
        keepReferenceCopies: DEFAULTS.keepReferenceCopies,
      },
      editable: EDITABLE_FIELDS,
      stored: { path: SETTINGS_FILE, overrides: stored },
      outputDir,
      queue: { pollIntervalMs: QUEUE.pollIntervalMs, maxPending: QUEUE.maxPending, retentionDays: QUEUE.retentionDays },
    }
  }

  /**
   * The settings a patch would leave behind, validated. Split out of
   * `saveSettings` so the import can prepare the very same object and write it
   * itself — it needs to run both writes before anything changes live.
   */
  function mergedSettings(patch) {
    const next = { ...stored }
    for (const field of EDITABLE_FIELDS) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, field)) next[field] = patch[field]
    }
    // Validate against the patch config before touching the file.
    resolveSettings({ ...inlineConfig, ...next }, DEFAULTS)
    return next
  }

  /** Write the settings file. A failure is a 500 the panel can show as it is. */
  function writeSettingsFile(next) {
    try {
      mkdirSync(SETTINGS_DIR, { recursive: true })
      writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8')
    } catch (error) {
      throw new HttpError(500, `设置写不进去：${error.message}`)
    }
  }

  /** Make a written set of settings the live one. */
  function adoptSettings(next) {
    stored = next
    cfg = buildConfig()
    outputDir = resolveOutputDir()
    // The addresses just changed, so the cached size caps are stale.
    syncCapsCache = { at: 0, value: null }
    // …and so is every queue's health: the panel must not show the old answer
    // for a service the user has just pointed somewhere else.
    queueProbeCache = { at: 0, value: null }
  }

  /** Persist a partial settings patch, validate it, then apply it live. */
  function saveSettings(patch) {
    const next = mergedSettings(patch)
    writeSettingsFile(next)
    adoptSettings(next)
    return publicSettings()
  }

  /** A file's bytes, or null when it is not there: "was absent" must survive a rollback. */
  function readRawOrNull(file) {
    try {
      return readFileSync(file, 'utf8')
    } catch {
      return null
    }
  }

  /** Put one written file back exactly as it was, or remove it if it was absent. */
  function restoreRaw(file, before) {
    try {
      if (before === null) {
        try {
          unlinkSync(file)
        } catch {
          /* it was never written, which is the state we want */
        }
        return true
      }
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, before, 'utf8')
      return true
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------- storage

  async function ensureDir() {
    await mkdir(outputDir, { recursive: true })
    return outputDir
  }

  /**
   * The bytes of the photos a result was made from, in order.
   *
   * A task still in memory hands them over directly. A task rebuilt from a
   * record — 继续取回, or a queued task that outlived a DSH restart — has no
   * bytes in memory at all: its photos exist only on disk, under
   * `~/.glow/tasks/<任务号>/ref-1.png`, written before the submit precisely so
   * that a cancel, a failure or a restart still leaves something to compare
   * against. Reading them back here is what keeps the gallery's comparison view
   * working: without it every result claimed after a restart arrived with no
   * original beside it, and the panel could only say "当时没留下原图副本".
   */
  async function referenceCopiesFor(item) {
    const direct = Array.isArray(item.refImages) ? item.refImages : []
    const fromMemory = direct.map((ref) => (ref && ref.bytes ? ref.bytes : null)).filter(Boolean)
    if (fromMemory.length > 0) return fromMemory
    const id = safeTaskId(item.localJobId || '')
    if (!id) return []
    const named = (Array.isArray(item.taskRefFiles) ? item.taskRefFiles : [])
      .map((name) => safeEntryName(name))
      .filter((name) => Boolean(name) && name.endsWith('.png'))
    const want = named.length > 0 ? named.length : Math.max(0, Number(item.references) || 0)
    if (want === 0) return []
    const dir = taskDirPath(id)
    if (!dir) return []
    const copies = []
    for (let index = 0; index < Math.min(want, IMAGE_LIMITS.maxReferences); index++) {
      const file = path.join(dir, named[index] || `ref-${index + 1}.png`)
      try {
        copies.push(await readFile(file))
      } catch {
        break
      }
    }
    return copies
  }

  /** Write those bytes beside a result. A failed copy never fails the result. */
  async function writeReferenceCopies(dir, resultName, item) {
    const copies = await referenceCopiesFor(item)
    const refFiles = []
    for (let index = 0; index < copies.length; index++) {
      const refName = resultName.replace(/\.png$/, `.ref-${index + 1}.png`)
      try {
        await writeFile(path.join(dir, refName), copies[index])
        refFiles.push(refName)
      } catch {
        /* a comparison copy is a convenience; never fail the result for it */
      }
    }
    return refFiles
  }

  /**
   * Write one result under a name nobody else has taken, and hand the name back.
   *
   * The name is only second + seed, so two results finishing in the same second
   * ask for the same file. Asking "does it exist?" and then writing leaves a gap
   * between the two steps, and a batch — or a task picked up while another is
   * being saved — can slip into it and overwrite a picture the user already has.
   * Creating the file exclusively closes that gap: the write either claims the
   * name or is refused because somebody else already did.
   */
  async function claimResultName(dir, base, png) {
    for (let suffix = 0; suffix < 1000; suffix++) {
      const name = suffix === 0 ? `${base}.png` : `${base}-${suffix}.png`
      try {
        await writeFile(path.join(dir, name), png, { flag: 'wx' })
        return name
      } catch (error) {
        if (error && error.code === 'EEXIST') continue
        throw error
      }
    }
    throw new HttpError(500, '这个时间段的结果文件太多了，请稍后重试')
  }

  async function saveItem(item) {
    const dir = await ensureDir()
    const name = await claimResultName(dir, `${stamp()}-${item.seed}`, item.png)

    // Keep a copy of what the user fed in, so "before / after" still works
    // from the gallery after a reload — the page no longer holds those photos.
    // The task directory already holds a copy, so this is the copy the user may
    // switch off without losing what they fed in. Every save path goes through
    // here (queue, direct, retry, 继续取回), which is why the copies are gathered
    // in one place: a result saved by a task rebuilt from a record must end up
    // with the same original beside it as one saved moments after the submit.
    const refFiles = cfg.keepReferenceCopies === false ? [] : await writeReferenceCopies(dir, name, item)

    const meta = {
      name,
      mode: item.mode,
      prompt: item.prompt,
      revisedPrompt: item.revisedPrompt || '',
      seed: item.seed,
      size: item.size,
      // 服务端回报的实际尺寸，单独存一份：`size` 是「这次用的尺寸」，服务端不改
      // 尺寸时它就等于要求的那个，改成 768x1024 这类归一值时就分不清了。
      actualSize: String(item.actualSize || ''),
      // 这条结果是哪套服务做的：画廊的「按这张的参数重做」要还原当时那一套，
      // 所以取任务自己的归属，不取此刻的设置。老旁车没有这个字段，读的时候
      // 按 H3-Image 归一（见 /history 的返回）。
      provider: storedProvider(item.provider),
      seconds: item.seconds ?? null,
      references: item.references ?? 0,
      refFiles,
      // The queue's own id, so a stored image can be traced back to a task.
      queueJobId: item.queueJobId || '',
      // The local task that wrote this row. A service that hands the same task id
      // to two tasks must not let one of them reuse a picture it did not make.
      localJobId: item.localJobId || '',
      // The slot this image took inside that task. Together with the two ids above
      // it says "this result is already on disk", which is what a retried task
      // needs to know before downloading and writing the batch a second time.
      queueIndex: Number.isInteger(item.queueIndex) ? item.queueIndex : null,
      createdAt: Date.now(),
    }
    await writeFile(path.join(dir, name.replace(/\.png$/, '.json')), JSON.stringify(meta, null, 2), 'utf8')
    return meta
  }

  /**
   * Scan the output directory.
   * @param limit - how many entries to return after filtering (already clamped
   *                by the route; the archive is read page by page, so this is a
   *                window size, not a ceiling on what the user can reach).
   * @param archived - '0' active only (default), '1' archived only, 'all'.
   * @param offset - how many matching entries to skip before taking `limit` of
   *                them. The page below shows 200 at a time and asks for the
   *                next slice, which is what makes 归档箱 over 200 pictures
   *                reachable at all — it used to be `slice(0, limit)`, so
   *                anything past the window existed on disk, was counted in the
   *                tab label, and could never be shown.
   * @returns matching entries plus counts for both groups, so the UI can label
   *          the archive entry without a second scan. The counts stay whole-list
   *          numbers on every page, which is what "已显示 X / 共 N 张" reads.
   */
  async function listHistory(limit = 60, archived = '0', offset = 0) {
    const dir = await ensureDir()
    let entries = []
    try {
      entries = await readdir(dir)
    } catch {
      return { items: [], counts: { active: 0, archived: 0 } }
    }
    const active = []
    const hidden = []
    for (const name of entries) {
      if (!name.endsWith('.json')) continue
      if (name === FAVORITES_FILE) continue
      try {
        const text = await readFile(path.join(dir, name), 'utf8')
        const meta = JSON.parse(text)
        if (!meta || typeof meta.name !== 'string' || !meta.name.endsWith('.png')) continue
        if (meta.archived) hidden.push(meta)
        else active.push(meta)
      } catch {
        /* a corrupt sidecar must not hide the rest of the gallery */
      }
    }
    const byNewest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
    active.sort(byNewest)
    hidden.sort(byNewest)
    const counts = { active: active.length, archived: hidden.length }
    // Ordering is untouched (newest first for every view); `offset` only decides
    // which window of that order comes back.
    const from = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0
    const page = (list) => list.slice(from, from + limit)
    if (archived === '1') return { items: page(hidden), counts }
    if (archived === 'all') return { items: page(active.concat(hidden).sort(byNewest)), counts }
    return { items: page(active), counts }
  }

  // -------------------------------------------------------------- favourites

  function favoritesPath() {
    return path.join(outputDir, FAVORITES_FILE)
  }

  async function loadFavorites() {
    try {
      const raw = await readFile(favoritesPath(), 'utf8')
      const parsed = JSON.parse(raw)
      const list = Array.isArray(parsed?.items) ? parsed.items : []
      // 2.4.0 之前写的文件没有清单这回事（那层的 mode 是「出图方式」的镜像），
      // 读的时候一律归改图；下一次写盘会把版本号改成 2，之后各条按自己的 mode 走。
      // 比当前更新的版本号（将来某个版本写出来的）按「已经懂清单」处理：猜它把
      // 老数据也压平，等于把人家分好的两份清单合成一份，那才是真丢东西。
      const fileVersion = Number(parsed?.version)
      const legacy = !Number.isFinite(fileVersion) || fileVersion < FAVORITES_FILE_VERSION
      const items = []
      // 上限是「每份清单 10 条」：读的时候也按清单分别数，否则一份写坏了（或早期
      // 只许一份清单时留下的）文件会让另一份清单在界面上凭空少一条。
      const counts = { text2image: 0, image2image: 0 }
      // 磁盘上的形状和接口给界面的形状是同一个函数算的：`texts` 缺字段时用老
      // 的扁平 `text` 补成两套版本，空版本被丢掉，镜像字段在这里对齐 ——
      // 老数据不会凭空消失，也不会两个入口各说一套。没有 mode 的老条目归改图。
      for (const item of list) {
        const shaped = savedFavoriteShape(legacy ? { ...item, mode: 'image2image' } : item)
        if (!shaped) continue
        if (counts[shaped.mode] >= MAX_FAVORITES) continue
        counts[shaped.mode] += 1
        items.push(shaped)
      }
      return items
    } catch {
      return []
    }
  }

  /**
   * Write the favourites list in one step the filesystem can actually promise:
   * the bytes go to a scratch file first and the scratch file is then renamed
   * onto the real one. An import that fails half way therefore leaves the old
   * list whole, not a truncated one.
   */
  async function writeFavoritesFile(items) {
    const target = favoritesPath()
    const scratch = `${target}.scratch`
    // 每个入口（面板新增、改文案、删一条、导入）都从 loadFavorites 拿 items，
    // 形状已经对了；这里再按同一个函数过一遍，是让「写入的形状」只有一处定义：
    // 镜像 text/mode 跟着版本走，没有可用版本的词条根本写不进去。
    const shaped = (Array.isArray(items) ? items : [])
      .map((item) => savedFavoriteShape(item))
      .filter(Boolean)
    try {
      await writeFile(scratch, JSON.stringify({ version: FAVORITES_FILE_VERSION, items: shaped }, null, 2), 'utf8')
      await rename(scratch, target)
    } catch (error) {
      try {
        await unlink(scratch)
      } catch {
        /* the scratch file never got written */
      }
      throw error
    }
    return shaped
  }

  async function writeFavorites(items) {
    await ensureDir()
    return writeFavoritesFile(items)
  }

  // --------------------------------------------------------------- services

  /**
   * The blocking service reports the size grid and the 4K flag; the queue does
   * not, so these caps are read from the upstream once and reused briefly.
   */
  let syncCapsCache = { at: 0, value: null }

  async function fetchJson(url, timeoutMs = 8000) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new HttpError(502, `服务 /health 返回 HTTP ${res.status}`)
    return res.json()
  }

  /** The original `image-h3-image` health shape, kept for sync mode. */
  async function probeSyncService(baseUrl = cfg.imageSyncBaseUrl) {
    const health = await fetchJson(`${baseUrl}/health`)
    const sizes = health.sizes || {}
    return {
      ok: health.status === 'ok',
      mode: 'sync',
      model: health.model,
      engine: health.engine,
      quantization: health.quantization,
      steps: health.steps ?? IMAGE_LIMITS.steps,
      guidance: health.guidance ?? IMAGE_LIMITS.guidance,
      referenceLimit: health.reference_limit ?? IMAGE_LIMITS.maxReferences,
      maxEdge: sizes.max_edge ?? IMAGE_LIMITS.maxEdge,
      multipleOf: sizes.multiple_of ?? IMAGE_LIMITS.multipleOf,
      defaultSize: sizes.default ?? '1024x1024',
      allow4k: Boolean(health.allow_4k),
      busy: Boolean(health.generation_lock_busy),
      requests: health.requests ?? 0,
      errors: health.errors ?? 0,
      busyRejections: health.busy_rejections ?? 0,
      lastSeconds: health.last_generation_seconds ?? null,
    }
  }

  /**
   * Queue mode: the queue is what we talk to, so "ready" means the queue is up
   * and its upstream is reachable. A degraded queue still accepts tasks (they
   * wait), which the badge wording says out loud.
   */
  async function probeImageService(
    baseUrl = imageBaseForMode(),
    mode = effectiveMode(),
    syncBase = cfg.imageSyncBaseUrl,
  ) {
    if (mode !== 'queue') return probeSyncService(baseUrl)
    const health = await fetchJson(`${baseUrl}/health`)
    const upstream = health.upstream && typeof health.upstream === 'object' ? health.upstream : {}
    const depth = health.queue && typeof health.queue === 'object' ? health.queue : {}
    const counts = health.jobs && typeof health.jobs === 'object' ? health.jobs : {}
    let caps = syncCapsCache.value
    if (!caps || Date.now() - syncCapsCache.at > 60000) {
      caps = await probeSyncService(syncBase).catch(() => null)
      // Only the saved address may populate the cache; a draft in the panel must not.
      if (syncBase === cfg.imageSyncBaseUrl) syncCapsCache = { at: Date.now(), value: caps }
    }
    const upstreamOk = upstream.ok !== false
    return {
      ok: upstreamOk && health.status === 'ok',
      degraded: !upstreamOk || health.status === 'degraded',
      mode: 'queue',
      service: health.service || 'image-job-queue',
      model: upstream.model || (caps && caps.model) || '',
      engine: health.service || 'image-job-queue',
      quantization: caps ? caps.quantization : '',
      steps: IMAGE_LIMITS.steps,
      guidance: IMAGE_LIMITS.guidance,
      referenceLimit: caps ? caps.referenceLimit : IMAGE_LIMITS.maxReferences,
      maxEdge: caps ? caps.maxEdge : IMAGE_LIMITS.maxEdge,
      multipleOf: caps ? caps.multipleOf : IMAGE_LIMITS.multipleOf,
      defaultSize: caps ? caps.defaultSize : '1024x1024',
      allow4k: Boolean(caps && caps.allow4k),
      busy: Number(depth.running || 0) > 0 || Boolean(upstream.busy),
      requests: counts.succeeded ?? 0,
      errors: counts.failed ?? 0,
      queueQueued: Number(depth.queued || 0),
      queueRunning: Number(depth.running || 0),
      capacity: Number(depth.capacity || 64),
      retentionDays: Number(health.result_retention_days || QUEUE.retentionDays),
      lastSeconds: upstream.last_generation_seconds ?? (caps ? caps.lastSeconds : null),
    }
  }

  /**
   * Which address a provider's queue lives at, right now. H3-Image keeps the
   * original `imageBaseUrl`; Qwen-Image-2.1 has its own. A task remembers the
   * answer it got at submit time, so this is only ever asked when a task is
   * created — never while polling one.
   */
  function queueBaseFor(provider) {
    return storedProvider(provider) === 'qwen' ? cfg.imageQwenBaseUrl : cfg.imageBaseUrl
  }

  /**
   * The mode a provider actually runs in. Qwen-Image-2.1 only has the queue, so
   * `sync` in the settings means nothing there: it is read as `queue` instead of
   * being refused, and the user's setting is left exactly as they chose it —
   * switching back to H3 must not surprise them with a different mode.
   */
  function effectiveMode(provider = cfg.imageProvider) {
    return storedProvider(provider) === 'qwen' ? 'queue' : cfg.imageApiMode
  }

  /** Which address the active mode talks to; sync mode uses the blocking one. */
  function imageBaseForMode(provider = cfg.imageProvider) {
    return effectiveMode(provider) === 'queue' ? queueBaseFor(provider) : cfg.imageSyncBaseUrl
  }

  /** Probe the service the given provider would actually talk to. */
  function probeProvider(provider = cfg.imageProvider) {
    return probeImageService(imageBaseForMode(provider), effectiveMode(provider), cfg.imageSyncBaseUrl)
  }

  /**
   * Both queues' own health, each with its own short deadline.
   *
   * `capabilities` is asked for before the panel paints, so one unreachable
   * service must cost one and a half seconds at most and must not decide the
   * other one's answer: each probe catches its own failure and answers
   * `ok: false` with zeroed counts. The result is reused for ~15 s, because the
   * panel asks again on every redraw and a service does not come up that often.
   */
  const QUEUE_PROBE_TIMEOUT_MS = 1500
  const QUEUE_PROBE_TTL_MS = 15000
  let queueProbeCache = { at: 0, value: null }

  async function probeQueue(id) {
    const profile = providerProfile(id)
    const baseUrl = queueBaseFor(id)
    try {
      const health = await fetchJson(`${baseUrl}/health`, QUEUE_PROBE_TIMEOUT_MS)
      const depth = health.queue && typeof health.queue === 'object' ? health.queue : {}
      const upstream = health.upstream && typeof health.upstream === 'object' ? health.upstream : {}
      return {
        ok: health.status === 'ok' && upstream.ok !== false,
        queued: Number(depth.queued || 0),
        running: Number(depth.running || 0),
        model: String(upstream.model || profile.model),
        baseUrl,
      }
    } catch {
      // 探不到就照实说：这只说明这条队列现在连不上，别的什么都不代表。
      return { ok: false, queued: 0, running: 0, model: profile.model, baseUrl }
    }
  }

  async function probeQueues() {
    const now = Date.now()
    if (queueProbeCache.value && now - queueProbeCache.at < QUEUE_PROBE_TTL_MS) return queueProbeCache.value
    const [h3, qwen] = await Promise.all([probeQueue('h3'), probeQueue('qwen')])
    const value = { h3, qwen }
    queueProbeCache = { at: Date.now(), value }
    return value
  }

  /** Both services as fixed facts plus what their queues just said. */
  function providerList(queues) {
    return Object.values(IMAGE_PROVIDERS).map((profile) => ({
      id: profile.id,
      label: profile.label,
      queueBaseUrl: queueBaseFor(profile.id),
      model: profile.model,
      maxBatch: profile.maxBatch,
      maxReferences: profile.maxReferences,
      progressPercent: profile.progressPercent,
      // 只表示「这条队列现在答不答话」：连不上不等于这套服务被禁用。
      available: Boolean(queues && queues[profile.id] && queues[profile.id].ok),
    }))
  }

  /**
   * POST to the blocking image service over `node:http` (sync mode only). Its
   * only peer for that one generation slot is whoever else is using the service,
   * so a 409 is a busy signal to back off from, not a failure.
   */
  async function postImageService(pathname, init, timeoutMs, target = {}) {
    const base = target.baseUrl || imageBaseForMode()
    const label = providerProfile(target.provider || cfg.imageProvider).label
    const deadline = Date.now() + timeoutMs
    let attempt = 0
    for (;;) {
      const remaining = deadline - Date.now()
      if (remaining <= 1000) throw new HttpError(504, '等待图像服务超时')
      let res
      try {
        res = await httpRequest({
          method: init.method || 'POST',
          url: `${base}${pathname}`,
          headers: init.headers,
          body: init.body,
          timeoutMs: remaining,
        })
      } catch (error) {
        if (error instanceof HttpError) throw error
        throw new HttpError(502, `无法连接图像服务 ${label}（${base}）：${error.message}`)
      }
      const text = res.body.toString('utf8')
      if (res.status >= 200 && res.status < 300) {
        try {
          return JSON.parse(text)
        } catch {
          throw new HttpError(502, '图像服务返回的内容看不懂，检查设置里的地址对不对')
        }
      }
      if (res.status === 409 && attempt < 3 && deadline - Date.now() > 120000) {
        attempt += 1
        lastBusyNote = `图像服务被其它任务占用，第 ${attempt} 次退避重试`
        await sleep(20000)
        continue
      }
      if (res.status === 409) {
        throw new HttpError(409, '图像服务正忙（同一时刻只能跑一张），请稍后重试')
      }
      throw new HttpError(res.status === 400 || res.status === 422 ? 400 : 502, describeServiceError(text))
    }
  }

  async function downloadResult(url, base = imageBaseForMode()) {
    const absolute = /^https?:\/\//i.test(url) ? url : new URL(url, base).toString()
    let res
    try {
      res = await httpRequest({ method: 'GET', url: absolute, timeoutMs: 180000 })
    } catch (error) {
      throw new HttpError(502, `下载生成结果失败：${error.message}`)
    }
    if (res.status < 200 || res.status >= 300) throw new HttpError(502, `下载生成结果失败：HTTP ${res.status}`)
    return res.body
  }

  async function collectItems(response, request, localJobId, base = imageBaseForMode(), provider = '') {
    const list = Array.isArray(response?.data) ? response.data : []
    if (list.length === 0) throw new HttpError(502, '图像服务未返回任何结果')
    const saved = []
    for (const item of list) {
      const png = item.b64_json
        ? Buffer.from(item.b64_json, 'base64')
        : await downloadResult(item.url, base)
      saved.push(
        await saveItem({
          png,
          mode: request.mode,
          prompt: request.prompt,
          revisedPrompt: item.revised_prompt,
          seed: item.seed,
          size: item.size || request.size,
          // 只有服务端自己给的尺寸才算「实际尺寸」；没给就是空串，不拿请求的去凑。
          actualSize: item.size ? String(item.size) : '',
          provider,
          seconds: item.seconds,
          references: item.references ?? request.references ?? 0,
          refImages: request.refImages,
          taskRefFiles: request.taskRefFiles,
          // The task directory is the only place a direct call's photos survive
          // the process that took them, so the result knows where to look.
          localJobId: localJobId || '',
          queueJobId: request.queueJobId,
        }),
      )
    }
    return {
      items: saved.map((meta) => ({
        ...meta,
        fileUrl: `${cfg.routePrefix}/file/${encodeURIComponent(meta.name)}`,
      })),
      savedTo: outputDir,
      engine: response.engine,
      model: response.model,
      steps: response.steps,
    }
  }

  // ------------------------------------------------------- queue client

  /** Honour the protection the service asks for, not a number we invented. */
  function retryAfterMs(headers) {
    const raw = headers && (headers['retry-after'] ?? headers['Retry-After'])
    const seconds = Number(raw)
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(300000, Math.max(1000, seconds * 1000))
    return QUEUE.defaultRetryAfterMs
  }

  /**
   * One HTTP round trip against one task's queue. Transport failures are marked
   * retriable: submitting again with the same Idempotency-Key is safe, and
   * losing a job because the network blinked is not.
   *
   * The address is the task's own (`job.baseUrl`), captured at submit time — a
   * user who switches to the other service while a task is running must not send
   * that task's next poll to a queue that never heard of it.
   */
  async function requestQueue(method, target, options = {}) {
    const base = options.baseUrl || cfg.imageBaseUrl
    const label = providerProfile(options.provider).label
    const url = /^https?:\/\//i.test(target) ? target : `${base}${target}`
    try {
      return await httpRequest({
        method,
        url,
        headers: options.headers,
        body: options.body,
        timeoutMs: options.timeoutMs || QUEUE.statusTimeoutMs,
      })
    } catch (error) {
      if (error instanceof HttpError) throw error
      const failure = new Error(`连不上队列服务 ${label}（${base}）：${error.message}`)
      failure.retriable = true
      throw failure
    }
  }

  /** `POST /v1/images/jobs` — returns the task object; 202 is a success. */
  async function submitQueueJob(job) {
    const label = providerProfile(job.provider).label
    const res = await requestQueue('POST', job.submit.path, {
      headers: job.submit.headers,
      body: job.submit.body,
      baseUrl: job.baseUrl,
      provider: job.provider,
      // One try never outlives the submit budget: the last attempt has to end
      // with the budget instead of sitting out a full 30 s on top of it.
      timeoutMs: Math.min(QUEUE.submitTimeoutMs, Math.max(1, submitBudgetLeft(job))),
    })
    const text = res.body.toString('utf8')
    if (res.status === 429) {
      const failure = new Error(`${label} 队列已满（服务端最多 64 个任务），稍后自动重试`)
      failure.retriable = true
      failure.retryAfterMs = retryAfterMs(res.headers)
      throw failure
    }
    if (res.status === 408 || res.status >= 500) {
      const failure = new Error(describeServiceError(text) || `${label} 返回 HTTP ${res.status}`)
      failure.retriable = true
      throw failure
    }
    if (res.status >= 200 && res.status < 300) {
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new HttpError(502, `${label} 返回的内容看不懂，检查设置里的地址对不对`)
      }
      if (!parsed || !parsed.id) throw new HttpError(502, `${label} 没有返回任务号，无法跟进`)
      return parsed
    }
    // 4xx is a parameter problem: retrying the same body cannot fix it.
    throw new HttpError(400, describeServiceError(text))
  }

  async function fetchQueueJob(job) {
    const res = await requestQueue('GET', `/v1/images/jobs/${encodeURIComponent(job.remoteId)}`, {
      baseUrl: job.baseUrl,
      provider: job.provider,
    })
    const text = res.body.toString('utf8')
    if (res.status === 404) {
      const failure = new Error(`${providerProfile(job.provider).label} 队列里查不到这个任务（可能已被清理）`)
      failure.gone = true
      throw failure
    }
    if (res.status < 200 || res.status >= 300) {
      const failure = new Error(describeServiceError(text) || `查状态返回 HTTP ${res.status}`)
      failure.retriable = res.status >= 500
      throw failure
    }
    try {
      return JSON.parse(text)
    } catch {
      const failure = new Error('队列状态不是 JSON')
      failure.retriable = true
      throw failure
    }
  }

  /**
   * Fetch the finished images. The queue keeps results for 7 days, so a 404 here
   * means the result expired before it was collected — say that plainly.
   */
  async function downloadQueueImage(job, url) {
    const res = await requestQueue('GET', url, {
      baseUrl: job.baseUrl,
      provider: job.provider,
      timeoutMs: QUEUE.resultTimeoutMs,
    })
    if (res.status === 404) {
      const failure = new Error('结果已过期（队列结果只保留 7 天）')
      failure.gone = true
      throw failure
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`下载结果失败：HTTP ${res.status}`)
    return res.body
  }

  /**
   * What this task already wrote down, keyed by its slot in the batch.
   *
   * A task that fails after its images were saved comes back on the next tick and
   * is collected again; without this the same picture would land in the gallery
   * twice. The key is the queue's task id, this plugin's own task id and the slot
   * inside the batch, all three recorded in the sidecar. A row that cannot be tied
   * to this task at a known slot — one written before these fields existed, or one
   * belonging to another task the service gave the same id — is ignored, so that
   * batch is saved again: one visible copy too many beats a picture nobody gets.
   */
  async function storedResults(job) {
    const byIndex = new Map()
    const remoteId = job && job.remoteId
    if (!remoteId) return byIndex
    let names = []
    try {
      names = await readdir(outputDir)
    } catch {
      return byIndex
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name === FAVORITES_FILE) continue
      let meta
      try {
        meta = JSON.parse(await readFile(path.join(outputDir, name), 'utf8'))
      } catch {
        /* a sidecar we cannot read tells us nothing about the batch */
        continue
      }
      if (!meta || meta.queueJobId !== remoteId) continue
      if (meta.localJobId !== job.id || !Number.isInteger(meta.queueIndex)) continue
      if (typeof meta.name !== 'string' || !meta.name.endsWith('.png')) continue
      byIndex.set(meta.queueIndex, meta)
    }
    return byIndex
  }

  /**
   * Turn a finished task into gallery entries. Every picture not on disk yet is
   * downloaded before anything is written, so a failed download cannot leave half a batch
   * (and an orphaned PNG) behind for the retry to duplicate. Images this task
   * already stored are reused as they are, with no second download or write.
   */
  async function collectQueueItems(job, state) {
    const batch = Math.max(1, Number(job.request && job.request.batch) || 1)
    const listed = Array.isArray(state.data) ? state.data : []
    const entries =
      listed.length > 0
        ? listed.map((entry, position) => ({
            // The service usually numbers its results; a result without a number falls
            // back to the position, which is the same order the batch was asked
            // for, so the slot stays stable across a retry.
            ...entry,
            index: Number.isInteger(entry.index) ? entry.index : position,
          }))
        : Array.from({ length: batch }, (_, index) => ({
            index,
            // The task's own queue: the fallback URL is built from the address it
            // was submitted to, not from whatever the settings hold now.
            url: `${job.baseUrl}/v1/images/jobs/${encodeURIComponent(job.remoteId)}/${
              index === 0 ? 'result.png' : `result-${index}.png`
            }`,
          }))
    const byIndex = await storedResults(job)
    const fetched = []
    for (const entry of entries) {
      if (byIndex.has(entry.index)) continue
      fetched.push({ entry, png: await downloadQueueImage(job, entry.url) })
    }
    for (const { entry, png } of fetched) {
      byIndex.set(
        entry.index,
        await saveItem({
          png,
          mode: job.request.mode,
          prompt: job.request.prompt,
          revisedPrompt: entry.revised_prompt,
          seed: entry.seed ?? job.request.seed ?? undefined,
          size: entry.size || job.request.size,
          // 服务端报告的尺寸单独留一份：`size` 可能是请求的那个，两者不能混。
          actualSize: entry.size ? String(entry.size) : '',
          // 这条结果归哪套服务：写在旁车里，画廊「按这张的参数重做」照它恢复。
          provider: job.provider,
          seconds: entry.seconds ?? (Number(state.seconds) || undefined),
          references: job.request.references ?? 0,
          refImages: job.refImages,
          // A task rebuilt from a record has no bytes in memory; these name the
          // copies its own directory still holds.
          taskRefFiles: Array.isArray(job.taskRefFiles) ? job.taskRefFiles : [],
          queueJobId: job.remoteId,
          localJobId: job.id,
          queueIndex: entry.index,
        }),
      )
    }
    // Batch order, whether a row was written now or on an earlier attempt.
    const saved = entries.map((entry) => byIndex.get(entry.index)).filter(Boolean)
    return {
      items: saved.map((meta) => ({
        ...meta,
        fileUrl: `${cfg.routePrefix}/file/${encodeURIComponent(meta.name)}`,
      })),
      savedTo: outputDir,
      engine: state.kind ? `image-job-queue · ${state.kind}` : 'image-job-queue',
      model: state.model,
      steps: IMAGE_LIMITS.steps,
    }
  }

  // -------------------------------------------------------------- job queue

  function activeJobs() {
    return [...jobs.values()].filter((job) => job.status === 'queued' || job.status === 'running')
  }

  /** Local jobs the queue does not own yet, oldest first. */
  function pendingJobs() {
    return activeJobs()
      .filter((job) => !job.remoteId && job.submit && job.submit.kind === 'queue')
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  /** Jobs the queue already owns; these are the ones we poll. */
  function inflightJobs() {
    return activeJobs().filter((job) => Boolean(job.remoteId))
  }

  /**
   * Only a direct request has a deadline: one HTTP call is held open for the
   * whole generation, so it needs an upper bound. A queued task is followed
   * until the service reports a final state, however long the queue keeps it —
   * the wait is the queue's to bound, not ours, and a slow queue is not a
   * failure. `imageTimeoutMs` therefore means "one direct request", nothing more.
   */
  function deadlineExceeded(job) {
    if (!isBlockingJob(job)) return false
    return Date.now() - job.createdAt > cfg.imageTimeoutMs
  }

  /** A job that talks to the blocking service, where one request is the whole wait. */
  function isBlockingJob(job) {
    return Boolean(job.blocking) || Boolean(job.submit && job.submit.kind === 'sync')
  }

  function timeoutNote() {
    return `等了 ${Math.round(cfg.imageTimeoutMs / 60000)} 分钟还没拿到结果`
  }

  function finishJob(job, status, error, options = {}) {
    job.status = status
    job.error = error || ''
    job.finishedAt = Date.now()
    // A submit that ran out of time or out of tries keeps its body: the panel can
    // send the very same request again — same Idempotency-Key — without the user
    // rebuilding it. Every other ending drops it, so a multipart buffer does not
    // sit in memory for a task nobody will ever retry.
    if (!options.keepSubmit) job.submit = null
    // Every ending goes through here, so this is the one place a task record
    // has to be written down.
    void persistTaskRecord(job)
    pruneJobs()
  }

  /** Finished tasks whose reference copies this task keeps on disk. */
  function taskRefUrls(job) {
    const id = safeTaskId(job.id)
    const files = Array.isArray(job.taskRefFiles) ? job.taskRefFiles : []
    if (!id || files.length === 0) return []
    const urls = []
    for (const name of files) {
      const match = /^ref-(\d+)\.png$/.exec(String(name))
      if (!match) continue
      urls.push(`${cfg.routePrefix}/taskref/${encodeURIComponent(id)}/${match[1]}`)
    }
    return urls
  }

  /**
   * Progress comes straight from the queue; a queued task also reports how many
   * are ahead of it, which is the only honest thing we can show while waiting.
   */
  /**
   * 服务端回报的实际尺寸。一条任务的几张结果通常同尺寸，取第一张就够；服务端
   * 压根没报（或还没出图）就给空串——不拿请求尺寸去凑，否则「要求的」和
   * 「实际出的」又混成一个数了。
   */
  function actualSizeOf(job) {
    const items = Array.isArray(job && job.items) ? job.items : []
    const first = items[0]
    return first && first.actualSize ? String(first.actualSize) : ''
  }

  function jobView(job) {
    const now = Date.now()
    const provider = storedProvider(job.provider)
    // 本地第几个，只数同一套服务的任务：两条队列各排各的，一条在等不该让另一条
    // 的号码往后挪。服务端给出的 `progress.queue_position` 优先（见下面），那本来
    // 就是本队列内的位置。
    const localIndex = pendingJobs()
      .filter((entry) => storedProvider(entry.provider) === provider)
      .indexOf(job)
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      label: job.label,
      // Which of the two services this task belongs to. It is decided at submit
      // time and never follows the setting afterwards, so the panel can label a
      // running task with the queue it is really on.
      provider,
      providerLabel: providerProfile(provider).label,
      createdAt: job.createdAt,
      startedAt: job.startedAt || null,
      finishedAt: job.finishedAt || null,
      elapsedSeconds: job.startedAt
        ? Math.round(((job.finishedAt || now) - job.startedAt) / 1000)
        : 0,
      // What the service itself says it has been running (Qwen reports this and
      // no percentage). 0 while the service has not said anything yet.
      modelSeconds: Number(job.modelSeconds) || 0,
      waitedSeconds: Math.round((now - job.createdAt) / 1000),
      queuePosition: job.queuePosition || (localIndex >= 0 ? localIndex + 1 : 0),
      // `null` is a real answer here: Qwen-Image-2.1 does not report a
      // percentage at all. Turning it into 0 would make the panel claim the task
      // had not started. H3-Image does report one, and keeps the old `0` until
      // its first status read arrives, so nothing about that service changes.
      percent: typeof job.percent === 'number' ? job.percent : providerProfile(provider).progressPercent ? 0 : null,
      etaSeconds: job.etaSeconds || 0,
      remoteId: job.remoteId || '',
      remoteStatus: job.remoteStatus || '',
      // `refNote` outlives the poller's own progress text, so a reference copy
      // that could not be written stays visible instead of blinking away.
      note: job.note || job.refNote || '',
      canceled: Boolean(job.canceled),
      // Cancelled too late to stop it: the wait is over, but the task still runs
      // and its result is still saved. The panel says so instead of hiding it.
      stoppedWaiting: Boolean(job.stoppedWaiting || job.cancelRequested),
      // Result is still on the server and this plugin stopped watching: the panel
      // offers 继续取回, which works because the task id survived.
      resumable: job.status === 'unretrieved' && Boolean(job.remoteId),
      // Only a submit that never reached the queue can be sent again, and only
      // while its body is still here. `submit` itself never leaves this function:
      // it holds a multipart body and request headers.
      retryable: job.status === 'failed' && Boolean(job.submit && job.submit.kind === 'queue'),
      refUrls: taskRefUrls(job),
      // 这条任务自己是怎么走的：Qwen 永远排队，哪怕设置里选着直连。
      mode: effectiveMode(provider),
      // 要求的尺寸在 `request.size`；这里是服务端真的出了多大，取不到就是空串。
      actualSize: actualSizeOf(job),
      request: job.request,
      items: job.items || [],
      error: job.error || '',
      savedTo: job.savedTo || outputDir,
    }
  }

  /**
   * Keep the memory-side history at its cap. Only the in-memory entry goes: the
   * task record on disk still points at its reference copies, so deleting them
   * here would leave a readable history entry with dead images.
   */
  function pruneJobs() {
    const finished = [...jobs.values()]
      .filter((job) => isTerminalStatus(job.status))
      .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
    for (const stale of finished.slice(JOB_HISTORY_LIMIT)) jobs.delete(stale.id)
  }

  /**
   * Only unfinished queue jobs are written down here: a finished one has its own
   * record under `~/.glow/tasks/`, and a blocking one cannot be resumed anyway
   * (its response is gone). Writes are serialised and go through a temp file,
   * because two overlapping snapshots or a half-written file would both corrupt
   * the restart state.
   */
  let persistChain = Promise.resolve()

  function persistJobs() {
    const run = async () => {
      const keep = [...jobs.values()].filter(
        (job) => (job.status === 'queued' || job.status === 'running') && (!job.submit || job.submit.kind === 'queue'),
      )
      const payload = {
        version: 1,
        updatedAt: Date.now(),
        jobs: keep.map((job) => ({
          id: job.id,
          kind: job.kind,
          label: job.label,
          // 归属也要活过重启：恢复后的轮询必须回到这条任务自己那套队列上，
          // 而不是按此时设置里的地址去问。
          provider: storedProvider(job.provider),
          baseUrl: job.baseUrl || queueBaseFor(job.provider),
          createdAt: job.createdAt,
          status: job.status,
          request: job.request,
          remoteId: job.remoteId || '',
          idemKey: job.idemKey || '',
          // A cancel that was too late must survive a restart, so the resumed job
          // keeps following the task instead of pretending nothing happened.
          cancelRequested: Boolean(job.cancelRequested || job.stoppedWaiting),
          stoppedWaiting: Boolean(job.stoppedWaiting || job.cancelRequested),
          // Small reference copies are known by name; the bytes stay on disk.
          taskRefFiles: Array.isArray(job.taskRefFiles) ? job.taskRefFiles : [],
          // A submit body is kept only when it is small (JSON, no images).
          submit:
            job.submit && job.submit.persist
              ? {
                  path: job.submit.path,
                  headers: job.submit.headers,
                  body: job.submit.body.toString('base64'),
                }
              : null,
        })),
      }
      try {
        await mkdir(SETTINGS_DIR, { recursive: true })
        await writeFile(`${JOBS_FILE}.tmp`, JSON.stringify(payload, null, 2), 'utf8')
        await rename(`${JOBS_FILE}.tmp`, JOBS_FILE)
      } catch {
        /* an unwritable state file must never break generation */
      }
    }
    persistChain = persistChain.then(run, run)
    return persistChain
  }

  /** Bring back what was in flight when DSH last stopped. */
  async function restoreJobs() {
    let parsed
    try {
      parsed = JSON.parse(await readFile(JOBS_FILE, 'utf8'))
    } catch {
      return
    }
    const list = Array.isArray(parsed?.jobs) ? parsed.jobs : []
    const knownRemoteIds = new Set([...jobs.values()].map((job) => job.remoteId).filter(Boolean))
    for (const saved of list) {
      if (!saved || typeof saved.id !== 'string' || jobs.has(saved.id)) continue
      const remoteId = saved.remoteId ? String(saved.remoteId) : ''
      // Two entries pointing at the same task would download the same result twice.
      if (remoteId && knownRemoteIds.has(remoteId)) continue
      const job = {
        id: saved.id,
        kind: saved.kind === 'image2image' ? 'image2image' : 'text2image',
        label: String(saved.label || ''),
        // A snapshot written before the second service existed carries neither:
        // it can only have been H3-Image, and its address was the one saved then.
        provider: storedProvider(saved.provider),
        baseUrl: String(saved.baseUrl || '') || queueBaseFor(saved.provider),
        createdAt: Number(saved.createdAt) || Date.now(),
        status: 'queued',
        request: saved.request && typeof saved.request === 'object' ? saved.request : {},
        remoteId,
        idemKey: saved.idemKey ? String(saved.idemKey) : '',
        cancelRequested: Boolean(saved.cancelRequested),
        // `discardOnDone` was the old "throw the finished image away" flag. Its
        // meaning is gone; a job saved under it is simply one whose wait ended,
        // and the result is kept like any other.
        stoppedWaiting: Boolean(saved.stoppedWaiting || saved.discardOnDone || saved.cancelRequested),
        taskRefFiles: Array.isArray(saved.taskRefFiles) ? saved.taskRefFiles : [],
      }
      if (saved.submit && typeof saved.submit.body === 'string') {
        job.submit = {
          kind: 'queue',
          path: String(saved.submit.path || ''),
          headers: saved.submit.headers && typeof saved.submit.headers === 'object' ? saved.submit.headers : {},
          body: Buffer.from(saved.submit.body, 'base64'),
          persist: true,
        }
      }
      if (!job.remoteId && !job.submit) {
        // Nothing left to resume: this one ends here, and it ends on the record.
        jobs.set(job.id, job)
        finishJob(job, 'failed', 'DSH 上次关闭时这次请求还没提交，请重新发起')
        continue
      }
      if (job.remoteId) {
        job.note = '接着上次的进度继续等'
        knownRemoteIds.add(job.remoteId)
      }
      jobs.set(job.id, job)
    }
  }

  /** A task the queue still owns. A queued one can be cancelled, a running one cannot. */
  async function cancelQueueJob(job) {
    const res = await requestQueue('POST', `/v1/images/jobs/${encodeURIComponent(job.remoteId)}/cancel`, {
      baseUrl: job.baseUrl,
      provider: job.provider,
      timeoutMs: QUEUE.statusTimeoutMs,
    })
    if (res.status >= 200 && res.status < 300) return true
    if (res.status === 409) return false
    throw new Error(describeServiceError(res.body.toString('utf8')) || `取消返回 HTTP ${res.status}`)
  }

  // ------------------------------------------------------------ task records

  /** One durable record per finished task, so the panel survives a restart. */
  function buildTaskRecord(job) {
    const request = job.request && typeof job.request === 'object' ? job.request : {}
    const items = Array.isArray(job.items) ? job.items : []
    return {
      id: job.id,
      kind: job.kind,
      label: job.label || '',
      createdAt: job.createdAt || 0,
      finishedAt: job.finishedAt || Date.now(),
      status: job.status,
      // 精修存下来的就是用户原话，所以「填回面板」直接读这一个字段就够：
      // 不必另存一份 note，也不必分辨哪句是用户写的、哪句是拼出来的。
      prompt: String(request.prompt || ''),
      // `size` 是要求的尺寸（填回面板用），`actualSize` 是服务端真的出的尺寸。
      size: String(request.size || ''),
      actualSize: actualSizeOf(job),
      count: Number(request.batch) || items.length || 1,
      error: job.error || '',
      resultNames: items.map((item) => String(item && item.name ? item.name : '')).filter(Boolean),
      referenceFiles: Array.isArray(job.taskRefFiles) ? job.taskRefFiles.slice() : [],
      remoteId: job.remoteId || '',
      // 这条任务是在哪套服务上做的：记录要能自己说清归属，重启后继续取回
      // 时按它自己的地址去问，而不是按那一刻的设置。
      provider: storedProvider(job.provider),
      baseUrl: job.baseUrl || queueBaseFor(job.provider),
      // Qwen 不给百分比，`null` 必须原样留下：写成 0 就成了「还没开始」。
      percent: Number.isFinite(job.percent) ? job.percent : providerProfile(job.provider).progressPercent ? 0 : null,
    }
  }

  /**
   * Writes are serialised and go through a temp file, for the same reason
   * `persistJobs` does: a half-written record would come back as a corrupt
   * history entry after a crash.
   */
  let taskRecordChain = Promise.resolve()

  /**
   * The records are read once and then kept in step by writes and removals. The
   * panel asks for the job list every couple of seconds, so re-reading up to 200
   * files each time would be a lot of pointless disk work.
   */
  let taskRecordCache = null

  function rememberTaskRecord(record) {
    if (!taskRecordCache) return
    const id = String(record.id || '')
    taskRecordCache = taskRecordCache.filter((entry) => String(entry.id || '') !== id)
    taskRecordCache.push(record)
    taskRecordCache.sort((a, b) => (Number(b.finishedAt) || 0) - (Number(a.finishedAt) || 0))
    if (taskRecordCache.length > TASK_RECORD_LIMIT) {
      taskRecordCache = taskRecordCache.slice(0, TASK_RECORD_LIMIT)
    }
  }

  function forgetTaskRecord(id) {
    if (!taskRecordCache) return
    taskRecordCache = taskRecordCache.filter((entry) => String(entry.id || '') !== String(id || ''))
  }

  function persistTaskRecord(job) {
    if (!isTerminalStatus(job.status)) return Promise.resolve()
    const id = safeTaskId(job.id)
    if (!id) return Promise.resolve()
    const target = path.join(TASKS_DIR, `${id}.json`)
    const record = buildTaskRecord(job)
    const run = async () => {
      try {
        await mkdir(TASKS_DIR, { recursive: true })
        await writeFile(`${target}.tmp`, JSON.stringify(record, null, 2), 'utf8')
        await rename(`${target}.tmp`, target)
      } catch {
        /* history is a convenience; it must never break a generation */
        return
      }
      rememberTaskRecord(record)
      await pruneTaskRecords()
    }
    taskRecordChain = taskRecordChain.then(run, run)
    return taskRecordChain
  }

  /** Record file names on disk, already filtered to shapes we wrote ourselves. */
  async function taskRecordNames() {
    try {
      const names = await readdir(TASKS_DIR)
      return names.filter((name) => /^[a-z0-9-]{6,64}\.json$/i.test(name))
    } catch {
      return []
    }
  }

  /** Read every record once, newest first. */
  async function readTaskRecords() {
    const names = await taskRecordNames()
    if (names.length === 0) return []
    const records = []
    for (const name of names) {
      try {
        const parsed = JSON.parse(await readFile(path.join(TASKS_DIR, name), 'utf8'))
        if (!parsed || typeof parsed !== 'object') continue
        if (!isTerminalStatus(parsed.status)) continue
        records.push(parsed)
      } catch {
        /* one unreadable record must not hide the rest of the history */
      }
    }
    records.sort((a, b) => (Number(b.finishedAt) || 0) - (Number(a.finishedAt) || 0))
    return records
  }

  /** Finished tasks known to disk, newest first. Read once, then cached. */
  async function loadTaskRecords(limit = JOB_HISTORY_LIMIT) {
    if (!taskRecordCache) taskRecordCache = await readTaskRecords()
    return taskRecordCache.slice(0, limit)
  }

  /** A task's reference copies; its own directory, so nothing else can match. */
  function taskDirPath(jobId) {
    const id = safeTaskId(jobId)
    if (!id) return ''
    return path.join(TASKS_DIR, id)
  }

  /** Drop one record plus the reference copies that belong to it. */
  async function removeTaskFiles(jobId, recordName) {
    const id = safeTaskId(jobId)
    if (id) {
      forgetTaskRecord(id)
      try {
        await rm(taskDirPath(id), { recursive: true, force: true })
      } catch {
        /* already gone, or not ours to remove */
      }
    }
    if (recordName && /^[a-z0-9-]{6,64}\.json$/i.test(String(recordName))) {
      try {
        await unlink(path.join(TASKS_DIR, String(recordName)))
      } catch {
        /* already gone */
      }
    }
  }

  /** Above the cap, the oldest finished tasks go first. */
  async function pruneTaskRecords() {
    const names = await taskRecordNames()
    if (names.length <= TASK_RECORD_LIMIT) return
    const records = []
    for (const name of names) {
      const id = name.replace(/\.json$/, '')
      try {
        const parsed = JSON.parse(await readFile(path.join(TASKS_DIR, name), 'utf8'))
        records.push({ name, id, finishedAt: Number(parsed && parsed.finishedAt) || 0 })
      } catch {
        // An unreadable record has no timestamp to defend it, so it goes first.
        records.push({ name, id, finishedAt: 0 })
      }
    }
    records.sort((a, b) => a.finishedAt - b.finishedAt)
    for (const stale of records.slice(0, records.length - TASK_RECORD_LIMIT)) {
      await removeTaskFiles(stale.id, stale.name)
    }
  }

  /**
   * Put a task the plugin stopped watching back under watch.
   *
   * Two callers: the panel's 继续取回 button, and the startup pass that picks up
   * records left in `unretrieved`. The task id is the only thing needed — the
   * queue still owns the work, so we ask it again instead of generating anew.
   *
   * Only a task whose result is still out there is worth resuming. A finished one
   * already has its image in the gallery, and resuming it would download the same
   * picture a second time.
   *
   * The disk record is deliberately **left alone**: it still points at this task's
   * reference copies, and deleting it here would take those copies with it — the
   * one thing that lets the comparison view work after a recovery. `recentJobs`
   * hides a record while its task is being followed, and the record is rewritten
   * when the task ends, so nothing is shown twice and nothing dangles.
   *
   * Returns `{ job }` on success, or `{ reason }` when it cannot be resumed.
   */
  async function resumeJob(jobId) {
    const id = safeTaskId(jobId)
    if (!id) return { reason: '这条记录没有留下可用的任务号，取不回来了', notFound: true }

    const known = jobs.get(id)
    const record = known ? null : (await loadTaskRecords(TASK_RECORD_LIMIT)).find((entry) => entry.id === id)
    if (!known && !record) return { reason: '找不到这条任务记录', notFound: true }
    const remoteId = String((known && known.remoteId) || (record && record.remoteId) || '')
    if (!remoteId) {
      return {
        reason: known ? '这条任务没有提交到队列，没有可取的编号' : '这条记录没有留下可用的任务号，取不回来了',
      }
    }
    // Already under watch: say so, instead of claiming the record is gone.
    if (known && !isTerminalStatus(known.status)) return { job: jobView(known), already: true }
    const twin = [...jobs.values()].find(
      (job) => job.id !== id && job.remoteId === remoteId && !isTerminalStatus(job.status),
    )
    if (twin) return { job: jobView(twin), already: true }

    const status = String((known && known.status) || (record && record.status) || '')
    const hasResult = Boolean(known && Array.isArray(known.items) && known.items.length > 0)
    if (status === 'done' || hasResult) {
      return { reason: '这条任务已经做完了，图就在作品里' }
    }
    if (status === 'canceled') {
      return { reason: '这条任务在排队阶段就被取消了，模型没有开始跑，没有可取的图' }
    }
    if (status !== 'unretrieved' && status !== 'failed') {
      return { reason: '这条任务的状态不需要取回' }
    }

    const request = known && known.request ? known.request : record ? taskRecordRequest(record) : {}
    const job = known || {
      id,
      kind: record && record.kind === 'image2image' ? 'image2image' : 'text2image',
      label: (record && record.label) || '',
      // 继续取回也要回到原来那套队列：记录里写着它在哪做的，就按那个地址问。
      provider: storedProvider(record && record.provider),
      baseUrl: String((record && record.baseUrl) || '') || queueBaseFor(record && record.provider),
      createdAt: Number(record && record.createdAt) || Date.now(),
      request,
      taskRefFiles: Array.isArray(record && record.referenceFiles) ? record.referenceFiles.slice() : [],
    }
    if (!job.baseUrl) job.baseUrl = queueBaseFor(job.provider)

    job.status = 'queued'
    job.remoteId = remoteId
    job.remoteStatus = ''
    job.error = ''
    job.finishedAt = 0
    job.statusFailures = 0
    job.downloadFailures = 0
    job.attempts = 0
    job.notBefore = 0
    job.note = '继续取回，正在问服务端要结果'
    job.stoppedWaiting = false
    job.cancelRequested = false
    jobs.set(job.id, job)
    // Persist first: the task is written down as being followed before anything
    // else happens, so a crash right here cannot lose it.
    await persistJobs()
    void tick()
    return { job: jobView(job) }
  }

  /**
   * On start, ask again about tasks whose result was left on the server.
   *
   * Only records still inside the service's retention window are worth asking
   * about; an older one can only answer "gone", and a failed ask would turn a
   * readable history entry into a misleading one.
   */
  async function resumeUnretrieved() {
    const records = await loadTaskRecords(TASK_RECORD_LIMIT).catch(() => [])
    const cutoff = Date.now() - QUEUE.retentionDays * 24 * 60 * 60 * 1000
    const targets = records.filter(
      (record) => record && record.status === 'unretrieved' && record.remoteId && Number(record.finishedAt) >= cutoff,
    )
    for (const record of targets) {
      try {
        await resumeJob(record.id)
      } catch {
        /* one unreadable record must not stop the others from coming back */
      }
    }
  }

  /** The parts of a stored record the queue needs to describe a resumed task. */
  function taskRecordRequest(record) {
    return {
      mode: record && record.kind === 'image2image' ? 'image2image' : 'text2image',
      prompt: String((record && record.prompt) || ''),
      size: String((record && record.size) || ''),
      batch: Number(record && record.count) || 1,
      seed: null,
      references: Array.isArray(record && record.referenceFiles) ? record.referenceFiles.length : 0,
    }
  }

  /** A disk record as the panel sees a job; its images are already in the gallery. */
  function viewFromTaskRecord(record) {
    const items = Array.isArray(record.resultNames) ? record.resultNames : []
    return {
      id: String(record.id || ''),
      kind: record.kind === 'image2image' ? 'image2image' : 'text2image',
      status: isTerminalStatus(record.status) ? record.status : 'failed',
      label: String(record.label || ''),
      // A record says which service made it; an older one only knew H3-Image.
      provider: storedProvider(record.provider),
      providerLabel: providerProfile(record.provider).label,
      // 记录里存了服务端回报的尺寸就给，没存（老记录）就是空串，不猜。
      actualSize: String(record.actualSize || ''),
      createdAt: Number(record.createdAt) || 0,
      startedAt: null,
      finishedAt: Number(record.finishedAt) || null,
      elapsedSeconds: 0,
      modelSeconds: 0,
      waitedSeconds: 0,
      queuePosition: 0,
      // Qwen writes no percentage; a record from it must not read as 0 %.
      percent:
        typeof record.percent === 'number' && Number.isFinite(record.percent)
          ? record.percent
          : providerProfile(record.provider).progressPercent
            ? 0
            : null,
      etaSeconds: 0,
      remoteId: String(record.remoteId || ''),
      remoteStatus: '',
      note: '',
      canceled: record.status === 'canceled' || record.status === 'abandoned',
      stoppedWaiting: false,
      // A record whose result is still on the server can be picked up again; the
      // panel offers 继续取回 for exactly this status.
      resumable: record.status === 'unretrieved' && Boolean(record.remoteId),
      // A record on disk has no submit body left, so it can never be retried.
      retryable: false,
      refUrls: (Array.isArray(record.referenceFiles) ? record.referenceFiles : [])
        .map((name) => /^ref-(\d+)\.png$/.exec(String(name)))
        .filter(Boolean)
        .map((match) => `${cfg.routePrefix}/taskref/${encodeURIComponent(String(record.id))}/${match[1]}`),
      mode: effectiveMode(record.provider),
      request: {
        mode: record.kind,
        prompt: String(record.prompt || ''),
        size: String(record.size || ''),
        batch: Number(record.count) || 1,
      },
      items: items.map((name) => ({
        name,
        prompt: String(record.prompt || ''),
        size: String(record.size || ''),
        fileUrl: `${cfg.routePrefix}/file/${encodeURIComponent(name)}`,
      })),
      error: String(record.error || ''),
      savedTo: outputDir,
    }
  }

  /**
   * The last few finished tasks, newest first. Memory forgets them at the cap
   * and on restart, so the on-disk records are merged in and de-duplicated by
   * id — a task the process still remembers is described from memory, which
   * carries the live fields a record does not.
   */
  async function recentJobs(limit = JOB_HISTORY_LIMIT) {
    const seen = new Set()
    const merged = []
    // A task being followed right now still has its old record on disk (that
    // record holds its reference copies). It belongs in "进行中", not here.
    const liveIds = new Set(
      [...jobs.values()].filter((job) => !isTerminalStatus(job.status)).map((job) => job.id),
    )
    const fromMemory = [...jobs.values()]
      .filter((job) => isTerminalStatus(job.status))
      .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
    for (const job of fromMemory) {
      seen.add(job.id)
      merged.push(jobView(job))
    }
    for (const record of await loadTaskRecords(limit)) {
      if (seen.has(record.id) || liveIds.has(record.id)) continue
      seen.add(record.id)
      merged.push(viewFromTaskRecord(record))
    }
    merged.sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
    return merged.slice(0, limit)
  }

  /**
   * Convert a finished queue task into gallery entries. A failed download is
   * retried on later ticks: the image exists, so throwing it away over one bad
   * read would waste the whole run.
   */
  async function markSucceeded(job, state) {
    // A cancel that arrived after the model started only ends the waiting. The
    // task is still ours, so it is followed to the end and the image is saved --
    // throwing it away is what made the user say the plugin lost the result.
    try {
      const result = await collectQueueItems(job, state)
      job.items = result.items
      job.savedTo = result.savedTo
      job.percent = 100
    } catch (error) {
      job.downloadFailures = (job.downloadFailures || 0) + 1
      // The same count bounds a download retry: both questions are "is the link
      // still there?", and neither should end a task that simply needs time.
      if (error.gone) {
        // The service answered: this result is not there any more. That is a real
        // failure, and no amount of retrying will bring it back.
        return finishJob(job, 'failed', error.message || '结果文件已经不在了')
      }
      if (job.downloadFailures >= QUEUE.maxStatusFailures) {
        // The image exists; only the download keeps failing. Same state as an
        // unreachable status read: the result is waiting to be claimed, not lost.
        return finishJob(
          job,
          'unretrieved',
          `图已经生成好，但一直取不回来（连续 ${job.downloadFailures} 次）。恢复后点「继续取回」`,
        )
      }
      // Stay in flight so the next tick tries the download again.
      job.status = 'running'
      job.note = `图已经生成好，取图没成功（第 ${job.downloadFailures} 次），稍后重试`
      return undefined
    }
    job.note = ''
    finishJob(job, 'done', '')
    return undefined
  }

  /** One status read per active task per tick. */
  async function readBack(job) {
    let state
    try {
      state = await fetchQueueJob(job)
      job.statusFailures = 0
    } catch (error) {
      if (error.gone) {
        // 服务名与地址已经在消息里了，这里不再叠一层「队列里查不到」。
        return finishJob(job, 'failed', error.message || `${providerProfile(job.provider).label} 队列里查不到这个任务了`)
      }
      job.statusFailures = (job.statusFailures || 0) + 1
      // This is a connection budget, not a task deadline: the task itself is
      // fine, we just cannot see it. Giving up on the *record* here was the bug —
      // the queue went on producing an image nobody could claim afterwards. The
      // task id stays on the record, so `继续取回` can pick it up later.
      if (job.statusFailures >= QUEUE.maxStatusFailures) {
        return finishJob(
          job,
          'unretrieved',
          `现在连不上服务，任务还在服务端（已连续 ${QUEUE.maxStatusFailures} 次读不到进度）。恢复后点「继续取回」`,
        )
      }
      job.note = `暂时读不到任务进度（第 ${job.statusFailures} 次），继续试`
      return undefined
    }
    const progress = state.progress && typeof state.progress === 'object' ? state.progress : {}
    const status = String(state.status || '')
    job.remoteStatus = status
    // Qwen answers `progress.percent: null`; that stays `null` so the panel shows
    // elapsed seconds and queue position instead of a bar that is stuck at 0 %.
    job.percent = percentFrom(progress)
    job.etaSeconds = Math.max(0, Math.round(Number(progress.eta_seconds) || 0))
    // Qwen reports how long the model has been running, which is the only honest
    // number it has; kept apart from `elapsedSeconds`, which counts our own wait.
    const modelSeconds = Number(progress.elapsed_seconds)
    job.modelSeconds = Number.isFinite(modelSeconds) && modelSeconds >= 0 ? Math.round(modelSeconds) : 0
    const ahead = Number(progress.queue_position)
    job.queuePosition = status === 'queued' && Number.isFinite(ahead) && ahead > 0 ? Math.round(ahead) : 0

    if (status === 'succeeded') return markSucceeded(job, state)
    if (status === 'failed') {
      return finishJob(job, 'failed', state.error ? String(state.error) : '这次没成功，换个描述再试一次')
    }
    // The service ended the task itself, which is a cancellation, not a failure.
    if (status === 'canceled') return finishJob(job, 'canceled', '已取消')
    job.status = status === 'running' ? 'running' : 'queued'
    if (job.status === 'running' && !job.startedAt) job.startedAt = Date.now()
    job.note = ''
    return undefined
  }

  /**
   * The direct call ran out of time. Only `sync` mode gets here: a queued task
   * has no deadline to exceed, so it is never abandoned on the clock.
   */
  async function abandonJob(job) {
    if (job.remoteId && job.remoteStatus !== 'running') {
      try {
        await cancelQueueJob(job)
      } catch {
        /* the deadline already decided; a failed cancel must not mask it */
      }
    }
    finishJob(job, 'failed', timeoutNote())
  }

  /** When this task's submit phase began; the submit budget counts from here. */
  function submitPhaseStart(job) {
    return Number(job.submitStartedAt) || job.createdAt || Date.now()
  }

  /** How much of the submit budget is left, in milliseconds. */
  function submitBudgetLeft(job) {
    return submitPhaseStart(job) + QUEUE.submitBudgetMs - Date.now()
  }

  /**
   * Plain words for "the queue never took this task". The last service error is
   * carried through as typed: that is what tells the user whether the address is wrong
   * or the network is.
   */
  function submitFailureNote(job, error) {
    const seconds = Math.max(1, Math.round((Date.now() - submitPhaseStart(job)) / 1000))
    const tries = Math.max(1, Number(job.attempts) || 1)
    return `${seconds} 秒内试了 ${tries} 次都没能提交到队列服务（${providerProfile(job.provider).label}）：${error.message}`
  }

  /**
   * Re-submit with the same Idempotency-Key so a retry cannot produce a second image.
   *
   * Which tasks are sent here is per task, not per setting: a Qwen-Image-2.1 task
   * has no other road than the queue, so `sync` in the settings must not park it
   * forever. H3-Image tasks keep the old rule — switching to the direct call
   * pauses the ones still waiting to be submitted.
   */
  async function submitPending() {
    const pending = pendingJobs().filter((job) => storedProvider(job.provider) === 'qwen' || cfg.imageApiMode === 'queue')
    if (pending.length === 0) return
    // 本地能同时跟进几个也是按套服务算的：两条队列互不相干，一条的本地名额
    // 满了不该让另一条也跟着等。刚提交出去的任务已经带 remoteId，会立刻被
    // `inflightJobs` 数进去，所以这里不必再自己减。
    const slotsFor = (id) =>
      Math.max(0, QUEUE.maxPending - inflightJobs().filter((entry) => storedProvider(entry.provider) === id).length)
    for (const job of pending) {
      if (job.status !== 'queued') continue
      const providerId = storedProvider(job.provider)
      if (slotsFor(providerId) <= 0) {
        job.note = `${providerProfile(providerId).label} 本地最多同时跟进 ${QUEUE.maxPending} 个任务，等前面的完成`
        continue
      }
      // A queued task has no deadline to miss: this can only stop a direct call,
      // which never reaches `pendingJobs`. Kept so the rule lives in one place.
      if (deadlineExceeded(job)) {
        finishJob(job, 'failed', timeoutNote())
        continue
      }
      if (job.notBefore && Date.now() < job.notBefore) continue
      // The first try is what starts the clock: waiting for a local slot is not
      // the user's network being down, so it must not spend the budget.
      if (!job.submitStartedAt) job.submitStartedAt = Date.now()
      try {
        const accepted = await submitQueueJob(job)
        job.remoteId = String(accepted.id)
        job.remoteStatus = String(accepted.status || 'queued')
        job.status = 'queued'
        job.attempts = 0
        job.notBefore = 0
        job.note = ''
        job.submit = null
        // The user may have cancelled while this request was in flight; the
        // queue already owns the task, so cancel it there as well.
        if (job.cancelRequested) {
          let stopped = false
          try {
            stopped = await cancelQueueJob(job)
          } catch {
            /* the local cancel already happened; nothing else to do */
          }
          if (stopped) {
            job.canceled = true
            finishJob(job, 'canceled', '已取消')
            continue
          }
          // The service had already started it, so there is nothing to stop —
          // the wait ends, the task does not, and its result is still saved.
          job.stoppedWaiting = true
        }
        void persistJobs()
      } catch (error) {
        // A 4xx is a parameter problem: the same body would fail again. Anything
        // else (transport hiccup, 5xx, unreadable answer) deserves a retry.
        if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
          finishJob(job, 'failed', error.message)
          continue
        }
        // A full queue is a wait, not a failure: it must not spend the retry
        // budget, and it must not spend the submit budget either. The queue
        // answered, so the connection is fine; the wait `Retry-After` asks for
        // pushes the deadline out by the same amount, which is why a task can
        // still take its full 30 s once the queue has room again.
        if (error.retryAfterMs) {
          job.submitStartedAt = Number(job.submitStartedAt || Date.now()) + error.retryAfterMs
          job.notBefore = Date.now() + error.retryAfterMs
          job.note = `队列已满，约 ${Math.max(1, Math.round(error.retryAfterMs / 1000))} 秒后自动重试`
          continue
        }
        job.attempts = (job.attempts || 0) + 1
        // Two ways to stop, both about the submit phase only — the task is still
        // waiting to be sent, so nothing was generated and nothing is owed.
        const left = submitBudgetLeft(job)
        if (left <= 0 || job.attempts >= QUEUE.maxSubmitAttempts) {
          // The body is kept: the same request can go out again from the panel,
          // under the same Idempotency-Key, once the queue is reachable.
          finishJob(job, 'failed', submitFailureNote(job, error), { keepSubmit: true })
          continue
        }
        // Second-scale backoff: this phase is measured in seconds, so the next
        // try is soon — and never later than the budget allows.
        const wait = Math.min(left, 1000 * Math.pow(2, job.attempts - 1))
        job.notBefore = Date.now() + wait
        job.note = `${error.message}（约 ${Math.max(1, Math.round(wait / 1000))} 秒后自动重试）`
      }
    }
  }

  /** `sync` mode keeps the old blocking call, run away from the request thread. */
  async function runBlockingJob(job) {
    job.status = 'running'
    job.blocking = true
    job.startedAt = Date.now()
    try {
      const response = await postImageService(
        job.submit.path,
        { body: job.submit.body, headers: job.submit.headers },
        cfg.imageTimeoutMs,
        { baseUrl: job.baseUrl, provider: job.provider },
      )
      // A blocking call cannot be interrupted, so the image was generated
      // anyway. Cancelling only ended the user's wait; the picture is still
      // theirs, so it is saved like any other result.
      if (job.cancelRequested) job.stoppedWaiting = true
      const result = await collectItems(response, job.submit.request, job.id, job.baseUrl, job.provider)
      job.items = result.items
      job.savedTo = result.savedTo
      finishJob(job, 'done', '')
    } catch (error) {
      finishJob(job, 'failed', error.message || '生成失败')
    } finally {
      job.finishedAt = job.finishedAt || Date.now()
      job.blocking = false
      job.submit = null
      pruneJobs()
      void persistJobs()
    }
  }

  /**
   * One tick: read back what the queue owns, then submit what it may take.
   * Status reads run concurrently so one slow answer cannot stall the rest. A
   * queued task is never dropped on the clock — only a direct call has a
   * deadline, and those do not appear here because the queue does not own them.
   */
  async function tick() {
    if (ticking) return
    ticking = true
    try {
      const inFlight = inflightJobs()
      await Promise.allSettled(
        inFlight.map(async (job) => {
          const expired = deadlineExceeded(job)
          await readBack(job)
          if (expired && (job.status === 'queued' || job.status === 'running')) await abandonJob(job)
        }),
      )
      // Qwen tasks reach here even in `sync` mode (the queue is their only road),
      // so the filter lives in `submitPending`, per task, not here.
      await submitPending()
      lastQueueError = ''
    } catch (error) {
      lastQueueError = error.message || String(error)
    } finally {
      ticking = false
      void persistJobs()
    }
  }

  function enqueueJob(job) {
    // 归属在这里定死：provider 决定队列地址与模型号，之后这条任务一直用它自己
    // 那一份。用户中途换服务，在跑的这条不会打到另一套队列上。
    if (!job.provider) job.provider = cfg.imageProvider
    job.provider = storedProvider(job.provider)
    if (!job.baseUrl) {
      job.baseUrl = job.submit && job.submit.kind === 'sync' ? cfg.imageSyncBaseUrl : queueBaseFor(job.provider)
    }
    jobs.set(job.id, job)
    if (job.submit && job.submit.kind === 'sync') {
      void runBlockingJob(job)
      return jobView(job)
    }
    void persistJobs()
    void tick()
    return jobView(job)
  }

  function newJobId() {
    return `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  }

  /**
   * Send a failed submit again — as a new task.
   *
   * Only the submit phase can be retried, and only while its body is still here:
   * that request never reached the queue, so no work was started and no image is
   * owed. The body goes out untouched, with its original Idempotency-Key, which
   * is what keeps a second try from becoming a second picture on the service.
   *
   * The new task gets its own local id on purpose: the old one is already in the
   * recent list as failed, and two rows sharing one id would each describe a
   * different state, which is worse than either.
   */
  function retryJob(jobId) {
    const source = jobs.get(String(jobId || ''))
    if (!source) throw new HttpError(404, '找不到这个任务')
    if (source.status !== 'failed' || !source.submit || source.submit.kind !== 'queue') {
      throw new HttpError(409, '这条不能重试，可以从记录里把参数填回面板再提交')
    }
    const now = Date.now()
    const job = {
      id: newJobId(),
      kind: source.kind,
      status: 'queued',
      label: source.label,
      // A retry is the same request to the same service, so it keeps the
      // provider — but the *address* is resolved again on purpose: the usual
      // reason a submit failed is that the address was wrong, and the user is
      // pressing 重试 precisely because it is right now.
      provider: storedProvider(source.provider),
      baseUrl: queueBaseFor(source.provider),
      createdAt: now,
      // A retry is a new wait with a new budget, not the leftovers of the old one.
      submitStartedAt: now,
      idemKey: source.idemKey,
      attempts: 0,
      notBefore: 0,
      request: source.request,
      refImages: source.refImages,
      taskRefFiles: Array.isArray(source.taskRefFiles) ? source.taskRefFiles.slice() : [],
      submit: source.submit,
    }
    return enqueueJob(job)
  }

  // ---------------------------------------------------------------- dispatch

  async function runGenerate(body) {
    // The five-box template is the whole instruction when it is present: the
    // panel's own wording is then only a fallback, and sending both is not an
    // error — the template is simply the fuller request.
    const template = body?.template && typeof body.template === 'object' ? body.template : null
    const typed = String(body?.prompt || '').trim()
    if (!template && !typed) throw new HttpError(400, '请先写提示词')
    // 一次请求可以指定这次交给哪套服务（面板切换用）；不带就用设置里的。
    const provider = resolveProvider(body?.provider, cfg.imageProvider)
    const profile = providerProfile(provider)
    const mode = effectiveMode(provider)
    const conservative = normalizeSize(body?.size, false)
    const caps = await probeProvider(provider).catch(() => null)
    const bounds = caps && caps.allow4k ? normalizeSize(body?.size, true) : conservative
    const prompt = template ? composeTextPrompt({ template, size: bounds.size }) : typed
    // 每套服务能出几张是它自己的规矩：H3-Image 最多 2 张，Qwen-Image-2.1 只有 1 张。
    const batch = clampInt(body?.n, 1, profile.maxBatch, 1)
    const seed = parsePositiveInt(body?.seed, undefined)

    const payload = {
      model: profile.model,
      prompt,
      size: bounds.size,
      n: batch,
    }
    // The queue always answers with its own result URL; only the blocking
    // service still honours `response_format`.
    if (mode !== 'queue') payload.response_format = 'url'
    if (seed !== undefined) payload.seed = seed

    const id = newJobId()
    const idemKey = `glow-${id}`
    const job = {
      id,
      kind: 'text2image',
      status: 'queued',
      label: prompt.slice(0, 40),
      provider,
      baseUrl: mode === 'queue' ? queueBaseFor(provider) : cfg.imageSyncBaseUrl,
      createdAt: Date.now(),
      idemKey,
      request: { mode: 'text2image', prompt, size: bounds.size, batch, seed: seed ?? null },
    }

    if (mode === 'queue') {
      job.submit = {
        kind: 'queue',
        path: '/v1/images/jobs',
        headers: { 'content-type': 'application/json', 'idempotency-key': idemKey },
        body: Buffer.from(JSON.stringify(payload), 'utf8'),
        // Small enough to survive a restart, so the task can be re-submitted
        // under the same idempotency key.
        persist: true,
      }
    } else {
      job.submit = {
        kind: 'sync',
        path: '/v1/images/generations',
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(payload), 'utf8'),
        request: { mode: 'text2image', prompt, size: bounds.size },
      }
    }
    return enqueueJob(job)
  }

  async function runEdit(body) {
    // 精修同样可以指定这次交给哪套服务；不带就用设置里的。
    const provider = resolveProvider(body?.provider, cfg.imageProvider)
    const profile = providerProfile(provider)
    const mode = effectiveMode(provider)
    const refs = usableRefs(body?.refs)
    // 三件在提交前就该拒掉的事——没有图、两张以上的图、没写要改什么——都由
    // composeEditPrompt 一处判断，免得两条分支各拒一半。
    const composed = composeEditPrompt({ refs, prompt: body?.prompt, note: body?.note })

    const conservative = normalizeSize(body?.size, false)
    const caps = await probeProvider(provider).catch(() => null)
    const bounds = caps && caps.allow4k ? normalizeSize(body?.size, true) : conservative
    const seed = parsePositiveInt(body?.seed, undefined)

    // 参考图张数按这套服务的上限夹取：Qwen-Image-2.1 只收一张。精修本来就只
    // 处理一张，两条规矩在这里指向同一个数；写成夹取是为了将来放宽精修时，
    // 不会悄悄把第二张发给只认一张的服务。
    const referenceCap = Math.min(profile.maxReferences, MAX_EDIT_REFERENCES)
    // Decode once at submit time; the queue must not keep the request object alive.
    const images = refs.slice(0, referenceCap).map((ref) => decodeDataUrl(ref.dataUrl))

    const id = newJobId()
    const idemKey = `glow-${id}`
    const job = {
      id,
      kind: 'image2image',
      status: 'queued',
      label: composed.prompt.slice(0, 36),
      provider,
      baseUrl: mode === 'queue' ? queueBaseFor(provider) : cfg.imageSyncBaseUrl,
      createdAt: Date.now(),
      idemKey,
      // The bytes stay in memory for the gallery copies, and are written to
      // `~/.glow/tasks/<id>/` before the submit below, so the comparison copy
      // outlives a reload even when the result never arrives.
      refImages: images,
      request: {
        mode: 'image2image',
        // 发出去的就是用户原文，所以记录里也只存这一份：填回面板时不必再猜
        // 哪一句是原话、哪一句是拼出来的。
        prompt: composed.prompt,
        size: bounds.size,
        batch: 1,
        seed: seed ?? null,
        references: images.length,
      },
    }

    const fields = { prompt: composed.prompt, size: bounds.size }
    if (mode !== 'queue') fields.response_format = 'url'
    if (seed !== undefined) fields.seed = String(seed)
    const multipart = buildMultipart(
      fields,
      images.map((decoded, index) => ({
        name: 'image',
        filename: `reference-${index + 1}.${
          decoded.mediaType === 'image/jpeg' ? 'jpg' : decoded.mediaType === 'image/webp' ? 'webp' : 'png'
        }`,
        contentType: decoded.mediaType,
        bytes: decoded.bytes,
      })),
    )

    if (mode === 'queue') {
      job.submit = {
        kind: 'queue',
        path: '/v1/images/jobs/edits',
        headers: { 'content-type': multipart.contentType, 'idempotency-key': idemKey },
        body: multipart.body,
        persist: false,
      }
    } else {
      job.submit = {
        kind: 'sync',
        path: '/v1/images/edits',
        headers: { 'content-type': multipart.contentType },
        body: multipart.body,
        request: {
          mode: 'image2image',
          prompt: composed.prompt,
          size: bounds.size,
          references: images.length,
          refImages: images,
        },
      }
    }

    // Write the references down before submitting, so a cancel, a failure or a
    // restart still leaves the user something to compare against — the page no
    // longer holds those photos, and an abandoned result has no gallery entry.
    const stored = await saveTaskReferences(id, images)
    job.taskRefFiles = stored.files
    // The direct call's collector reads its request, not the job: tell it the
    // very same names, so a result saved from it names its copies exactly.
    if (job.submit && job.submit.request) job.submit.request.taskRefFiles = stored.files
    // Kept apart from `note`, which the poller clears as soon as it has news.
    job.refNote = stored.note
    return enqueueJob(job)
  }

  /**
   * One copy of every reference under `~/.glow/tasks/<id>/`. A write failure is
   * a note in the panel, never a reason to refuse the edit: the image this job
   * produces is worth more than the comparison copy beside it.
   */
  async function saveTaskReferences(jobId, images) {
    const dir = taskDirPath(jobId)
    const files = []
    if (!dir || !Array.isArray(images) || images.length === 0) return { files, note: '' }
    try {
      await mkdir(dir, { recursive: true })
    } catch (error) {
      return { files, note: `参考图副本没能存下来（不影响出图）：${error.message}` }
    }
    let failure = ''
    for (let index = 0; index < images.length; index++) {
      const name = `ref-${index + 1}.png`
      try {
        await writeFile(path.join(dir, name), images[index].bytes)
        files.push(name)
      } catch (error) {
        failure = error.message
      }
    }
    return {
      files,
      note: failure ? `参考图副本没能全部存下来（不影响出图）：${failure}` : '',
    }
  }

  /**
   * What the panel shows before submitting. 精修回显的就是用户原文：提交时发
   * 什么，预览就显示什么，两边不可能对不上。
   *
   * A five-box template is answered here too: it is the one place a caller who
   * does not want to submit yet can see the text prompt the host would build.
   */
  function previewEditPrompt(input) {
    if (input && typeof input.template === 'object' && input.template) {
      let size = '1024x1024'
      try {
        size = normalizeSize(input.size, false).size
      } catch {
        /* a bad size is reported by the real run; the preview shows the default */
      }
      return {
        prompt: composeTextPrompt({ template: input.template, size }),
        mode: 'text2image',
        references: 0,
      }
    }
    const composed = composeEditPrompt(input)
    return { prompt: composed.prompt, mode: 'image2image', references: composed.references }
  }

  // ------------------------------------------------------------------ routes

  const prefix = String(cfg.routePrefix).replace(/\/+$/, '')

  async function handleFile(req, res, name) {
    const safe = safeEntryName(name)
    if (!safe) throw new HttpError(400, '非法的文件名')
    const target = path.join(outputDir, safe)
    let bytes
    try {
      bytes = await readFile(target)
    } catch {
      throw new HttpError(404, '文件不存在')
    }
    const ext = path.extname(safe).toLowerCase()
    res.writeHead(200, {
      'content-type': MEDIA_TYPES[ext] || 'application/octet-stream',
      'content-length': bytes.length,
      'cache-control': 'public, max-age=31536000, immutable',
    })
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }

  /**
   * The directory that holds one task's reference copies.
   *
   * Two ids can appear in a `/taskref/<id>/<n>` address. This plugin's own task
   * id names the directory, and the service's task id is what a result's sidecar
   * records as `queueJobId` — the fallback the gallery uses when a result has no
   * copy of its own. Accepting both is what makes that fallback work instead of
   * answering "参考图不存在" while the picture sits right there on disk.
   */
  async function taskDirForAddress(value) {
    const id = safeTaskId(value)
    if (!id) return ''
    const direct = taskDirPath(id)
    try {
      if ((await stat(direct)).isDirectory()) return direct
    } catch {
      /* not a directory name: it may be the service's own id, looked up below */
    }
    for (const record of await loadTaskRecords(TASK_RECORD_LIMIT)) {
      if (String((record && record.remoteId) || '') !== id) continue
      const matched = taskDirPath(String((record && record.id) || ''))
      try {
        return (await stat(matched)).isDirectory() ? matched : ''
      } catch {
        return ''
      }
    }
    return ''
  }

  /**
   * A reference copy that belongs to one task, so a cancelled or failed edit can
   * still be shown next to what it was made from. This must not become a second
   * read hole: it lives behind the same Host and same-origin checks as `file/`
   * (it is dispatched from inside them), and neither the id nor the number is
   * ever joined into a path before both are checked against a pattern.
   */
  async function handleTaskRef(req, res, rest) {
    const match = /^([a-z0-9-]{6,64})\/(\d{1,2})$/.exec(String(rest || ''))
    if (!match) throw new HttpError(400, '参考图地址不合法')
    const id = safeTaskId(match[1])
    const index = Number(match[2])
    if (!id || !Number.isInteger(index) || index < 1 || index > IMAGE_LIMITS.maxReferences) {
      throw new HttpError(400, '参考图地址不合法')
    }
    const dir = await taskDirForAddress(id)
    if (!dir) throw new HttpError(404, '参考图不存在或已被清理')
    let bytes
    try {
      bytes = await readFile(path.join(dir, `ref-${index}.png`))
    } catch {
      throw new HttpError(404, '参考图不存在或已被清理')
    }
    res.writeHead(200, {
      'content-type': 'image/png',
      'content-length': bytes.length,
      'cache-control': 'private, max-age=3600',
    })
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }

  /**
   * Hosts this route accepts. Without this check the read endpoints are open to
   * DNS rebinding: a hostile page whose domain resolves to 127.0.0.1 sends
   * `Host: evil.example`, which the browser still counts as same-origin, so the
   * Sec-Fetch-Site / Referer guards above pass and the gallery can be read.
   * Accepting only loopback names plus the address this listener actually
   * serves is what closes that hole.
   */
  let trustedHostnamesCache = null
  function trustedHostnames() {
    if (trustedHostnamesCache) return trustedHostnamesCache
    const names = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
    try {
      const origin = typeof ctx.webServer?.getOrigin === 'function' ? ctx.webServer.getOrigin() : undefined
      if (origin) names.add(new URL(origin).hostname.toLowerCase())
    } catch {
      /* origin is unavailable before the port binds; loopback still applies */
    }
    trustedHostnamesCache = names
    return names
  }

  function hostnameOfHeader(hostHeader) {
    const raw = String(hostHeader || '').trim()
    if (!raw) return ''
    try {
      return new URL(`http://${raw}`).hostname.toLowerCase()
    } catch {
      return ''
    }
  }

  function assertTrustedHost(req) {
    const hostname = hostnameOfHeader(req.headers.host)
    if (!hostname || !trustedHostnames().has(hostname)) {
      throw new HttpError(403, '这个接口只允许本机访问')
    }
  }

  async function route(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const sub = url.pathname.slice(prefix.length).replace(/^\/+/, '')
    const method = req.method || 'GET'

    assertTrustedHost(req)

    if (method === 'OPTIONS') {
      res.writeHead(405, { allow: 'GET, HEAD, POST' })
      res.end()
      return
    }

    if (method === 'GET' || method === 'HEAD') {
      // Image tags cannot carry the POST header, so reads are admitted by
      // browser-declared same-origin provenance instead. This route sits
      // outside the shared /api gate and must not become a read hole.
      const site = req.headers['sec-fetch-site']
      if (site && site !== 'same-origin' && site !== 'none') {
        throw new HttpError(403, '拒绝跨站读取')
      }
      const referer = req.headers.referer
      if (referer) {
        let refererHost = ''
        try {
          refererHost = new URL(referer).host
        } catch {
          throw new HttpError(403, 'Referer 头非法')
        }
        if (refererHost !== req.headers.host) throw new HttpError(403, '拒绝跨站读取')
      }

      if (sub === 'settings') {
        sendJson(res, 200, publicSettings())
        return
      }
      if (sub === 'capabilities') {
        const image = await probeImageService().catch((e) => ({
          ok: false,
          mode: effectiveMode(),
          error: e.message,
        }))
        // 两套队列各自探活、各自超时：一条挂了只能是它自己那格显示不可用，
        // 不能把整个接口拖住，也不能让另一条跟着变红。
        const queues = await probeQueues()
        sendJson(res, 200, {
          image,
          limits: IMAGE_LIMITS,
          imageTimeoutMs: cfg.imageTimeoutMs,
          outputDir,
          queueLength: pendingJobs().length,
          running: activeJobs().length > 0,
          fixed: { steps: IMAGE_LIMITS.steps, guidance: IMAGE_LIMITS.guidance, negativePrompt: 'ignored' },
          mode: cfg.imageApiMode,
          // 当前生效的是哪套服务，以及两套各自的能力与地址。
          provider: cfg.imageProvider,
          providerLabel: providerProfile(cfg.imageProvider).label,
          providers: providerList(queues),
          queues,
          baseUrls: { image: cfg.imageBaseUrl, sync: cfg.imageSyncBaseUrl },
          queuePolicy: { pollIntervalMs: QUEUE.pollIntervalMs, maxPending: QUEUE.maxPending, retentionDays: QUEUE.retentionDays },
          lastBusyNote,
          lastQueueError,
        })
        return
      }
      if (sub === 'history') {
        // 200 is the page size the archive pane loads: it asks again with a
        // larger `offset` for the rest instead of being handed a truncated list.
        const limit = clampInt(url.searchParams.get('limit'), 1, 200, 60)
        const archived = ['0', '1', 'all'].includes(String(url.searchParams.get('archived')))
          ? String(url.searchParams.get('archived'))
          : '0'
        // Anything that is not a non-negative integer is page one: a bad offset
        // must not be able to hide results (there is no error worth showing for
        // a parameter the page itself writes).
        const offset = parsePositiveInt(url.searchParams.get('offset'), 0)
        const result = await listHistory(limit, archived, offset)
        sendJson(res, 200, {
          items: result.items.map((meta) => ({
            ...meta,
            // 老旁车没有归属，读的时候按 H3-Image 归一：画廊的「按这张的参数
            // 重做」要还原当时那一套，猜错会把它发到另一套服务上。
            provider: storedProvider(meta.provider),
            // 形状固定：没有实际尺寸就是空串，界面不用再分辨 undefined。
            actualSize: String(meta.actualSize || ''),
            fileUrl: `${prefix}/file/${encodeURIComponent(meta.name)}`,
          })),
          counts: result.counts,
          savedTo: outputDir,
        })
        return
      }
      if (sub === 'favorites') {
        sendJson(res, 200, { items: await loadFavorites(), limit: MAX_FAVORITES })
        return
      }
      if (sub === 'config/export') {
        // A file the user keeps and carries: indented so a person can read it,
        // and handed over as a download so the browser saves it instead of
        // rendering JSON as the page.
        const at = new Date()
        const body = Buffer.from(
          JSON.stringify(buildConfigExport({ settings: cfg, favorites: await loadFavorites(), at }), null, 2),
          'utf8',
        )
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': body.length,
          'content-disposition': `attachment; filename="glow-config-${fileStamp(at)}.json"`,
          'cache-control': 'no-store',
        })
        res.end(req.method === 'HEAD' ? undefined : body)
        return
      }
      if (sub === 'jobs') {
        const all = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt)
        const active = all.filter((job) => job.status === 'queued' || job.status === 'running')
        sendJson(res, 200, {
          active: active.map(jobView),
          recent: await recentJobs(),
          // 面板只列最近一小段，磁盘上留的比它多：两个数字一起报，界面上那句
          // 「共 N 条（本机留 M 条）」才不会让人以为记录只剩这么点。
          recordLimit: TASK_RECORD_LIMIT,
          running: activeJobs().length > 0,
          queueLength: pendingJobs().length,
          mode: cfg.imageApiMode,
          lastBusyNote,
          lastQueueError,
        })
        return
      }
      if (sub.startsWith('jobs/')) {
        const id = decodeURIComponent(sub.slice('jobs/'.length))
        const job = jobs.get(id)
        if (!job) throw new HttpError(404, '任务不存在或已被清理')
        sendJson(res, 200, {
          job: jobView(job),
          queueLength: pendingJobs().length,
          lastBusyNote,
          lastQueueError,
        })
        return
      }
      if (sub.startsWith('taskref/')) {
        await handleTaskRef(req, res, sub.slice('taskref/'.length))
        return
      }
      if (sub.startsWith('file/')) {
        await handleFile(req, res, decodeURIComponent(sub.slice('file/'.length)))
        return
      }
      throw new HttpError(404, `未知的 GET 端点：${sub || '/'}`)
    }

    if (method === 'POST') {
      if (req.headers['x-glow'] !== '1') {
        throw new HttpError(403, '页面里的版本旧了，刷新一次再操作')
      }
      const origin = req.headers.origin
      if (origin) {
        let originHost = ''
        try {
          originHost = new URL(origin).host
        } catch {
          throw new HttpError(403, 'Origin 头非法')
        }
        if (originHost !== req.headers.host) throw new HttpError(403, '拒绝跨站请求')
      }

      if (sub === 'settings') {
        sendJson(res, 200, saveSettings(await readJsonBody(req)))
        return
      }
      if (sub === 'settings/reset') {
        try {
          mkdirSync(SETTINGS_DIR, { recursive: true })
          writeFileSync(SETTINGS_FILE, JSON.stringify({}, null, 2), 'utf8')
        } catch {
          /* nothing stored is the same outcome */
        }
        stored = {}
        cfg = buildConfig()
        outputDir = resolveOutputDir()
        // 回到缺省地址了，两条队列的探活结果也就过期了。
        queueProbeCache = { at: 0, value: null }
        sendJson(res, 200, publicSettings())
        return
      }
      if (sub === 'settings/test') {
        const body = await readJsonBody(req)
        const provider = resolveProvider(body?.imageProvider, cfg.imageProvider)
        // 模式仍是那两个值之一（非法值照旧在这里拒掉）；Qwen 只有队列，面板上
        // 选着「直连」也按队列探——这就是它真实的走法，也不该改用户的设置。
        const asked = resolveMode(body?.imageApiMode, cfg.imageApiMode)
        const mode = storedProvider(provider) === 'qwen' ? 'queue' : asked
        const imageUrl = normalizeServiceUrl(body?.imageBaseUrl, cfg.imageBaseUrl)
        const qwenUrl = normalizeServiceUrl(body?.imageQwenBaseUrl, cfg.imageQwenBaseUrl)
        const syncUrl = normalizeServiceUrl(body?.imageSyncBaseUrl, cfg.imageSyncBaseUrl)
        // Probe the address the chosen provider and mode will actually use.
        const target = mode === 'sync' ? syncUrl : storedProvider(provider) === 'qwen' ? qwenUrl : imageUrl
        const image = await probeImageService(target, mode, syncUrl).catch((error) => ({
          ok: false,
          mode,
          error: error.message,
        }))
        sendJson(res, 200, {
          image,
          tested: { provider, mode, imageBaseUrl: imageUrl, imageQwenBaseUrl: qwenUrl, imageSyncBaseUrl: syncUrl },
        })
        return
      }
      if (sub === 'generate') {
        sendJson(res, 200, { job: await runGenerate(await readJsonBody(req)) })
        return
      }
      if (sub === 'edit') {
        sendJson(res, 200, { job: await runEdit(await readJsonBody(req)) })
        return
      }
      if (sub === 'preview') {
        sendJson(res, 200, previewEditPrompt(await readJsonBody(req)))
        return
      }
      if (sub === 'jobs/clear') {
        for (const job of [...jobs.values()]) {
          if (isTerminalStatus(job.status)) jobs.delete(job.id)
        }
        // The history and its reference copies both go; the pictures in the
        // output directory are the user's and stay untouched.
        const records = await taskRecordNames()
        for (const name of records) {
          await removeTaskFiles(name.replace(/\.json$/, ''), name)
        }
        sendJson(res, 200, { cleared: true, records: records.length })
        return
      }
      if (sub === 'jobs/cancel') {
        const body = await readJsonBody(req)
        const job = jobs.get(String(body?.id || ''))
        if (!job) throw new HttpError(404, '任务不存在或已被清理')
        if (isTerminalStatus(job.status)) {
          sendJson(res, 200, { job: jobView(job), canceled: false, reason: '这个任务已经结束了' })
          return
        }
        // Set before the first await: a submit already in flight re-checks this.
        job.cancelRequested = true
        if (job.blocking) {
          // A blocking call cannot be interrupted. Rather than throw the result
          // away, the wait simply stops here and the image is still saved when
          // the call returns — the user asked to stop waiting, not to lose it.
          job.stoppedWaiting = true
          sendJson(res, 200, {
            job: jobView(job),
            canceled: false,
            reason: '已经开跑，停不下来；跑完会照常存进作品',
          })
          return
        }
        if (!job.remoteId) {
          // Never submitted: dropping it locally is a complete cancel.
          job.canceled = true
          finishJob(job, 'canceled', '已取消（还没提交到队列）')
          // 落盘完成再回话：否则界面紧接着问「现在什么状态」，磁盘上还是取消前的样子。
          await persistJobs()
          sendJson(res, 200, { job: jobView(job), canceled: true })
          return
        }
        let canceled = false
        try {
          canceled = await cancelQueueJob(job)
        } catch (error) {
          job.cancelRequested = false
          throw new HttpError(502, `取消没成功：${error.message}`)
        }
        if (!canceled) {
          // The service cannot interrupt a generation that already started. That
          // is not an error and not a reason to lose the image: the task keeps
          // running, we keep following it, and the result lands in the gallery.
          job.stoppedWaiting = true
          void persistJobs()
          sendJson(res, 200, {
            job: jobView(job),
            canceled: false,
            reason: '已经开跑，停不下来；跑完会照常存进作品',
          })
          return
        }
        job.canceled = true
        finishJob(job, 'canceled', '已取消')
        // 同上：取消是用户动作，状态必须落地后才回话。
        await persistJobs()
        sendJson(res, 200, { job: jobView(job), canceled: true })
        return
      }
      if (sub === 'jobs/resume') {
        const body = await readJsonBody(req)
        const outcome = await resumeJob(String(body?.id || ''))
        if (!outcome || !outcome.job) {
          const reason = (outcome && outcome.reason) || '这条任务现在取不回来'
          // Nothing found at all is a 404; found-but-not-resumable is a 409.
          throw new HttpError(outcome && outcome.notFound ? 404 : 409, reason)
        }
        sendJson(res, 200, { job: outcome.job, already: Boolean(outcome.already) })
        return
      }
      if (sub === 'jobs/retry') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: retryJob(String(body?.id || '')) })
        return
      }
      if (sub === 'config/import') {
        // Everything is checked before the first byte is written, so a file that
        // is refused cannot leave this machine half-replaced.
        const applied = applyConfigImport(await readJsonBody(req), { local: cfg })
        const next = mergedSettings(applied.settings)
        // Two files, one result. Both are read into memory first; settings go
        // first (it is what the panel calls "current"), and if either write
        // fails the one that already landed is put back. Live state is adopted
        // only after both are on disk, so a failure changes nothing the user
        // sees — not the files, not the panel.
        const settingsBefore = readRawOrNull(SETTINGS_FILE)
        const favoritesBefore = readRawOrNull(favoritesPath())
        let settingsWritten = false
        try {
          writeSettingsFile(next)
          settingsWritten = true
          await writeFavorites(applied.items)
        } catch (error) {
          // The favourites write is atomic (scratch file + rename), so only the
          // settings file can be sitting there half-imported. The favourites
          // bytes are put back too — normally a no-op, and the reason a future
          // change to that write cannot leave a half list behind.
          const restored = !settingsWritten || restoreRaw(SETTINGS_FILE, settingsBefore)
          if (restored) restoreRaw(favoritesPath(), favoritesBefore)
          const tail = restored
            ? '已恢复到导入前的状态，本机配置没有变。'
            : '设置文件没能恢复回去，请打开设置面板核对一遍。'
          throw new HttpError(500, `导入没能写完：${error.message}。${tail}`)
        }
        adoptSettings(next)
        sendJson(res, 200, { ok: true, settings: publicSettings().settings, favorites: applied.favorites })
        return
      }
      if (sub === 'favorites') {
        const body = await readJsonBody(req)
        // 一条常用提示词里有两个内容版本（H3 一份、Qwen 一份）。面板存一次，
        // 存的就是「这一套服务的那一份文案」；缺省跟着用户当前选的服务走。
        // 归属哪份清单由 `mode` 说了算：文生图、改图各存各的。
        const { title, text, mode } = readFavoriteDraft(body)
        const provider = resolveProvider(body?.provider, storedProvider(cfg.imageProvider))
        const items = await loadFavorites()
        const version = { text }
        // 合并键是「标题 + 清单」：同名的两条可以各在一份清单里存着，互不合并。
        const byTitle = items.find((item) => item.mode === mode && item.title && item.title === title)
        if (byTitle) {
          // 同一份清单里同一个标题再存一次 = 换掉那一套服务的文案，条目数不变。
          // 这也是「先存了 H3 那版，再存 Qwen 那版」走的路：一条词条两个版本。
          const next = items.map((item) =>
            item.id === byTitle.id ? { ...item, texts: { ...item.texts, [provider]: version } } : item,
          )
          sendJson(res, 200, { items: await writeFavorites(next), limit: MAX_FAVORITES, merged: true })
          return
        }
        // 去重也按清单分开算：同一句话在另一份清单里是另一条，不该被这里吃掉。
        const same = items.find((item) => item.mode === mode && item.texts?.[provider]?.text === text)
        if (same) {
          // Saving the same wording again is normally a no-op — except when the
          // stored entry has no name at all (saved before names existed). The
          // user is holding that very text and has just typed a name for it, so
          // naming it is what they asked for; an entry that already has a name
          // is left exactly as it was. 补名字只补名字，两套文案一个字都不动。
          if (!same.title) {
            const named = items.map((item) => (item.id === same.id ? { ...item, title } : item))
            sendJson(res, 200, { items: await writeFavorites(named), limit: MAX_FAVORITES, renamed: true })
            return
          }
          sendJson(res, 200, { items, limit: MAX_FAVORITES, duplicate: true })
          return
        }
        // 上限数的是「这份清单里的条数」：一份满 10 条不影响另一份，一条词条下
        // 两套文案也仍然只算一条。
        if (items.filter((item) => item.mode === mode).length >= MAX_FAVORITES) {
          throw new HttpError(
            409,
            `${favoriteModeLabel(mode)}这份最多存 ${MAX_FAVORITES} 条，先删一条再存`,
          )
        }
        const next = [
          {
            id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            title,
            // 这条词条属于哪份清单；老调用方不带 mode，按改图。
            mode,
            // 新建的这条只带刚存的那一个版本。
            texts: { [provider]: version },
            createdAt: Date.now(),
          },
        ].concat(items)
        sendJson(res, 200, { items: await writeFavorites(next), limit: MAX_FAVORITES })
        return
      }
      if (sub === 'favorites/update') {
        // 改一条里的某个版本（换文案 / 删掉这一版）、或者改标题。
        // 请求里多给的字段一律不看 —— 这里不改保存时间，也不改另一套服务的文案。
        // 词条属于哪份清单是建的时候就定了的：**不支持跨清单移动**，body 里带
        // mode 也不看（跨清单移动不在本轮范围内，静默照做会让用户以为搬走了）。
        const body = await readJsonBody(req)
        const id = String(body?.id || '')
        const items = await loadFavorites()
        const target = items.find((item) => item.id === id)
        if (!target) throw new HttpError(404, '找不到这条常用提示词，可能已经删掉了')
        const hasTitle = body?.title !== undefined && body?.title !== null
        const hasText = body?.text !== undefined && body?.text !== null
        const hasRemove = body?.remove === true
        // provider 是「哪一套服务的文案」，只有改/删某一版时才需要；纯改标题
        // 不用说是哪一套——以前这里硬要一个 provider，改个名字得先编一个服务。
        const provider = resolveProvider(body?.provider, '')
        if ((hasText || hasRemove) && !provider) {
          throw new HttpError(400, '没说是哪一套的出图文案：只能是 h3（H3-Image）或 qwen（Qwen-Image-2.1）')
        }
        if (!hasText && !hasRemove && !hasTitle) {
          throw new HttpError(400, '没说要改哪一版的文案或标题')
        }
        const texts = { ...target.texts }
        let nextTitle = target.title
        if (hasRemove) {
          if (!texts[provider]) {
            throw new HttpError(400, `这条常用提示词没有 ${favoriteProviderLabel(provider)} 的文案，不用删`)
          }
          // 删掉最后一个版本就没有词条了。整条不要请走 /favorites/remove，
          // 那条会一起把两个版本带走 —— 这里说清楚，不替用户做决定。
          if (FAVORITE_PROVIDER_KEYS.filter((key) => texts[key]).length <= 1) {
            throw new HttpError(400, '至少保留 H3 或 Qwen 其中一个版本；整条不要了请用「删除」')
          }
          delete texts[provider]
        }
        if (hasText) {
          // 版本本身不再带 mode：这条词条归哪份清单不变，两版的镜像由写盘那一步
          // 统一对齐到条目 mode。
          texts[provider] = readFavoriteVersion(body.text, '')
        }
        if (hasTitle) {
          // 改标题不影响任何一个版本的内容：两个版本还在，各自还是自己那份。
          nextTitle = readFavoriteTitle(body, '')
          // 名字是用户在主界面上认出这条词条的唯一线索，所以同一份清单里不许重名。
          // 只和**同一份清单**里的其他条目比：文生图里叫「夜色」不影响改图里也叫
          // 「夜色」，那两份清单本来就是各管各的。
          const clash = items.find(
            (item) => item.id !== id && item.mode === target.mode && item.title === nextTitle,
          )
          if (clash) {
            throw new HttpError(409, `${favoriteModeLabel(target.mode)}这份清单里已经有一条叫「${nextTitle}」的`)
          }
        }
        const next = items.map((item) =>
          item.id === id ? { ...item, ...(nextTitle ? { title: nextTitle } : {}), texts } : item,
        )
        sendJson(res, 200, { items: await writeFavorites(next), limit: MAX_FAVORITES })
        return
      }
      if (sub === 'favorites/remove') {
        const body = await readJsonBody(req)
        const id = String(body?.id || '')
        const items = await loadFavorites()
        sendJson(res, 200, { items: await writeFavorites(items.filter((item) => item.id !== id)), limit: MAX_FAVORITES })
        return
      }
      if (sub === 'archive') {
        const body = await readJsonBody(req)
        const safe = safeEntryName(body?.name)
        if (!safe || !safe.endsWith('.png')) throw new HttpError(400, '非法的文件名')
        const sidecarPath = path.join(outputDir, safe.replace(/\.png$/, '.json'))
        let meta
        try {
          meta = JSON.parse(await readFile(sidecarPath, 'utf8'))
        } catch {
          throw new HttpError(404, '找不到这张图的记录')
        }
        meta.archived = Boolean(body?.archived)
        meta.archivedAt = meta.archived ? Date.now() : 0
        await writeFile(sidecarPath, JSON.stringify(meta, null, 2), 'utf8')
        sendJson(res, 200, { name: safe, archived: meta.archived })
        return
      }
      if (sub === 'delete') {
        const body = await readJsonBody(req)
        const safe = safeEntryName(body?.name)
        // Only a result may be deleted: the sidecar and the reference copies are
        // removed with it, and favourites.json is not a picture at all.
        if (!safe || !safe.endsWith('.png')) throw new HttpError(400, '非法的文件名')
        const targets = [safe, safe.replace(/\.png$/, '.json')]
        // Comparison copies live beside the result; deleting the result must
        // not leave orphaned reference photos behind.
        try {
          const sidecar = JSON.parse(await readFile(path.join(outputDir, safe.replace(/\.png$/, '.json')), 'utf8'))
          if (Array.isArray(sidecar.refFiles)) {
            for (const ref of sidecar.refFiles) {
              const refSafe = safeEntryName(ref)
              if (refSafe) targets.push(refSafe)
            }
          }
        } catch {
          /* no sidecar: nothing extra to remove */
        }
        const removed = []
        for (const name of targets) {
          try {
            await unlink(path.join(outputDir, name))
            removed.push(name)
          } catch {
            /* already gone */
          }
        }
        sendJson(res, 200, { removed })
        return
      }
      throw new HttpError(404, `未知的 POST 端点：${sub || '/'}`)
    }

    throw new HttpError(405, `不支持的请求方法：${method}`)
  }

  /**
   * The queue's own bookkeeping outlives a browser tab and even this plugin:
   * unfinished task ids are read back on start, then polled until they finish.
   * The interval only reads short status responses — the long work happens on
   * the model host.
   */
  ctx.effect(
    () => {
      void restoreJobs()
        .catch((error) => {
          lastQueueError = error.message || String(error)
        })
        // Records that ended as "result still on the server" get one attempt on
        // start, so the user does not have to remember which ones to claim.
        .then(() => resumeUnretrieved().catch(() => undefined))
        .then(() => tick())
      const handle = setInterval(() => void tick(), QUEUE.pollIntervalMs)
      if (typeof handle.unref === 'function') handle.unref()
      return () => clearInterval(handle)
    },
    'glow: image job queue poller',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: prefix,
        handler: (req, res) => {
          route(req, res).catch((error) => {
            const status = error instanceof HttpError ? error.status : 500
            if (!(error instanceof HttpError)) ctx.logger?.('glow')?.warn?.(error)
            if (res.headersSent) {
              res.destroy()
              return
            }
            try {
              sendJson(res, status, { error: error.message || '内部错误' })
            } catch {
              res.destroy()
            }
          })
        },
      }),
    'glow: http routes',
  )
}

/**
 * Read-only handles for the regression script: the two composers, size snapping,
 * settings migration and the config file are all pure, so an external check can
 * assert on them without a running plugin context.
 */
export const __test = {
  MAX_EDIT_REFERENCES,
  composeEditPrompt,
  composeTextPrompt,
  normalizeSize,
  snapEdge,
  parsePositiveInt,
  resolveSettings,
  migrateSettings,
  ratioLabel,
  // 两套服务的固定档案与设置白名单：断言直接按它们算，不再另抄一份数字。
  IMAGE_PROVIDERS,
  EDITABLE_FIELDS,
  resolveProvider,
  percentFrom,
  // 导出/导入文件的格式与校验：两边都不碰磁盘，所以能在断言里逐字节比较。
  buildConfigExport,
  applyConfigImport,
  MAX_FAVORITES,
  MAX_FAVORITE_TITLE,
  MAX_FAVORITE_TEXT,
  // 常用提示词的两份清单：mode 取值、归属、说人话的标签、以及写盘形状与导入校验。
  // 断言按这里带出去的同一套函数算，不在脚本里另抄一份规则。
  FAVORITE_MODES,
  DEFAULT_FAVORITE_MODE,
  favoriteModeLabel,
  favoriteEntryMode,
  probeFavoriteMode,
  FAVORITE_PROVIDER_KEYS,
  favoriteProviderLabel,
  favoriteTextVersions,
  savedFavoriteShape,
  readFavoriteVersion,
  readFavoriteTitle,
  readFavoriteDraft,
  readImportedFavorite,
}
