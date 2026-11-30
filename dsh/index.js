/**
 * Glow（阁楼） — Host half.
 *
 * One implementation, two roles: the browser half calls these operations over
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
 * What this file accepts is bounded by what the remote service actually
 * enforces — see docs/DETAIL.md for the probe results.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
   * `queue` talks to the async job service (submit → poll → fetch), `sync`
   * talks to the original blocking service. The switch exists because a rollback
   * must be one setting, not a code change.
   */
  imageApiMode: 'queue',
  imageBaseUrl: 'http://127.0.0.1:9742',
  /** The blocking service. Only used in `sync` mode, and to read its size caps. */
  imageSyncBaseUrl: 'http://127.0.0.1:9741',
  llmBaseUrl: 'http://127.0.0.1:9739',
  llmModel: 'default_model',
  outputDir: '',
  routePrefix: '/api/glow',
  /**
   * How long one direct (`sync`) generation request may stay open. It is *not*
   * a budget for a queued task: the queue owns the wait, so a queued job is
   * followed until the service reports a final state, however long that takes.
   */
  imageTimeoutMs: 1800000,
  llmTimeoutMs: 180000,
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
  'imageApiMode',
  'imageBaseUrl',
  'imageSyncBaseUrl',
  'llmBaseUrl',
  'llmModel',
  'outputDir',
  'imageTimeoutMs',
  'llmTimeoutMs',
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
  resolved.imageApiMode = resolveMode(source.imageApiMode, base.imageApiMode)
  resolved.imageBaseUrl = normalizeServiceUrl(source.imageBaseUrl, base.imageBaseUrl)
  resolved.imageSyncBaseUrl = normalizeServiceUrl(source.imageSyncBaseUrl, base.imageSyncBaseUrl)
  resolved.llmBaseUrl = normalizeServiceUrl(source.llmBaseUrl, base.llmBaseUrl)
  const model = String(source.llmModel === undefined ? base.llmModel : source.llmModel).trim()
  resolved.llmModel = model || base.llmModel
  if (source.outputDir !== undefined) resolved.outputDir = String(source.outputDir || '').trim()
  // Only a direct request has a deadline; a queued task waits as long as it must.
  resolved.imageTimeoutMs = clampInt(source.imageTimeoutMs, 60000, 7200000, base.imageTimeoutMs)
  resolved.llmTimeoutMs = clampInt(source.llmTimeoutMs, 10000, 600000, base.llmTimeoutMs)
  resolved.keepReferenceCopies = toBool(source.keepReferenceCopies, base.keepReferenceCopies !== false)
  return resolved
}

function resolveMode(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  if (value === 'queue' || value === 'sync') return value
  throw new HttpError(400, `服务模式只能是 queue 或 sync（收到 "${value}"）`)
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
const MAX_FAVORITES = 5
/** A saved prompt is picked by its name, so the name has to fit one line. */
const MAX_FAVORITE_TITLE = 40

/**
 * How one reference image is meant to be used. `label` is what the user reads;
 * the composed prompt still uses the `<Picture n>` token the service requires.
 */
const ROLES = [
  { id: 'subject', label: '主体（要保留的人或物）' },
  { id: 'background', label: '背景' },
  { id: 'outfit', label: '服装' },
  { id: 'style', label: '色调与画风' },
  { id: 'scene', label: '构图与机位' },
  { id: 'detail', label: '局部细节' },
]

/**
 * The subject sentence protects the same things the preset may not change, so
 * it takes `mayChange` too — otherwise "keep the expression" would sit right
 * next to a preset whose job is to change the expression.
 */
const SUBJECT_ITEMS = [
  ['identity', '身份、面部特征与五官比例'],
  ['skin', '肤色'],
  ['hair', '发型'],
  ['expression', '表情'],
  ['pose', '姿态'],
  ['camera', '镜头角度'],
]

function buildSubjectSentence(n, mayChange) {
  const skip = new Set(Array.isArray(mayChange) ? mayChange : [])
  const kept = SUBJECT_ITEMS.filter(([id]) => !skip.has(id)).map(([, label]) => label)
  if (kept.length === 0) return `以 <Picture ${n}> 为主体`
  return `以 <Picture ${n}> 为主体，完整保留其${kept.join('、')}`
}

const ROLE_SENTENCE = {
  subject: buildSubjectSentence,
  background: (n) => `把背景替换为 <Picture ${n}> 中的场景`,
  outfit: (n) => `把人物服装替换为 <Picture ${n}> 中的服装，保留版型、材质与褶皱`,
  style: (n) => `画面色调、光线质感与整体画风参考 <Picture ${n}>`,
  scene: (n) => `构图与机位参考 <Picture ${n}>`,
  detail: (n) => `局部细节参考 <Picture ${n}>`,
}

/**
 * Aspects an edit protects by default. A preset declares which of them it is
 * allowed to change (`mayChange`), and the protection sentence is generated
 * from the remainder — a blanket "lighting stays the same" would otherwise
 * contradict a preset whose whole job is to change the light.
 */
const PRESERVE_ITEMS = [
  ['identity', '人物身份与面部特征'],
  ['skin', '肤色与体型'],
  ['expression', '表情与视线'],
  ['hair', '发型'],
  ['pose', '姿态与手部'],
  ['outfit', '服装其余部分'],
  ['camera', '镜头角度与焦段'],
  ['lighting', '光照方向与强度'],
  ['sharpness', '画面清晰度与噪点'],
  ['palette', '整体色调'],
  ['background', '背景内容'],
  ['composition', '主体在画面中的位置与构图'],
]

const PRESERVE_OBJECTS_ID = 'objects'
const PRESERVE_OBJECTS_TEXT = '不增加也不删除任何物体'

function buildPreserveClause(mayChange) {
  const skip = new Set(Array.isArray(mayChange) ? mayChange : [])
  const kept = PRESERVE_ITEMS.filter(([id]) => !skip.has(id)).map(([, label]) => label)
  const clauses = []
  if (kept.length > 0) clauses.push(`其他一切保持不变：${kept.join('、')}`)
  if (!skip.has(PRESERVE_OBJECTS_ID)) clauses.push(PRESERVE_OBJECTS_TEXT)
  if (clauses.length === 0) return ''
  return `除上述明确指定的改动之外，${clauses.join('；')}`
}

/** Human labels for what a preset is allowed to change, for the panel. */
function describeChanges(mayChange) {
  const skip = new Set(Array.isArray(mayChange) ? mayChange : [])
  const labels = PRESERVE_ITEMS.filter(([id]) => skip.has(id)).map(([, label]) => label)
  if (skip.has(PRESERVE_OBJECTS_ID)) labels.push('画面中的物体')
  return labels
}

/**
 * Scenario presets. A non-technical user cannot reliably hand-write the
 * "change only this, keep everything else" instruction that photo retouching
 * needs, so each preset carries the exact wording plus its own caveat.
 */
const PRESETS = [
  {
    id: 'bg-replace',
    label: '换背景',
    summary: '保留人物，只换后面的场景',
    scene: 'retouch',
    // The new background may come from a second photo *or* from the user's own
    // words ("换到海边日落"), so only the subject is truly required.
    needs: ['subject'],
    optional: ['background'],
    instruction: '把人物从原背景中干净地分离出来，放到新的背景里',
    // A new background brings its own light and colour, so those are excluded
    // from the frozen list instead of fighting the instruction.
    mayChange: ['background', 'lighting', 'palette'],
    caution: '复杂发丝边缘可能出现毛边；用 1024² 及以上出图更稳。可以再选一张图当新背景，也可以直接用一句话描述新背景。',
  },
  {
    id: 'outfit-replace',
    label: '换衣服',
    summary: '保留人物、表情与背景，只换身上的衣服',
    scene: 'retouch',
    needs: ['subject'],
    optional: ['outfit'],
    instruction: '把人物身上的服装替换掉，其余部分不动',
    mayChange: ['outfit'],
    caution: '描述衣服时写清颜色、版型、材质，比说"好看一点"可靠得多。',
  },
  {
    id: 'hair-change',
    label: '换发型',
    summary: '只改头发，脸和其余部分不动',
    scene: 'retouch',
    needs: ['subject'],
    instruction: '改变人物的发型与发色，脸部与身体其余部分完全不动',
    mayChange: ['hair'],
    caution: '发型大幅改变（如长发变短发）时，模型可能连带微调脸型。',
  },
  {
    id: 'expression',
    label: '微调表情',
    summary: '只改表情，五官与身份不动',
    scene: 'retouch',
    needs: ['subject'],
    instruction: '只调整人物的表情，五官形状、身份特征与姿态保持不变',
    mayChange: ['expression'],
    caution: '表情改动越大，越可能被误读成换脸，建议幅度小一些。',
  },
  {
    id: 'light-change',
    label: '换光线或时段',
    summary: '白天改黄昏、室内改窗外光等，构图不变',
    scene: 'retouch',
    needs: ['subject'],
    instruction: '只改变整体光线方向、色温与时段氛围，构图与所有物体位置不变',
    // This preset exists to change the light — freezing it would contradict it.
    mayChange: ['lighting', 'palette'],
    caution: '阴影方向要跟着新光源走，否则会显得假。',
  },
  {
    id: 'clean-up',
    label: '去掉路人或杂物',
    summary: '抹掉画面里多余的人或东西',
    scene: 'retouch',
    needs: ['subject'],
    instruction: '移除画面中多余的路人、杂物与干扰元素，用合理的背景自然补上',
    mayChange: ['objects', 'background'],
    caution: '被移走物体后面原本被挡住的内容是模型猜的，复杂处可能不自然。',
  },
  {
    id: 'cutout-white',
    label: '抠图换纯色底',
    summary: '去掉背景，换成纯白或指定底色，适合做图库与商品图',
    scene: 'retouch',
    needs: ['subject'],
    instruction: '把背景完整移除，换成干净的纯色背景',
    mayChange: ['background'],
    caution: '半透明物体（玻璃、纱）与细发丝是难点，建议出图后放大检查边缘。',
  },
  {
    id: 'restore',
    label: '老照片修复与变清晰',
    summary: '去噪点、补细节、整体变清晰，不改变长相',
    scene: 'retouch',
    needs: ['subject'],
    instruction: '修复照片的老化痕迹：去除噪点与划痕，提升清晰度与细节，但人物长相、神态与年代感必须保留',
    mayChange: ['sharpness'],
    caution: '过度修复会让脸变得"塑料感"，建议一次只做一档。',
  },
  {
    id: 'id-photo',
    label: '证件照换底色',
    summary: '换成证件照标准底色，保持正面与五官端正',
    scene: 'retouch',
    needs: ['subject'],
    instruction: '处理成证件照样式：纯色背景、正面端正、光线均匀、五官清晰无遮挡',
    mayChange: ['background', 'lighting', 'sharpness'],
    caution: '只做视觉处理，不等同于任何官方证件照规格，正式用途请按具体要求另拍。',
  },
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ------------------------------------------------------------- edit prompts

function presetById(id) {
  if (!id) return null
  const found = PRESETS.find((preset) => preset.id === id)
  if (!found) throw new HttpError(400, `未知的预设：${id}`)
  return found
}

/**
 * Build the instruction sent to the model from friendly inputs: what each
 * reference is for, which preset was picked, and the user's own note.
 *
 * A reference whose role is missing or unknown falls back to "composition and
 * camera" -- the reading that keeps the photo recognisable -- and never to
 * "detail", which would let the model redraw fine detail it was not asked to.
 */
/**
 * The panel sends a boolean, and the body may arrive from a hand-written caller
 * that sends "true". One reading for both routes, so /preview and /edit can
 * never disagree about whether the switch is on.
 */
function isSwitchOn(value) {
  return value === true || value === 'true'
}

/** Drop anything that is not a reference object, so one bad entry cannot 500. */
function usableRefs(list) {
  return (Array.isArray(list) ? list : []).filter((ref) => ref && typeof ref === 'object')
}

/**
 * What each reference was for, or nothing. A list with a hole in it is dropped
 * whole: roles are read by position, so a short one would put a role on the
 * wrong photo, which is worse than remembering none of them.
 */
function usableRefRoles(list) {
  if (!Array.isArray(list) || list.length === 0) return []
  return list.every((role) => typeof role === 'string' && role) ? list.slice() : []
}

/**
 * Turn what people actually type into the token the service binds images with.
 * "图1" and "第2张" both mean <Picture 1> / <Picture 2>. A number pointing past
 * the attached images is left exactly as written -- inventing a reference the
 * model cannot see would be worse than leaving the sentence alone.
 *
 * The lookbehind keeps words that merely contain 图 intact: 地图1 / 示意图2 /
 * 流程图1 are descriptions, not image references. A blacklist rather than a
 * whitelist of introducers on purpose: guessing wrong here costs one oddly
 * worded word, while the reverse mistake would silently stop binding an image.
 *
 * This is notation, not a template: it never adds words of its own.
 */
function bindPictureTokens(text, count) {
  const toToken = (whole, digits) => {
    const n = Number(digits)
    return n >= 1 && n <= count ? `<Picture ${n}>` : whole
  }
  return String(text)
    .replace(/(?<![地示意蓝试视构版草程工型果线系度通想面平])图\s*(\d{1,2})/g, toToken)
    .replace(/第\s*(\d{1,2})\s*张/g, toToken)
}

function composeEditPrompt(input) {
  const preset = presetById(input.presetId)
  const refs = usableRefs(input.refs)
  const note = String(input.note || '').trim()

  if (refs.length === 0) throw new HttpError(400, '请先添加至少一张参考图')
  if (refs.length > IMAGE_LIMITS.maxReferences) {
    throw new HttpError(400, `参考图最多 ${IMAGE_LIMITS.maxReferences} 张`)
  }
  const roles = refs.map((ref) => (ROLE_SENTENCE[ref.role] ? ref.role : 'scene'))

  // Verbatim: the user wrote the whole instruction and asked us to send it as
  // written. No preset line, no role sentence, no frozen list -- adding any of
  // them here would be exactly the thing the switch exists to turn off.
  if (isSwitchOn(input.verbatim)) {
    const source = input.prompt === undefined || input.prompt === null ? note : input.prompt
    const own = String(source).trim()
    if (!own) throw new HttpError(400, '直接发送时要先写下完整指令')
    return {
      prompt: bindPictureTokens(own, refs.length),
      presetId: '',
      references: refs.length,
      roles,
      verbatim: true,
    }
  }

  if (preset) {
    const missing = preset.needs.filter((role) => !roles.includes(role))
    if (missing.length > 0) {
      const names = missing.map((role) => (ROLES.find((r) => r.id === role) || { label: role }).label)
      throw new HttpError(400, `「${preset.label}」还需要指定：${names.join('、')}`)
    }
  }

  const parts = []
  if (preset) parts.push(preset.instruction)
  roles.forEach((role, index) => {
    parts.push(ROLE_SENTENCE[role](index + 1, preset ? preset.mayChange : []))
  })
  if (note) parts.push(`另外，${note}`)

  const touchesSubject = roles.includes('subject')
  if (preset || touchesSubject) {
    // The freeze list is derived from the preset, so it never contradicts the
    // instruction above it.
    const clause = buildPreserveClause(preset ? preset.mayChange : [])
    if (clause) parts.push(clause)
  }

  return {
    prompt: parts.join('；') + '。',
    presetId: preset ? preset.id : '',
    references: refs.length,
    roles,
  }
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

function stamp() {
  const d = new Date()
  const pad = (v, n = 2) => String(v).padStart(n, '0')
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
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
        reject(new HttpError(413, '请求体过大（参考图合计上限 96 MB）'))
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
        imageApiMode: cfg.imageApiMode,
        imageBaseUrl: cfg.imageBaseUrl,
        imageSyncBaseUrl: cfg.imageSyncBaseUrl,
        llmBaseUrl: cfg.llmBaseUrl,
        llmModel: cfg.llmModel,
        outputDir: cfg.outputDir,
        imageTimeoutMs: cfg.imageTimeoutMs,
        llmTimeoutMs: cfg.llmTimeoutMs,
        keepReferenceCopies: cfg.keepReferenceCopies,
      },
      defaults: {
        imageApiMode: DEFAULTS.imageApiMode,
        imageBaseUrl: DEFAULTS.imageBaseUrl,
        imageSyncBaseUrl: DEFAULTS.imageSyncBaseUrl,
        llmBaseUrl: DEFAULTS.llmBaseUrl,
        llmModel: DEFAULTS.llmModel,
        imageTimeoutMs: DEFAULTS.imageTimeoutMs,
        llmTimeoutMs: DEFAULTS.llmTimeoutMs,
        keepReferenceCopies: DEFAULTS.keepReferenceCopies,
      },
      editable: EDITABLE_FIELDS,
      stored: { path: SETTINGS_FILE, overrides: stored },
      outputDir,
      queue: { pollIntervalMs: QUEUE.pollIntervalMs, maxPending: QUEUE.maxPending, retentionDays: QUEUE.retentionDays },
    }
  }

  /** Persist a partial settings patch, validate it, then apply it live. */
  function saveSettings(patch) {
    const next = { ...stored }
    for (const field of EDITABLE_FIELDS) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, field)) next[field] = patch[field]
    }
    // Validate against the patch config before touching the file.
    resolveSettings({ ...inlineConfig, ...next }, DEFAULTS)
    try {
      mkdirSync(SETTINGS_DIR, { recursive: true })
      writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8')
    } catch (error) {
      throw new HttpError(500, `设置写不进去：${error.message}`)
    }
    stored = next
    cfg = buildConfig()
    outputDir = resolveOutputDir()
    // The addresses just changed, so the cached size caps are stale.
    syncCapsCache = { at: 0, value: null }
    return publicSettings()
  }

  // ---------------------------------------------------------------- storage

  async function ensureDir() {
    await mkdir(outputDir, { recursive: true })
    return outputDir
  }

  async function saveItem(item) {
    const dir = await ensureDir()
    const base = `${stamp()}-${item.seed}`
    let name = `${base}.png`
    let suffix = 1
    // Same second + same seed must not overwrite a previous result.
    for (;;) {
      try {
        await stat(path.join(dir, name))
        name = `${base}-${suffix++}.png`
      } catch {
        break
      }
    }
    await writeFile(path.join(dir, name), item.png)

    // Keep a copy of what the user fed in, so "before / after" still works
    // from the gallery after a reload — the page no longer holds those photos.
    // The task directory already holds a copy, so this is the copy the user may
    // switch off without losing what they fed in.
    const refFiles = []
    if (cfg.keepReferenceCopies !== false && Array.isArray(item.refImages)) {
      for (let index = 0; index < item.refImages.length; index++) {
        const refName = name.replace(/\.png$/, `.ref-${index + 1}.png`)
        try {
          await writeFile(path.join(dir, refName), item.refImages[index].bytes)
          refFiles.push(refName)
        } catch {
          /* a comparison copy is a convenience; never fail the result for it */
        }
      }
    }

    // What each reference was for, in the order it was attached, so "redo with
    // these settings" can refill the photos and the roles they were given.
    const refRoles = usableRefRoles(item.refRoles)
    const meta = {
      name,
      mode: item.mode,
      prompt: item.prompt,
      revisedPrompt: item.revisedPrompt || '',
      // The user's own wording, so "reuse" can refill the note instead of the
      // already-composed instruction (which would be wrapped a second time).
      note: item.note || '',
      seed: item.seed,
      size: item.size,
      seconds: item.seconds ?? null,
      references: item.references ?? 0,
      presetId: item.presetId || '',
      // Remembered so "reuse this one" refills the switch too. Without it, a
      // verbatim instruction would come back as a note and get wrapped in the
      // template it was written to avoid.
      verbatim: item.verbatim === true,
      refFiles,
      // Left out entirely when there was no reference: an empty list would
      // claim something this row never had, and older rows stay as they were.
      ...(refRoles.length > 0 ? { refRoles } : {}),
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
   * @param limit - how many entries to return after filtering.
   * @param archived - '0' active only (default), '1' archived only, 'all'.
   * @returns matching entries plus counts for both groups, so the UI can label
   *          the archive entry without a second scan.
   */
  async function listHistory(limit = 60, archived = '0') {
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
    if (archived === '1') return { items: hidden.slice(0, limit), counts }
    if (archived === 'all') return { items: active.concat(hidden).sort(byNewest).slice(0, limit), counts }
    return { items: active.slice(0, limit), counts }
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
      return list
        .filter((item) => item && typeof item.text === 'string' && item.text.trim())
        .slice(0, MAX_FAVORITES)
        .map((item) => ({
          id: String(item.id || ''),
          // Entries saved before titles existed keep no title at all, so the page
          // can show its own placeholder instead of a name nobody typed.
          ...(typeof item.title === 'string' && item.title.trim() ? { title: item.title } : {}),
          text: String(item.text),
          mode: item.mode === 'image2image' ? 'image2image' : 'text2image',
          createdAt: Number(item.createdAt) || 0,
        }))
    } catch {
      return []
    }
  }

  async function writeFavorites(items) {
    await ensureDir()
    await writeFile(favoritesPath(), JSON.stringify({ version: 1, items }, null, 2), 'utf8')
    return items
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
  async function probeImageService(baseUrl = imageBaseForMode(), mode = cfg.imageApiMode, syncBase = cfg.imageSyncBaseUrl) {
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

  async function probeLlmService(baseUrl = cfg.llmBaseUrl) {
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(8000) })
      return { ok: res.ok, status: res.status }
    } catch (error) {
      return { ok: false, status: 0, error: error.message }
    }
  }

  /** Which address the active mode talks to; sync mode uses the blocking one. */
  function imageBaseForMode() {
    return cfg.imageApiMode === 'queue' ? cfg.imageBaseUrl : cfg.imageSyncBaseUrl
  }

  /**
   * POST to the blocking image service over `node:http` (sync mode only). Its
   * only peer for that one generation slot is whoever else is using the service,
   * so a 409 is a busy signal to back off from, not a failure.
   */
  async function postImageService(pathname, init, timeoutMs) {
    const base = imageBaseForMode()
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
        throw new HttpError(502, `无法连接图像服务 ${base}：${error.message}`)
      }
      const text = res.body.toString('utf8')
      if (res.status >= 200 && res.status < 300) {
        try {
          return JSON.parse(text)
        } catch {
          throw new HttpError(502, '图像服务返回了非 JSON 响应')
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

  async function downloadResult(url) {
    const absolute = /^https?:\/\//i.test(url) ? url : new URL(url, imageBaseForMode()).toString()
    let res
    try {
      res = await httpRequest({ method: 'GET', url: absolute, timeoutMs: 180000 })
    } catch (error) {
      throw new HttpError(502, `下载生成结果失败：${error.message}`)
    }
    if (res.status < 200 || res.status >= 300) throw new HttpError(502, `下载生成结果失败：HTTP ${res.status}`)
    return res.body
  }

  async function collectItems(response, request) {
    const list = Array.isArray(response?.data) ? response.data : []
    if (list.length === 0) throw new HttpError(502, '图像服务未返回任何结果')
    const saved = []
    for (const item of list) {
      const png = item.b64_json
        ? Buffer.from(item.b64_json, 'base64')
        : await downloadResult(item.url)
      saved.push(
        await saveItem({
          png,
          mode: request.mode,
          prompt: request.prompt,
          revisedPrompt: item.revised_prompt,
          seed: item.seed,
          size: item.size || request.size,
          seconds: item.seconds,
          references: item.references ?? request.references ?? 0,
          presetId: request.presetId,
          verbatim: request.verbatim === true,
          note: request.note,
          refImages: request.refImages,
          // The direct call carries the same list; a text prompt has none, and
          // saveItem then leaves the field off the row altogether.
          refRoles: request.roles,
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
   * One HTTP round trip against the queue. Transport failures are marked
   * retriable: submitting again with the same Idempotency-Key is safe, and
   * losing a job because the network blinked is not.
   */
  async function requestQueue(method, target, options = {}) {
    const url = /^https?:\/\//i.test(target) ? target : `${cfg.imageBaseUrl}${target}`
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
      const failure = new Error(`连不上队列服务 ${cfg.imageBaseUrl}：${error.message}`)
      failure.retriable = true
      throw failure
    }
  }

  /** `POST /v1/images/jobs` — returns the task object; 202 is a success. */
  async function submitQueueJob(job) {
    const res = await requestQueue('POST', job.submit.path, {
      headers: job.submit.headers,
      body: job.submit.body,
      // One try never outlives the submit budget: the last attempt has to end
      // with the budget instead of sitting out a full 30 s on top of it.
      timeoutMs: Math.min(QUEUE.submitTimeoutMs, Math.max(1, submitBudgetLeft(job))),
    })
    const text = res.body.toString('utf8')
    if (res.status === 429) {
      const failure = new Error('队列已满（服务端最多 64 个任务），稍后自动重试')
      failure.retriable = true
      failure.retryAfterMs = retryAfterMs(res.headers)
      throw failure
    }
    if (res.status === 408 || res.status >= 500) {
      const failure = new Error(describeServiceError(text) || `队列服务返回 HTTP ${res.status}`)
      failure.retriable = true
      throw failure
    }
    if (res.status >= 200 && res.status < 300) {
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new HttpError(502, '队列服务返回了非 JSON 响应')
      }
      if (!parsed || !parsed.id) throw new HttpError(502, '队列服务没有返回任务号，无法跟进')
      return parsed
    }
    // 4xx is a parameter problem: retrying the same body cannot fix it.
    throw new HttpError(400, describeServiceError(text))
  }

  async function fetchQueueJob(remoteId) {
    const res = await requestQueue('GET', `/v1/images/jobs/${encodeURIComponent(remoteId)}`)
    const text = res.body.toString('utf8')
    if (res.status === 404) {
      const failure = new Error('队列里查不到这个任务（可能已被清理）')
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
  async function downloadQueueImage(url) {
    const res = await requestQueue('GET', url, { timeoutMs: QUEUE.resultTimeoutMs })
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
   * batch is saved again: one visible copy too many beats a missing picture.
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
   * Turn a finished task into gallery entries. Every missing image is downloaded
   * before anything is written, so a failed download cannot leave half a batch
   * (and an orphaned PNG) behind for the retry to duplicate. Images this task
   * already stored are reused as they are, with no second download or write.
   */
  async function collectQueueItems(job, state) {
    const batch = Math.max(1, Number(job.request && job.request.batch) || 1)
    const listed = Array.isArray(state.data) ? state.data : []
    const entries =
      listed.length > 0
        ? listed.map((entry, position) => ({
            // The service usually numbers its results; a missing number falls
            // back to the position, which is the same order the batch was asked
            // for, so the slot stays stable across a retry.
            ...entry,
            index: Number.isInteger(entry.index) ? entry.index : position,
          }))
        : Array.from({ length: batch }, (_, index) => ({
            index,
            url: `${cfg.imageBaseUrl}/v1/images/jobs/${encodeURIComponent(job.remoteId)}/${
              index === 0 ? 'result.png' : `result-${index}.png`
            }`,
          }))
    const byIndex = await storedResults(job)
    const fetched = []
    for (const entry of entries) {
      if (byIndex.has(entry.index)) continue
      fetched.push({ entry, png: await downloadQueueImage(entry.url) })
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
          seconds: entry.seconds ?? (Number(state.seconds) || undefined),
          references: job.request.references ?? 0,
          presetId: job.request.presetId,
          verbatim: job.request.verbatim === true,
          note: job.request.note,
          refImages: job.refImages,
          // Kept with the row so "redo with these settings" does not have to
          // guess which photo was the subject and which was the background.
          refRoles: job.request.roles,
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
  function jobView(job) {
    const now = Date.now()
    const localIndex = pendingJobs().indexOf(job)
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      label: job.label,
      createdAt: job.createdAt,
      startedAt: job.startedAt || null,
      finishedAt: job.finishedAt || null,
      elapsedSeconds: job.startedAt
        ? Math.round(((job.finishedAt || now) - job.startedAt) / 1000)
        : 0,
      waitedSeconds: Math.round((now - job.createdAt) / 1000),
      queuePosition: job.queuePosition || (localIndex >= 0 ? localIndex + 1 : 0),
      percent: job.percent ?? 0,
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
      mode: cfg.imageApiMode,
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
  async function cancelQueueJob(remoteId) {
    const res = await requestQueue('POST', `/v1/images/jobs/${encodeURIComponent(remoteId)}/cancel`, {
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
      prompt: String(request.prompt || ''),
      presetId: String(request.presetId || ''),
      size: String(request.size || ''),
      // Kept so "填回面板" still works after a restart: an edit refills the
      // requirement box from the user's own words, not from the composed prompt,
      // and the roles say what each photo was for.
      note: String(request.note || ''),
      verbatim: request.verbatim === true,
      roles: usableRefRoles(request.roles),
      count: Number(request.batch) || items.length || 1,
      error: job.error || '',
      resultNames: items.map((item) => String(item && item.name ? item.name : '')).filter(Boolean),
      referenceFiles: Array.isArray(job.taskRefFiles) ? job.taskRefFiles.slice() : [],
      remoteId: job.remoteId || '',
      percent: Number.isFinite(job.percent) ? job.percent : 0,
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
    if (!id) return { reason: '这条记录没有留下可用的任务号，取不回来了', missing: true }

    const known = jobs.get(id)
    const record = known ? null : (await loadTaskRecords(TASK_RECORD_LIMIT)).find((entry) => entry.id === id)
    if (!known && !record) return { reason: '找不到这条任务记录', missing: true }
    const remoteId = String((known && known.remoteId) || (record && record.remoteId) || '')
    if (!remoteId) {
      return {
        reason: known ? '这条任务没有提交到队列，没有可取的编号' : '这条记录没有留下可用的任务号，取不回来了',
      }
    }
    // Already under watch: say so, instead of claiming the id is missing.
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
      createdAt: Number(record && record.createdAt) || Date.now(),
      request,
      taskRefFiles: Array.isArray(record && record.referenceFiles) ? record.referenceFiles.slice() : [],
    }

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
      note: String((record && record.note) || ''),
      presetId: String((record && record.presetId) || ''),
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
      createdAt: Number(record.createdAt) || 0,
      startedAt: null,
      finishedAt: Number(record.finishedAt) || null,
      elapsedSeconds: 0,
      waitedSeconds: 0,
      queuePosition: 0,
      percent: Number(record.percent) || 0,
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
      mode: cfg.imageApiMode,
      request: {
        mode: record.kind,
        prompt: String(record.prompt || ''),
        // The user's own wording and the roles, when the record was written by a
        // version that saved them; older records simply have no note to fill in.
        note: String(record.note || ''),
        verbatim: record.verbatim === true,
        roles: usableRefRoles(record.roles),
        size: String(record.size || ''),
        presetId: String(record.presetId || ''),
        batch: Number(record.count) || 1,
      },
      items: items.map((name) => ({
        name,
        prompt: String(record.prompt || ''),
        presetId: String(record.presetId || ''),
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
      state = await fetchQueueJob(job.remoteId)
      job.statusFailures = 0
    } catch (error) {
      if (error.gone) return finishJob(job, 'failed', `队列里查不到这个任务了：${error.message}`)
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
    job.percent = clampInt(progress.percent, 0, 100, 0)
    job.etaSeconds = Math.max(0, Math.round(Number(progress.eta_seconds) || 0))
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
        await cancelQueueJob(job.remoteId)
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
   * carried verbatim: that is what tells the user whether the address is wrong
   * or the network is.
   */
  function submitFailureNote(job, error) {
    const seconds = Math.max(1, Math.round((Date.now() - submitPhaseStart(job)) / 1000))
    const tries = Math.max(1, Number(job.attempts) || 1)
    return `${seconds} 秒内试了 ${tries} 次都没能提交到队列服务：${error.message}`
  }

  /** Re-submit with the same Idempotency-Key so a retry cannot produce a second image. */
  async function submitPending() {
    const pending = pendingJobs()
    if (pending.length === 0) return
    let slots = Math.max(0, QUEUE.maxPending - inflightJobs().length)
    for (const job of pending) {
      if (job.status !== 'queued') continue
      if (slots <= 0) {
        job.note = `本地最多同时跟进 ${QUEUE.maxPending} 个任务，等前面的完成`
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
      slots -= 1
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
            stopped = await cancelQueueJob(job.remoteId)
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
      const response = await postImageService(job.submit.path, { body: job.submit.body, headers: job.submit.headers }, cfg.imageTimeoutMs)
      // A blocking call cannot be interrupted, so the image was generated
      // anyway. Cancelling only ended the user's wait; the picture is still
      // theirs, so it is saved like any other result.
      if (job.cancelRequested) job.stoppedWaiting = true
      const result = await collectItems(response, job.submit.request)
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
      if (cfg.imageApiMode === 'queue') await submitPending()
      lastQueueError = ''
    } catch (error) {
      lastQueueError = error.message || String(error)
    } finally {
      ticking = false
      void persistJobs()
    }
  }

  function enqueueJob(job) {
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
    const prompt = String(body?.prompt || '').trim()
    if (!prompt) throw new HttpError(400, '请先写提示词')
    const conservative = normalizeSize(body?.size, false)
    const caps = await probeImageService().catch(() => null)
    const bounds = caps && caps.allow4k ? normalizeSize(body?.size, true) : conservative
    const batch = clampInt(body?.n, 1, IMAGE_LIMITS.maxBatch, 1)
    const seed = parsePositiveInt(body?.seed, undefined)

    const payload = {
      model: 'minimax-h3-image',
      prompt,
      size: bounds.size,
      n: batch,
    }
    // The queue always answers with its own result URL; only the blocking
    // service still honours `response_format`.
    if (cfg.imageApiMode !== 'queue') payload.response_format = 'url'
    if (seed !== undefined) payload.seed = seed

    const id = newJobId()
    const idemKey = `glow-${id}`
    const job = {
      id,
      kind: 'text2image',
      status: 'queued',
      label: prompt.slice(0, 40),
      createdAt: Date.now(),
      idemKey,
      request: { mode: 'text2image', prompt, size: bounds.size, batch, seed: seed ?? null, presetId: '' },
    }

    if (cfg.imageApiMode === 'queue') {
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
    const refs = usableRefs(body?.refs)
    const freeform = String(body?.prompt || '').trim()
    const noteText = String(body?.note || '').trim()
    const verbatim = isSwitchOn(body?.verbatim)

    let composed
    if (verbatim) {
      // Whatever the user typed goes out untouched; the switch on the panel is
      // the only thing that sets this, so there is no template to argue with.
      composed = composeEditPrompt({
        refs,
        prompt: body?.prompt,
        note: body?.note,
        verbatim: true,
      })
    } else if (freeform && refs.length === 0) {
      throw new HttpError(400, '图生图至少需要 1 张参考图')
    } else if (freeform && body?.presetId === undefined && !body?.note) {
      // Advanced path: the caller already wrote the whole instruction.
      if (refs.length === 0) throw new HttpError(400, '图生图至少需要 1 张参考图')
      composed = { prompt: freeform, presetId: '', references: refs.length, roles: refs.map((r) => r.role || 'scene') }
    } else {
      if (!body?.presetId && !noteText) {
        // Without either, the composition is "keep everything as it is", which
        // would spend minutes to return the input photo unchanged.
        throw new HttpError(400, '请说明想改什么，或者选择一个处理方式')
      }
      composed = composeEditPrompt({ refs, presetId: body?.presetId, note: body?.note })
    }

    const conservative = normalizeSize(body?.size, false)
    const caps = await probeImageService().catch(() => null)
    const bounds = caps && caps.allow4k ? normalizeSize(body?.size, true) : conservative
    const seed = parsePositiveInt(body?.seed, undefined)

    // Decode once at submit time; the queue must not keep the request object alive.
    const images = refs.map((ref) => decodeDataUrl(ref.dataUrl))
    const preset = presetById(body?.presetId)

    const id = newJobId()
    const idemKey = `glow-${id}`
    const job = {
      id,
      kind: 'image2image',
      status: 'queued',
      label: (preset ? preset.label + ' · ' : '') + composed.prompt.slice(0, 36),
      createdAt: Date.now(),
      idemKey,
      // The bytes stay in memory for the gallery copies, and are written to
      // `~/.glow/tasks/<id>/` before the submit below, so the comparison copy
      // outlives a reload even when the result never arrives.
      refImages: images,
      request: {
        mode: 'image2image',
        prompt: composed.prompt,
        note: noteText,
        size: bounds.size,
        batch: 1,
        seed: seed ?? null,
        presetId: composed.presetId,
        verbatim: composed.verbatim === true,
        references: images.length,
        roles: composed.roles,
      },
    }

    const fields = { prompt: composed.prompt, size: bounds.size }
    if (cfg.imageApiMode !== 'queue') fields.response_format = 'url'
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

    if (cfg.imageApiMode === 'queue') {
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
          presetId: composed.presetId,
          // Same fields the queued branch carries: the blocking path also ends
          // up in saveItem, and dropping `verbatim` here meant a direct-mode
          // result came back templated when the user hit "reuse this one".
          verbatim: composed.verbatim === true,
          roles: composed.roles,
          note: noteText,
          refImages: images,
        },
      }
    }

    // Write the references down before submitting, so a cancel, a failure or a
    // restart still leaves the user something to compare against — the page no
    // longer holds those photos, and an abandoned result has no gallery entry.
    const stored = await saveTaskReferences(id, images)
    job.taskRefFiles = stored.files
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

  // ----------------------------------------------------------- prompt assist

  const PROMPT_RULES = [
    '你是一位图像生成提示词工程师，服务于 MiniMax H3-Image 模型。',
    '该模型是 6 步引导蒸馏模型：没有 CFG 负向分支，负向提示词会被完全忽略。',
    '硬性规则：',
    '1. 只输出提示词正文，不要解释、不要标题、不要编号、不要用引号把整段包起来。',
    '2. 必须写到可观察的视觉事实：主体数量与材质、环境与背景、光线方向与质感、色调、构图与镜头、画面风格。',
    '3. 禁止空话（"高质量""杰作""8K 超清"），替换为具体描述，例如"柔和的侧逆光在釉面留下高光""浅景深虚化背景"。',
    '4. 所有排除要求必须改写为正向视觉陈述：不说"不要杂乱"，而说"背景干净，纯白色无缝背景，主体四周留白"；不得出现"不要/避免/没有/no/without/avoid"这类否定句式。',
    '5. 需要在画面中出现文字时，用双引号原样写出文字内容，并说明位置与字体风格。',
  ].join('\n')

  const EDIT_RULES = [
    '你是一位图片修饰指令撰写助手，服务于一个图像编辑模型。',
    '用户不是专业人士，会给出模糊的要求；你的任务是把要求写成一条精确、可执行的编辑指令。',
    '硬性规则：',
    '1. 只输出指令正文，不要解释、不要分点、不要用引号包裹。',
    '2. 必须明确指出"只改哪里"，并用一句话锁定"其余全部不变"：人物身份与面部特征、五官比例、肤色、体型、表情、发型、姿态、镜头角度、光照方向、清晰度、构图。',
    '3. 参考图按顺序用 <Picture 1>、<Picture 2> 指代，写清每张图被引用作什么用途。',
    '4. 不得出现否定句式（不要/避免/没有/no/without/avoid）；需要排除的东西改写为正向描述。',
    '5. 不得编造用户没提供的参考图编号，也不得超出用户给定的图片数量。',
    '6. 长度控制在 40–120 字。',
  ].join('\n')

  function buildAssistMessages(input) {
    const mode = String(input?.mode || 'expand')
    const idea = String(input?.idea || '').trim()
    const style = String(input?.style || '').trim()
    const avoid = String(input?.avoid || '').trim()
    const language = String(input?.language || 'zh')
    const count = clampInt(input?.count, 1, 4, 3)
    if (!idea) throw new HttpError(400, '请先写一句画面想法')

    if (mode === 'edit-instruction') {
      const roles = Array.isArray(input?.roles) ? input.roles : []
      const roleLines = roles.map((role, index) => {
        const found = ROLES.find((r) => r.id === role)
        return `图${index + 1}（<Picture ${index + 1}>）用途：${found ? found.label : role}`
      })
      const preset = PRESETS.find((p) => p.id === input?.presetId)
      return [
        { role: 'system', content: EDIT_RULES },
        {
          role: 'user',
          content: [
            preset ? `用户选择的处理类型：${preset.label}（${preset.summary}）` : '用户没有选择预设，按描述判断。',
            roleLines.length ? `参考图共 ${roles.length} 张：\n${roleLines.join('\n')}` : '没有参考图。',
            `用户的原始要求：${idea}`,
          ].join('\n'),
        },
      ]
    }

    const langLine =
      language === 'en'
        ? '用英文输出提示词，单词数 40–120。'
        : language === 'zh'
          ? '用中文输出提示词，长度 80–220 字。'
          : '用中英双语各输出一条，先中文后英文。'

    const context = []
    if (style) context.push(`目标风格：${style}`)
    if (avoid) context.push(`需要规避的元素（必须改写成正向陈述）：${avoid}`)

    const task = {
      expand: '把下面这句想法扩写成一条完整、可直接使用的生图提示词。',
      refine: '在保留原意的前提下重写这条提示词：让它更具体、更可拍，去掉空话与否定句。',
      variations: `基于这句想法，给出 ${count} 条风格差异明显的生图提示词（例如不同的光线、构图、材质、画风）。只输出一个 JSON 数组，元素是字符串，不要输出其他任何内容。`,
    }[mode]
    if (!task) throw new HttpError(400, `未知的提示词模式：${mode}`)

    return [
      { role: 'system', content: PROMPT_RULES },
      {
        role: 'user',
        content: [task, langLine, ...context, '', `想法/原提示词：${idea}`].join('\n'),
      },
    ]
  }

  async function chatCompletion(messages, options = {}) {
    const body = {
      model: cfg.llmModel,
      messages,
      max_tokens: options.maxTokens ?? 1200,
      temperature: options.temperature ?? 0.85,
      chat_template_kwargs: { enable_thinking: false },
    }
    let res
    try {
      res = await fetch(`${cfg.llmBaseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.llmTimeoutMs),
      })
    } catch (error) {
      if (error.name === 'TimeoutError') throw new HttpError(504, '本地大模型响应超时')
      throw new HttpError(502, `无法连接本地大模型 ${cfg.llmBaseUrl}：${error.message}`)
    }
    const text = await res.text()
    if (!res.ok) throw new HttpError(502, describeServiceError(text))
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new HttpError(502, '本地大模型返回了非 JSON 响应')
    }
    const content = parsed?.choices?.[0]?.message?.content
    if (!content || !String(content).trim()) {
      // Surface it as something the user can act on, not as a parameter name.
      throw new HttpError(502, '写作助手这次没有写出内容，请再点一次')
    }
    return { content: String(content).trim(), usage: parsed.usage ?? null }
  }

  function stripFence(text) {
    return text.replace(/^\s*```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '').trim()
  }

  function parseVariations(text) {
    const cleaned = stripFence(text)
    const start = cleaned.indexOf('[')
    const end = cleaned.lastIndexOf(']')
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1))
        if (Array.isArray(parsed)) {
          const strings = parsed.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim())
          if (strings.length > 0) return strings
        }
      } catch {
        /* fall through to line splitting */
      }
    }
    return cleaned
      .split(/\r?\n+/)
      .map((line) => line.replace(/^\s*(?:[-*\d]+[.)]?\s*)/, '').trim())
      .filter((line) => line.length > 8)
  }

  async function assistPrompt(input) {
    const messages = buildAssistMessages(input)
    const { content, usage } = await chatCompletion(messages)
    if (String(input?.mode) === 'variations') {
      // The model tends to over-deliver; honour the requested count exactly.
      const count = clampInt(input?.count, 1, 4, 3)
      return { mode: 'variations', prompts: parseVariations(content).slice(0, count), raw: content, usage }
    }
    if (String(input?.mode) === 'edit-instruction') {
      return { mode: 'edit-instruction', instruction: stripFence(content), raw: content, usage }
    }
    return { mode: String(input?.mode || 'expand'), prompt: stripFence(content), raw: content, usage }
  }

  function previewEditPrompt(input) {
    const composed = composeEditPrompt(input)
    return { prompt: composed.prompt, presetId: composed.presetId, references: composed.references, roles: composed.roles }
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
    const dir = taskDirPath(id)
    if (!dir) throw new HttpError(400, '参考图地址不合法')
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
        const [image, llm] = await Promise.all([
          probeImageService().catch((e) => ({ ok: false, mode: cfg.imageApiMode, error: e.message })),
          probeLlmService(),
        ])
        sendJson(res, 200, {
          image,
          llm,
          limits: IMAGE_LIMITS,
          imageTimeoutMs: cfg.imageTimeoutMs,
          outputDir,
          queueLength: pendingJobs().length,
          running: activeJobs().length > 0,
          fixed: { steps: IMAGE_LIMITS.steps, guidance: IMAGE_LIMITS.guidance, negativePrompt: 'ignored' },
          mode: cfg.imageApiMode,
          baseUrls: { image: cfg.imageBaseUrl, sync: cfg.imageSyncBaseUrl, llm: cfg.llmBaseUrl },
          queuePolicy: { pollIntervalMs: QUEUE.pollIntervalMs, maxPending: QUEUE.maxPending, retentionDays: QUEUE.retentionDays },
          lastBusyNote,
          lastQueueError,
        })
        return
      }
      if (sub === 'presets') {
        sendJson(res, 200, {
          presets: PRESETS.map(({ id, label, summary, needs, optional, caution, scene, mayChange }) => ({
            id, label, summary, needs: needs || [], optional: optional || [], caution: caution || '', scene,
            changes: describeChanges(mayChange),
          })),
          roles: ROLES,
          limits: IMAGE_LIMITS,
        })
        return
      }
      if (sub === 'history') {
        const limit = clampInt(url.searchParams.get('limit'), 1, 400, 60)
        const archived = ['0', '1', 'all'].includes(String(url.searchParams.get('archived')))
          ? String(url.searchParams.get('archived'))
          : '0'
        const result = await listHistory(limit, archived)
        sendJson(res, 200, {
          items: result.items.map((meta) => ({
            ...meta,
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
      if (sub === 'jobs') {
        const all = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt)
        const active = all.filter((job) => job.status === 'queued' || job.status === 'running')
        sendJson(res, 200, {
          active: active.map(jobView),
          recent: await recentJobs(),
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
        throw new HttpError(403, '缺少 x-glow 请求头（跨站请求被拒绝）')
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
        sendJson(res, 200, publicSettings())
        return
      }
      if (sub === 'settings/test') {
        const body = await readJsonBody(req)
        const mode = resolveMode(body?.imageApiMode, cfg.imageApiMode)
        const imageUrl = normalizeServiceUrl(body?.imageBaseUrl, cfg.imageBaseUrl)
        const syncUrl = normalizeServiceUrl(body?.imageSyncBaseUrl, cfg.imageSyncBaseUrl)
        const llmUrl = normalizeServiceUrl(body?.llmBaseUrl, cfg.llmBaseUrl)
        // Probe the address the chosen mode will actually use, not the other one.
        const [image, llm] = await Promise.all([
          probeImageService(mode === 'sync' ? syncUrl : imageUrl, mode, syncUrl).catch((error) => ({
            ok: false,
            mode,
            error: error.message,
          })),
          probeLlmService(llmUrl),
        ])
        sendJson(res, 200, {
          image,
          llm,
          tested: { mode, imageBaseUrl: imageUrl, imageSyncBaseUrl: syncUrl, llmBaseUrl: llmUrl },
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
      if (sub === 'prompt') {
        sendJson(res, 200, await assistPrompt(await readJsonBody(req)))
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
          void persistJobs()
          sendJson(res, 200, { job: jobView(job), canceled: true })
          return
        }
        let canceled = false
        try {
          canceled = await cancelQueueJob(job.remoteId)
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
        void persistJobs()
        sendJson(res, 200, { job: jobView(job), canceled: true })
        return
      }
      if (sub === 'jobs/resume') {
        const body = await readJsonBody(req)
        const outcome = await resumeJob(String(body?.id || ''))
        if (!outcome || !outcome.job) {
          const reason = (outcome && outcome.reason) || '这条任务现在取不回来'
          // Nothing found at all is a 404; found-but-not-resumable is a 409.
          throw new HttpError(outcome && outcome.missing ? 404 : 409, reason)
        }
        sendJson(res, 200, { job: outcome.job, already: Boolean(outcome.already) })
        return
      }
      if (sub === 'jobs/retry') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { job: retryJob(String(body?.id || '')) })
        return
      }
      if (sub === 'favorites') {
        const body = await readJsonBody(req)
        const title = String(body?.title || '').trim()
        const text = String(body?.text || '').trim()
        if (!text) throw new HttpError(400, '提示词是空的')
        if (!title) throw new HttpError(400, '先给这条起个名字')
        if ([...title].length > MAX_FAVORITE_TITLE) {
          throw new HttpError(400, `标题最多 ${MAX_FAVORITE_TITLE} 个字`)
        }
        const mode = body?.mode === 'image2image' ? 'image2image' : 'text2image'
        const items = await loadFavorites()
        const same = items.find((item) => item.text === text)
        if (same) {
          // Saving the same wording again is normally a no-op — except when the
          // stored entry has no name at all (saved before names existed). The
          // user is holding that very text and has just typed a name for it, so
          // naming it is what they asked for; an entry that already has a name
          // is left exactly as it was.
          if (!same.title) {
            const named = items.map((item) => (item.text === text ? { ...item, title } : item))
            sendJson(res, 200, { items: await writeFavorites(named), limit: MAX_FAVORITES, renamed: true })
            return
          }
          sendJson(res, 200, { items, limit: MAX_FAVORITES, duplicate: true })
          return
        }
        if (items.length >= MAX_FAVORITES) {
          throw new HttpError(409, `最多存 ${MAX_FAVORITES} 条，先删掉一条再存`)
        }
        const next = [
          {
            id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            title,
            text,
            mode,
            createdAt: Date.now(),
          },
        ].concat(items)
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
 * Read-only handles for the regression script: presets, the frozen list, the
 * role sentences, size snapping and settings migration are all pure, so an
 * external check can assert on them without a running plugin context.
 */
export const __test = {
  PRESETS,
  ROLES,
  PRESERVE_ITEMS,
  buildPreserveClause,
  buildSubjectSentence,
  bindPictureTokens,
  normalizeSize,
  snapEdge,
  resolveSettings,
  migrateSettings,
  composeEditPrompt,
}
