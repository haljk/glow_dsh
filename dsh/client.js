/* Glow（阁楼） — Client half.
 *
 * Registers a sidebar panel icon and the main-panel page it opens. Every
 * operation goes through the Host routes in index.js; this file owns no
 * service logic.
 *
 * Two scenarios, written for someone who does not want to learn terms:
 *   ① 写一句话出图（默认可选「按模板填」五格，不开就是写什么发什么）
 *   ② 拿一张图精修（一张图 + 一句话；写什么发什么，不套任何模板）
 *
 * 精修是打开面板时的默认：多数人是手上先有一张图，想让它变个样。
 *
 * Generations run as Host-side jobs, so leaving this panel, switching tabs, or
 * a reload never loses a result: the page re-reads the job list when it mounts.
 */

window.__ModuleLoader__.load({
  id: '@local/glow',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'glow'
    const PANEL_ID = 'glow'
    const ROUTE = '/api/glow'

    // ------------------------------------------------------------- utilities

    async function call(path, options) {
      const opts = options || {}
      const init = { method: opts.method || 'GET' }
      const headers = {}
      if (opts.body !== undefined) {
        headers['content-type'] = 'application/json'
        init.body = JSON.stringify(opts.body)
      }
      if ((opts.method || 'GET') === 'POST') headers['x-glow'] = '1'
      init.headers = headers
      // A caller with nobody waiting on screen (the job watcher) must not be able
      // to hang for the life of the session on one stuck request.
      if (opts.timeoutMs) init.signal = AbortSignal.timeout(opts.timeoutMs)
      let res
      try {
        res = await fetch(ROUTE + path, init)
      } catch (error) {
        throw new Error('没能连上本地插件服务：' + error.message)
      }
      const text = await res.text()
      let data = {}
      try {
        data = text ? JSON.parse(text) : {}
      } catch {
        data = { error: text }
      }
      if (!res.ok) throw new Error(data.error || '服务没有回应（' + res.status + '），稍后再试')
      return data
    }

    function formatDuration(seconds) {
      const value = Number(seconds)
      if (!Number.isFinite(value) || value <= 0) return ''
      if (value < 60) return value.toFixed(0) + ' 秒'
      const m = Math.floor(value / 60)
      const s = Math.round(value % 60)
      return s ? m + ' 分 ' + s + ' 秒' : m + ' 分钟'
    }

    function edgeOf(size) {
      const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(String(size || ''))
      return match ? Math.max(Number(match[1]), Number(match[2])) : 1024
    }

    /**
     * Rough wait to show the user, from measured timings. For edits the cost is
     * driven by the number of references, not by the canvas size: 1 reference
     * measured 156 s at 256² and 220 s at 1024², while 2 references took
     * 301–382 s at every size tried. So the edit estimate keys off the count.
     */
    function estimateSeconds(size, referenceCount, batch) {
      const edge = edgeOf(size)
      const images = Math.max(1, Number(batch) || 1)
      if (referenceCount > 0) {
        return Math.round(180 + 150 * (referenceCount - 1))
      }
      const base = edge >= 2048 ? 180 : edge >= 1024 ? 72 : edge >= 768 ? 55 : 32
      return Math.round(base * images)
    }

    /**
     * 屏幕上看到的就是要发出去的那段，不做美化替换：`<Picture 1>` 是本机模型的
     * 正式写法，把它改显示成「图1」会让人以为发出去的是另一段话。
     */
    function asSent(text) {
      return String(text || '')
    }

    function fileUrl(name) {
      return ROUTE + '/file/' + encodeURIComponent(String(name))
    }

    /**
     * Fixed size table: five ratios × three densities. The old scattered
     * choices (512², 1088×1920 …) are gone on purpose — every size the model
     * actually draws well is in here, and a wrong one is no longer one click away.
     */
    const RATIOS = [
      { id: '1:1', label: '1:1', pixels: { fast: '768x768', normal: '1024x1024', sharp: '1536x1536' } },
      // 3:4 的高清档按产品要求给到 1440x1920（2.76MP）：两边都是 32 的倍数、都没超 2048。
      { id: '3:4', label: '3:4', pixels: { fast: '672x896', normal: '896x1216', sharp: '1440x1920' } },
      { id: '4:3', label: '4:3', pixels: { fast: '896x672', normal: '1216x896', sharp: '1536x1152' } },
      { id: '9:16', label: '9:16', pixels: { fast: '576x1024', normal: '864x1536', sharp: '1152x2048' } },
      { id: '16:9', label: '16:9', pixels: { fast: '1024x576', normal: '1536x864', sharp: '2048x1152' } },
    ]

    /** Edits add one pseudo-ratio: keep the source photo's own framing. */
    const SOURCE_RATIO = { id: 'source', label: '跟随原图', pixels: null }

    /**
     * Resolution budgets. The model is trained near 1024², and an edit's waiting
     * time is dominated by how many references it has to read rather than by
     * canvas size — so "推荐" keeps the trained-on pixel budget while inheriting
     * the source photo's aspect ratio.
     */
    const DENSITY = [
      { id: 'fast', label: '快速', note: '省时间，细节少一些', area: 640 * 640 },
      { id: 'normal', label: '推荐', note: '约 1024² 的清晰度', area: 1024 * 1024 },
      { id: 'sharp', label: '高清', note: '更锐利，慢一些', area: 1440 * 1440 },
    ]

    function gcd(a, b) {
      return b ? gcd(b, a % b) : a
    }

    function ratioLabel(w, h) {
      if (!w || !h) return ''
      const d = gcd(w, h)
      let rw = w / d
      let rh = h / d
      if (rw > 40 || rh > 40) {
        rw = Math.round((w / h) * 100) / 100
        rh = 1
      }
      return rw + ':' + rh
    }

    /**
     * Fit a source photo's aspect ratio into the service's legal grid
     * (multiple of 32, 256–2048) at a target pixel budget.
     */
    function fitSize(sourceWidth, sourceHeight, area, multiple, minEdge, maxEdge) {
      if (!sourceWidth || !sourceHeight) return null
      const aspect = sourceWidth / sourceHeight
      const snap = (value) => {
        const rounded = Math.round(value / multiple) * multiple
        return Math.min(maxEdge, Math.max(minEdge, rounded))
      }
      const relativeError = (a, b) => Math.abs(a - b) / b
      // Derive from the width first, then try deriving from the height too and
      // keep whichever stays closer to the source framing. A clamped edge (very
      // wide or very tall photos) is where the first guess drifts.
      const width = snap(Math.sqrt(area * aspect))
      const height = snap(width / aspect)
      const alternative = snap(height * aspect)
      const useAlternative =
        relativeError(alternative / height, aspect) < relativeError(width / height, aspect) - 0.0005
      const finalWidth = useAlternative ? alternative : width
      return {
        width: finalWidth,
        height,
        text: finalWidth + 'x' + height,
        ratio: ratioLabel(finalWidth, height),
        pixels: finalWidth * height,
      }
    }

    function readImageSize(dataUrl) {
      return new Promise((resolve) => {
        try {
          const img = new Image()
          img.onload = () => resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 })
          img.onerror = () => resolve({ w: 0, h: 0 })
          img.src = dataUrl
        } catch {
          resolve({ w: 0, h: 0 })
        }
      })
    }

    const STYLE_CHIPS = ['电影感', '日系清新', '产品摄影', '水墨国风', '3D 渲染', '胶片颗粒']
    const LIGHT_CHIPS = ['自然晨光', '柔和棚拍光', '侧逆光', '黄金时刻', '阴天漫射', '夜灯氛围']
    const SHOT_CHIPS = ['特写', '半身', '全身', '俯视', '微距', '广角环境', '浅景深']

    /**
     * 文生图的五个格子。标签是产品定的四个字，不要换成别的说法；「风格」是
     * 下拉，第一项「默认」等于没挑，提交时不出现在模板里。
     */
    const TEMPLATE_FIELDS = [
      { key: 'hero', label: '主角', placeholder: '比如：一位在菜市场买花的阿姨' },
      { key: 'look', label: '外观', placeholder: '比如：卷发、红围巾、笑起来有皱纹' },
      { key: 'scene', label: '场景', placeholder: '比如：傍晚的菜市场门口' },
      { key: 'mood', label: '风格', options: ['默认', '温暖', '干净', '高级', '复古', '明亮'] },
      { key: 'text', label: '文字', placeholder: '要写在画面上的字，没有就留空' },
    ]
    const TEMPLATE_MOOD_DEFAULT = '默认'

    const EMPTY_TEMPLATE = { hero: '', look: '', scene: '', mood: TEMPLATE_MOOD_DEFAULT, text: '' }

    const MAX_REF_BYTES = 8 * 1024 * 1024
    /** 一句话的上限；与宿主 `/favorites` 的 2000 字同一口径（按人眼一个字算）。 */
    const MAX_PROMPT_CHARS = 2000
    /** 常用提示词名字的上限；与宿主 40 字同一口径。 */
    const MAX_TITLE_CHARS = 40

    /**
     * 人眼看到的「一个字」，与宿主 `textLength` 同一口径（`Intl.Segmenter` 按字素
     * 分段，取不到时退回码点）。界面的计数与截断都用它：按字符串长度算，一个表情
     * 符号要算 2–7 个字，40 字的名字会在 20 个字左右就被悄悄切掉。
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

    /** 截到 `max` 个「人眼能看到的字」，与 `textLength` 同一口径。 */
    function limitText(text, max) {
      const value = String(text === undefined || text === null ? '' : text)
      if (textLength(value) <= max) return value
      let count = 0
      let out = ''
      const pieces = graphemeSegmenter ? [...graphemeSegmenter.segment(value)] : [...value]
      for (const piece of pieces) {
        if (count >= max) break
        count += 1
        out += graphemeSegmenter ? piece.segment : piece
      }
      return out
    }

    /**
     * 只有两个入口：写一句话出图、拿一张图精修。精修是打开面板时的默认，
     * 因为大多数人是"手上有一张图，想让它变个样"——先看到的就是这条路。
     */
    const SCENARIOS = [
      { id: 'text', icon: '✎', title: '写一句话出图', summary: '没有素材，只想画一张图' },
      { id: 'retouch', icon: '◐', title: '拿一张图精修', summary: '换背景、换衣服、去掉多余的人或物' },
    ]

    /**
     * 两个图像服务，二选一。H3 是原来那台（队列 9742、直连 9741）；Qwen 只走队列
     * （9745），没有直连这一说，也没有额外参数。界面只记一个 id，地址、上限、
     * 队列状况全部从 capabilities 取——界面里不写死任何一个端口。
     * `short` 只用来拼顶栏那两枚队列胶囊（「H3 空闲 · 排队 0」）。
     */
    const PROVIDERS = [
      { id: 'h3', label: 'H3-Image', short: 'H3', note: '队列或直连都可以，一次最多 2 张' },
      { id: 'qwen', label: 'Qwen-Image-2.1', short: 'Qwen', note: '只走队列，一次 1 张、参考图 1 张' },
    ]

    /** 一个服务的全名（下拉、提示语里用）；不认识的 id 原样给回来。 */
    function providerLabel(id) {
      return (PROVIDERS.find((item) => item.id === id) || {}).label || String(id || '')
    }

    /**
     * 设置就是这 8 项：保存、导出、覆盖提示都按这份白名单走，以后再多一项
     * 只改这里一处，不会再出现「文案写 6 项、实际存了 7 项」这种漂移。
     */
    const SETTING_KEYS = [
      'imageProvider', 'imageQwenBaseUrl',
      'imageApiMode', 'imageBaseUrl', 'imageSyncBaseUrl',
      'outputDir', 'imageTimeoutMs', 'keepReferenceCopies',
    ]

    /**
     * 常用提示词的顺序是**本机偏好**：宿主的常用提示词接口只有新增/合并某一版、
     * 改某一版或改名、整条删除，没有"排序"这个动作，所以顺序存在浏览器本地，
     * 按条目的稳定标识（id，其次名字/原话）记一串 key。换台机器上新装的顺序回到
     * 服务端给的顺序，不影响两版文案。
     */
    const FAVORITE_ORDER_KEY = 'glow.favorites.order'

    function readFavoriteOrder() {
      try {
        if (typeof localStorage === 'undefined') return []
        const parsed = JSON.parse(localStorage.getItem(FAVORITE_ORDER_KEY) || '[]')
        return Array.isArray(parsed) ? parsed.map((key) => String(key)) : []
      } catch {
        return []
      }
    }

    function writeFavoriteOrder(keys) {
      try {
        if (typeof localStorage === 'undefined') return
        localStorage.setItem(FAVORITE_ORDER_KEY, JSON.stringify((keys || []).map((key) => String(key))))
      } catch {
        // 存不下（隐私模式、配额满）只影响这一次的顺序，不是错误。
      }
    }

    /**
     * 一条常用提示词里存着**每个服务一份文案**（同一个标题下 H3 一份、Qwen 一份），
     * 同时整条归在**一份清单**里：文生图一份、改图一份。
     *
     *   { id, title, mode, texts: { h3?: { text }, qwen?: { text } }, text, mode }
     *
     * `mode` 是条目的权威归属；`texts[id].mode` 只是兼容镜像，界面一律不看它。
     * 升级前的老词条没有 `mode`，宿主读出来补成 image2image，这里按同一个口径
     * 兜底；它们也没有 `texts`，按「两版同文」读——少了这一步会在两个服务的
     * 下拉里一起消失。
     */
    const FAVORITE_MODES = { text2image: '文生图', image2image: '改图' }
    const FAVORITE_MODE_LIST = [
      { id: 'text2image', label: '文生图' },
      { id: 'image2image', label: '改图' },
    ]

    /** 当前场景对应哪一份清单：写一句话出图 → 文生图，拿一张图精修 → 改图。 */
    function favoriteModeForScene(scene) {
      return scene === 'text' ? 'text2image' : 'image2image'
    }

    /** 这条归在哪一份清单。没有 mode 的老数据按宿主的口径读作「改图」。 */
    function favoriteModeOf(item) {
      return item && item.mode === 'text2image' ? 'text2image' : 'image2image'
    }

    function favoriteTextsOf(item) {
      const raw = item && item.texts && typeof item.texts === 'object' ? item.texts : null
      if (raw) return raw
      const text = String((item && item.text) || '')
      if (!text.trim()) return {}
      return { h3: { text }, qwen: { text } }
    }

    /** 某个服务那一版；**空串算没写**，不算一版空文案（否则列表里会出现空卡片）。 */
    function favoriteVersionOf(item, provider) {
      const version = favoriteTextsOf(item)[provider]
      if (!version || typeof version !== 'object') return null
      const text = String(version.text || '')
      if (!text.trim()) return null
      return { text }
    }

    /** 这条在某个服务下看不看得见——下拉的过滤就用这一条。 */
    function favoriteHasVersion(item, provider) {
      return Boolean(favoriteVersionOf(item, provider))
    }

    /** 两版都列出来，顺序固定 H3 → Qwen；管理面板按这个渲染两条版本页签。 */
    function favoriteVersionList(item) {
      return PROVIDERS.map((each) => ({
        id: each.id, label: each.label, short: each.short,
        version: favoriteVersionOf(item, each.id),
      }))
    }

    /** 一份清单里有几条：10 条上限按清单分别算，不是两份加在一起。 */
    function favoriteModeCount(list, mode) {
      const items = Array.isArray(list) ? list : []
      return items.filter((item) => favoriteModeOf(item) === mode).length
    }

    /** 打开某一条时先落在哪一版：写了的那一版优先，都没写就落在 H3。 */
    function favoriteFirstVersion(item) {
      const written = PROVIDERS.find((each) => favoriteHasVersion(item, each.id))
      return (written || PROVIDERS[0]).id
    }

    /**
     * 打开管理浮层时焦点落在第一条条目上（不是右上角的关闭按钮）：一进来就在
     * 列表里，方向键立刻能用。选中的那条已经带 tabindex=0，所以找它就行。
     */
    const FAV_OPEN_FOCUS = '.mw-favitem.current .mw-favlabel'

    /**
     * 长按多久才算"要拖了"，以及长按还没成立时手抖多少像素就当"其实在滚列表"。
     * 240ms：短到不像卡住，长到不会把一次普通点击变成拖动。
     */
    const FAV_LONG_PRESS_MS = 240
    const FAV_LONG_PRESS_SLOP = 8

    /**
     * 挪一条常用提示词：算新顺序 + 该播报什么。纯函数——不改状态、不写存储，
     * 所以"挪对没挪对""该不该写本机存储"这两件事都能直接验。
     *
     * entries: 左栏当前顺序，每项 { key, title }
     * from / to: 现在在第几位、松手后落在第几位（都从 0 起，to 是落定后的位置）
     * 返回 { keys, moved, message }：moved 为 false 时调用方不写存储、不播报。
     */
    function planFavoriteMove(entries, from, to) {
      const list = Array.isArray(entries) ? entries.slice() : []
      const keys = list.map((entry) => String((entry && entry.key) || ''))
      const start = Math.trunc(Number(from))
      const end = Math.trunc(Number(to))
      const inside =
        Number.isFinite(start) && Number.isFinite(end) &&
        start >= 0 && start < list.length && end >= 0 && end < list.length
      // 拖起来又放回自己身上不是一次移动：不写存储、不播报，免得顺序被无谓地改写。
      if (!inside || start === end) return { keys, moved: false, message: '' }
      const next = list.slice()
      const held = next.splice(start, 1)[0]
      next.splice(end, 0, held)
      const name = String((held && held.title) || '') || '未命名'
      return {
        keys: next.map((entry) => String((entry && entry.key) || '')),
        moved: true,
        message: '「' + name + '」移到第 ' + (end + 1) + ' 位',
      }
    }

    /**
     * 落点：竖直列表里，指针落在第一个"中点比它低"的条目之前；都比它低就落到末尾。
     * 只按布局中点判断，不看 event.target——指针捕获会把 target 指到把手上。
     */
    function dropIndexAt(midpoints, pointerY) {
      const mids = Array.isArray(midpoints) ? midpoints : []
      const y = Number(pointerY)
      for (let index = 0; index < mids.length; index += 1) {
        if (y < Number(mids[index])) return index
      }
      return mids.length
    }

    /**
     * 落点是"插到第几条之前"（drop），落定后它自己在第几位是另一回事：
     * 从前面往后拖会少一格，因为自己那一格已经不在了。
     * drop 为 index 或 index+1 都等于"没动"——正好是自己那一格的两条边。
     */
    function favoriteDropToIndex(drop, index) {
      const at = Math.trunc(Number(drop))
      const from = Math.trunc(Number(index))
      if (!Number.isFinite(at) || !Number.isFinite(from) || at < 0) return from
      return at > from ? at - 1 : at
    }

    /**
     * Four end states, four different truths. `canceled` no longer occurs: the
     * queues dropped cancellation and the panel has no cancel action. Old
     * records may still carry it, so they read as simply ended.
     */
    const JOB_STATUS = {
      done: { word: '已完成', tone: 'ok' },
      failed: { word: '没成功', tone: 'bad' },
      canceled: { word: '已结束', tone: '' },
      // Still running on the service; this plugin just stopped watching.
      unretrieved: { word: '结果待取回', tone: 'warn' },
      // No longer produced, but records written by older versions still say it.
      abandoned: { word: '已放弃（旧版本的行为）', tone: '' },
    }

    function jobStatusOf(job) {
      return JOB_STATUS[job && job.status] || { word: String((job && job.status) || '进行中'), tone: '' }
    }

    /**
     * 服务报的百分比，或者 null。
     *
     * Qwen 的 `progress.percent` 是 **null**：它只报用时、排队位次和预计还要多久。
     * null 不是 0——`Number(null)` 恰好是 0，照旧写法就会让一张正在跑的图显示
     * 「0%」，而 `<progress value="0">` 更是一条永远不动的空条。所以这里先认
     * null/undefined，再认得出数字。
     */
    function percentOf(job) {
      const raw = job && job.percent
      if (raw === null || raw === undefined || raw === '') return null
      const value = Number(raw)
      if (!Number.isFinite(value)) return null
      return Math.max(0, Math.min(100, value))
    }

    /** 「105 秒」这样的用时：不到两分钟报秒，再长改成分，读起来才不拗口。 */
    function formatElapsed(seconds) {
      const total = Math.max(0, Math.round(Number(seconds) || 0))
      if (total < 120) return total + ' 秒'
      const minutes = Math.floor(total / 60)
      const rest = total % 60
      return rest === 0 ? minutes + ' 分钟' : minutes + ' 分 ' + rest + ' 秒'
    }

    /**
     * 这条任务跑了多久（秒）。服务端报的秒数优先（宿主给的字段是 `modelSeconds`，
     * Qwen 就用它替代百分比；`elapsedSeconds` 是同一件事的老写法），都没给就按开始
     * 时间（`startedAt`，没有就 `createdAt`）现算，老记录也读得出来。
     */
    function elapsedSecondsOf(job) {
      const given = Number(
        (job && job.modelSeconds) ?? (job && job.elapsedSeconds) ?? (job && job.elapsed_seconds),
      )
      if (Number.isFinite(given) && given >= 0) return given
      const started = Number((job && (job.startedAt || job.createdAt)) || 0)
      if (!started) return null
      return Math.max(0, Math.round((Date.now() - started) / 1000))
    }

    /**
     * 结果条目的尺寸：**服务端回的实际尺寸优先**（任务 `data[].size`），没有再退回
     * 记录里的 size。旧版本只记了"我们要求的尺寸"，所以一张被服务端改了边的图会
     * 标着一个屏幕上并不成立的数字。
     */
    function resultSizeOf(item) {
      if (!item) return ''
      return String(item.actualSize || item.actual_size || item.size || '')
    }

    /**
     * 这条任务（或这张已出图的结果）用的是哪个服务。老记录没有这个字段，交回空串，
     * 调用方保持面板现在的选择——把 Qwen 的参数填进 H3 的提交里，比不填更糟。
     */
    function providerOfRecord(record) {
      if (!record) return ''
      const raw = record.provider || (record.request && record.request.provider) || ''
      const text = String(raw)
      return text === 'qwen' ? 'qwen' : text === 'h3' ? 'h3' : ''
    }

    /** 服务的全称，只用来写进 title（鼠标停一下能看到是谁）。 */
    const PROVIDER_FULL = { H3: 'H3-Image', Qwen: 'Qwen-Image-2.1' }

    /**
     * 这条任务 / 这张作品**当时**用的是哪个服务，写成一个短标签（H3 / Qwen）。
     *
     * 归属优先看宿主给的 `providerLabel`（它就是这条记录自己的归属），没有才按
     * `provider` 兜底映射。标签跟着**这条记录**走，不跟设置走：切到 Qwen 之后，
     * 以前用 H3 出的图和任务仍然写着 H3——它们的队列和参数都不是现在这套。
     */
    function providerTagOf(record) {
      if (!record) return ''
      const label = String(record.providerLabel || record.provider_label || '')
      if (/qwen/i.test(label)) return 'Qwen'
      if (/h3/i.test(label)) return 'H3'
      const id = providerOfRecord(record)
      return id === 'qwen' ? 'Qwen' : id === 'h3' ? 'H3' : ''
    }

    /** `1024x1024` → `1024×1024` for anything the user reads. */
    function prettySize(size) {
      return String(size || '').replace(/\s*[x×*]\s*/i, '×')
    }

    function shortTime(stamp) {
      const value = Number(stamp)
      if (!value) return ''
      try {
        const date = new Date(value)
        const pad = (n) => String(n).padStart(2, '0')
        const today = new Date()
        const sameDay =
          date.getFullYear() === today.getFullYear() &&
          date.getMonth() === today.getMonth() &&
          date.getDate() === today.getDate()
        const clock = pad(date.getHours()) + ':' + pad(date.getMinutes())
        return sameDay ? clock : date.getMonth() + 1 + '月' + date.getDate() + '日 ' + clock
      } catch {
        return ''
      }
    }

    /** 完整日期时间：作品下沿标注模型与生成时间时用，如 2026-12-16 13:34:59。 */
    function fullTimeText(stamp) {
      const value = Number(stamp)
      if (!value) return ''
      try {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return ''
        const pad = (n) => String(n).padStart(2, '0')
        return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
          ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
      } catch {
        return ''
      }
    }

    /** 两张作品并排对比时每张下沿的说明：作品序号 + 模型标签 + 生成时间（有哪项写哪项）。 */
    function pairCaptionOf(index, item) {
      const parts = ['作品 ' + (index + 1)]
      const tag = providerTagOf(item)
      if (tag) parts.push(tag)
      const stamp = fullTimeText(item && (item.createdAt || item.finishedAt))
      if (stamp) parts.push(stamp)
      return parts.join(' ')
    }

    /** Bytes behind a data URL, without decoding it. */
    function dataUrlBytes(dataUrl) {
      const comma = String(dataUrl || '').indexOf(',')
      if (comma < 0) return 0
      const body = dataUrl.slice(comma + 1)
      const pad = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0
      return Math.max(0, Math.floor((body.length * 3) / 4) - pad)
    }

    function readAsDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('这张图读不出来'))
        reader.readAsDataURL(blob)
      })
    }

    function rid() {
      return Math.random().toString(36).slice(2)
    }

    function mb(bytes) {
      return Math.round((Number(bytes) || 0) / (1024 * 1024) * 10) / 10 + ' MB'
    }

    /**
     * Anything pasted in becomes PNG. Browsers hand over whatever format the
     * source page used (webp/avif, often with transparency), and the service
     * wants one predictable thing — so redraw it on a canvas.
     */
    async function bitmapToPng(blob, maxEdge) {
      const bitmap = await createImageBitmap(blob)
      try {
        const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
        const width = Math.max(1, Math.round(bitmap.width * scale))
        const height = Math.max(1, Math.round(bitmap.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        if (!context) throw new Error('这台设备画不出图来')
        context.drawImage(bitmap, 0, 0, width, height)
        return { dataUrl: canvas.toDataURL('image/png'), w: width, h: height }
      } finally {
        if (bitmap && bitmap.close) bitmap.close()
      }
    }

    // -------------------------------------------------------------- pdf export

    /**
     * One A4 page in points. A page carries nothing but a picture — no title,
     * no caption — so the reader lays nothing out, which is also why Chinese
     * needs no embedded font: the ink is already in the image.
     */
    const PDF_PAGE = { width: 595, height: 842 }
    /** Clarity: the page raster's long edge, and so the picture's ceiling too. */
    const PDF_TIERS = [
      { id: 'phone', label: '手机看', maxEdge: 1600 },
      { id: 'full', label: '原始', maxEdge: 2560 },
    ]
    /** One file carries this many pictures; a longer pick becomes more files. */
    const PDF_GROUP_SIZE = 50
    /** A gap between two files: a burst of downloads reads as a pop-up storm. */
    const PDF_GAP_MS = 300
    /** 范围：the three values the history route already understands. */
    const EXPORT_RANGES = [
      { id: '0', label: '未归档' },
      { id: '1', label: '已归档' },
      { id: 'all', label: '全部' },
    ]

    function pdfTier(id) {
      return PDF_TIERS.find((tier) => tier.id === id) || PDF_TIERS[0]
    }

    /** `20261201-1315`: the stamp in the name of any file this panel hands over. */
    function fileStamp(date) {
      const pad = (n) => String(n).padStart(2, '0')
      return String(date.getFullYear()) + pad(date.getMonth() + 1) + pad(date.getDate()) +
        '-' + pad(date.getHours()) + pad(date.getMinutes())
    }

    /**
     * `阁楼导出-20261201-1315-12张.pdf`, and when the pick needed more than one
     * file `阁楼导出-20261201-1315-第1组共3组-50张.pdf`, so they sort together.
     */
    function pdfFileName(count, now, group) {
      const part = group ? '第' + group.index + '组共' + group.total + '组-' : ''
      return '阁楼导出-' + fileStamp(now || new Date()) + '-' + part + count + '张.pdf'
    }

    /**
     * `glow-config-20261203-1905.json` — the same name the Host puts in the
     * download header. Plain ASCII on purpose: this file is picked up by another
     * device, and a name with Chinese characters or a colon does not survive
     * every transfer.
     */
    function configFileName(now) {
      return 'glow-config-' + fileStamp(now || new Date()) + '.json'
    }

    /** `2026-12-03 19:05`, in this machine's clock: what the file says about itself. */
    function fileTimeText(iso) {
      const at = new Date(iso)
      if (!iso || Number.isNaN(at.getTime())) return '文件里没写导出时间'
      const pad = (n) => String(n).padStart(2, '0')
      return at.getFullYear() + '-' + pad(at.getMonth() + 1) + '-' + pad(at.getDate()) +
        ' ' + pad(at.getHours()) + ':' + pad(at.getMinutes())
    }

    /**
     * What is wrong with a picked file, in one sentence — or '' when its shape
     * is the one this version writes. Only the outer shell is judged here: an
     * address that will not parse is the Host's call, and it answers in words
     * the panel shows as they are.
     */
    function configFileProblem(data) {
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return '这不是配置文件：里面应该是一段 JSON 对象。'
      }
      if (data.format !== 'glow-config') {
        return '这不是阁楼的配置文件（文件里 format 不是 glow-config）。'
      }
      // 和 Host 同一条规矩：`version` 只认 JSON 整数。`true`、`"1"` 被 Number()
      // 读成 1 会让一份写错的文件在界面上「看起来没问题」，白跑一趟 Host。
      const version = data.version
      if (version === undefined || version === null) {
        return '这份文件没有写版本号（version 应为整数 1），没法确认它和这一版对不对得上。'
      }
      if (typeof version !== 'number' || !Number.isInteger(version)) {
        return '这份文件的 version 必须是整数（收到 ' + JSON.stringify(version) + '），没法确认它和这一版对不对得上。'
      }
      if (version < 1) {
        return '这份文件的 version 必须是整数，且从 1 开始（收到 ' + version + '）。'
      }
      if (version > 1) {
        return '这份文件来自更新的版本（version 是 ' + version + '，这一版只认到 1），请先升级阁楼。'
      }
      if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
        return '这份文件里没有设置项（settings），没法覆盖本机配置。'
      }
      return ''
    }

    /** Bytes of an ASCII string: the PDF body carries nothing else. */
    function asciiBytes(text) {
      const bytes = new Uint8Array(text.length)
      for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0xff
      return bytes
    }

    /**
     * A PDF 1.4 file with one full-page JPEG per page.
     *
     * Written by hand because the plugin ships without dependencies. The one
     * thing that makes a reader refuse the file is a wrong offset in the xref
     * table, so every offset is measured while the bytes are appended instead
     * of being computed afterwards.
     *
     * `pages` is [{ bytes, width, height }]: JPEG data plus its pixel size.
     */
    function buildPdf(pages) {
      const chunks = []
      let total = 0
      const put = (bytes) => {
        chunks.push(bytes)
        total += bytes.length
      }
      const putText = (text) => put(asciiBytes(text))
      const offsets = []
      /** Append one object; `stream` (when given) becomes its only stream. */
      const object = (id, head, stream) => {
        offsets[id] = total
        putText(id + ' 0 obj\n' + head)
        if (stream) {
          putText('\nstream\n')
          put(stream)
          putText('\nendstream')
        }
        putText('\nendobj\n')
      }

      putText('%PDF-1.4\n')
      // High bytes in a comment line tell tools the file is binary.
      put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]))
      object(1, '<< /Type /Catalog /Pages 2 0 R >>')
      const kids = pages.map((page, index) => (3 + index * 3) + ' 0 R')
      object(2, '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + pages.length + ' >>')
      pages.forEach((page, index) => {
        const pageId = 3 + index * 3
        const contentId = pageId + 1
        const imageId = pageId + 2
        object(
          pageId,
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PDF_PAGE.width + ' ' + PDF_PAGE.height +
            '] /Resources << /XObject << /Im0 ' + imageId + ' 0 R >> >> /Contents ' + contentId + ' 0 R >>',
        )
        // The JPEG already is the whole page: stretch it over the full MediaBox.
        const content = asciiBytes(
          'q\n' + PDF_PAGE.width + ' 0 0 ' + PDF_PAGE.height + ' 0 0 cm\n/Im0 Do\nQ\n',
        )
        object(contentId, '<< /Length ' + content.length + ' >>', content)
        object(
          imageId,
          '<< /Type /XObject /Subtype /Image /Width ' + page.width + ' /Height ' + page.height +
            ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
            page.bytes.length + ' >>',
          page.bytes,
        )
      })
      const count = 2 + pages.length * 3
      const startxref = total
      putText('xref\n0 ' + (count + 1) + '\n0000000000 65535 f \n')
      for (let id = 1; id <= count; id += 1) {
        putText(String(offsets[id]).padStart(10, '0') + ' 00000 n \n')
      }
      putText('trailer\n<< /Size ' + (count + 1) + ' /Root 1 0 R >>\nstartxref\n' + startxref + '\n%%EOF')

      const bytes = new Uint8Array(total)
      let at = 0
      for (const chunk of chunks) {
        bytes.set(chunk, at)
        at += chunk.length
      }
      return bytes
    }

    /** Hand parts over as a file; `type` is what the device uses to pick an app. */
    function saveFile(parts, name, type) {
      const blob = new Blob(parts, { type })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      // The address only has to outlive the moment the download starts.
      setTimeout(() => URL.revokeObjectURL(url), 0)
    }

    /** `application/pdf` is what a phone opens for a batch of pictures. */
    function savePdfFile(bytes, name) {
      saveFile([bytes], name, 'application/pdf')
    }

    /**
     * The config file is handed over as a <a download> for the same reason the
     * PDF is: a navigation to the route would show JSON as a page, on the one
     * browser that has to produce a file the user can carry away.
     */
    function saveConfigFile(text, name) {
      saveFile([text], name, 'application/json;charset=utf-8')
    }

    /** Hold the next download back a moment, so the browser sees them one by one. */
    function pdfPause(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms))
    }

    /** A blank A4 page at the chosen clarity, measured in canvas pixels. */
    function blankPage(tier) {
      const height = tier.maxEdge
      const width = Math.round((height * PDF_PAGE.width) / PDF_PAGE.height)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('这台设备画不出图来')
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, width, height)
      return { canvas, context, width, height }
    }

    /** The JPEG bytes of one finished page. */
    function pageJpeg(page) {
      return new Promise((resolve, reject) => {
        page.canvas.toBlob(
          (blob) => {
            if (!blob || typeof blob.arrayBuffer !== 'function') {
              reject(new Error('这一页没能变成图片'))
              return
            }
            blob.arrayBuffer().then(
              (buffer) => resolve({ bytes: new Uint8Array(buffer), width: page.width, height: page.height }),
              reject,
            )
          },
          'image/jpeg',
          0.82,
        )
      })
    }

    /**
     * The page of one picture, and nothing else: no caption, no label, no rule.
     * The picture keeps its shape and is made as large as the sheet allows, so
     * it touches two opposite edges and is never cropped.
     */
    function paintImagePage(bitmap, tier) {
      const page = blankPage(tier)
      const { context, width, height } = page
      const fit = Math.min(width / bitmap.width, height / bitmap.height)
      const drawWidth = Math.max(1, Math.round(bitmap.width * fit))
      const drawHeight = Math.max(1, Math.round(bitmap.height * fit))
      context.drawImage(
        bitmap,
        Math.round((width - drawWidth) / 2),
        Math.round((height - drawHeight) / 2),
        drawWidth,
        drawHeight,
      )
      return pageJpeg(page)
    }

    // ----------------------------------------------------------------- style

    const CSS = `
/* ---- 设计角色 → 宿主变量（换配色只改这张表，下面的规则里不写色值）
 *  页面底          --dsw-alias-bg-base
 *  卡片            --dsw-alias-bg-layer-1       卡片内嵌块 --dsw-alias-bg-layer-2
 *  主色            --dsw-alias-brand-primary    选中文字 = 主色
 *  选中填充        color-mix(in oklab, 主色 14%, 卡片)
 *  发丝线          --dsw-alias-border-l1
 *  描边/输入框     --dsw-alias-border-l2（比卡片深一档；聚焦才换主色）
 *  正文/说明       --dsw-alias-label-primary / --dsw-alias-label-secondary
 *  错误/成功       --dsw-alias-state-error-primary / --dsw-alias-state-success-primary
 *  忙碌            --dsw-alias-state-warn-primary
 *  卡片阴影        正文色派生：color-mix(in oklab, var(--dsw-alias-label-primary) 8%, transparent)
 *  看图器外壳      唯一例外：始终深色，用系统色 Canvas / CanvasText + color-scheme: dark
 * 圆角：卡片 20 · 场景卡 16 · 缩略图 16 · chip 10 · 主按钮 14 · 弹层 28 · 看图器内图 12
 * 字号：大标题 24 · 标题 17 · 正文 14 · 说明 12（只有这四档）
 * ------------------------------------------------------------------- */
.mw-root { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font-size: 14px; line-height: 1.6;
  --mw-fill: color-mix(in oklab, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1));
  /* 两级"比浮层低一档"的表面：暗色下 layer-2 和 layer-1 常常是同一个值，
     直接拿它当底色等于没分栏，所以统一用正文色去调。 */
  --mw-surface-2: color-mix(in oklab, var(--dsw-alias-label-primary) 5%, var(--dsw-alias-bg-layer-1));
  --mw-surface-3: color-mix(in oklab, var(--dsw-alias-label-primary) 9%, var(--dsw-alias-bg-layer-1));
  --mw-hair: var(--dsw-alias-border-l1);
  --mw-edge: var(--dsw-alias-border-l2);
  --mw-shadow: color-mix(in oklab, var(--dsw-alias-label-primary) 8%, transparent); }
.mw-root :is(button, a, input, select, textarea):focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }

/* ---- 顶栏：标题 + 任务胶囊 + 连接胶囊 + 齿轮 */
.mw-head { display: flex; align-items: center; gap: 8px; padding: 12px 20px;
  border-bottom: 1px solid var(--mw-hair); flex: none; }
.mw-title { font-size: 17px; font-weight: 600; }
.mw-headright { display: flex; align-items: center; gap: 8px; margin-left: auto;
  flex-wrap: wrap; justify-content: flex-end; }
.mw-pill { display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 12px;
  min-height: 28px; padding: 2px 11px; border-radius: 999px; cursor: pointer;
  color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--mw-hair); white-space: nowrap; }
.mw-pill:hover { color: var(--dsw-alias-label-primary); border-color: var(--mw-edge); }
/* 两套队列胶囊：当前这套实心高亮，另一套淡出但仍可见、可点（点它就是切过去）。
   aria-pressed 同步带着选中状态，所以不是只靠颜色说话。 */
.mw-pill.on { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-brand-primary);
  background: var(--mw-fill); }
.mw-pill.dim { opacity: 0.55; }
.mw-dot { width: 7px; height: 7px; border-radius: 50%; flex: none;
  background: var(--dsw-alias-label-secondary); }
.mw-dot.ok { background: var(--dsw-alias-state-success-primary); }
.mw-dot.busy { background: var(--dsw-alias-state-warn-primary); }
.mw-dot.bad { background: var(--dsw-alias-state-error-primary); }
.mw-gear { font: inherit; font-size: 14px; cursor: pointer; min-height: 28px; min-width: 28px;
  display: inline-flex; align-items: center; justify-content: center; padding: 2px 8px;
  border-radius: 10px; border: 1px solid var(--mw-hair);
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }

/* ---- 主体两栏 */
.mw-body { display: flex; flex: 1 1 auto; min-height: 0; }
/* The column itself never scrolls: only the fields do. That is what keeps the
   submit button at the bottom of the panel instead of at the end of the form. */
.mw-controls { width: 404px; flex: none; overflow: hidden; display: flex;
  flex-direction: column; border-right: 1px solid var(--mw-hair); }
.mw-fields { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 16px 20px 20px; }
.mw-footer { flex: none; padding: 10px 20px 16px; border-top: 1px solid var(--mw-hair);
  background: var(--dsw-alias-bg-base); }
.mw-right { position: relative; flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.mw-results { flex: 1 1 auto; overflow-y: auto; padding: 16px 20px 72px; min-width: 0; position: relative; }

/* 列表滚下去以后右下角浮一个「回到顶部」：不占布局，绝对定位在结果栏里 */
.mw-backtop {
position: absolute; right: 20px; bottom: 20px; z-index: 6;
display: inline-flex; align-items: center; gap: 6px;
padding: 8px 14px; border-radius: 999px;
background: var(--dsw-alias-bg-layer-1); color: inherit;
border: 1px solid var(--mw-edge); box-shadow: 0 6px 20px var(--mw-shadow, rgba(0, 0, 0, 0.24));
cursor: pointer; font: inherit; font-size: 13px;
}
.mw-backtop:hover { border-color: var(--dsw-alias-brand-primary); }
.mw-backtop:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }

/* ---- 场景卡：选中＝填充＋右上 ✓，不加描边（描边会和输入框聚焦态撞车） */
.mw-scenarios { display: grid; grid-template-columns: 1fr; gap: 8px; margin-bottom: 18px; }
/* 服务选择只有一行：两枚胶囊，不加标签行，左栏 404px 已经排满了。 */
.mw-provider { margin: -10px 0 16px; }
.mw-provider .mw-chips { gap: 6px; }
.mw-scenario { position: relative; display: flex; gap: 10px; align-items: flex-start;
  text-align: left; font: inherit; cursor: pointer; padding: 11px 13px; border-radius: 16px;
  border: 1px solid var(--mw-hair); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); }
.mw-scenario:hover { border-color: var(--mw-edge); }
.mw-scenario.on { border-color: transparent; background: var(--mw-fill); }
.mw-sicon { font-size: 17px; line-height: 1.2; flex: none; color: var(--dsw-alias-label-secondary); }
.mw-scenario.on .mw-sicon { color: var(--dsw-alias-brand-primary); }
.mw-stitle { font-size: 17px; font-weight: 600; }
.mw-ssum { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.mw-tick { position: absolute; top: 8px; right: 10px; font-size: 12px; font-weight: 700;
  color: var(--dsw-alias-brand-primary); }

/* ---- 表单 */
.mw-step { display: flex; align-items: baseline; gap: 6px; font-size: 14px; font-weight: 600;
  margin: 20px 0 8px; }
.mw-step:first-child { margin-top: 0; }
.mw-field { margin-bottom: 14px; }
.mw-label { display: flex; align-items: center; gap: 6px; font-size: 12px;
  color: var(--dsw-alias-label-secondary); margin-bottom: 6px; font-weight: 500; }
.mw-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-top: 4px; }
/* A real checkbox, not a styled div: keyboard, screen readers and the host's
   own form styles all keep working, and accent-color makes it match the brand. */
.mw-switch { display: flex; align-items: center; gap: 8px; min-height: 28px;
  font-size: 12px; color: var(--dsw-alias-label-secondary); cursor: pointer; margin-bottom: 6px; }
.mw-switch input { width: 16px; height: 16px; margin: 0; flex: none; cursor: pointer;
  accent-color: var(--dsw-alias-brand-primary); }
.mw-switch input:disabled { cursor: default; }
.mw-warn { font-size: 12px; color: var(--dsw-alias-state-warn-label); margin-top: 4px; }
.mw-err { font-size: 12px; color: var(--dsw-alias-state-error-primary);
  background: color-mix(in oklab, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1));
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 10px; padding: 8px 10px; margin-bottom: 12px; white-space: pre-wrap; }
.mw-in, .mw-ta, .mw-sel { width: 100%; box-sizing: border-box; font: inherit; font-size: 14px;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--mw-edge); border-radius: 10px; padding: 8px 10px; }
.mw-ta { resize: vertical; min-height: 84px; line-height: 1.6; }
.mw-in:focus, .mw-ta:focus, .mw-sel:focus { border-color: var(--dsw-alias-brand-primary); }
.mw-in:disabled, .mw-ta:disabled, .mw-sel:disabled { color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-2); cursor: not-allowed; }
.mw-row { display: flex; gap: 8px; align-items: center; }
.mw-row > * { min-width: 0; }
.mw-btn { font: inherit; font-size: 14px; cursor: pointer; border-radius: 10px;
  padding: 7px 13px; border: 1px solid var(--mw-hair); min-height: 28px;
  /* inline-flex, not the default inline-block: an <a class="mw-btn"> would
     otherwise sit its label on the first baseline and look off-centre next to
     the real buttons beside it. */
  display: inline-flex; align-items: center; justify-content: center;
  box-sizing: border-box; line-height: 1.25; text-decoration: none;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); white-space: nowrap; }
.mw-btn:hover:not(:disabled) { border-color: var(--mw-edge); }
/* 禁用态不整体降透明度：文字降一档色、底色降一档，保持可读 */
.mw-btn:disabled { cursor: not-allowed; color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-2); border-color: var(--mw-hair); }
.mw-btn.primary { background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary-foreground);
  font-weight: 600; width: 100%; padding: 11px; font-size: 14px; border-radius: 14px; }
.mw-btn.primary:disabled { background: var(--dsw-alias-bg-layer-2); border-color: var(--mw-hair);
  color: var(--dsw-alias-label-secondary); }
.mw-btn.tiny { padding: 4px 9px; font-size: 12px; border-radius: 10px;
  min-height: 28px; min-width: 28px; }
.mw-btn.danger { color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary); }
.mw-btn.dashed { border-style: dashed; width: 100%; padding: 16px; font-size: 14px;
  color: var(--dsw-alias-label-secondary); }
.mw-chips { display: flex; flex-wrap: wrap; gap: 6px; }
/* 选项 chip 的选中态：1.5px 主色描边 + 填充 + ✓ */
.mw-chip { font: inherit; font-size: 12px; cursor: pointer; border-radius: 10px;
  min-height: 28px; padding: 3px 10px; border: 1px solid var(--mw-hair);
  background: transparent; color: var(--dsw-alias-label-secondary); }
.mw-chip:hover:not(:disabled) { color: var(--dsw-alias-label-primary); border-color: var(--mw-edge); }
.mw-chip.on { border: 1.5px solid var(--dsw-alias-brand-primary); background: var(--mw-fill);
  color: var(--dsw-alias-brand-primary); font-weight: 600; }
.mw-note { border: 1px solid var(--mw-hair); border-radius: 12px;
  padding: 9px 11px; background: var(--dsw-alias-bg-layer-2); font-size: 12px;
  color: var(--dsw-alias-label-secondary); margin-top: 8px; }
.mw-note b { color: var(--dsw-alias-label-primary); }

/* ---- 参考图 */
.mw-refs { display: flex; flex-wrap: wrap; gap: 12px; }
.mw-ref { width: 132px; }
.mw-ref .thumb { position: relative; }
.mw-ref img { width: 132px; height: 132px; object-fit: cover; border-radius: 16px;
  border: 1px solid var(--mw-hair); display: block; background: var(--dsw-alias-bg-layer-2); }
.mw-refops { display: flex; gap: 4px; margin-top: 6px; justify-content: center; }
.mw-refrole { width: 100%; margin-top: 6px; font-size: 12px; padding: 6px;
  border-radius: 10px; border: 1px solid var(--mw-edge);
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.mw-addref { width: 132px; height: 132px; padding: 0; font-size: 24px; border-radius: 16px; }
.mw-refadd { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.mw-refadd .mw-btn { flex: 1 1 0; min-width: 120px; }

/* ---- 尺寸摘要（一行） */
.mw-sizeline { display: flex; align-items: center; gap: 8px; width: 100%;
  box-sizing: border-box; font: inherit; font-size: 14px; text-align: left; cursor: pointer;
  padding: 9px 12px; border-radius: 12px; border: 1px solid var(--mw-edge);
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.mw-sizeline:hover { border-color: var(--dsw-alias-brand-primary); }
.mw-sizeline .fill { flex: 1 1 auto; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.mw-sizeline .px { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums;
  white-space: nowrap; }

/* ---- 结果卡（浅色：无描边 + 轻微阴影；深色：1px 发丝线） */
.mw-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }
.mw-card { border: 1px solid transparent; border-radius: 20px; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1); display: flex; flex-direction: column;
  box-shadow: 0 2px 10px var(--mw-shadow); position: relative; }
/* 深色下阴影看不见，改用 1px 发丝线；边框一直占位，切换主题不跳版 */
@media (prefers-color-scheme: dark) {
  .mw-card { box-shadow: none; border-color: var(--mw-hair); }
}
/* 缩略图统一占同一个方框：两栏（我的作品 / 归档箱）共用这一套类。
   4:5 而不是 1:1：这个产品的原图多是竖幅人像 / 产品照，4:5 比正方形少裁
   竖图的上下两头。固定比例 + object-fit: cover 让卡片高度一律相同，横向图
   只裁掉左右窄条；大图查看仍是 contain，一张不裁。 */
.mw-thumb { display: block; position: relative; width: 100%; aspect-ratio: 4 / 5; overflow: hidden;
  background: var(--dsw-alias-bg-layer-2); }
.mw-thumbimg { width: 100%; height: 100%; object-fit: cover; display: block;
  background: var(--dsw-alias-bg-layer-2); }
/* 图坏了也要占住那个方框，否则一排卡里就它矮一截 */
.mw-thumb .mw-imgfallback { position: absolute; inset: 0; min-height: 0; }
.mw-cardbody { padding: 9px 11px 11px; display: flex; flex-direction: column; gap: 6px; }
.mw-meta { font-size: 12px; color: var(--dsw-alias-label-secondary);
  display: flex; flex-wrap: wrap; gap: 8px; }
.mw-cardact { display: flex; gap: 6px; flex-wrap: wrap; }
.mw-imgfallback { display: flex; align-items: center; justify-content: center;
  min-height: 96px; padding: 12px; font-size: 12px; text-align: center;
  color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); }
.mw-thumbbtn { display: block; width: 100%; padding: 0; margin: 0; border: none;
  background: none; cursor: zoom-in; }
.mw-sec { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary);
  margin: 22px 0 10px; display: flex; align-items: center; gap: 8px; }
.mw-sec:first-child { margin-top: 0; }
.mw-empty { color: var(--dsw-alias-label-secondary); font-size: 14px; padding: 40px 20px;
  text-align: center; border: 1px dashed var(--mw-hair); border-radius: 20px; }

/* ---- 右侧两栏：我的作品 / 归档箱。原生 tablist 语义，方向键切换 */
.mw-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--mw-hair); margin-bottom: 14px; }
.mw-tab { position: relative; font: inherit; font-size: 14px; font-weight: 600;
  cursor: pointer; min-height: 44px; padding: 8px 14px; margin-bottom: -1px;
  box-sizing: border-box; background: none; border: none;
  color: var(--dsw-alias-label-secondary); }
.mw-tab:hover { color: var(--dsw-alias-label-primary); }
/* 选中态不只换颜色：下划线是形状，色觉差异与高对比模式下也认得出。
   字号/字重/内边距始终不变，切换页签时标签不跳。 */
.mw-tab[aria-selected='true'] { color: var(--dsw-alias-label-primary); }
.mw-tab[aria-selected='true']::after { content: ''; position: absolute; inset: auto 0 -1px;
  border-block-end: 2px solid var(--dsw-alias-brand-primary); }
.mw-pane { display: block; }
.mw-pane:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 4px; }
/* 归档箱分页：一页 200 张，底部一个「加载更多」。计数行写在网格上方，用户一眼
   看得出「还有多少没显示」，而不是以为弹出的图就是全部。 */
.mw-archcount { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  font-size: 12px; color: var(--dsw-alias-label-secondary); margin-bottom: 10px; }
.mw-archmore { display: flex; justify-content: center; margin-top: 14px; }
.mw-archmore .mw-btn { min-height: 40px; padding: 8px 18px; }
/* 字数：右贴边的一行小字，「快到上限」时换成告警色，不再让人写到被截断才发现。 */
.mw-count { display: flex; justify-content: flex-end; margin-top: 4px;
  font-size: 11px; color: var(--dsw-alias-label-secondary); }
.mw-count.near { color: var(--dsw-alias-state-error-primary); }

/* ---- 批量导出：卡片左上角的勾选框 + 结果区底部的操作条 */
/* 命中区 28px：手机上拇指点得到，勾选框本身按字号缩放 */
.mw-check { position: absolute; inset-block-start: 8px; inset-inline-start: 8px; z-index: 1;
  box-sizing: border-box; width: 28px; height: 28px; padding: 0; display: grid;
  place-items: center; font: inherit; font-size: 16px; line-height: 1; cursor: pointer;
  border-radius: 999px; border: 1px solid var(--mw-edge);
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-brand-primary); }
.mw-check[aria-checked='true'] { background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-layer-1); }
.mw-check:disabled { cursor: not-allowed; opacity: .5; }
/* 勾选模式下点缩略图是选中，不是放大 */
.mw-picking .mw-thumbbtn { cursor: pointer; }
/* 吸在结果区底部：列表再长，「导出 PDF」也不用翻回去找 */
.mw-batchbar { position: sticky; bottom: 0; z-index: 5; margin-top: 22px;
  padding: 10px 12px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--mw-edge);
  border-radius: 16px; box-shadow: 0 8px 24px var(--mw-shadow); }
.mw-batchbar .mw-batchcount { font-size: 12px; font-weight: 600; white-space: nowrap; }
.mw-batchbar .mw-hint { margin-top: 0; }
.mw-batchbar .mw-btn.primary { margin-left: auto; }
.mw-seg { display: inline-flex; border: 1px solid var(--mw-edge); border-radius: 10px;
  overflow: hidden; }
.mw-segbtn { font: inherit; font-size: 12px; cursor: pointer; padding: 5px 9px;
  min-height: 28px; border: none; background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary); }
.mw-segbtn[aria-pressed='true'] { background: var(--mw-fill); color: var(--dsw-alias-label-primary);
  font-weight: 600; }
.mw-segbtn:disabled { cursor: not-allowed; opacity: .5; }
/* 操作条占住底部时，提示条抬高一层，免得盖住「导出 PDF」 */
.mw-root.mw-batch .mw-toasts { bottom: 84px; }

/* ---- 任务：进行中 + 最近记录 */
.mw-job { display: flex; align-items: flex-start; gap: 10px; font-size: 14px;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--mw-hair);
  border-radius: 16px; padding: 10px 13px; margin-bottom: 8px; }
.mw-job .grow { flex: 1 1 auto; min-width: 0; }
.mw-jobnote { font-size: 12px; color: var(--dsw-alias-label-secondary); overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; }
.mw-progress { display: block; width: 100%; height: 6px; margin-top: 6px;
  accent-color: var(--dsw-alias-brand-primary); }
.mw-jobsrow { display: flex; align-items: center; gap: 8px; font-size: 12px;
  color: var(--dsw-alias-label-secondary); padding: 7px 0;
  border-bottom: 1px solid var(--mw-hair); }
.mw-jobsrow:last-child { border-bottom: none; }
.mw-jobsrow .grow { flex: 1 1 auto; min-width: 0; }
.mw-stat { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
  white-space: nowrap; }
.mw-stat.ok { color: var(--dsw-alias-state-success-primary); }
.mw-stat.bad { color: var(--dsw-alias-state-error-primary); }
/* 服务标签：任务卡、记录行、作品卡共用同一个短标签（H3 / Qwen）。
   字号比正文小一号、不加粗——它是注释，不是主角。 */
.mw-svc { display: inline-block; font-size: 11px; font-weight: 600; line-height: 1.5;
  padding: 0 6px; margin-right: 6px; border-radius: 6px;
  border: 1px solid var(--mw-hair); color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-1); white-space: nowrap; }
/* 待取回：不是失败也不是成功，用警告色免得被当成"已经没了" */
.mw-stat.warn { color: var(--dsw-alias-state-warn-primary);
  background: color-mix(in oklab, var(--dsw-alias-state-warn-primary) 14%, var(--dsw-alias-bg-layer-1)); }
.mw-spin { width: 12px; height: 12px; border-radius: 50%; flex: none;
  border: 2px solid var(--mw-edge);
  border-top-color: var(--dsw-alias-brand-primary); animation: mw-spin .8s linear infinite; }
@keyframes mw-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .mw-spin { animation: none; } }

/* ---- 杂项 */
.mw-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.mw-path { font-size: 12px; color: var(--dsw-alias-label-secondary); word-break: break-all; }
.mw-disclosure { font: inherit; font-size: 12px; cursor: pointer; background: none;
  border: none; padding: 2px 0; min-height: 28px; color: var(--dsw-alias-label-secondary);
  text-decoration: underline; }
.mw-code { font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-word;
  background: var(--dsw-alias-bg-layer-2); border-radius: 12px; padding: 8px 10px;
  margin-top: 6px; color: var(--dsw-alias-label-secondary); }
.mw-fav { display: flex; flex-direction: column; gap: 6px; }
.mw-favrow { display: flex; align-items: flex-start; gap: 6px; }
.mw-favrow .mw-sel { flex: 1 1 auto; min-width: 0; }
/* 管理常用提示词：顶部两份清单（文生图 / 改图），左边是这一份的名字列表，
   右边编辑选中的那条。分栏靠**一块低一档的底色**，不靠两条边线叠着；
   整块只有一处要用重色：右栏那颗保存。按钮再多一颗同样的实心底，
   在深色主题里就是两块白板叠在一起。 */
/* 分栏只有一处尺寸来源：网格行。浮层高度由 .mw-favshell 定死，
   两栏在这个高度里各占一列、各自内部滚，整块不再跟着内容长高。 */
/* 左右留出 20px 的呼吸位：不给的话，左栏那块底色和右栏的正文框会直接贴着
   浮层的边，看着像内容溢出去了。头部和底部用的是同一档内边距。 */
.mw-favsplit { box-sizing: border-box; display: grid;
  grid-template-columns: minmax(0, 232px) minmax(0, 1fr);
  align-items: stretch; gap: 14px; min-height: 0; padding: 0 24px; }
/* box-sizing 必须写：插件里没有全局 border-box，左栏那 8px 内边距会把 232px 的
   列撑成 248px，右栏跟着往外挤，最后正文和保存键一起被浮层右边裁掉。 */
.mw-favlist, .mw-favedit { box-sizing: border-box; min-width: 0; min-height: 0;
  display: flex; flex-direction: column; gap: 8px; }
/* 上内边距比左右大一档：第一颗「＋ 新增一条」贴着圆角太近，看着像被切过。 */
.mw-favlist { padding: 14px 10px 10px; gap: 8px; border-radius: 14px;
  background: var(--mw-surface-2); }
/* 清单页签：文生图 N/10 · 改图 N/10。选中不只靠颜色：实心底 + 一道品牌色底线。 */
.mw-favmodes { display: flex; gap: 2px; padding: 3px; border-radius: 11px;
  background: var(--mw-surface-2); }
.mw-favmode { position: relative; font: inherit; font-size: 12.5px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
  border: 1px solid transparent; border-radius: 9px; background: none;
  color: var(--dsw-alias-label-secondary); white-space: nowrap; min-height: 28px; }
.mw-favmode:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
.mw-favmode.on { background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  border-color: var(--mw-hair);
  box-shadow: inset 0 -2px 0 var(--dsw-alias-brand-primary); }
.mw-favmode:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.mw-favmode:disabled { cursor: not-allowed; opacity: .6; }
.mw-favmodecount { font-size: 11px; color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums; }
/* 「＋ 新增一条」是一整行**动作**，不做成列表里的一行：
   和条目同款时，分不清哪个是"再加一条"、哪个是已有的那条。
   颜色压低一档：它在左栏顶部，不需要和保存按钮抢注意力。 */
.mw-favhead { flex: none; }
.mw-favadd { width: 100%; display: inline-flex; align-items: center; justify-content: center;
  gap: 6px; font: inherit; font-size: 12.5px; font-weight: 600; line-height: 1;
  cursor: pointer; padding: 7px 10px; border-radius: 9px;
  border: 1px dashed var(--mw-edge); background: none;
  color: var(--dsw-alias-label-secondary); }
.mw-favadd:hover:not(:disabled) { color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-brand-primary);
  background: var(--mw-surface-3); }
.mw-favadd:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.mw-favadd:disabled { cursor: not-allowed; border-style: solid; border-color: var(--mw-hair);
  color: var(--dsw-alias-label-secondary); opacity: .6; }
.mw-favaddicon { font-size: 12px; line-height: 1; }
/* 列表自己滚，不把整个浮层撑长；给滚动条留好位置，免得它一出现就挤窄一列。
   position: relative 是拖拽要的：落点按条目的 offsetTop 算，容器得是它们的参照物。 */
/* 列表吃掉左栏剩下的高度、自己滚；不写死 max-block-size——写死之后条目一多
   就只剩半行露在外面，看着像被下面那行提示压住了。 */
.mw-favitems { list-style: none; margin: 0; padding: 0 2px 2px 0; display: flex;
  flex-direction: column; gap: 2px; flex: 1 1 auto; min-height: 0;
  overflow-y: auto; overscroll-behavior: contain;
  scrollbar-gutter: stable; position: relative;
  /* 列表底部淡出：条目多的时候最后一条会被切一半，淡出去比硬切像话 */
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 14px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 14px), transparent); }
/* 一条 = 拖拽把手 + 名字 + 一行两枚版本标签，行高统一。
   整条都按住能拖，但手势只从把手上开始，条目里"点一下选中"和"按住拖动"才不抢。
   平时**没有描边**：八条各框一圈，整块看起来像八个输入框。 */
.mw-favitem { display: flex; align-items: stretch; gap: 0; box-sizing: border-box;
  min-block-size: 50px; border-radius: 9px; border: 1px solid transparent;
  border-inline-start: 3px solid transparent; background: none;
  color: var(--dsw-alias-label-primary); transition: translate 160ms ease; }
.mw-favitem:hover:not(.current) { background: var(--mw-surface-3); }
.mw-favwrap { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column;
  justify-content: center; gap: 1px; padding: 6px 8px 6px 0; }
.mw-favlabel { font: inherit; font-size: 13.5px; line-height: 1.35; text-align: start;
  cursor: pointer; background: none; border: none; color: inherit; padding: 0; min-width: 0; }
.mw-favlabel:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: -2px; }
/* 名字只占一行，超出省略；全文在 title 里 */
.mw-favrowtitle { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 这条有哪几版：写了的那版一块淡底，没写的只留「未设」两个字——
   带框的小胶囊八条摆下来，比名字还显眼。 */
.mw-favchips { display: flex; align-items: center; gap: 4px; }
.mw-favchip { font-size: 11px; line-height: 1.6; padding: 0 5px; border-radius: 5px;
  border: none; background: none; color: var(--dsw-alias-label-secondary);
  white-space: nowrap; }
.mw-favchip.on { background: var(--mw-surface-3); color: var(--dsw-alias-label-primary);
  font-weight: 600; }
/* 选中＝左边色条＋填充＋加粗，不靠颜色单独区分 */
.mw-favitem.current { border-color: transparent;
  border-inline-start-color: var(--dsw-alias-brand-primary); background: var(--mw-fill); }
.mw-favitem.current .mw-favlabel { font-weight: 600; }
/* 拖拽把手：只在这个小把手上接管触摸手势（touch-action: none），
   条目和列表照样能滚——整条禁用会把手机上的列表滚动锁死。 */
.mw-favdrag { flex: none; display: grid; place-items: center; width: 20px; padding: 0;
  border: none; border-radius: 6px; background: none; font: inherit; font-size: 12px;
  line-height: 1; color: var(--dsw-alias-label-secondary);
  cursor: grab; touch-action: none;
  -webkit-user-select: none; user-select: none; }
.mw-favdrag:hover { color: var(--dsw-alias-label-primary);
  background: var(--mw-surface-3); }
.mw-favdrag:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px; }
/* 拖起来的那条留在原位、跟手抬起来：抬高、轻微放大、加影子，且不吃指针（免得挡住落点）。 */
.mw-favitem.dragging { transition: none; position: relative; z-index: 2;
  pointer-events: none; scale: 1.02; box-shadow: 0 10px 24px var(--mw-shadow);
  opacity: .94; }
/* 松手后滑回自己位置的那 160ms，在"少动效"的偏好下直接跳过 */
@media (prefers-reduced-motion: reduce) {
  .mw-favitem { transition: none; }
}
/* 拖动期间整块用"抓住"的手势光标：指针离开把手以后靠这个告诉人还在拖；
   顺便关掉文字选中，免得拖过别的条目时把它们的名字刷成蓝底。 */
.mw-favlist.dragging, .mw-favlist.dragging * { cursor: grabbing; }
.mw-favlist.dragging { -webkit-user-select: none; user-select: none; }
/* 落点标记：一条线 + 一个圆点。固定定位（跟着视口走）、不参与布局、不吃点击，
   所以拖动时条目一个都不挪，只有这条线在动。 */
.mw-favitems[data-drop]::before, .mw-favitems[data-drop]::after {
  content: ''; position: fixed; pointer-events: none; z-index: 3;
  background: var(--dsw-alias-brand-primary); }
.mw-favitems[data-drop]::after { left: var(--drop-x, 0px); top: var(--drop-y, 0px);
  width: var(--drop-w, 0px); height: 2px; border-radius: 2px; translate: 0 -1px; }
.mw-favitems[data-drop]::before { left: var(--drop-x, 0px); top: var(--drop-y, 0px);
  width: 8px; height: 8px; margin: -4px 0 0 -4px; border-radius: 50%; }
/* 播报区：只在读屏器里存在，眼睛看不见（不能 display:none，那样就不播了） */
.mw-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
/* 这一份清单一条都没有：只留一句话，不假装有东西可点 */
.mw-favempty { flex: 1 1 auto; padding: 10px 4px; font-size: 12px; line-height: 1.5;
  color: var(--dsw-alias-label-secondary); text-align: center; }
.mw-favmove { display: flex; gap: 6px; flex: none; }
.mw-favmove .mw-btn { flex: 1 1 auto; }
/* ---- 右栏 */
.mw-favedit { gap: 8px; }
.mw-favedithead { flex: none; display: flex; align-items: center; gap: 8px; }
/* 名字输入直接当标题：大字、平时无边框、聚焦才出描边 */
.mw-favname { flex: 1 1 auto; min-width: 0; font: inherit; font-size: 18px; font-weight: 600;
  color: var(--dsw-alias-label-primary); background: none; border: 1px solid transparent;
  border-radius: 9px; padding: 3px 8px; margin-inline-start: -8px; }
.mw-favname:hover { border-color: var(--mw-hair); }
.mw-favname:focus { border-color: var(--dsw-alias-brand-primary);
  background: var(--mw-surface-2); }
.mw-favnamecount { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums; }
.mw-favvers { flex: none; display: flex; gap: 2px; border-bottom: 1px solid var(--mw-hair); }
.mw-favver { position: relative; font: inherit; font-size: 12.5px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px 8px;
  border: none; border-radius: 8px 8px 0 0; background: none;
  color: var(--dsw-alias-label-secondary); min-height: 30px; }
.mw-favver:hover:not(:disabled) { color: var(--dsw-alias-label-primary);
  background: var(--mw-surface-2); }
.mw-favver.on { color: var(--dsw-alias-label-primary); }
.mw-favver.on::after { content: ''; position: absolute; inset: auto 0 -1px;
  border-block-end: 2px solid var(--dsw-alias-brand-primary); }
.mw-favver:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: -2px; }
.mw-favvermeta { font-size: 11px; color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums; }
/* 未保存的小圆点：装饰，具体哪一版由底部状态行念出来 */
.mw-favdot { width: 6px; height: 6px; border-radius: 50%; display: inline-block;
  background: var(--dsw-alias-brand-primary); }
/* 正文占满右栏剩下的高度，它是这一栏里唯一可滚的地方 */
.mw-favpanel { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 6px; }
.mw-favbody { box-sizing: border-box; flex: 1 1 auto; min-height: 140px; width: 100%; resize: none;
  font: inherit; font-size: 13.5px; line-height: 1.75; color: var(--dsw-alias-label-primary);
  background: var(--mw-surface-2); border: 1px solid var(--mw-hair);
  border-radius: 12px; padding: 10px 12px; }
.mw-favbody:focus { border-color: var(--dsw-alias-brand-primary); outline: none;
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--dsw-alias-brand-primary) 22%, transparent); }
/* 没维护的那一版也是同一个框，只是空着：虚线 + 更淡的底，别让空框看着像能点 */
.mw-favbody:placeholder-shown { background: none; border-style: dashed; }
.mw-favverfoot { flex: none; display: flex; align-items: center; gap: 10px;
  margin-top: 2px; }
.mw-favtextcount { margin-inline-start: auto; font-size: 11px;
  color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
/* 文字按钮（删除这一版 / 删除这条）：小字、无框，点下去不至于误触 */
.mw-favlink { font: inherit; font-size: 11.5px; cursor: pointer; background: none;
  border: 1px solid transparent; border-radius: 7px; padding: 3px 7px; min-height: 24px;
  color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.mw-favlink:hover:not(:disabled) { background: var(--mw-surface-3);
  color: var(--dsw-alias-label-primary); }
.mw-favlink.danger { color: var(--dsw-alias-state-error-primary); }
.mw-favlink.danger:hover:not(:disabled) {
  background: color-mix(in oklab, var(--dsw-alias-state-error-primary) 12%, transparent); }
.mw-favlink:disabled { cursor: default; color: var(--dsw-alias-label-secondary); opacity: .55; }
/* 保存固定在右栏底部；删除这条是左下角的文字按钮，和保存分开 */
/* 这里不再画一条分隔线：下面还有一条底部状态行，两根线贴在一起显得碎。
   靠间距分组，只让最下面那条线把「操作」和「完成」分开。 */
/* 下内边距留够：保存键下面紧接着就是底部分隔线，贴太近像粘在一起。 */
.mw-faveditops { flex: none; margin-top: auto; display: flex; align-items: center;
  gap: 12px; padding: 12px 0 16px; }
.mw-faveditops .mw-favlink { margin-inline-end: auto; flex: none; }
/* 保存只有一颗，且不铺满整行：铺满之后它会和底部的「完成」叠成两条白板 */
/* .mw-btn.primary 默认是「整行通栏 + 大圆角」的发车主按钮；这里要的是一颗
   普通尺寸的保存键，所以把宽度和圆角按回来，否则它会撑出右栏、压到底部。 */
.mw-faveditops .mw-btn.primary { width: auto; flex: none; min-width: 108px;
  padding: 7px 18px; border-radius: 10px; font-size: 13.5px; }
.mw-favopsnote { font-size: 12px; color: var(--dsw-alias-label-secondary);
  margin-inline-end: auto; }
/* 这一份清单空着 / 还没选中条目时的右栏 */
.mw-favemptypane { flex: 1 1 auto; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px; text-align: center;
  padding: 24px 16px; color: var(--dsw-alias-label-secondary); }
.mw-favemptypane strong { color: var(--dsw-alias-label-primary); font-size: 15px; }
.mw-favemptypane p { margin: 0; font-size: 12.5px; max-width: 40ch; }
/* 浮层骨架：头部（标题 + 两份清单页签 + 关闭）、两栏、底部一条状态行 */
/* 头部 / 两栏 / 底部三行，只有中间那行伸缩：整块高度是定值，
   里面的列再各自滚，浮层永远不会高过窗口。 */
.mw-favshell { box-sizing: border-box; display: grid; grid-template-rows: auto minmax(0, 1fr) auto;
  min-height: 0; height: 100%; }
.mw-favheadbar { padding: 18px 24px 12px; border-bottom: 1px solid var(--mw-hair);
  gap: 12px; }
.mw-favheadbar .mw-dlgtitle { font-size: 18px; letter-spacing: 0; }
.mw-favheadbar .mw-favmodes { margin-inline-start: auto; }
/* 关闭：字号小、没有描边。真正的主出口是底部那颗「完成」。 */
.mw-favclose { border-color: transparent !important; background: none !important;
  color: var(--dsw-alias-label-secondary) !important; }
.mw-favclose:hover { color: var(--dsw-alias-label-primary) !important;
  background: var(--mw-surface-3) !important; }
.mw-favtop { padding: 0 24px 6px; }
.mw-favfoot { align-items: center; gap: 12px; border-top: 1px solid var(--mw-hair);
  padding: 12px 24px 14px; }
/* 完成是次要按钮：尺寸随内容、靠右，不和保存抢 */
.mw-dlgfoot.mw-favfoot .mw-btn { flex: none; width: auto; min-width: 84px;
  padding: 7px 18px; border-radius: 10px; }
.mw-favstatus { flex: 1 1 auto; min-width: 0; font-size: 12px; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; color: var(--dsw-alias-label-secondary); }
/* 常用提示词存成**当前服务的版本**：一句说明，紧贴在保存按钮上面。 */
.mw-favsavenote { margin-top: 6px; font-size: 12px; line-height: 1.5;
  color: var(--dsw-alias-label-secondary); }
/* ---- 提示条 */
.mw-toasts { position: absolute; left: 20px; right: 20px; bottom: 16px; display: flex;
  flex-direction: column; gap: 8px; pointer-events: none; z-index: 6; }
.mw-toast { pointer-events: auto; display: flex; align-items: flex-start; gap: 10px;
  padding: 10px 12px; border-radius: 16px; font-size: 12px;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--mw-edge);
  box-shadow: 0 10px 28px var(--mw-shadow); }
.mw-toast.bad { border-color: var(--dsw-alias-state-error-primary);
  background: color-mix(in oklab, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1)); }
.mw-toast .grow { flex: 1 1 auto; min-width: 0; word-break: break-word; }

/* ---- 原生 <dialog>：焦点、Esc、背景交给浏览器；只在 [open] 时改 display */
.mw-dlg { border: none; padding: 0; margin: auto; width: 100%;
  max-width: min(560px, calc(100vw - 32px)); max-height: min(84vh, 880px);
  border-radius: 28px; background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); font-size: 14px;
  box-shadow: 0 24px 60px color-mix(in oklab, var(--dsw-alias-label-primary) 28%, transparent); }
.mw-dlg[open] { display: flex; flex-direction: column; }
/* 左右分栏的浮层（管理常用提示词）比一般浮层宽一点，窄屏仍旧收进可视区 */
/* 分栏浮层：定死高度、由内部分区滚动。只给 max-height 的话，内容一多整块
   就跟到窗口外去，底部那两行永远在屏幕下方看不见的地方。 */
/* 居中摆放（和其他浮层一致），高度封顶。两件事必须同时成立：
   ① 整块不超过可视区，否则浏览器会把 dialog 当成滚动容器、一聚焦就把它滚上去，
      标题被推出圆角外面；② 子元素不许画到圆角外面，所以裁掉溢出。 */
.mw-dlg.wide { max-width: min(860px, calc(100vw - 48px));
  height: min(720px, calc(100dvh - 40px)); max-height: calc(100dvh - 40px);
  margin: auto; overflow: hidden; }
.mw-dlg::backdrop { background: color-mix(in oklab, Canvas 72%, transparent);
  overflow: hidden; overscroll-behavior: contain; }
.mw-dlg:modal { overscroll-behavior: contain; }
.mw-dlghead { flex: none; display: flex; align-items: center; gap: 10px; padding: 16px 20px 8px; }
.mw-dlgtitle { font-size: 24px; font-weight: 600; margin: 0; }
.mw-dlgbody { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 20px 16px; }
.mw-dlgfoot { flex: none; display: flex; gap: 8px; padding: 12px 20px 18px;
  border-top: 1px solid var(--mw-hair); }
.mw-dlgfoot .mw-btn { flex: 1 1 auto; }
/* 底部弹层（尺寸选择器） */
.mw-sheet { position: fixed; inset: auto 0 0 0; margin: 0; width: 100%; max-width: none;
  max-height: 82vh; border: none; padding: 0; border-radius: 28px 28px 0 0;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font-size: 14px;
  box-shadow: 0 -18px 48px color-mix(in oklab, var(--dsw-alias-label-primary) 24%, transparent); }
.mw-sheet[open] { display: flex; flex-direction: column; }
.mw-sheet:modal { overscroll-behavior: contain; }
.mw-sheetgrab { flex: none; width: 40px; height: 4px; border-radius: 999px;
  margin: 10px auto 0; background: var(--mw-edge); }

/* ---- 看图器：唯一固定深色的地方。系统色，不跟随宿主主题，不写色值。
   画廊：大图区（并排对比 / 滑动对比 / 只看结果）+ 下方一条可横向滑动的缩略图带；
   动作竖排贴在右侧。右轨是半透明底、绝对定位、垂直居中，高度封顶在可视区内，
   大图区留出同样宽的右内边距，所以永远压不到图，首尾也裁不到。 */
.mw-viewer { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none;
  max-height: none; margin: 0; padding: 0; border: none; color-scheme: dark;
  background: Canvas; color: CanvasText; font-size: 14px; }
.mw-viewer[open] { display: flex; flex-direction: column; }
.mw-viewer::backdrop { background: Canvas; overflow: hidden; overscroll-behavior: contain; }
.mw-viewer:modal { overscroll-behavior: contain; }
.mw-viewerbody { position: relative; flex: 1 1 auto; min-height: 0;
  display: flex; flex-direction: column; }
/* 右边 140px 是给竖排工具栏让出来的：工具条贴着右边，图永远落在它左边 */
.mw-stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  padding: 12px 140px 12px 16px; touch-action: none; cursor: grab; }
.mw-stage.dragging { cursor: grabbing; }
.mw-stage.actual { overflow: auto; }
.mw-zoom { width: 100%; height: 100%; display: flex; align-items: center;
  justify-content: center; transform-origin: center center; }
.mw-zoom > * { max-width: 100%; max-height: 100%; }
.mw-viewerimg { max-width: 100%; max-height: 100%; object-fit: contain; display: block;
  border-radius: 12px; user-select: none; -webkit-user-drag: none; }
.mw-viewerimg.actual { max-width: none; max-height: none; border-radius: 0; }
.mw-stage .mw-imgfallback { background: color-mix(in oklab, CanvasText 8%, Canvas);
  color: GrayText; border-radius: 12px; min-height: 160px; min-width: 240px; }
/* 缩略图带：横向一条，不换行；窄屏可左右滑。右内边距同样让开工具栏。 */
.mw-strip { flex: none; display: flex; align-items: center; gap: 8px;
  padding: 8px 140px 12px 16px; overflow-x: auto; overflow-y: hidden;
  overscroll-behavior-x: contain; scroll-snap-type: x proximity;
  scrollbar-width: thin; -webkit-overflow-scrolling: touch; }
.mw-vthumb { position: relative; flex: 0 0 auto; width: 64px; height: 64px; padding: 0; cursor: pointer;
  box-sizing: border-box; border: 2px solid transparent; border-radius: 10px;
  overflow: hidden; background: ButtonFace; scroll-snap-align: center; }
.mw-vthumb[aria-current='true'] { border-color: CanvasText; }
.mw-vthumb:focus-visible { outline: 2px solid CanvasText; outline-offset: 2px; }
.mw-vthumb img { width: 100%; height: 100%; object-fit: cover; display: block;
  user-select: none; -webkit-user-drag: none; }
.mw-vthumb .mw-imgfallback { position: absolute; inset: 0; min-height: 0; font-size: 10px; }
/* 工具条：绝对定位贴右侧，竖向一列；半透明底，图从下面经过也看得见。 */
.mw-viewerbar { position: absolute; inset-inline-end: 12px; z-index: 3;
  display: flex; flex-direction: column; align-items: stretch; gap: 6px;
  /* 一圈 8px：上下留白与左右一致，居中才真是视觉居中 */
  width: 120px; box-sizing: border-box; padding: 8px;
  border: 1px solid color-mix(in oklab, CanvasText 22%, Canvas);
  border-radius: 16px; background: color-mix(in oklab, Canvas 82%, transparent);
  overflow-y: auto; overscroll-behavior: contain; -webkit-app-region: no-drag; }
/* 垂直居中 + 高度封顶：绝对定位又不写固定高度，就必须自己把上下沿收住——
   只用 top/bottom 拉伸（旧写法）时内容一多就顶出可视区，最上面的页码被切掉。
   这里 top 50% 再回拉一半，高度封顶「可视区 - 32px」，上下各留 16px。 */
.mw-vrail-center { inset-block-start: 50%; transform: translateY(-50%);
  max-height: calc(100% - 32px); }
/* 页码/张数：右轨的第一件事，贴在轨道顶部。滚动时也钉在顶上，
   而且滚动内容从它下面经过，所以「第 3 / 6 张」永远完整可读。
   不写 nowrap、不写 ellipsis：张数多到一行放不下时换行，而不是被切掉。 */
.mw-vpage { position: sticky; inset-block-start: 0; z-index: 2; flex: none;
  display: flex; align-items: center; justify-content: center;
  padding: 2px 4px 6px; font-size: 11px; line-height: 1.3; text-align: center;
  color: CanvasText; font-variant-numeric: tabular-nums;
  background: color-mix(in oklab, Canvas 88%, transparent); border-radius: 8px; }
.mw-vpageshort { display: none; }
.mw-vbtn { font: inherit; font-size: 12px; cursor: pointer; min-height: 28px; min-width: 28px;
  box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
  padding: 4px 10px; border-radius: 10px; white-space: nowrap; background: ButtonFace;
  color: ButtonText; border: 1px solid color-mix(in oklab, CanvasText 30%, Canvas); }
.mw-vbtn:hover { border-color: color-mix(in oklab, CanvasText 60%, Canvas); }
.mw-vbtn:disabled { color: GrayText;
  border-color: color-mix(in oklab, CanvasText 15%, Canvas); }
.mw-viewer :is(button, a):focus-visible { outline: 2px solid CanvasText; outline-offset: 2px; }
.mw-zoomgroup { display: flex; align-items: center; gap: 4px; }
.mw-zoomgroup .mw-vbtn { min-width: 28px; padding: 4px 6px; }
.mw-zoomval { flex: 1 1 auto; min-width: 0; font-size: 11px; color: GrayText;
  text-align: center; font-variant-numeric: tabular-nums; }
/* 这张图能做的动作竖排在右轨里，不藏在菜单里：下载、实际像素、归档、删除。 */
.mw-vgroup { display: flex; flex-direction: column; gap: 6px; }
.mw-vgroup .mw-vbtn { width: 100%; }
.mw-viewer a.mw-vbtn { display: inline-flex; align-items: center; text-decoration: none; }
.mw-vbtn.danger { color: #ff9c9c;
  border-color: color-mix(in oklab, #ff9c9c 55%, Canvas); }
.mw-vbtn.danger:hover { border-color: #ff9c9c; }
.mw-viewerhint { font-size: 11px; line-height: 1.4; color: GrayText; }
/* 三种显示方式（并排对比 / 滑动对比 / 只看结果）是同一组单选：容器带 role="group"，
   每颗按钮带 aria-pressed。选中态从 ARIA 属性来，样式再叠一层填充 + 内描边 + 加粗，
   所以黑白打印、色弱、强制配色下都分得出选中，不只靠颜色。 */
.mw-vcmpgroup { display: flex; flex-direction: column; gap: 6px; }
.mw-vcmpgroup .mw-vbtn { width: 100%; }
.mw-vbtn.on, .mw-vbtn[aria-pressed='true'] {
  background: color-mix(in oklab, CanvasText 18%, Canvas);
  border-color: color-mix(in oklab, CanvasText 62%, Canvas);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, CanvasText 45%, Canvas);
  font-weight: 600; }
/* 没有原图时替代对比按钮的那句话：说清楚为什么不能对比，而不是留个灰按钮。 */
.mw-vnoRef { flex: none; font-size: 11px; line-height: 1.4; color: GrayText;
  text-align: center; overflow-wrap: break-word; }
/* 并排对比：参考图与结果各占一列、等宽，图都 contain，谁也不会被裁。
   放大/平移只作用在照片自己身上，栏框是一扇固定大小的窗：画幅不被撑大，
   超出的部分裁在栏内，不会压到隔壁那一栏；两栏共用同一份变换，放大的是同一处。 */
.mw-cmprow { display: flex; gap: 12px; width: 100%; height: 100%; min-height: 0; }
.mw-cmpcol { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column;
  min-height: 0; }
.mw-cmpcol .mw-zoom { flex: 1 1 auto; min-height: 0; height: auto; overflow: hidden; }
.mw-cmpcap { flex: none; padding-top: 6px; font-size: 12px; color: GrayText;
  text-align: center; }
/* 滑动对比：两层必须落在**同一个矩形**里，否则两张图各算各的比例，
   一分就错位。矩形由结果图的尺寸在 JS 里算好（见 wipeBox），两层都用
   cover 填满它，比例不同时被裁的是参考图，不是对齐。 */
.mw-wipebox { position: relative; width: 100%; height: 100%; }
.mw-wipebox img { position: absolute; inset: 0; width: 100%; height: 100%;
  object-fit: cover; user-select: none; -webkit-user-drag: none; border-radius: 12px; }
/* 参考图读不出来时留下的是提示节点，它必须留在矩形里，不能把盒子撑高。 */
.mw-wipebox .mw-imgfallback { position: absolute; inset: 0; min-width: 0; min-height: 0;
  font-size: 12px; text-align: center; }
.mw-wipeover { position: absolute; inset: 0; display: block; overflow: hidden; }
/* 分界线画在照片上（不是图片下面的一条滑块） */
.mw-divider { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; padding: 0;
  border: none; background: color-mix(in oklab, CanvasText 92%, Canvas); cursor: ew-resize;
  /* 白线压在白背景上会消失，所以加一圈深色描边，任何底色上都看得见 */
  box-shadow: 0 0 0 1px color-mix(in oklab, Canvas 70%, transparent); }
.mw-divider::after { content: ""; position: absolute; top: 50%; left: 50%; width: 26px;
  height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; border: 2px solid Canvas;
  background: color-mix(in oklab, CanvasText 92%, Canvas); }
.mw-divider:focus-visible { outline: 2px solid CanvasText; outline-offset: 3px; }
/* 右轨只在窄屏折成图标：文字标签留给读屏，图形给眼睛；按钮上另有 title。 */
.mw-vglyph { display: none; }
.mw-vglyph::before { content: attr(data-glyph); font-size: 16px; line-height: 1; }
@media (max-width: 640px) {
  .mw-stage { padding: 8px 84px 8px 8px; }
  .mw-strip { padding: 6px 8px 10px; margin-inline-end: 84px; gap: 6px; }
  .mw-vthumb { width: 52px; height: 52px; }
  .mw-viewerbar { width: auto; inset-inline-end: 6px; padding: 4px; gap: 4px;
    max-height: calc(100% - 16px); }
  .mw-viewerbar .mw-vbtn { width: 36px; min-width: 36px; min-height: 36px;
    height: 36px; padding: 0; font-size: 14px; }
  .mw-viewerbar .mw-zoomgroup .mw-vbtn { width: 28px; min-width: 28px; }
  .mw-zoomgroup .mw-zoomval, .mw-viewerhint { display: none; }
  /* 窄屏：对比按钮折成图标（title 里有全文），页码不许藏，缩成「3 / 6」。 */
  .mw-vpage { font-size: 11px; padding: 0 0 4px; }
  .mw-vpagefull { display: none; }
  .mw-vpageshort { display: inline; }
  /* 并排对比在窄屏竖着放：一列参考图、一列结果，图的宽度才是可用的。 */
  .mw-cmprow { flex-direction: column; gap: 6px; }
  .mw-cmpcap { padding-top: 2px; font-size: 11px; }
  .mw-vlabel { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
    overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
  .mw-vglyph { display: inline; }
  .mw-vglyph::before { font-size: 11px; }
}

/* 管理常用提示词在窄屏：一列，列表在上、编辑在下，仍然先选后改。
   和上面看图器的 640 断点分开写：它是看图器那一屏的规则，这里是管理浮层的。 */
/* 窄了：名单在上、编辑在下。名单给固定的三成高度（够看清三条），
   编辑区自己滚——不定死的话，右栏那几行按钮会被挤到浮层外面叠在一起。 */
@media (max-width: 640px) {
  /* 窄了：名单在上（三成八、约三条）、编辑在下；整块占到九成二窗口高，
     编辑区自己滚。手机上一屏就是全部，不靠页面滚动。 */
  .mw-dlg.wide { height: min(92dvh, 760px); }
  .mw-favsplit { grid-template-columns: 1fr;
    grid-template-rows: minmax(0, 38%) minmax(0, 1fr); gap: 8px; }
  .mw-favheadbar { flex-wrap: wrap; padding-bottom: 8px; }
  .mw-favheadbar .mw-favmodes { margin-inline-start: 0; order: 3; width: 100%; }
  .mw-favlist { padding: 6px; }
  .mw-favlist .mw-hint { display: none; }
  .mw-favedit { overflow-y: auto; overscroll-behavior: contain; }
  .mw-favpanel { flex: 1 0 auto; min-height: 132px; }
  .mw-favbody { min-height: 110px; }
  .mw-favemptypane { padding: 16px 12px; }
}

@media (max-width: 900px) {
  /* Stacked into one column, the page scrolls as a whole — so the button pins
     itself with sticky rather than by clipping the fields to a fixed height.
     scroll-padding-bottom keeps a control that gets scrolled into view from
     landing underneath that pinned row. */
  .mw-body { flex-direction: column; overflow-y: auto; scroll-padding-bottom: 112px; }
  .mw-controls { width: 100%; border-right: none; overflow: visible; }
  .mw-fields { overflow: visible; }
  .mw-footer { position: sticky; bottom: 0; z-index: 1; }
  .mw-right { min-height: 70vh; }
}
`

    /**
     * Styles for the frame-wide notice, kept **out** of the panel's stylesheet.
     *
     * The panel renders `CSS` from inside its own root, so those rules leave the
     * document with the panel — and the notice exists precisely when the panel is
     * gone. Without these rules the toast renders as loose text, and the hidden
     * live region becomes visible text that also swallows clicks across the top
     * of the window. `apply` installs this once for the plugin's lifetime.
     */
    const NOTICE_CSS = `
/* 外层铺满整框但不吃点击：只有提示本身接住指针，绝不挡住下面的界面。 */
.gl-notices.gl-notices { position: absolute; inset: 0; pointer-events: none; z-index: 1; }
        /* 右下角、抬高到输入框之上：那里不压发送按钮，也比左上更容易被余光看到。 */
.gl-toasts { position: absolute; inset-block-end: 96px; inset-inline-end: 24px;
  display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
  max-width: min(400px, calc(100vw - 48px)); pointer-events: none; }
.gl-toast { pointer-events: auto; display: flex; align-items: flex-start; gap: 10px;
  padding: 14px 12px 14px 14px; border-radius: 16px; line-height: 1.5;
  min-width: 300px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  border: 1px solid color-mix(in oklab, var(--dsw-alias-label-primary) 14%, transparent);
  box-shadow: 0 10px 36px color-mix(in oklab, CanvasText 22%, transparent);
  animation: gl-toast-in .2s ease-out; }
.gl-toast.ok { border-inline-start: 4px solid var(--dsw-alias-state-success-primary); }
.gl-toast.unretrieved { border-inline-start: 4px solid var(--dsw-alias-state-warn-primary); }
.gl-toast.failed { border-inline-start: 4px solid var(--dsw-alias-state-error-primary); }
.gl-toast-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.gl-toast-title { font-size: 15px; font-weight: 600; word-break: break-word; }
.gl-toast-text { font-size: 13.5px; color: var(--dsw-alias-label-secondary); word-break: break-word; }
.gl-toast-open { flex: none; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
  background: none; border: none; padding: 4px 8px; border-radius: 10px; align-self: center;
  color: var(--dsw-alias-brand-primary); text-decoration: underline; }
.gl-toast-close { flex: none; font: inherit; font-size: 16px; line-height: 1; cursor: pointer;
  background: none; border: none; padding: 4px 6px; min-width: 32px; min-height: 32px;
  border-radius: 10px; color: var(--dsw-alias-label-secondary); align-self: flex-start; }
.gl-toast-open:hover, .gl-toast-close:hover { background: var(--dsw-alias-bg-layer-2); }
.gl-toast-open:focus-visible, .gl-toast-close:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
@keyframes gl-toast-in { from { opacity: 0; transform: translateY(10px) scale(.98); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .gl-toast { animation: none; } }
/* 只在读屏器里存在的播报区，自始至终挂在页面上 */
.gl-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
`

    // ------------------------------------------------------------ components

    function PanelIcon(props) {
      const size = (props && props.size) || 24
      const active = Boolean(props && props.active)
      const stroke = active ? 'var(--dsw-alias-brand-primary)' : 'currentColor'
      return h(
        'svg',
        {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          'aria-hidden': true, style: { display: 'block' },
        },
        h('rect', { x: 2.75, y: 4.25, width: 18.5, height: 15.5, rx: 3, stroke, strokeWidth: 1.6 }),
        h('circle', { cx: 8.4, cy: 9.6, r: 1.55, fill: stroke }),
        h('path', {
          d: 'M4.2 17.3l4.6-4.8c.6-.62 1.6-.62 2.2 0l2.15 2.24 2.05-1.9c.62-.57 1.58-.55 2.17.05l2.45 2.5',
          stroke, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M17.4 3.1l.62 1.62 1.62.62-1.62.62-.62 1.62-.62-1.62-1.62-.62 1.62-.62z',
          fill: stroke,
        }),
      )
    }

    function Chips(props) {
      if (!props.items || props.items.length === 0) return null
      return h(
        'div',
        { className: 'mw-chips' },
        props.items.map((item) =>
          h(
            'button',
            {
              key: item, type: 'button', className: 'mw-chip', disabled: props.disabled,
              'aria-pressed': false,
              onClick: () => props.onPick(item),
            },
            item,
          ),
        ),
      )
    }

    /**
     * Every layer in this file is a native <dialog>. The browser already gives
     * us the top layer, focus containment, Esc/back-gesture dismissal and focus
     * return — hand-rolling role="dialog"/aria-modal/focus traps only adds bugs.
     */
    function Modal(props) {
      const ref = React.useRef(null)
      React.useEffect(() => {
        const el = ref.current
        if (!el) return
        if (props.open) {
          // showModal(), never show(), never the open attribute.
          if (!el.open) el.showModal()
          if (props.initialFocus && props.initialFocus.current) props.initialFocus.current.focus()
        } else if (el.open) {
          el.close()
        }
      }, [props.open, props.initialFocus])
      React.useEffect(() => {
        const el = ref.current
        if (!el) return undefined
        const onClose = () => {
          // Esc and the back gesture set no return value; reset it so a stale
          // "delete" cannot leak into the next opening.
          const value = el.returnValue
          el.returnValue = ''
          if (props.onClose) props.onClose(value)
        }
        // `cancel`（Esc / 返回手势）是唯一的"要关掉了"信号：onCancel 返回 false
        // 就把它拦在打开状态（比如有没保存的改动，得先问一句）。
        // 浏览器不支持 closedby 时 Esc 照样会走到这里，所以守卫写在这一层。
        const onCancel = (event) => {
          const allowed = props.onCancel ? props.onCancel(event) : true
          if (allowed === false && event && typeof event.preventDefault === 'function') {
            event.preventDefault()
          }
        }
        el.addEventListener('close', onClose)
        el.addEventListener('cancel', onCancel)
        return () => {
          el.removeEventListener('close', onClose)
          el.removeEventListener('cancel', onCancel)
        }
      }, [props.onClose, props.onCancel])
      return h(
        'dialog',
        {
          ref,
          className: props.className || '',
          'aria-labelledby': props.labelledBy || undefined,
          'aria-describedby': props.describedBy || undefined,
          'aria-label': props.labelledBy ? undefined : props.label,
        },
        props.children,
      )
    }

    /** An image that says something when it fails, instead of showing a blank box. */
    function Img(props) {
      const [failed, setFailed] = React.useState(false)
      const rest = {}
      for (const key of Object.keys(props)) {
        if (key === 'fallback' || key === 'children') continue
        rest[key] = props[key]
      }
      const fallback = props.fallback || '这张图没能显示出来'
      const style = props.style
      React.useEffect(() => {
        setFailed(false)
      }, [props.src])
      if (failed) {
        return h('div', { className: 'mw-imgfallback ' + (props.className || ''), style }, fallback)
      }
      return h('img', { ...rest, alt: props.alt || '', onError: () => setFailed(true) })
    }

    /**
     * Top-bar capsule: dot + label, always a real button so it can be clicked.
     *
     * `on` marks the capsule of the service currently in use (the other one stays
     * visible but faded, so "which one am I on" is answered by shape *and* by
     * `aria-pressed`, not by colour alone).
     */
    function Pill(props) {
      return h(
        'button',
        {
          type: 'button',
          className: 'mw-pill' + (props.on ? ' on' : '') + (props.dim ? ' dim' : ''),
          title: props.title || '',
          'aria-pressed': props.on === undefined ? undefined : Boolean(props.on),
          onClick: props.onClick,
        },
        props.tone === null ? null : h('span', { className: 'mw-dot ' + (props.tone || '') }),
        props.label,
      )
    }


    /**
     * One group of single-choice chips. `aria-pressed` carries the state, so
     * "选中" is never expressed by colour alone.
     */
    function ChoiceGroup(props) {
      return h(
        'div',
        { className: 'mw-chips', role: 'group', 'aria-label': props.label },
        props.items.map((item) =>
          h(
            'button',
            {
              key: item.id, type: 'button', className: 'mw-chip' + (props.value === item.id ? ' on' : ''),
              'aria-pressed': props.value === item.id,
              disabled: props.disabled,
              title: item.note || item.label,
              onClick: () => props.onPick(item.id),
            },
            props.value === item.id ? '✓ ' + item.label : item.label,
          ),
        ),
      )
    }

    /**
     * 管理面板左栏每条下面那一行版本标签：写了的那一版实心，没写的虚线 +「未设」。
     *
     * 只是标记、不带正文——左栏一行一条，文案留给右栏编辑。
     */
    function FavVersionChips(props) {
      return h(
        'div',
        { className: 'mw-favchips' },
        favoriteVersionList(props.item).map((each) =>
          h(
            'span',
            {
              key: each.id,
              className: 'mw-favchip' + (each.version ? ' on' : ' off'),
              'data-favchip': each.id,
              title: each.version
                ? each.label + ' 版：' + each.version.text.length + ' 字'
                : each.label + ' 版还没写',
            },
            each.version ? each.short : each.short + ' 未设',
          ),
        ),
      )
    }

    function useT(ctx) {
      const translate = ctx.locale.bind(NS)
      const [, force] = React.useReducer((x) => x + 1, 0)
      React.useEffect(() => ctx.locale.subscribe(force), [ctx])
      return translate
    }

    // ---------------------------------------------------------------- workbench

    function createWorkbench(ctx, watch) {
      return function Workbench() {
        const t = useT(ctx)

        // While this panel is mounted its own poller owns the job list; the
        // frame-wide watcher stands down so nothing is announced twice. On the
        // way out it hands over two things: what it has looked at, and which
        // jobs it saw but never got to say out loud — its own round runs every
        // 2.5 s, and a job that settled inside that last slice would otherwise
        // be announced by neither side.
        const mountedAt = React.useRef(Date.now())
        const announced = React.useRef(new Set())
        const recentRef = React.useRef([])
        React.useEffect(() => {
          watch.setPanelOpen(true)
          return () => {
            const owed = recentRef.current.filter(
              (job) => Number(job.finishedAt) >= mountedAt.current && !announced.current.has(job.id),
            )
            watch.setPanelOpen(false, { seen: consumed.current, owed })
          }
        }, [])

        // 打开面板默认停在「拿一张图精修」：多数人是手上先有一张图。
        const [scenario, setScenario] = React.useState('retouch')
        const [caps, setCaps] = React.useState(null)
        const [capsLoading, setCapsLoading] = React.useState(true)
        const [capsError, setCapsError] = React.useState('')
        // 用哪个服务出图。初值来自设置（`settings.imageProvider`），切一次就写回
        // 设置，下次打开还是这个——**不存 localStorage**，换设备跟着配置走。
        const [providerChoice, setProviderChoice] = React.useState('')

        // 两个场景，两份草稿。切换场景不能吃掉另一份里已经写下的字。
        const [drafts, setDrafts] = React.useState({ text: '', retouch: '' })
        // 精修只用一张图：再选一次就是换掉现在这张，不是追加。
        const [refs, setRefs] = React.useState([])
        // 文生图的「按模板填」：默认关＝写什么发什么。
        const [templateOn, setTemplateOn] = React.useState(false)
        const [templateDraft, setTemplateDraft] = React.useState(EMPTY_TEMPLATE)

        const [ratio, setRatio] = React.useState('1:1')
        const [customSize, setCustomSize] = React.useState('')
        // 产品定的默认档是「高清」：默认就按能交付的清晰度出图，要快再自己降一档。
        const [density, setDensity] = React.useState('sharp')
        const [sizeOpen, setSizeOpen] = React.useState(false)
        const [sizeAdvanced, setSizeAdvanced] = React.useState(false)
        const [batch, setBatch] = React.useState(1)
        // 切服务时把「一次几张」收回到该服务的上限：从几改成几，留在尺寸那一行下
        // 说清楚，别只是悄悄变了。
        const [batchFell, setBatchFell] = React.useState(null)
        const [seedMode, setSeedMode] = React.useState('random')
        const [seedValue, setSeedValue] = React.useState('')
        // 编号填错时当场写在框下面：提交时再静默改成合法值，用户会以为「就是照这个号画的」。
        const [seedNote, setSeedNote] = React.useState('')
        const [advanced, setAdvanced] = React.useState(false)
        // The running list is capped and the recent list starts folded: a wall
        // of rows would push the prompt fields off the panel on the first visit.
        const [activeOpen, setActiveOpen] = React.useState(false)
        const [recentOpen, setRecentOpen] = React.useState(false)
        // 最近记录先只铺 12 行；「共 N 条」里的 N 比这多时，多出来的是点一下才展开的，
        // 不是没显示。
        const [recentAllOpen, setRecentAllOpen] = React.useState(false)

        const [activeJobs, setActiveJobs] = React.useState([])
        const [recentJobs, setRecentJobs] = React.useState([])
        // 本机最多留多少条记录（服务端说，不在这里写死）：只列最近 40 条不代表
        // 只留了 40 条，数字要和「共 N 条」一起看。
        const [recordLimit, setRecordLimit] = React.useState(200)
        const [results, setResults] = React.useState([])
        const [history, setHistory] = React.useState([])
        // A failed read is not an empty list: the two must never look alike.
        const [historyError, setHistoryError] = React.useState('')
        const [error, setError] = React.useState('')
        // One toast at a time: failures stay until dismissed, notices leave on
        // their own after three seconds.
        const [toast, setToast] = React.useState(null)
        const toastTimer = React.useRef(0)
        const [pollError, setPollError] = React.useState('')
        const [previewText, setPreviewText] = React.useState('')
        const [submitting, setSubmitting] = React.useState(false)
        // 重做 fetches the photos of a finished edit back from disk, so it takes
        // a moment: one at a time, and the button says so while it runs.
        const [reuseBusy, setReuseBusy] = React.useState(false)
        const reuseGuard = React.useRef(false)
        const [resumeBusy, setResumeBusy] = React.useState('')
        // 重试 and 填回面板 act on one failed record at a time: the row's own
        // button says it is working, and fetching the copies below takes a
        // moment, so a second click must not start a second round.
        const [retryBusy, setRetryBusy] = React.useState('')
        const [refillBusy, setRefillBusy] = React.useState('')
        const refillGuard = React.useRef(false)
        const [confirmDelete, setConfirmDelete] = React.useState(null)
        const [confirmFavorite, setConfirmFavorite] = React.useState(null)
        const [pasteHint, setPasteHint] = React.useState('')
        const lastSubmit = React.useRef(null)

        // Full-screen gallery: { list, index }. The list is captured at open
        // time so arrow navigation stays predictable while a new job lands.
        const [viewer, setViewer] = React.useState(null)
        // 两张已完成作品的对比：{ left, right }，只在作品集 / 归档箱里点「对比两张」后打开。
        const [pairViewer, setPairViewer] = React.useState(null)
        const [viewerActual, setViewerActual] = React.useState(false)
        // 显示方式：默认就是并排对比（有原图时）；滑动对比把两张叠在一起比，
        // 只看结果就是一张大图。
        const [viewerMode, setViewerMode] = React.useState('single')
        const [compareLayout, setCompareLayout] = React.useState('side')
        // 滑动对比的分界线位置，0–100 的百分比。
        const [cut, setCut] = React.useState(50)
        const [zoom, setZoom] = React.useState(1)
        const [pan, setPan] = React.useState({ x: 0, y: 0 })
        const [dragging, setDragging] = React.useState(false)
        const zoomRef = React.useRef(1)
        const stageRef = React.useRef(null)
        const stripRef = React.useRef(null)
        const wipeRef = React.useRef(null)
        const fitRef = React.useRef(null)
        // 「只看结果」是被逼的还是用户自己选的：被逼的那种，换回有原图的图要恢复。
        const forcedSingleRef = React.useRef(false)
        const dragRef = React.useRef(null)
        const closeViewerRef = React.useRef(null)
        const deleteCancelRef = React.useRef(null)
        const favoriteCancelRef = React.useRef(null)
        // 「有改动没保存」与「删除这一版」两个确认框的默认焦点：都落在安全的那颗上。
        const favoriteLeaveRef = React.useRef(null)
        const favoriteVersionCancelRef = React.useRef(null)
        const rootRef = React.useRef(null)
        const armedRef = React.useRef(false)
        // Once the user picks a ratio by hand, switching scenario stops
        // resetting it back to "跟随原图".
        const ratioTouched = React.useRef(false)
        const fileRef = React.useRef(null)
        // Job ids already accounted for in "本次结果", and whether the first
        // /jobs read has happened yet.
        const consumed = React.useRef(new Set())
        const primed = React.useRef(false)

        function notify(text) {
          if (toastTimer.current) clearTimeout(toastTimer.current)
          if (!text) {
            setToast(null)
            return
          }
          setToast({ id: Math.random().toString(36).slice(2), kind: 'info', text })
          toastTimer.current = setTimeout(() => setToast(null), 3000)
        }

        function failToast(text) {
          if (!text) return
          if (toastTimer.current) clearTimeout(toastTimer.current)
          setToast({ id: Math.random().toString(36).slice(2), kind: 'bad', text })
        }

        function resetZoom() {
          zoomRef.current = 1
          setZoom(1)
          setPan({ x: 0, y: 0 })
        }

        function openViewer(list, index) {
          const item = list[index]
          // 有原图就直接进对比：用户要的是「改之前 / 改之后」并排看。
          const hasRefs = refCopyUrlsOf(item).length > 0
          setViewer({ list, index })
          setViewerActual(false)
          resetZoom()
          forcedSingleRef.current = false
          setViewerMode(hasRefs ? 'compare' : 'single')
          setCompareLayout('side')
          setCut(50)
        }

        /**
         * 换一张时按这张有没有原图调整显示方式：没原图就只能是「只看结果」，
         * 但那是被逼的——翻回有原图的那张会自己恢复对比，不用再点一次。
         */
        function syncModeFor(item) {
          const hasRefs = refCopyUrlsOf(item).length > 0
          if (!hasRefs) {
            if (viewerMode === 'compare') forcedSingleRef.current = true
            setViewerMode('single')
            return
          }
          if (forcedSingleRef.current) {
            forcedSingleRef.current = false
            setViewerMode('compare')
            setViewerActual(false)
          }
        }

        /** 画廊里点一张缩略图：换大图，缩放回到 1 倍（否则上一张的放大跟着走）。 */
        function showViewerIndex(index) {
          const entry = viewer && viewer.list[index]
          setViewer((current) => (current ? { list: current.list, index } : current))
          syncModeFor(entry)
          resetZoom()
        }

        function stepViewer(delta) {
          if (!viewer || viewer.list.length === 0) return
          const next = (viewer.index + delta + viewer.list.length) % viewer.list.length
          syncModeFor(viewer.list[next])
          setViewer({ list: viewer.list, index: next })
          resetZoom()
        }

        // ---- 右侧两栏：我的作品 / 归档箱。默认停在「我的作品」。
        // 归档只是隐藏，不是删除；切到归档箱才去读它（省一次请求）。
        //
        // 归档箱一次读一页（每页 200 张），底部「加载更多」读下一页。以前是一次
        // 读 200 张就完了，而页签上的数字是全量条数：归档超过 200 张时，标签写
        // 「归档箱（N）」、屏幕上只有 200 张，用户说的「图片没显示全部」就是它。
        const ARCHIVE_PAGE = 200
        // 作品栏同一套分页：首屏 60 张（打开面板不必等整个目录），之后每次 200 张。
        // 以前只读 60 张就完了，也没有计数行——「我的作品」攒到 60 张以上，第 61 张起
        // 永远不出现在屏上，用户以为图被吞了；归档箱反而两样都有。
        const WORKS_FIRST = 60
        const WORKS_PAGE = 200
        const [pane, setPane] = React.useState('works')
        const [worksTotal, setWorksTotal] = React.useState(0)
        const [worksMoreBusy, setWorksMoreBusy] = React.useState(false)
        // 服务端已经给出不满一页：到底了，「加载更多」不再出现。
        const [worksDrained, setWorksDrained] = React.useState(false)
        const worksPageBusy = React.useRef(false)
        const [archivedItems, setArchivedItems] = React.useState([])
        const [archivedCount, setArchivedCount] = React.useState(0)
        const [archivedBusy, setArchivedBusy] = React.useState(false)
        const [archivedError, setArchivedError] = React.useState('')
        // 下一页正在读：按钮禁用并写「读取中…」，不许连点发两次。
        const [archivedMoreBusy, setArchivedMoreBusy] = React.useState(false)
        // 服务端已经给出不满一页（或空页）：到底了，「加载更多」不再出现。
        // 它和条数分开记，是因为 counts 可能比列表旧（刚归档/刚删过）。
        const [archivedDrained, setArchivedDrained] = React.useState(false)
        const archivePageBusy = React.useRef(false)
        const worksTabRef = React.useRef(null)
        const archiveTabRef = React.useRef(null)

        // ---- saved prompts
        const [favorites, setFavorites] = React.useState([])
        // 上限由服务端下发（现在 10 条）；没下发时按同一个数字兜底。
        const [favoriteLimit, setFavoriteLimit] = React.useState(10)
        const [favoritePicked, setFavoritePicked] = React.useState('')
        const [favoritesBusy, setFavoritesBusy] = React.useState(false)
        const [favoritesError, setFavoritesError] = React.useState('')
        // A saved prompt is filed under a name: the list shows the name, so a
        // bare sentence would be the only thing on screen for every row.
        const [favoriteTitle, setFavoriteTitle] = React.useState('')
        // ---- 管理常用提示词：排序、新增、改名、改内容、删除
        // 顺序是本机偏好（见 readFavoriteOrder）；其余动作都落回服务端。
        const [favoriteOrder, setFavoriteOrder] = React.useState(readFavoriteOrder)
        const [favoritesManageOpen, setFavoritesManageOpen] = React.useState(false)
        // 左栏顶部两份清单页签：现在是哪一份（文生图 / 改图）。条目按自己的 mode 归队。
        const [favoriteMode, setFavoriteMode] = React.useState('image2image')
        // 右栏选中的是哪一条（key）；草稿只在点「保存修改」时落回服务端。
        const [favoriteSel, setFavoriteSel] = React.useState('')
        // 右栏草稿：名字 + 每个服务一版（texts.h3 / texts.qwen，各是 { text }）。
        const [favoriteDraft, setFavoriteDraft] = React.useState({ title: '', texts: {} })
        // 「新增一条」：右栏直接写这条的名字和内容，左栏不摆一行假的条目。
        const [favoriteAdding, setFavoriteAdding] = React.useState(false)
        // 右栏正在看哪一版（h3 / qwen）。没维护的那一版也给空框，写就是补上。
        const [favoriteVersion, setFavoriteVersion] = React.useState('h3')
        // 切条目/切清单/关窗时遇到没保存的改动：先问一句，答完再走。
        const [favoriteLeave, setFavoriteLeave] = React.useState(null)
        // 「删除这一版」的二次确认（只删一版，另一版和名字都不动）。
        const [confirmFavoriteVersion, setConfirmFavoriteVersion] = React.useState(null)
        // 这一份清单里最近一次保存成功的时间（底部状态行写「已保存 · 14:03」）。
        const [favoriteSavedAt, setFavoriteSavedAt] = React.useState('')
        // 右栏提示区：切走时的说明、服务端 409 的原话都写在这里。
        const [favoriteNotice, setFavoriteNotice] = React.useState('')
        // 拖完/挪完播报一次「「X」移到第 N 位」：一个视觉隐藏的 role="status"。
        const [favoriteMoveNotice, setFavoriteMoveNotice] = React.useState('')
        // 正在拖的是哪一条（只用来挂类名）；逐帧的位置全在 ref 里，不触发重渲染。
        const [favoriteDragKey, setFavoriteDragKey] = React.useState('')
        const favItemsRef = React.useRef(null)
        const favDragRef = React.useRef(null)

        // ---- 配置搬家：导出成一个文件带走，换设备时导入回来
        // The picked file waits here as data until 确认覆盖 is pressed twice, so
        // choosing a file never writes anything by itself.
        const [configFile, setConfigFile] = React.useState(null)
        const [configError, setConfigError] = React.useState('')
        const [configBusy, setConfigBusy] = React.useState(false)
        const [configTruncated, setConfigTruncated] = React.useState(0)
        const [configAsk, setConfigAsk] = React.useState(false)
        const configInputRef = React.useRef(null)
        const configCancelRef = React.useRef(null)

        // ---- model services (stored outside the repository)
        const [settingsOpen, setSettingsOpen] = React.useState(false)
        const [settingsData, setSettingsData] = React.useState(null)
        const [settingsDraft, setSettingsDraft] = React.useState({})
        const [settingsBusy, setSettingsBusy] = React.useState(false)
        const [settingsError, setSettingsError] = React.useState('')
        const [settingsTest, setSettingsTest] = React.useState(null)

        const busy = activeJobs.length > 0 || submitting

        /**
         * 读 capabilities：出图方式、尺寸上限、**两个服务的档案和两套队列**都在里面。
         *
         * `quiet` 是给 2.5 秒那一拍用的：队列状态要跟着刷新，但不该每 2.5 秒把顶栏
         * 退回「检查中」——那会让"连上了没有"一直在闪。安静的读失败也不清空上一次
         * 的档案：旧的队列状态比空白有用。
         */
        const refreshCaps = React.useCallback((quiet) => {
          if (!quiet) {
            setCapsError('')
            setCapsLoading(true)
          }
          return call('/capabilities')
            .then((data) => setCaps(data))
            .catch((err) => {
              if (!quiet) setCapsError(err.message)
            })
            .finally(() => {
              if (!quiet) setCapsLoading(false)
            })
        }, [])

        const refreshHistory = React.useCallback(() => {
          // The main lists never include archived results. 60 is the first screen;
          // 「加载更多」reads the rest a page at a time, the way the archive does.
          return call('/history?limit=' + WORKS_FIRST + '&archived=0')
            .then((data) => {
              const page = Array.isArray(data.items) ? data.items : []
              setHistory(page)
              setWorksDrained(page.length < WORKS_FIRST)
              if (data.counts) {
                setArchivedCount(Number(data.counts.archived) || 0)
                // 条数以服务端为准：每一页都给全量计数，不用为数字再扫一次目录。
                setWorksTotal(Number(data.counts.active) || 0)
              }
              setHistoryError('')
            })
            .catch((err) => setHistoryError('读不到历史：' + err.message))
        }, [])

        /**
         * 归档箱第一页。切换页签、归档、移出归档之后都回到这里重来一遍：只把
         * 已经读过的几页留着，新归档/新移出的条目就会和旧分页错位（同一张可能
         * 出现两次，也可能被翻页边界跳过）。
         */
        const refreshArchived = React.useCallback(() => {
          archivePageBusy.current = true
          setArchivedBusy(true)
          return call('/history?limit=' + ARCHIVE_PAGE + '&archived=1&offset=0')
            .then((data) => {
              const page = Array.isArray(data.items) ? data.items : []
              setArchivedItems(page)
              // 条数以服务端为准：全量计数每一页都给，不用为了数字再扫一次目录。
              if (data.counts && Number.isFinite(Number(data.counts.archived))) {
                setArchivedCount(Number(data.counts.archived))
              }
              // 第一页就不满一页，说明归档总共就这么些。
              setArchivedDrained(page.length < ARCHIVE_PAGE)
              setArchivedError('')
            })
            .catch((err) => setArchivedError('读不到归档：' + err.message))
            .finally(() => {
              archivePageBusy.current = false
              setArchivedBusy(false)
              setArchivedMoreBusy(false)
            })
        }, [])

        /** 按 name 合并两段归档：读到重复的一页也不会出现两张一样的卡片。 */
        function mergeArchivedByName(current, page) {
          const seen = new Set()
          const next = []
          for (const item of current.concat(page)) {
            const key = String((item && item.name) || '')
            if (!key || seen.has(key)) continue
            seen.add(key)
            next.push(item)
          }
          return next
        }

        /**
         * 归档箱下一页：按已读到的条数当偏移量，读回来的**追加**在后面（按 name
         * 去重，弱网下重试同一个偏移量也不会出现两张一样的卡片）。
         */
        async function loadMoreArchived() {
          if (archivePageBusy.current) return
          const offset = archivedItems.length
          archivePageBusy.current = true
          setArchivedMoreBusy(true)
          setArchivedError('')
          try {
            const data = await call('/history?limit=' + ARCHIVE_PAGE + '&archived=1&offset=' + offset)
            const page = Array.isArray(data.items) ? data.items : []
            const merged = mergeArchivedByName(archivedItems, page)
            const added = merged.length - archivedItems.length
            setArchivedItems(merged)
            const reported =
              data.counts && Number.isFinite(Number(data.counts.archived))
                ? Number(data.counts.archived)
                : archivedCount
            if (reported !== archivedCount) setArchivedCount(reported)
            // 不满一页就是最后一页；按钮跟着消失，而不是永远写着「加载更多」。
            const ended = page.length < ARCHIVE_PAGE
            setArchivedDrained(ended)
            // 数量的变化走面板已有的那一个 polite 播报（toast）：再挂一个常驻
            // live region 会把「已显示 …」反复念成噪音，而一句结果正好说明这次
            // 点击读到了什么。到底了也说一句——按钮这时已经不在，焦点会落回页面。
            const total = ended ? merged.length : Math.max(reported, merged.length)
            notify(
              ended
                ? '归档都读完了，已显示 ' + merged.length + ' / 共 ' + merged.length + ' 张'
                : '又读进来 ' + added + ' 张，已显示 ' + merged.length + ' / 共 ' + total + ' 张',
            )
          } catch (err) {
            setArchivedError('读不到更多归档：' + err.message)
          } finally {
            archivePageBusy.current = false
            setArchivedMoreBusy(false)
          }
        }

        /**
         * 作品栏下一页：与归档箱同一套——按已读到的条数当偏移量，读回来的按 name
         * 去重后追加。作品栏会不断在最前面插入新结果，所以收到新结果时
         * refreshHistory 会回到第一页重读：宁可重读一遍，也不许页边界错位漏张。
         */
        async function loadMoreWorks() {
          if (worksPageBusy.current) return
          const offset = history.length
          worksPageBusy.current = true
          setWorksMoreBusy(true)
          setHistoryError('')
          try {
            const data = await call('/history?limit=' + WORKS_PAGE + '&archived=0&offset=' + offset)
            const page = Array.isArray(data.items) ? data.items : []
            const merged = mergeArchivedByName(history, page)
            const added = merged.length - history.length
            setHistory(merged)
            const reported =
              data.counts && Number.isFinite(Number(data.counts.active))
                ? Number(data.counts.active)
                : worksTotal
            if (reported !== worksTotal) setWorksTotal(reported)
            // 不满一页就是最后一页；按钮跟着消失，而不是永远写着「加载更多」。
            const ended = page.length < WORKS_PAGE
            setWorksDrained(ended)
            // 计数要连上还没进历史的这一次结果一起算，否则「已显示」会比屏上的卡片少。
            const extra = results.filter(
              (item) => !merged.some((entry) => entry.name === item.name),
            ).length
            const shown = merged.length + extra
            const total = ended ? shown : Math.max(reported, shown)
            notify(
              ended
                ? '作品都读完了，已显示 ' + shown + ' / 共 ' + shown + ' 张'
                : '又读进来 ' + added + ' 张，已显示 ' + shown + ' / 共 ' + total + ' 张',
            )
          } catch (err) {
            setHistoryError('读不到更多作品：' + err.message)
          } finally {
            worksPageBusy.current = false
            setWorksMoreBusy(false)
          }
        }

        /**
         * 按名字把一张作品找出来（任务记录的「查看结果」用）。任务记录比作品栏长：
         * 很早以前做出来的图可能排在首屏 60 张之外，也可能已经收进归档箱，
         * 所以这里按页往下翻、并把归档一起算进去。找不到就返回 null，由调用方
         * 如实说「这张已经不在了」，而不是让按钮点了没反应。
         */
        async function findPictureByName(name) {
          if (!name) return null
          for (let page = 0; page < 20; page += 1) {
            const data = await call(
              '/history?limit=' + WORKS_PAGE + '&archived=all&offset=' + page * WORKS_PAGE,
            )
            const items = Array.isArray(data.items) ? data.items : []
            const at = items.findIndex((entry) => entry && entry.name === name)
            if (at >= 0) return { list: items, index: at }
            if (items.length < WORKS_PAGE) return null
          }
          return null
        }

        const loadFavorites = React.useCallback(() => {
          return call('/favorites')
            .then((data) => {
              const items = Array.isArray(data.items) ? data.items : []
              setFavorites(items)
              if (Number(data.limit) > 0) setFavoriteLimit(Number(data.limit))
              setFavoritesError('')
              // 读回来的这一份给管理面板挑默认选中项用
              return items
            })
            .catch((err) => {
              setFavoritesError('读不到常用提示词：' + err.message)
              return []
            })
        }, [])

        async function saveFavorite(target) {
          const title = favoriteTitle.trim()
          const text = (target === 'text' ? textPrompt : editNote).trim()
          if (!text) {
            setFavoritesError('先把提示词写出来再存')
            return
          }
          if (!title) {
            // The backend refuses a nameless entry too; saying it here saves a
            // round trip and gives the same words.
            setFavoritesError('先给这条起个名字')
            return
          }
          // 这段存进哪一份清单：就是面板此刻的场景（文生图 / 改图）。挑来的那条
          // 本来就只在当前场景的清单里，所以沿用场景不会串到另一份清单去。
          const mode = favoriteModeForScene(target)
          setFavoritesBusy(true)
          setFavoritesError('')
          try {
            const data = await call('/favorites', {
              method: 'POST',
              // provider 说明这段是哪个服务的版本：同标题已经有条目时，宿主把这段
              // 并成那一版（回包 merged），于是同一个标题下两套服务各一份。
              // mode 是这一条**归在哪份清单**，不是这一版文案的属性。
              body: { title, text, mode, provider },
            })
            const items = Array.isArray(data.items) ? data.items : []
            setFavorites(items)
            if (Number(data.limit) > 0) setFavoriteLimit(Number(data.limit))
            if (data.merged) {
              // 没多出一条，只是给同标题补了另一版——说清楚，免得用户以为存丢了。
              notify('同名条目已经有了一版：这段存成了 ' + providerLabel(provider) + ' 那一版')
            } else if (data.duplicate) {
              notify('这条已经在常用里了')
            } else {
              if (!data.renamed) rememberNewFavorite(items, title)
              notify('已存为 ' + providerLabel(provider) + ' 版常用提示词')
            }
            setFavoriteTitle('')
          } catch (err) {
            setFavoritesError(err.message)
          } finally {
            setFavoritesBusy(false)
          }
        }

        async function removeFavorite(id) {
          setFavoritesBusy(true)
          try {
            const data = await call('/favorites/remove', { method: 'POST', body: { id } })
            const left = Array.isArray(data.items) ? data.items : []
            setFavorites(left)
            if (!left.some((item) => item.id === favoritePicked)) setFavoritePicked('')
            // 删掉的这一条不该在本地顺序里留一个空位。
            const gone = favoriteKeys().filter((key) => !left.some((item) => favoriteKey(item) === key))
            setFavoriteOrder((current) => {
              const next = current.filter((key) => gone.indexOf(key) < 0)
              writeFavoriteOrder(next)
              return next
            })
            // 删掉的正好是右栏正在编辑的那条：选中**这份清单里**它原来位置上的
            // 下一条（没有就上一条），右栏跟着换人，而不是停在一条已经不存在的条目上。
            if (favoriteSel && !left.some((item) => favoriteKey(item) === favoriteSel)) {
              const inMode = sortByFavoriteOrder(left).filter(
                (item) => favoriteModeOf(item) === favoriteMode,
              )
              const nextItem = inMode[0] || null
              setFavoriteSel(nextItem ? favoriteKey(nextItem) : '')
              setFavoriteDraft(draftFrom(nextItem))
              setFavoriteVersion(favoriteFirstVersion(nextItem))
            }
            notify('已删掉这一条')
          } catch (err) {
            setFavoritesError(err.message)
          } finally {
            setFavoritesBusy(false)
          }
        }

        // ------------------------------------------------- 管理常用提示词
        //
        // 宿主这边：新增 / 合并某一版（POST /favorites，同标题就并成该服务那一版）、
        // 改某一版或改名或删某一版（POST /favorites/update）、整条删除（/favorites/remove）。
        // 所以这里：
        //   · 排序 → 只存在本机（localStorage），不动服务端；
        //   · 改名 → /favorites/update { id, title }，id 不变，顺序自然不动；
        //   · 改文案 → /favorites/update { id, provider, text, mode }，只动这一版；
        //   · 删某一版 → /favorites/update { id, provider, remove: true }。

        /** 按本机顺序排好的列表：没记过座次的条目排在最后，服务端给的先后不变。 */
        function sortByFavoriteOrder(list) {
          const rank = new Map()
          favoriteOrder.forEach((key, index) => rank.set(key, index))
          return list.slice().sort((a, b) => {
            const ra = rank.has(favoriteKey(a)) ? rank.get(favoriteKey(a)) : Number.MAX_SAFE_INTEGER
            const rb = rank.has(favoriteKey(b)) ? rank.get(favoriteKey(b)) : Number.MAX_SAFE_INTEGER
            return ra - rb
          })
        }

        const favoritesOrdered = React.useMemo(
          () => sortByFavoriteOrder(favorites),
          [favorites, favoriteOrder],
        )

        // ---- 两份清单：文生图一份、改图一份。左栏、上限、新增都只看当前这份。
        // 全局顺序仍然只有一串（本机偏好），这里按 mode 筛出这一份，顺序不变。
        const favoritesInMode = favoritesOrdered.filter(
          (item) => favoriteModeOf(item) === favoriteMode,
        )

        /** 这条常用提示词在本机顺序里的名字：有 id 用 id，旧条目退回名字/原话。 */
        function favoriteKey(item) {
          if (!item) return ''
          return String(item.id || item.title || item.text || '')
        }

        /** 全局顺序，作为写回本机偏好时的底稿。 */
        function favoriteKeys() {
          return favoritesOrdered.map(favoriteKey).filter(Boolean)
        }

        /** 当前这份清单的顺序（只含本清单的条目）：拖动、上下移都按它算。 */
        function favoriteModeKeys() {
          return favoritesInMode.map(favoriteKey).filter(Boolean)
        }

        /** 左栏此刻的每一条（key + 名字）：移动的纯逻辑吃这一份。 */
        function favoriteMoveEntries() {
          return favoritesInMode.map((item) => ({ key: favoriteKey(item), title: item.title || '' }))
        }

        /**
         * 挪一条：顺序和播报文案由纯函数算（planFavoriteMove），这里只负责落到
         * 状态和本机存储。上移/下移、Alt+↑↓、松手落位都走这一条路，所以三处永远一致。
         *
         * 顺序只有一串，但列表一次只显示一份清单：先把这份清单挪好的次序**填回
         * 原来的格子**，另一份清单的座次不动——否则在文生图里上移会跨过改图的条目。
         */
        function applyFavoriteMove(from, to) {
          const plan = planFavoriteMove(favoriteMoveEntries(), from, to)
          if (!plan.moved) return false
          const visible = favoriteModeKeys()
          const global = favoriteKeys()
          let cursor = 0
          const next = global.map((key) => (visible.indexOf(key) >= 0 ? plan.keys[cursor++] : key))
          setFavoriteOrder(next)
          writeFavoriteOrder(next)
          setFavoriteMoveNotice(plan.message)
          return true
        }

        /** 上移 / 下移一位：键盘和读屏的替代路径，和拖动落到同一段逻辑上。 */
        function moveFavorite(key, delta) {
          const index = favoriteModeKeys().indexOf(String(key || ''))
          if (index < 0) return
          applyFavoriteMove(index, index + delta)
        }

        // ------------------------------------------- 长按拖拽排序（指针）
        //
        // 整条都能按住拖，但手势只从把手开始：条目里还有"点一下选中"，
        // 两者不能抢。所以这里自己判长按——pointerdown 之后等 240ms，
        // 这期间手一移动超过 8px 就当成在滚列表，直接放弃这次长按。
        // 拖动过程中**一个节点都不挪**，只画一条落点线；松手才 moveBefore 一次。

        /** 列表里的真条目（不含「新的一条」那条虚线占位）。 */
        function favoriteItemElements() {
          const list = favItemsRef.current
          if (!list || typeof list.querySelectorAll !== 'function') return []
          return Array.prototype.slice.call(list.querySelectorAll('.mw-favitem[data-favkey]'))
        }

        function favoriteItemElement(key) {
          const wanted = String(key || '')
          return favoriteItemElements().find(
            (node) => String(node.getAttribute('data-favkey') || '') === wanted,
          ) || null
        }

        /** 收掉这次按下/拖动：计时器、window 上的监听、捕获丢失的监听一起撤。 */
        function favoriteDragOff() {
          const state = favDragRef.current
          if (!state) return null
          if (state.timer) {
            clearTimeout(state.timer)
            state.timer = null
          }
          if (typeof window !== 'undefined') {
            window.removeEventListener('pointermove', onFavoriteDragMove)
            window.removeEventListener('pointerup', onFavoriteDragEnd)
            window.removeEventListener('pointercancel', onFavoriteDragCancel)
            window.removeEventListener('keydown', onFavoriteDragKey)
          }
          if (state.handle && state.onLostCapture &&
              typeof state.handle.removeEventListener === 'function') {
            state.handle.removeEventListener('lostpointercapture', state.onLostCapture)
          }
          favDragRef.current = null
          return state
        }

        /**
         * 整条也能按住拖（鼠标）。手机上只从把手开始：条目本身的手势留给滚列表，
         * 否则长按拖动会把列表滚死——这也是 touch-action: none 只写在把手上的原因。
         */
        function onFavoriteRowDown(key, event) {
          const point = event || {}
          if (point.pointerType && point.pointerType !== 'mouse') return
          onFavoriteHandleDown(key, point)
        }

        function onFavoriteHandleDown(key, event) {
          const point = event || {}
          // 只认主键：右键、中键不该把一条拖起来。
          if (point.button !== undefined && point.button !== 0) return
          if (favoritesBusy) return
          // 已经在拖一条了：第二根手指（或另一个把手）不许接管、也不许把它中断。
          const live = favDragRef.current
          if (live && live.active) return
          favoriteDragOff()
          const state = {
            key: String(key || ''),
            pointerId: point.pointerId,
            handle: point.currentTarget || point.target || null,
            startX: Number(point.clientX) || 0,
            startY: Number(point.clientY) || 0,
            lastY: Number(point.clientY) || 0,
            timer: null,
            active: false,
            index: favoriteModeKeys().indexOf(String(key || '')),
            drop: -1,
          }
          favDragRef.current = state
          state.timer = setTimeout(() => beginFavoriteDrag(state), FAV_LONG_PRESS_MS)
          if (typeof window === 'undefined') return
          // 监听挂在 window 上：捕获的指针事件照样冒泡到这儿，before() 把捕获弄丢也不怕。
          window.addEventListener('pointermove', onFavoriteDragMove)
          window.addEventListener('pointerup', onFavoriteDragEnd)
          window.addEventListener('pointercancel', onFavoriteDragCancel)
          window.addEventListener('keydown', onFavoriteDragKey)
        }

        /** 长按到点：进入拖拽态。假 DOM（测试）里没有布局，拿不到矩形就什么都不做。 */
        function beginFavoriteDrag(state) {
          state.timer = null
          if (favDragRef.current !== state) return
          const list = favItemsRef.current
          const item = favoriteItemElement(state.key)
          if (!list || !item) return
          if (typeof item.getBoundingClientRect !== 'function' ||
              typeof list.getBoundingClientRect !== 'function') return
          state.index = favoriteModeKeys().indexOf(state.key)
          if (state.index < 0) return
          state.drop = state.index
          state.active = true
          state.focusWasOnHandle =
            typeof document !== 'undefined' && document.activeElement === state.handle
          setFavoriteDragKey(state.key)
          setFavoriteMoveNotice('')
          // 跟手的那一下不能被 CSS 的 160ms 过渡拖慢：先按住不放，松手时再交回去。
          if (item.style) item.style.transition = 'none'
          const handle = state.handle
          // 指针捕获：拖到把手外面、甚至窗口外面，move/up 也还收得到。
          if (handle && typeof handle.setPointerCapture === 'function' &&
              state.pointerId !== undefined) {
            try {
              handle.setPointerCapture(state.pointerId)
            } catch {
              // 指针已经没了（比如刚按下就抬起），这次就当没拖。
            }
          }
          if (handle && typeof handle.addEventListener === 'function') {
            state.onLostCapture = () => {
              const live = favDragRef.current
              if (!live || live !== state || !live.active) return
              // before() 移动会临时丢掉捕获，我们已经重新设回去了——那不是"拖完了"。
              if (typeof handle.hasPointerCapture === 'function' &&
                  handle.hasPointerCapture(state.pointerId)) return
              finishFavoriteDrag(state, true)
            }
            handle.addEventListener('lostpointercapture', state.onLostCapture)
          }
          paintFavoriteDrop(state)
        }

        function onFavoriteDragMove(event) {
          const state = favDragRef.current
          if (!state) return
          // 只跟一个指针：另一根手指不能接管、也不能结束这次拖动。
          if (event && state.pointerId !== undefined && event.pointerId !== undefined &&
              event.pointerId !== state.pointerId) return
          const y = Number(event && event.clientY) || 0
          if (!state.active) {
            // 长按还没成立：手一移动就当成滚动/点击，这次不拖了（快速点击仍是"选中这条"）。
            const dx = (Number(event && event.clientX) || 0) - state.startX
            const dy = y - state.startY
            if (Math.sqrt(dx * dx + dy * dy) > FAV_LONG_PRESS_SLOP) favoriteDragOff()
            return
          }
          state.lastY = y
          const item = favoriteItemElement(state.key)
          if (item && item.style) item.style.translate = '0 ' + (y - state.startY) + 'px'
          const next = favoriteDropSpot(state)
          if (next !== state.drop) {
            state.drop = next
            paintFavoriteDrop(state)
          }
        }

        /**
         * 落点：按条目的布局中点算，不看 event.target（指针捕获会把 target 指到把手上）。
         * 容器是 position: relative，offsetTop 相对它的 padding 盒，所以这里把边框
         * （clientTop）和滚动量（scrollTop）都算进去，指针和条目才在同一个坐标系。
         */
        function favoriteDropSpot(state) {
          const list = favItemsRef.current
          if (!list || typeof list.getBoundingClientRect !== 'function') return state.drop
          const rect = list.getBoundingClientRect()
          const inside = state.lastY - rect.top - (list.clientTop || 0) + (list.scrollTop || 0)
          // 指针夹进容器在内容坐标里的上下边界：拖到列表外面时落到第一/最后一格，
          // 而不是没有落点。用 scrollHeight 而不是 clientHeight：列表是滚动的。
          const height = list.scrollHeight || list.clientHeight || rect.height || 0
          const y = Math.max(0, Math.min(height, inside))
          const mids = favoriteItemElements().map((row) => row.offsetTop + row.offsetHeight / 2)
          return dropIndexAt(mids, y)
        }

        /** 画落点线：位置取邻居的矩形，居中在两条之间的缝里；落回自己身上就不画。 */
        function paintFavoriteDrop(state) {
          const list = favItemsRef.current
          if (!list || typeof list.setAttribute !== 'function') return
          const rows = favoriteItemElements()
          const clear = () => {
            if (typeof list.removeAttribute === 'function') list.removeAttribute('data-drop')
          }
          if (!rows.length) {
            clear()
            return
          }
          if (favoriteTargetIndex(state) === state.index) {
            // 落回原位（含"自己那一格的上下沿"）：不画标记，免得看起来像有第二个落点。
            clear()
            return
          }
          const box = (node) =>
            node && typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
          const up = box(state.drop > 0 ? rows[Math.min(state.drop, rows.length) - 1] : null)
          const down = box(state.drop < rows.length ? rows[state.drop] : null)
          const listBox = box(list)
          const top = up && down ? (up.bottom + down.top) / 2
            : down ? down.top - 2
              : up ? up.bottom + 2
                : (listBox ? listBox.top : 0)
          list.setAttribute('data-drop', 'true')
          if (list.style && typeof list.style.setProperty === 'function') {
            list.style.setProperty('--drop-x', (listBox ? listBox.left : 0) + 'px')
            list.style.setProperty('--drop-y', top + 'px')
            list.style.setProperty('--drop-w', (listBox ? listBox.width : 0) + 'px')
          }
        }

        function onFavoriteDragEnd(event) {
          const state = favDragRef.current
          if (!state) return
          if (event && state.pointerId !== undefined && event.pointerId !== undefined &&
              event.pointerId !== state.pointerId) return
          if (!state.active) {
            // 还没到长按就松手了：这是一次点击，交给按钮自己的 click。
            favoriteDragOff()
            return
          }
          finishFavoriteDrag(state, true)
        }

        function onFavoriteDragCancel(event) {
          const state = favDragRef.current
          if (!state) return
          if (event && state.pointerId !== undefined && event.pointerId !== undefined &&
              event.pointerId !== state.pointerId) return
          finishFavoriteDrag(state, false)
        }

        /** Escape 取消：回到原位，并说一句「已取消」。 */
        function onFavoriteDragKey(event) {
          const state = favDragRef.current
          if (!state || !state.active || !event || event.key !== 'Escape') return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          finishFavoriteDrag(state, false)
        }

        /**
         * 落点是"插到第几条之前"（drop），落定后它自己在第几位由纯函数换算。
         */
        function favoriteTargetIndex(state) {
          return favoriteDropToIndex(state.drop, state.index)
        }

        /** 松手/取消的收尾。取消只是回到原位并播报，不动 DOM、不写存储。 */
        function finishFavoriteDrag(state, commit) {
          const index = state.index
          const to = favoriteTargetIndex(state)
          const item = favoriteItemElement(state.key)
          const released = commit && item && typeof item.getBoundingClientRect === 'function'
            ? item.getBoundingClientRect()
            : null
          if (item && item.style) item.style.translate = ''
          const list = favItemsRef.current
          if (list) {
            if (typeof list.removeAttribute === 'function') list.removeAttribute('data-drop')
            if (list.style && typeof list.style.removeProperty === 'function') {
              list.style.removeProperty('--drop-x')
              list.style.removeProperty('--drop-y')
              list.style.removeProperty('--drop-w')
            }
          }
          const active = state.active
          const keepFocus = Boolean(state.focusWasOnHandle)
          favoriteDragOff()
          setFavoriteDragKey('')
          if (!active) return
          if (!commit) {
            if (item && item.style) item.style.transition = ''
            setFavoriteMoveNotice('已取消')
            return
          }
          // 落回原位：不写存储、不播报——顺序没变。
          if (to < 0 || to === index) {
            if (item && item.style) item.style.transition = ''
            return
          }
          moveFavoriteNode(state, state.drop)
          settleFavoriteNode(item, released)
          applyFavoriteMove(index, to)
          if (keepFocus) restoreFavoriteFocus(state.handle)
        }

        /** 焦点原本在把手上就还给把手：拖完不该把人从键盘上甩下来。 */
        function restoreFavoriteFocus(handle) {
          if (!handle || typeof handle.focus !== 'function') return
          const focus = () => {
            try {
              handle.focus({ preventScroll: true })
            } catch {
              // 焦点还给把手只是尽力而为
            }
          }
          // 等 React 把新顺序提交完再还：它自己的重排也可能先摘再插。
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus)
          else focus()
        }

        /**
         * 松手时才真的挪节点：moveBefore 保住节点自己的状态（焦点、指针捕获、
         * 里面的滚动位置）。不支持时退回 before()——它会把焦点和捕获弄丢，所以
         * 两样都得还回去，否则拖完手指一抬，键盘焦点就掉到不知道哪儿去了。
         *
         * drop 是"插到第几条之前"，用整份列表的坐标（含被拖的那条自己）。
         */
        function moveFavoriteNode(state, drop) {
          const list = favItemsRef.current
          const item = favoriteItemElement(state.key)
          if (!list || !item) return
          const rows = favoriteItemElements()
          let ref = drop >= 0 && drop < rows.length ? rows[drop] : null
          // 落点正好是自己那一格时，插到它后面那一条之前（等于原地不动）。
          if (ref === item) ref = rows[rows.indexOf(item) + 1] || null
          if (ref === item.nextElementSibling) return
          if (!ref && !item.nextElementSibling) return
          if (typeof list.moveBefore === 'function') list.moveBefore(item, ref)
          else if (ref && typeof ref.before === 'function') ref.before(item)
          else if (typeof list.appendChild === 'function') list.appendChild(item)
          const handle = state.handle
          if (handle && typeof handle.focus === 'function' &&
              typeof document !== 'undefined' && document.activeElement !== handle) {
            try {
              handle.focus({ preventScroll: true })
            } catch {
              // 焦点还给把手只是尽力而为
            }
          }
          if (handle && typeof handle.setPointerCapture === 'function' &&
              typeof handle.hasPointerCapture === 'function' && state.pointerId !== undefined &&
              !handle.hasPointerCapture(state.pointerId)) {
            try {
              handle.setPointerCapture(state.pointerId)
            } catch {
              // 指针已经没了
            }
          }
        }

        /** 从"松开的位置"滑回自己的格子；少动效的偏好下直接落定。 */
        function settleFavoriteNode(item, released) {
          if (!item || !item.style || !released ||
              typeof item.getBoundingClientRect !== 'function') return
          const settled = item.getBoundingClientRect()
          const shift = released.top - settled.top
          if (!shift) return
          item.style.transition = 'none'
          item.style.translate = '0 ' + shift + 'px'
          const land = () => {
            item.style.transition = ''
            item.style.translate = ''
          }
          if (typeof matchMedia === 'function' &&
              matchMedia('(prefers-reduced-motion: reduce)').matches) {
            land()
            return
          }
          if (typeof requestAnimationFrame !== 'function') {
            land()
            return
          }
          requestAnimationFrame(() => requestAnimationFrame(land))
        }

        /**
         * 键盘移动：Alt+↑ / Alt+↓ 把这条挪一位。裸方向键留给读屏的浏览模式，
         * 所以一定要带修饰键；底部那对「上移 / 下移」按钮也还在，读屏用户点得到。
         */
        function onFavoriteHandleKey(key, event) {
          if (!event || !event.altKey) return
          const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
          if (!delta) return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          const index = favoriteModeKeys().indexOf(String(key || ''))
          if (index < 0) return
          applyFavoriteMove(index, index + delta)
        }

        // 面板收起来（或组件卸载）时，别把计时器和监听留在 window 上。
        React.useEffect(() => () => {
          favoriteDragOff()
        }, [])

        /**
         * 打开管理浮层时，焦点落在**第一条条目**上（不是右上角的「关闭」）：
         * 一进来方向键就能换条目，Tab 也不会先落在关闭按钮上。
         */
        React.useEffect(() => {
          if (!favoritesManageOpen) return
          const list = favItemsRef.current
          if (!list || typeof list.querySelector !== 'function') return
          const first = list.querySelector(FAV_OPEN_FOCUS) || list.querySelector('.mw-favlabel')
          if (first && typeof first.focus === 'function') first.focus()
        }, [favoritesManageOpen])

        /**
         * 新存的一条排在本机顺序的最前面：否则它会被排到所有"有座次"的条目后面，
         * 用户刚存的东西反而要翻到最后才找得到。按标题认——同一个标题只有一条。
         */
        function rememberNewFavorite(items, title) {
          if (!favoriteOrder.length) return
          const created = (Array.isArray(items) ? items : []).find(
            (entry) => String(entry.title || '') === String(title || ''),
          )
          if (!created) return
          const key = favoriteKey(created)
          setFavoriteOrder((current) => {
            const next = [key].concat(current.filter((item) => item !== key))
            writeFavoriteOrder(next)
            return next
          })
        }

        /**
         * 右栏的草稿：名字 + 每个服务一版（h3 / qwen，每版就是一句话）。一律从
         * "这一刻的那条"抄过来，不继承上一条改了一半的字。
         */
        function draftFrom(entry) {
          const texts = {}
          PROVIDERS.forEach((each) => {
            const version = favoriteVersionOf(entry, each.id)
            texts[each.id] = { text: version ? version.text : '' }
          })
          return { title: entry ? String(entry.title || '') : '', texts }
        }

        /** 草稿跟着选中项换；`keepVersion` 是刚保存完还留在那一版时用的。 */
        function seedFavoriteDraft(entry, keepVersion) {
          setFavoriteDraft(draftFrom(entry))
          if (!keepVersion || !favoriteHasVersion(entry, keepVersion)) {
            setFavoriteVersion(favoriteFirstVersion(entry))
          }
        }

        /** 这份清单里选中的那条（正在新增时没有）。 */
        function favoriteEntry() {
          if (favoriteAdding) return null
          return favoritesInMode.find((item) => favoriteKey(item) === favoriteSel) || null
        }

        /** 选中左栏的一条：右栏换成它的名字和两版文案。 */
        function selectFavorite(key) {
          const entry = favoritesInMode.find((item) => favoriteKey(item) === key) || null
          setFavoriteAdding(false)
          setFavoriteNotice('')
          setFavoriteSel(entry ? favoriteKey(entry) : '')
          seedFavoriteDraft(entry)
        }

        /** 这一版写了没有：没写也照样给空框，写就是补上这一版。 */
        function favoriteVersionWritten(providerId) {
          const draft = favoriteDraft.texts[providerId] || {}
          return Boolean(String(draft.text || '').trim())
        }

        /** 右栏现在有没有还没保存的改动（正在写的新条目也算）。 */
        function draftDirty() {
          if (favoriteAdding) {
            if (favoriteDraft.title.trim()) return true
            return PROVIDERS.some((each) => favoriteVersionWritten(each.id))
          }
          const entry = favoriteEntry()
          if (!entry) return false
          if (favoriteDraft.title !== String(entry.title || '')) return true
          return PROVIDERS.some((each) => {
            const before = favoriteVersionOf(entry, each.id)
            return String((favoriteDraft.texts[each.id] || {}).text || '') !== (before ? before.text : '')
          })
        }

        /** 哪几版有没保存的改动：版本页签上的小圆点和底部状态行都用这一份。 */
        function dirtyVersions() {
          if (!draftDirty()) return []
          const entry = favoriteAdding ? null : favoriteEntry()
          return PROVIDERS.filter((each) => {
            const before = favoriteVersionOf(entry, each.id)
            return String((favoriteDraft.texts[each.id] || {}).text || '') !== (before ? before.text : '')
          }).map((each) => each.id)
        }

        /** 保存成功后底部状态行写的时间，比如「14:03」。 */
        function favoriteSavedLabel() {
          const now = new Date()
          return ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2)
        }

        /**
         * 切条目 / 切清单 / 关窗 / Esc 之前先拦一下：没保存的改动还在草稿里，
         * 直接换人就是把它悄悄丢了。默认焦点落在「留下继续改」上。
         */
        function favoriteLeaveCopy(next) {
          const kind = next && next.kind
          if (kind === 'mode') {
            return {
              title: '这份清单里还有没保存的改动',
              text: '换到另一份清单之前先保存，否则这次的改动会丢掉。',
              ok: '不保存，换清单',
            }
          }
          if (kind === 'close') {
            return {
              title: '这条有改动还没保存',
              text: '关掉管理面板之前先保存，否则这次的改动会丢掉。',
              ok: '不保存，关掉',
            }
          }
          if (kind === 'add') {
            return {
              title: '这条有改动还没保存',
              text: '开始新增一条之前先保存，否则这次的改动会丢掉。',
              ok: '不保存，新增',
            }
          }
          return {
            title: '这条有改动还没保存',
            text: '换到别的条目前先保存，否则这次的改动会丢掉。',
            ok: '不保存，换过去',
          }
        }

        /** 切到另一份清单：选中那份的第一条，右栏跟着换。 */
        function enterFavoriteMode(mode) {
          const nextMode = mode === 'text2image' ? 'text2image' : 'image2image'
          setFavoriteMode(nextMode)
          setFavoriteAdding(false)
          setFavoriteNotice('')
          const first = sortByFavoriteOrder(favorites).find(
            (item) => favoriteModeOf(item) === nextMode,
          ) || null
          setFavoriteSel(first ? favoriteKey(first) : '')
          seedFavoriteDraft(first)
          setFavoriteSavedAt('')
        }

        /** 真换人：确认过（或本来就没改动）之后才走到这里。 */
        function applyFavoriteLeave(next) {
          setFavoriteLeave(null)
          const kind = next && next.kind
          if (kind === 'mode') {
            enterFavoriteMode(next.mode)
            return
          }
          if (kind === 'close') {
            closeFavoritesManager()
            return
          }
          if (kind === 'add') {
            beginAddFavoriteNow()
            return
          }
          selectFavorite(next && next.key)
        }

        /** 任何一次"离开当前草稿"的动作都先走这儿。 */
        function requestFavoriteLeave(next) {
          if (!draftDirty()) {
            applyFavoriteLeave(next)
            return
          }
          setFavoriteLeave(next)
        }

        /** 点另一份清单的页签：切之前先看守草稿。 */
        function requestFavoriteMode(mode) {
          if (mode === favoriteMode) return
          requestFavoriteLeave({ kind: 'mode', mode })
        }

        /** 点左栏某一条：先把上一份草稿的去留问清楚，再换人。 */
        function switchFavorite(nextKey) {
          if (!favoriteAdding && String(nextKey) === favoriteSel) return
          requestFavoriteLeave({ kind: 'item', key: String(nextKey || '') })
        }

        /** 点「＋ 新增一条」：先把上一份草稿的去留问清楚。 */
        function beginAddFavorite() {
          if (favoriteAdding) return
          requestFavoriteLeave({ kind: 'add' })
        }

        function beginAddFavoriteNow() {
          if (favoriteModeCount(favorites, favoriteMode) >= favoriteLimit) {
            setFavoriteNotice('这份清单已经满 ' + favoriteLimit + ' 条：先删一条再新增。')
            return
          }
          setFavoriteNotice('')
          setFavoriteAdding(true)
          setFavoriteSel('')
          setFavoriteDraft(draftFrom(null))
          setFavoriteVersion('h3')
          const name = typeof document !== 'undefined' && typeof document.getElementById === 'function'
            ? document.getElementById('glow-fav-name')
            : null
          if (name && typeof name.focus === 'function') name.focus()
        }

        /** 关掉管理面板（不再问）：清干净草稿，下次打开是新的。 */
        function closeFavoritesManager() {
          setFavoritesManageOpen(false)
          setFavoriteAdding(false)
          setFavoriteSel('')
          setFavoriteDraft(draftFrom(null))
          setFavoriteVersion('h3')
          setFavoriteNotice('')
          setFavoriteLeave(null)
        }

        /** 「完成」和右上角「关闭」：有没保存的改动就先问一句。 */
        function requestCloseFavoritesManager() {
          requestFavoriteLeave({ kind: 'close' })
        }

        /**
         * Esc 也按「关闭」这条路走：有没保存的改动同样先拦下确认。
         * 上面那层确认框开着的时候不处理，让浏览器先关它。
         */
        function onFavoritesShellKeyDown(event) {
          if (!event || event.key !== 'Escape') return
          if (favoriteLeave || confirmFavoriteVersion || confirmFavorite) return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          requestCloseFavoritesManager()
        }

        /** 列表只占一次 Tab：进去之后 ↑↓ 换条目（Home/End 到两头）。 */
        function onFavoritesListKeyDown(event) {
          if (!event) return
          // Alt+↑/↓ 是"挪一位"，归条目自己处理，别在这里又换人。
          if (event.altKey) return
          const keys = favoriteModeKeys()
          const at = keys.indexOf(favoriteSel)
          if (at < 0) return
          const next = event.key === 'ArrowDown' ? Math.min(keys.length - 1, at + 1)
            : event.key === 'ArrowUp' ? Math.max(0, at - 1)
              : event.key === 'Home' ? 0
                : event.key === 'End' ? keys.length - 1
                  : -1
          if (next < 0 || next === at) return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          switchFavorite(keys[next])
        }

        /** 清单页签：←→ / Home / End 换一份清单（切过去同样先看守草稿）。 */
        function onFavoriteModeKeyDown(event) {
          if (!event) return
          const ids = FAVORITE_MODE_LIST.map((each) => each.id)
          const at = Math.max(0, ids.indexOf(favoriteMode))
          const next = event.key === 'ArrowRight' ? (at + 1) % ids.length
            : event.key === 'ArrowLeft' ? (at - 1 + ids.length) % ids.length
              : event.key === 'Home' ? 0
                : event.key === 'End' ? ids.length - 1
                  : -1
          if (next < 0) return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          requestFavoriteMode(ids[next])
          const node = typeof document !== 'undefined' && typeof document.getElementById === 'function'
            ? document.getElementById('glow-fav-mode-' + ids[next])
            : null
          if (node && typeof node.focus === 'function') node.focus()
        }

        /** 版本页签：←→ / Home / End 换一版；焦点跟着选中项走。 */
        function onFavoriteVersionKeyDown(event) {
          if (!event) return
          const ids = PROVIDERS.map((each) => each.id)
          const at = Math.max(0, ids.indexOf(favoriteVersion))
          const next = event.key === 'ArrowRight' ? (at + 1) % ids.length
            : event.key === 'ArrowLeft' ? (at - 1 + ids.length) % ids.length
              : event.key === 'Home' ? 0
                : event.key === 'End' ? ids.length - 1
                  : -1
          if (next < 0) return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          setFavoriteVersion(ids[next])
          const node = typeof document !== 'undefined' && typeof document.getElementById === 'function'
            ? document.getElementById('glow-fav-ver-' + ids[next])
            : null
          if (node && typeof node.focus === 'function') node.focus()
        }

        function openFavoritesManager() {
          // 打开时先落到当前场景那一份清单：正在改图的，一进来就是改图那份。
          const mode = favoriteModeForScene(scenario)
          setFavoritesError('')
          setFavoriteNotice('')
          setFavoriteAdding(false)
          setFavoriteSel('')
          setFavoriteDraft(draftFrom(null))
          setFavoriteVersion('h3')
          setFavoriteMode(mode)
          setFavoriteSavedAt('')
          setFavoriteLeave(null)
          setFavoritesManageOpen(true)
          loadFavorites().then((items) => {
            // 一进来就选中第一条：右栏立刻有东西可改，不用先猜"要先点一下"。
            const ordered = sortByFavoriteOrder(Array.isArray(items) ? items : [])
            const first = ordered.find((item) => favoriteModeOf(item) === mode) || null
            setFavoriteSel(first ? favoriteKey(first) : '')
            seedFavoriteDraft(first)
          })
        }

        /**
         * 改名**不换 id**（走的是 /favorites/update），所以本机顺序里的座次天然不动。
         * 这里留着「按标题把座次换成新 key」的兜底：万一哪天宿主换了 id，这一条也
         * 不会掉到队尾——重命名一次就跑到最后，用户会以为顺序乱了。
         */
        function reseatFavoriteOrder(oldKey, items, title) {
          if (!oldKey || !Array.isArray(items)) return
          const created = items.find((entry) => String(entry.title || '') === String(title || ''))
          if (!created) return
          const nextKey = favoriteKey(created)
          if (!nextKey || nextKey === oldKey) return
          setFavoriteOrder((current) => {
            // 从没手动排过（本机还没有顺序）时，按眼前这一屏铺一份，只把那一条换名字：
            // 否则改名会让它变成"新条目"被顶到队首，用户会以为顺序乱了。
            const base = current.length ? current.slice() : favoriteKeys()
            const at = base.indexOf(oldKey)
            if (at < 0) return current
            const next = base.slice()
            next[at] = nextKey
            writeFavoriteOrder(next)
            return next
          })
        }

        /** 改名字：/favorites/update 只换标题，两版文案一个字都不动。 */
        async function updateFavoriteTitle(item, title) {
          const data = await call('/favorites/update', { method: 'POST', body: { id: item.id, title } })
          const items = Array.isArray(data.items) ? data.items : []
          setFavorites(items)
          if (Number(data.limit) > 0) setFavoriteLimit(Number(data.limit))
          return items
        }

        /** 改某一版的文案：/favorites/update { id, provider, text }，只动这一版。 */
        async function updateFavoriteVersion(item, id, text) {
          const data = await call('/favorites/update', {
            method: 'POST',
            body: { id: item.id, provider: id, text },
          })
          const items = Array.isArray(data.items) ? data.items : []
          setFavorites(items)
          if (Number(data.limit) > 0) setFavoriteLimit(Number(data.limit))
          return items
        }

        /**
         * 点「删除这一版」：先问一句（默认焦点在「不删了」）。
         * 最后一版干脆不给问：删掉它这条就成了空卡片，要删就删整条。
         */
        function requestRemoveFavoriteVersion(item, providerId) {
          if (!item) return
          if (favoriteVersionList(item).filter((each) => each.version).length <= 1) {
            setFavoriteNotice(
              '这是「' + (item.title || '未命名') + '」唯一的版本：删掉这条就空了，要删请点「删除这条」。',
            )
            return
          }
          setConfirmFavoriteVersion({
            id: item.id,
            provider: providerId,
            title: String(item.title || ''),
          })
        }

        /**
         * 确认之后才真的删这一版：/favorites/update { id, provider, remove: true }。
         * 另一版和这条的名字一个字都不动。
         */
        async function removeFavoriteVersionNow(id, providerId, title) {
          setFavoritesBusy(true)
          setFavoritesError('')
          try {
            const data = await call('/favorites/update', {
              method: 'POST',
              body: { id, provider: providerId, remove: true },
            })
            const items = Array.isArray(data.items) ? data.items : []
            setFavorites(items)
            if (Number(data.limit) > 0) setFavoriteLimit(Number(data.limit))
            // 只清掉刚删那一版的草稿：另一版上没保存的改动要留在框里，不能被顺手抹掉。
            setFavoriteDraft((current) => ({
              ...current,
              texts: { ...current.texts, [providerId]: { text: '' } },
            }))
            const saved = items.find((row) => row.id === id) || null
            if (favoriteVersion === providerId) setFavoriteVersion(favoriteFirstVersion(saved))
            setFavoriteSavedAt(favoriteSavedLabel())
            notify('已删掉「' + (title || '未命名') + '」的 ' + providerLabel(providerId) + ' 版')
          } catch (err) {
            setFavoritesNoticeOrError(err.message)
          } finally {
            setFavoritesBusy(false)
          }
        }

        /** 服务端的原话放右栏提示区（改名的 409 就在这里），不吞掉。 */
        function setFavoritesNoticeOrError(message) {
          setFavoriteNotice(String(message || ''))
        }

        /**
         * 右栏新增一条：至少有写一版文案。写完的那几版各 POST 一次 /favorites——
         * 第一次建条目，第二次同标题就并成另一版（宿主回 merged），所以两版都写
         * 也只多出一条。`mode` 决定它进哪一份清单。存完选中它。
         */
        async function createFavorite(title, versions, mode) {
          const written = versions.filter((each) => each.text)
          setFavoritesBusy(true)
          setFavoritesError('')
          setFavoriteNotice('')
          try {
            let items = favorites
            let duplicate = true
            for (const each of written) {
              const data = await call('/favorites', {
                method: 'POST',
                body: { title, text: each.text, mode, provider: each.id },
              })
              items = Array.isArray(data.items) ? data.items : items
              setFavorites(items)
              if (Number(data.limit) > 0) setFavoriteLimit(Number(data.limit))
              if (!data.duplicate) duplicate = false
            }
            if (!duplicate) rememberNewFavorite(items, title)
            setFavoriteAdding(false)
            const created = items.find((entry) => String(entry.title || '') === title) || null
            setFavoriteSel(created ? favoriteKey(created) : '')
            seedFavoriteDraft(created)
            setFavoriteSavedAt(favoriteSavedLabel())
            notify(duplicate
              ? '这条已经在常用里了'
              : written.length > 1
                ? '已存成 ' + written.map((each) => providerLabel(each.id)).join(' + ') + ' 两版'
                : '已存为 ' + providerLabel(written[0].id) + ' 版常用提示词')
          } catch (err) {
            setFavoritesNoticeOrError(err.message)
          } finally {
            setFavoritesBusy(false)
          }
        }

        /**
         * 右栏的「保存修改」：名字改了就改名，哪一版文案改了就跟哪一版。
         * 每一版各发一次 /favorites/update，互不牵连——改 A 版不会把 B 版弄丢。
         * 所有校验先做完再发请求：改到一半失败，比一个字都没改更让人糊涂。
         */
        async function saveFavoriteDraft() {
          const entry = favoriteEntry()
          if (!favoriteAdding && !entry) {
            setFavoritesError('先在左边选一条')
            return
          }
          const title = favoriteDraft.title.trim()
          if (!title) {
            setFavoritesError('先给这条起个名字')
            return
          }
          const versions = PROVIDERS.map((each) => {
            const draft = favoriteDraft.texts[each.id] || {}
            const before = favoriteVersionOf(entry, each.id)
            return { id: each.id, text: String(draft.text || '').trim(), before }
          })
          setFavoriteNotice('')
          if (!versions.some((each) => each.text)) {
            setFavoritesError('这一条至少要有一份文案')
            return
          }
          const emptied = versions.find((each) => !each.text && each.before)
          if (emptied) {
            setFavoritesError(
              providerLabel(emptied.id) + ' 版的文案清空了；不想留这一版就点正文下面的「删除这一版」',
            )
            return
          }
          if (favoriteAdding) {
            await createFavorite(title, versions, favoriteMode)
            return
          }
          const oldKey = favoriteKey(entry)
          const titleChanged = title !== String(entry.title || '')
          const changed = versions.filter(
            (each) => each.text && each.text !== (each.before ? each.before.text : ''),
          )
          if (!titleChanged && !changed.length) {
            setFavoriteNotice('这条没有改动')
            return
          }
          setFavoritesBusy(true)
          setFavoritesError('')
          try {
            let items = favorites
            if (titleChanged) items = await updateFavoriteTitle(entry, title)
            for (const each of changed) {
              items = await updateFavoriteVersion(entry, each.id, each.text)
            }
            reseatFavoriteOrder(oldKey, items, title)
            const saved = items.find((row) => String(row.title || '') === title) || entry
            setFavoriteSel(favoriteKey(saved))
            seedFavoriteDraft(saved, favoriteVersion)
            setFavoriteSavedAt(favoriteSavedLabel())
            setFavoriteNotice('')
            const said = []
            if (titleChanged) said.push('名字')
            if (changed.length) said.push(changed.map((each) => providerLabel(each.id) + ' 版').join('、'))
            notify('已改好' + said.join('和'))
          } catch (err) {
            // 服务端说的原话（比如改名撞了同名 409）原样放在右栏提示区。
            setFavoritesNoticeOrError(err.message)
          } finally {
            setFavoritesBusy(false)
          }
        }
        const PANES = ['works', 'archive']

        /**
         * 切页签：选中即加载。归档箱不再是折叠区，切过去就是它那一栏。
         */
        function selectPane(id) {
          if (id === pane) return
          setPane(id)
          if (id === 'archive') refreshArchived()
          // 换栏从顶部看起，不继承上一栏的滚动位置
          scrollResultsTop()
        }

        /** 方向键在页签之间移动（Home/End 到两头）；焦点跟着选中项走。 */
        function onTabKeyDown(event) {
          const key = event.key
          if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return
          event.preventDefault()
          const at = Math.max(0, PANES.indexOf(pane))
          const nextIndex = key === 'Home' ? 0
            : key === 'End' ? PANES.length - 1
              : key === 'ArrowRight' ? (at + 1) % PANES.length
                : (at - 1 + PANES.length) % PANES.length
          const next = PANES[nextIndex]
          selectPane(next)
          const ref = next === 'works' ? worksTabRef : archiveTabRef
          if (ref.current && typeof ref.current.focus === 'function') ref.current.focus()
        }

        function applySettingsDraft(data) {
          // A partial payload must never half-apply: the dialog reads
          // settingsData.defaults right away.
          if (!data || !data.settings) return
          const settings = data.settings
          setSettingsData(data)
          setSettingsDraft({
            // 两个服务：缺省是 H3（老配置里根本没有这两个键）。
            imageProvider: settings.imageProvider === 'qwen' ? 'qwen' : 'h3',
            imageQwenBaseUrl: settings.imageQwenBaseUrl || '',
            imageApiMode: settings.imageApiMode,
            imageBaseUrl: settings.imageBaseUrl,
            imageSyncBaseUrl: settings.imageSyncBaseUrl,
            outputDir: settings.outputDir || '',
            imageTimeoutMs: settings.imageTimeoutMs,
            // Absent means "on": the viewer explains the missing original from this.
            keepReferenceCopies: settings.keepReferenceCopies !== false,
          })
        }

        /**
         * 保存设置的那一份正文：永远是白名单里那 8 项，不多不少。
         *
         * 面板里删掉一项、请求里还带着它，等于把旧值又写回去一次；反过来只发改过
         * 的那两项，宿主那一侧也没答应过"缺的保持不变"。所以两边都按同一份白名单
         * 出正文，缺的用本机现值兜底。
         */
        function settingsBody(base, patch) {
          const source = base || {}
          const defaults = (settingsData && settingsData.defaults) || {}
          const body = {
            imageProvider: source.imageProvider === 'qwen' ? 'qwen' : 'h3',
            imageQwenBaseUrl: source.imageQwenBaseUrl || defaults.imageQwenBaseUrl || '',
            imageApiMode: source.imageApiMode === 'sync' ? 'sync' : 'queue',
            imageBaseUrl: source.imageBaseUrl || defaults.imageBaseUrl || '',
            imageSyncBaseUrl: source.imageSyncBaseUrl || defaults.imageSyncBaseUrl || '',
            outputDir: source.outputDir || '',
            imageTimeoutMs: Number(source.imageTimeoutMs) || 1800000,
            keepReferenceCopies: source.keepReferenceCopies !== false,
          }
          const merged = Object.assign(body, patch || {})
          // Qwen 只走队列：选了它就不可能同时是"直连"。
          if (merged.imageProvider === 'qwen') merged.imageApiMode = 'queue'
          return merged
        }

        /**
         * 当场切服务：先把界面切过去（胶囊立刻跟着变，上限跟着换），再把这次
         * 的选择写回设置——**不存 localStorage**，换台机器跟着配置文件走。
         */
        function pickProvider(id) {
          const next = id === 'qwen' ? 'qwen' : 'h3'
          if (next === provider) return
          setProviderChoice(next)
          persistProvider(next)
        }

        async function persistProvider(next) {
          const label = (PROVIDERS.find((item) => item.id === next) || {}).label || next
          const base = settingsData && settingsData.settings
          if (!base) {
            // 设置还没读回来：此刻发出去只会把本机地址清成空串。先只对本次生效，
            // 并且明说没记住，而不是假装存好了。
            notify('已切到 ' + label + '（设置还没读回来，这次先只按本次算）')
            refreshCaps()
            return
          }
          try {
            const data = await call('/settings', {
              method: 'POST',
              body: settingsBody(base, { imageProvider: next }),
            })
            applySettingsDraft(data)
            notify('已切到 ' + label)
          } catch (err) {
            failToast('没记住这次切换：' + err.message)
          }
          // 不管存没存下来，状态区都按新服务问一次。
          refreshCaps()
        }

        const loadSettings = React.useCallback(() => {
          return call('/settings')
            .then(applySettingsDraft)
            .catch((err) => setSettingsError('读不到设置：' + err.message))
        }, [])

        async function saveSettingsDraft() {
          setSettingsBusy(true)
          setSettingsError('')
          setSettingsTest(null)
          try {
            const applied = await call('/settings', { method: 'POST', body: settingsBody(settingsDraft) })
            applySettingsDraft(applied)
            // 被收口的那几项要说一声：填了个空地址、把等待填成 0，保存后都会被换成
            // 默认值。不吭声，用户会以为「我填的那个数生效了」。
            const notes = settingsClampNotes(settingsDraft)
            notify('模型服务设置已保存并生效' + (notes.length ? '；' + notes.join('；') : ''))
            refreshCaps()
            refreshHistory()
          } catch (err) {
            setSettingsError(err.message)
          } finally {
            setSettingsBusy(false)
          }
        }

        /**
         * 保存前先说清哪几项会被换成默认值。判据是「用户填的原文」与「真正会生效的值」
         * 之间的差别——`settingsBody` 会把空的地址补成默认地址，宿主再把等待时长夹到
         * 1–120 分钟（空值按 30 分钟）。
         */
        function settingsClampNotes(raw) {
          const source = raw || {}
          const sent = settingsBody(source)
          const notes = []
          const rawText = String(source.imageTimeoutMs === undefined || source.imageTimeoutMs === null ? '' : source.imageTimeoutMs).trim()
          const rawMs = Number(rawText)
          // 与宿主同一条算式：发出去的值再夹到 1–120 分钟（空 / 0 在 settingsBody 里已经补成 30 分钟）。
          const expectedMs = Math.min(7200000, Math.max(60000, Number.isFinite(rawMs) && rawMs !== 0 ? rawMs : 1800000))
          const minutes = Math.max(1, Math.round(expectedMs / 60000))
          if (!rawText || !Number.isFinite(rawMs) || rawMs === 0) {
            notes.push('直连等待留空，已按默认 ' + minutes + ' 分钟保存')
          } else if (rawMs < 60000 || rawMs > 7200000) {
            notes.push('直连等待只认 1–120 分钟，已按 ' + minutes + ' 分钟保存')
          }
          const addressNote = (label, key) => {
            if (!String(source[key] || '').trim() && String(sent[key] || '').trim()) {
              notes.push(label + '留空，已用默认地址（不是断开连接）')
            }
          }
          addressNote('队列地址', 'imageBaseUrl')
          addressNote('Qwen 地址', 'imageQwenBaseUrl')
          addressNote('直连地址', 'imageSyncBaseUrl')
          return notes
        }

        async function testSettingsDraft() {
          setSettingsBusy(true)
          setSettingsError('')
          setSettingsTest(null)
          try {
            setSettingsTest(
              await call('/settings/test', {
                method: 'POST',
                body: {
                  imageApiMode: settingsDraft.imageApiMode,
                  imageBaseUrl: settingsDraft.imageBaseUrl,
                  imageSyncBaseUrl: settingsDraft.imageSyncBaseUrl,
                  // 测的必须是当前选中的那台：只测 H3 会把 Qwen 的地址说成"连上了"。
                  imageProvider: settingsDraft.imageProvider === 'qwen' ? 'qwen' : 'h3',
                  imageQwenBaseUrl: settingsDraft.imageQwenBaseUrl || '',
                },
              }),
            )
          } catch (err) {
            setSettingsError(err.message)
          } finally {
            setSettingsBusy(false)
          }
        }

        async function resetSettingsDraft() {
          setSettingsBusy(true)
          setSettingsError('')
          setSettingsTest(null)
          try {
            applySettingsDraft(await call('/settings/reset', { method: 'POST', body: {} }))
            notify('已恢复默认地址')
            refreshCaps()
            refreshHistory()
          } catch (err) {
            setSettingsError(err.message)
          } finally {
            setSettingsBusy(false)
          }
        }

        // ------------------------------------------------------- 配置搬家

        /**
         * 导出：拿 Host 组装好的那份，再按同样的缩进写成文件。
         *
         * The bytes are re-printed here rather than saved as the response body,
         * so the file always carries the documented two-space layout even if the
         * transport ever changes; the format itself is decided in one place, the
         * Host.
         */
        async function exportConfig() {
          setConfigBusy(true)
          setConfigError('')
          try {
            const data = await call('/config/export')
            saveConfigFile(JSON.stringify(data, null, 2), configFileName())
            notify('已导出配置文件')
          } catch (err) {
            setConfigError('导出没成功：' + err.message)
          } finally {
            setConfigBusy(false)
          }
        }

        /**
         * 文件里的常用提示词**实际会进来几条**。
         *
         * 契约是「按顺序取前 10 条、同一句话只留一条」，所以确认框不该先报「13 条」
         * 再补一句「超出的不会进来」——那等于让人自己算一遍。这里按同一条规矩先算
         * 出来：会进来几条写在正文里，丢掉的那几条写在下面。
         */
        function configImportCounts(list) {
          const items = Array.isArray(list) ? list : []
          const cap = Math.max(1, Number(favoriteLimit) || 10)
          const head = items.slice(0, cap)
          const seen = new Set()
          let named = 0
          for (const item of head) {
            const text = String(item && item.text !== undefined && item.text !== null ? item.text : '').trim()
            if (!text) continue
            named += 1
            seen.add(text)
          }
          return {
            total: items.length,
            limit: cap,
            incoming: seen.size,
            overLimit: Math.max(0, items.length - head.length),
            duplicate: named - seen.size,
          }
        }

        /** 丢掉的那几条是怎么丢的：一句白话，只列真的发生了的情况。 */
        function configDroppedText(counts) {
          const parts = []
          if (counts.overLimit > 0) {
            parts.push('还有 ' + counts.overLimit + ' 条超过 ' + counts.limit + ' 条上限，不会进来')
          }
          if (counts.duplicate > 0) {
            parts.push('另有 ' + counts.duplicate + ' 条和前面的重复，只留第一条')
          }
          if (parts.length === 0) return ''
          return '文件里共 ' + counts.total + ' 条常用提示词：' + parts.join('；') + '。'
        }

        /**
         * 选好文件只是读进来看，不动任何东西：覆盖要再点一次，还要过一次确认。
         * A file picked by mistake is the most likely thing to happen here, and
         * it must cost nothing.
         */
        async function pickConfigFile(event) {
          const files = (event && event.target && Array.from(event.target.files || [])) || []
          // Cleared so picking the same file twice fires again.
          if (event && event.target) event.target.value = ''
          if (files.length === 0) return
          setConfigError('')
          setConfigTruncated(0)
          setConfigFile(null)
          setConfigAsk(false)
          const file = files[0]
          let text = ''
          try {
            text = await file.text()
          } catch {
            setConfigError('这个文件读不出来，请再选一次。')
            return
          }
          let parsed = null
          try {
            parsed = JSON.parse(text)
          } catch {
            setConfigError('这不是配置文件：内容不是合法的 JSON，请选「导出配置文件」生成的那一份。')
            return
          }
          const problem = configFileProblem(parsed)
          if (problem) {
            setConfigError(problem)
            return
          }
          setConfigFile({ name: file.name || '配置文件', data: parsed })
        }

        /**
         * 导入=整体替换。确认之后才发请求；Host 那边先校验再落盘，所以被拒的
         * 文件不会留下半套配置。成功后重新读设置与常用提示词，界面立刻是新
         * 的那一套，而不是等下次打开面板。
         */
        async function importConfig() {
          if (!configFile) return
          setConfigAsk(false)
          setConfigBusy(true)
          setConfigError('')
          try {
            const data = await call('/config/import', { method: 'POST', body: configFile.data })
            setConfigFile(null)
            setConfigTruncated(Number(data && data.favorites && data.favorites.truncated) || 0)
            notify('配置已导入')
            await loadSettings()
            loadFavorites()
            refreshCaps()
          } catch (err) {
            setConfigError('导入没成功：' + err.message)
          } finally {
            setConfigBusy(false)
          }
        }

        /** Reports back whether it went through: the viewer only flips its own
         *  label after the server agreed, so a failure cannot leave a menu that
         *  says the opposite of what happened. */
        async function setArchived(name, archived) {
          try {
            await call('/archive', { method: 'POST', body: { name, archived } })
            if (archived) {
              setResults((current) => current.filter((item) => item.name !== name))
              // 收进归档就等于从「我的作品」里拿掉：历史那一栏也当场少一张，
              // 不然要等下一次读历史才消失。
              setHistory((current) => current.filter((item) => item.name !== name))
              setViewer((current) => {
                if (!current) return current
                const list = current.list.filter((item) => item.name !== name)
                return list.length === 0 ? null : { list, index: Math.min(current.index, list.length - 1) }
              })
            }
            refreshHistory()
            if (pane === 'archive') refreshArchived()
            notify(archived ? '已收进归档，主界面不再显示' : '已从归档移回主列表')
            return true
          } catch (err) {
            setError(err.message)
            return false
          }
        }

        const syncJobs = React.useCallback(() => {
          return call('/jobs')
            .then((data) => {
              setPollError('')
              setActiveJobs(Array.isArray(data.active) ? data.active : [])
              const finished = Array.isArray(data.recent) ? data.recent : []
              // Kept for the viewer (a job's refUrls) and for the 最近记录 list.
              setRecentJobs(finished)
              if (Number(data.recordLimit) > 0) setRecordLimit(Number(data.recordLimit))
              // Read again by the unmount hand-off, which must not see a stale list.
              recentRef.current = finished

              // On the first read, only remember what already happened: those
              // jobs belong to earlier visits and must not overwrite "本次结果".
              if (!primed.current) {
                primed.current = true
                for (const job of finished) consumed.current.add(job.id)
                return
              }

              const newlyDone = []
              let failure = ''
              let unretrieved = null
              for (const job of finished) {
                if (consumed.current.has(job.id)) continue
                consumed.current.add(job.id)
                if (job.status === 'done' && Array.isArray(job.items) && job.items.length > 0) {
                  newlyDone.push(job)
                } else if (job.status === 'unretrieved') {
                  // Not a failure and not silent either: the image is sitting on
                  // the server, and the user is the only one who can decide to go
                  // get it. Staying quiet here is what made it feel like a loss.
                  unretrieved = job
                } else if (job.status === 'failed') {
                  // A canceled job is not a failure — it is what the user asked
                  // for, and it stays quiet here.
                  failure = job.error || '这次没成功，换个描述再试一次'
                }
              }
              // `recent` is newest-first, so the freshest result stays on top.
              if (newlyDone.length > 0) {
                for (const job of newlyDone) announced.current.add(job.id)
                const items = newlyDone.reduce((acc, job) => acc.concat(job.items), [])
                setResults(items)
                if (toastTimer.current) clearTimeout(toastTimer.current)
                setToast({
                  id: Math.random().toString(36).slice(2), kind: 'info',
                  text: '做好了：' + items.length + ' 张，已存到本机',
                })
                toastTimer.current = setTimeout(() => setToast(null), 3000)
                const seedOf = items[0] && items[0].seed
                if (seedOf !== undefined && seedOf !== null) setSeedValue(String(seedOf))
                refreshHistory()
              }
              if (unretrieved) {
                announced.current.add(unretrieved.id)
                // A persistent toast: unlike a failure this one can still be
                // fixed, so it stays until dismissed.
                if (toastTimer.current) clearTimeout(toastTimer.current)
                setToast({
                  id: Math.random().toString(36).slice(2),
                  kind: 'info',
                  text: '有一条结果待取回：任务还在服务端，重新打开面板会自动再取一次，也可以点「继续取回」',
                })
              }
              if (failure) {
                if (toastTimer.current) clearTimeout(toastTimer.current)
                setToast({ id: Math.random().toString(36).slice(2), kind: 'bad', text: failure })
              }
            })
            .catch((err) => {
              // Never leave the page stuck on a spinner: say what happened and
              // let the user retry, instead of pretending a job is still running.
              setPollError('读不到任务进度：' + err.message)
              setActiveJobs([])
            })
        }, [refreshHistory])

        React.useEffect(() => {
          refreshCaps()
          refreshHistory()
          // 重新打开面板时先按任务号补拉一次待取回任务，再读列表——
          // 跟踪曾因网络/设备原因断掉的任务不再要求用户手动点「继续取回」。
          call('/jobs/refresh', { method: 'POST' })
            .catch(() => {})
            .finally(() => syncJobs())
          loadFavorites()
          loadSettings()
        }, [refreshCaps, refreshHistory, syncJobs, loadFavorites, loadSettings])

        React.useEffect(() => {
          const id = setInterval(() => {
            syncJobs()
            // 两套队列的状态跟着**同一拍**走：capabilities 里本来就带着 queues，
            // 所以不为队列另开一个轮询（那才是平白多出来的高频请求）。宿主那边
            // 单次探活 ≤1.5 秒、结果缓存 ~15 秒，界面按 2.5 秒读一次只是读缓存。
            refreshCaps(true)
          }, 2500)
          return () => clearInterval(id)
        }, [syncJobs, refreshCaps])

        // ---- clipboard: remember whether the last click landed in this panel,
        // so Ctrl+V is taken over here and nowhere else.
        React.useEffect(() => {
          const onDown = (event) => {
            armedRef.current = Boolean(rootRef.current && rootRef.current.contains(event.target))
          }
          window.addEventListener('pointerdown', onDown, true)
          return () => window.removeEventListener('pointerdown', onDown, true)
        }, [])

        // ---- viewer: wheel zoom has to be a non-passive native listener, or
        // preventDefault() cannot stop the page from scrolling.
        React.useEffect(() => {
          const el = stageRef.current
          if (!el || (!viewer && !pairViewer)) return undefined
          const onWheel = (event) => {
            if (viewerActual) return
            event.preventDefault()
            zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12)
          }
          el.addEventListener('wheel', onWheel, { passive: false })
          return () => el.removeEventListener('wheel', onWheel)
        }, [viewer, pairViewer, viewerActual])

        // Keep the selected thumbnail inside the strip: arrows and clicks can
        // move the selection past the visible slice.
        React.useEffect(() => {
          const strip = stripRef.current
          if (!strip || typeof strip.querySelector !== 'function') return
          const current = strip.querySelector('[aria-current="true"]')
          if (current && typeof current.scrollIntoView === 'function') {
            current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          }
        }, [viewer && viewer.index])

        // 左右方向键翻页（滑动对比时微调分界线）；+/- 缩放。Esc 交给原生 <dialog>，不另写一套。
        React.useEffect(() => {
          if (!viewer && !pairViewer) return undefined
          const current = viewer ? viewer.list[Math.min(viewer.index, viewer.list.length - 1)] : null
          const onKey = (event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              const dir = event.key === 'ArrowRight' ? 1 : -1
              // 两张作品对比没有「翻页」：左右方向键只在滑动对比里微调分界线。
              if (pairViewer) {
                if (compareLayout === 'wipe') {
                  event.preventDefault()
                  setCut((value) => Math.min(100, Math.max(0, value + dir * 4)))
                }
                return
              }
              if (
                viewerMode === 'compare' &&
                compareLayout === 'wipe' &&
                refCopyUrlsOf(current).length > 0
              ) {
                event.preventDefault()
                setCut((value) => Math.min(100, Math.max(0, value + dir * 4)))
              } else if (viewer.list.length > 1) {
                event.preventDefault()
                stepViewer(dir)
              }
              return
            }
            if (event.key === '+' || event.key === '=') {
              event.preventDefault()
              zoomBy(1.25)
            } else if (event.key === '-' || event.key === '_') {
              event.preventDefault()
              zoomBy(0.8)
            }
          }
          window.addEventListener('keydown', onKey)
          return () => window.removeEventListener('keydown', onKey)
        }, [viewer, pairViewer, viewerMode, compareLayout])

        const imageCaps = caps && caps.image ? caps.image : null
        const imageOk = imageCaps ? Boolean(imageCaps.ok) : caps ? false : undefined
        const maxEdge = (imageCaps && imageCaps.maxEdge) || 2048
        const multiple = (imageCaps && imageCaps.multipleOf) || 32
        const timeoutMs = (caps && caps.imageTimeoutMs) || 1800000
        // With the queue, the wait is a server-side task, so a long estimate is
        // no reason to refuse; only the old direct call has a per-request limit.
        const queueMode = Boolean(imageCaps && imageCaps.mode === 'queue')

        // ---- 图像服务（H3 / Qwen）。选中的那个决定上限、地址，以及顶栏高亮哪一枚。
        // 顺序是：这一次面板里点的 → 设置里存着的 → 服务端在 capabilities 里说的。
        const settingsProvider = (settingsData && settingsData.settings && settingsData.settings.imageProvider) || ''
        const capsProvider = caps && (caps.provider === 'qwen' || caps.provider === 'h3') ? caps.provider : ''
        const provider = providerChoice ||
          (settingsProvider === 'qwen' || settingsProvider === 'h3' ? settingsProvider : '') ||
          capsProvider ||
          'h3'
        const providerList = React.useMemo(
          () => (caps && Array.isArray(caps.providers) ? caps.providers.filter(Boolean) : []),
          [caps],
        )
        // 服务端没给这一项时按 H3 的老口径兜底，面板不至于因为少一个字段就用不了。
        const providerInfo = React.useMemo(
          () => providerList.find((item) => item && item.id === provider) || null,
          [providerList, provider],
        )
        const maxBatch = Math.max(1, Number(providerInfo && providerInfo.maxBatch) || 2)
        const maxRefs = Math.max(1, Number(providerInfo && providerInfo.maxReferences) || 1)
        // 两套队列各自的状态。没有这份数据（老宿主、测试替身）就整块不出现，
        // 而不是画两枚「状态未知」的胶囊占着顶栏。
        const queues = caps && caps.queues && typeof caps.queues === 'object' ? caps.queues : null

        // 换服务就换上它自己的上限：Qwen 一次只出 1 张，面板里还留着「2 张」会让
        // 下一次提交按旧上限发出去。替用户改选项要留一句说明——改完就没了，用户会
        // 一直以为自己选的还是 2 张。
        React.useEffect(() => {
          if (batch <= maxBatch) return
          setBatch(maxBatch)
          setBatchFell({ from: batch, to: maxBatch })
        }, [batch, maxBatch])

        const firstRef = refs.length > 0 ? refs[0] : null
        const autoSize = React.useMemo(() => {
          if (!firstRef || !firstRef.w || !firstRef.h) return null
          const budget = (DENSITY.find((item) => item.id === density) || DENSITY[1]).area
          return fitSize(firstRef.w, firstRef.h, budget, multiple, 256, maxEdge)
        }, [firstRef, density, multiple, maxEdge])

        // In reference mode the output framing may follow the source photo; the
        // pixel budget stays a separate, recommended choice.
        const followSource = scenario !== 'text' && ratio === 'source'
        const ratioChoice = RATIOS.find((item) => item.id === ratio) || RATIOS[0]
        const tableSize = ratioChoice.pixels[density] || ratioChoice.pixels.normal
        const effectiveSize = customSize.trim()
          ? customSize.trim()
          : followSource && autoSize
            ? autoSize.text
            : tableSize
        const sizeCheck = React.useMemo(() => {
          const match = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(effectiveSize)
          if (!match) return { valid: false, msg: '请写成「宽x高」，例如 1024x1024' }
          const w = Number(match[1])
          const hgt = Number(match[2])
          const problems = []
          if (w % multiple !== 0 || hgt % multiple !== 0) problems.push('宽和高要是 ' + multiple + ' 的整数倍')
          if (w < 256 || hgt < 256) problems.push('宽和高不能小于 256')
          if (w > maxEdge || hgt > maxEdge) problems.push('宽和高不能大于 ' + maxEdge)
          const snapped = Math.min(maxEdge, Math.max(256, Math.round(w / multiple) * multiple))
          const snappedH = Math.min(maxEdge, Math.max(256, Math.round(hgt / multiple) * multiple))
          return {
            valid: problems.length === 0,
            msg: problems.join('；'),
            snapTo: problems.length ? snapped + 'x' + snappedH : '',
            pixels: w * hgt,
            minSide: Math.min(w, hgt),
          }
        }, [effectiveSize, multiple, maxEdge])

        const templateFilled = Boolean(
          templateDraft.hero.trim() || templateDraft.look.trim() || templateDraft.scene.trim() ||
            templateDraft.text.trim() || templateDraft.mood !== TEMPLATE_MOOD_DEFAULT,
        )
        // 精修只用一张图：换一次就是换掉这张，所以没有"第 2 张"这回事。
        // 服务若比产品规则更严（Qwen 的 maxReferences 就是 1），以更严的一边为准。
        const refLimit = Math.max(0, Math.min(1, maxRefs))
        const refCount = scenario === 'text' ? 0 : refs.length
        const expected = estimateSeconds(effectiveSize, refCount, scenario === 'text' ? batch : 1)
        const tooSlow = !queueMode && expected * 1000 > timeoutMs * 0.95

        // One draft per scenario. `draftTarget` is where typing goes right now.
        const draftTarget = scenario === 'text' ? 'text' : scenario
        const textPrompt = drafts.text
        const editNote = drafts[draftTarget] || ''
        const densityChoice = DENSITY.find((item) => item.id === density) || DENSITY[1]

        /** Write into one scenario's draft; the other two are never touched. */
        function writeDraft(target, value) {
          setDrafts((current) => ({
            ...current,
            [target]: typeof value === 'function' ? value(current[target] || '') : value,
          }))
        }

        // One line, two facts, and the pixel size on the right — the full picker
        // only appears when this line is clicked.
        const sizeLine = [
          followSource ? SOURCE_RATIO.label : ratioChoice.label,
          densityChoice.label,
          scenario === 'text' ? batch + ' 张' : '',
        ].filter(Boolean).join(' · ')
        const sizeCap = prettySize(customSize.trim() || effectiveSize)

        const running = activeJobs.length
        // 只把**报了百分比**的任务算进平均值：Qwen 报 null，把它当 0 会把一条
        // 正在跑的队列表成「0%」，那是"没动"的意思，与事实相反。
        const knownPercents = activeJobs.map(percentOf).filter((value) => value !== null)
        const runningPercent = knownPercents.length > 0
          ? Math.round(knownPercents.reduce((sum, value) => sum + value, 0) / knownPercents.length)
          : null
        const taskLabel = running === 0
          ? '任务'
          : runningPercent === null
            ? running + ' 个任务 · 进行中'
            : running + ' 个任务 · ' + runningPercent + '%'
        // 连接状态说的是**当前这个服务**：选了 Qwen 却还显示 H3 的「已连接」，
        // 等于告诉用户可以出图了。
        const providerAvailable = providerInfo && providerInfo.available !== undefined
          ? Boolean(providerInfo.available)
          : imageOk
        const connTone = capsLoading ? '' : providerAvailable ? 'ok' : 'bad'
        const connLabel = capsLoading ? '检查中' : providerAvailable ? '已连接' : '未连接'

        /**
         * 一套队列的胶囊文字：「H3 空闲 · 排队 0」「Qwen 忙 · 排队 2」。
         * 数据全来自 capabilities.queues，界面自己不去戳队列接口。
         */
        function queueOf(id) {
          if (!queues) return null
          const value = queues[id]
          return value && typeof value === 'object' ? value : null
        }

        function queueLabelOf(item) {
          const queue = queueOf(item.id)
          if (!queue) return item.short + ' 状态未知'
          if (queue.ok === false) return item.short + ' 未连接'
          const queued = Number(queue.queued) || 0
          return item.short + ' ' + (Number(queue.running) > 0 ? '忙' : '空闲') + ' · 排队 ' + queued
        }

        function queueToneOf(item) {
          const queue = queueOf(item.id)
          if (!queue) return ''
          if (queue.ok === false) return 'bad'
          return Number(queue.running) > 0 ? 'busy' : 'ok'
        }

        function queueTitleOf(item) {
          const queue = queueOf(item.id)
          const where = queue && queue.baseUrl ? queue.baseUrl : '地址不明'
          const model = queue && queue.model ? '，模型 ' + queue.model : ''
          return item.label + '：' + where + model + '。点一下切到这个服务。'
        }
        const jobsAnchor = React.useRef(null)
        const resultsRef = React.useRef(null)
        // 结果栏滚下去以后才浮出「回到顶部」：在顶部时它只会挡着第一行。
        const [resultsScrolled, setResultsScrolled] = React.useState(false)

        /** 换页签时用得上：把这一栏滚回顶部，不继承上一栏的位置。 */
        function scrollResultsTop() {
          const node = resultsRef.current ||
            (typeof document !== 'undefined' && document.querySelector
              ? document.querySelector('.mw-results')
              : null)
          if (!node) return
          if (typeof node.scrollTo === 'function') node.scrollTo({ top: 0, behavior: 'smooth' })
          else node.scrollTop = 0
        }

        /** 滚过约一屏就露出「回到顶部」；回到顶部时再收起来。 */
        function onResultsScroll(event) {
          const top = Number(event && event.currentTarget && event.currentTarget.scrollTop) || 0
          setResultsScrolled(top > 320)
        }

        const backToTop = resultsScrolled
          ? h(
              'button',
              {
                type: 'button', className: 'mw-backtop', title: '回到列表顶部',
                onClick: () => {
                  scrollResultsTop()
                  setResultsScrolled(false)
                },
              },
              '↑ 回到顶部',
            )
          : null

        function jumpToJobs() {
          const node = jobsAnchor.current
          if (node && node.scrollIntoView) node.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }

        // Ctrl+V is only claimed in the edit scenarios, and only when the
        // clipboard actually holds an image.
        React.useEffect(() => {
          if (scenario === 'text') return undefined
          window.addEventListener('paste', onPaste)
          return () => window.removeEventListener('paste', onPaste)
        }, [scenario, submitting, refLimit, refs])

        /**
         * 「加点风格」是直接写进状态的，绕开了输入框的 maxLength——所以这里也要按
         * 同一个上限收口，否则会出现「发得出去、存不进常用提示词」的怪事。
         */
        function appendToText(text) {
          const base = (textPrompt || '').trim()
          const next = base ? base.replace(/\s+$/, '') + '，' + text : text
          const kept = limitText(next, MAX_PROMPT_CHARS)
          if (textLength(kept) < textLength(next)) {
            notify('已经到 ' + MAX_PROMPT_CHARS + ' 字上限，这个风格词只加进去一部分')
          }
          writeDraft('text', () => kept)
        }

        function chooseScenario(id) {
          setScenario(id)
          setError('')
          notify('')
          setPreviewText('')
          // Edits follow the source photo until the user says otherwise.
          if (id !== 'text' && !ratioTouched.current) setRatio('source')
          if (id === 'text' && ratio === 'source') setRatio('1:1')
        }

        /**
         * 精修只用一张图：新来的一张**换掉**现在这张，不是往后追加。
         * 换掉本身就是正常操作，所以不报错，只用一句轻提示说明发生了什么。
         */
        function replaceRef(ref, replaced) {
          setRefs([ref])
          setPreviewText('')
          // 第一次放图时，输出比例跟着原图走（用户自己选过就不再动它）。
          if (!replaced && !ratioTouched.current) setRatio('source')
        }

        async function onPickFiles(event) {
          const files = Array.from(event.target.files || [])
          if (event.target) event.target.value = ''
          if (files.length === 0) return
          const replaced = refs.length > 0
          const file = files[0]
          if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
            failToast('这张不是常见图片格式（PNG / JPEG / WebP），换一张试试')
            return
          }
          // 与粘贴走同一条路：先按长边压缩，再看压完有多大。以前选文件完全不压缩、
          // 超过 8 MB 直接退回——一张本来能压到几百 KB 的照片被挡在门外，而同样
          // 一张图粘贴进来却能进（粘贴那条路会缩到 2048）。
          let png
          try {
            png = await bitmapToPng(file, maxEdge)
          } catch {
            failToast('这张图转不了格式，可以先存成 PNG 再选文件')
            return
          }
          let bytes = dataUrlBytes(png.dataUrl)
          if (bytes > MAX_REF_BYTES) {
            // JPEG 压完可能反而变大：再缩一半试一次，还超才拒。
            try {
              png = await bitmapToPng(file, Math.round(maxEdge / 2))
              bytes = dataUrlBytes(png.dataUrl)
            } catch {
              /* keep the first attempt and let the check below speak */
            }
          }
          if (bytes > MAX_REF_BYTES) {
            failToast('这张压到 ' + mb(bytes) + ' 还是太大，换一张小一点的试试')
            return
          }
          replaceRef({
            id: rid(), name: file.name, size: bytes, dataUrl: png.dataUrl, w: png.w, h: png.h,
          }, replaced)
          const notes = [replaced ? '已替换为这张图' : '已选好这张图']
          if (file.size > bytes) notes.push('已自动压缩到 ' + mb(bytes))
          if (files.length > 1) notes.push('一次只用一张，已用第一张')
          notify(notes.join('；'))
        }

        /**
         * A pasted picture takes the exact same road as a picked file — one
         * image, replacing whatever was there — except that it is redrawn as PNG
         * first, because a webpage hands over webp/avif (often with transparency)
         * and the service wants one predictable format.
         */
        async function addPastedBlobs(blobs) {
          if (scenario === 'text' || submitting) return
          if (!blobs || blobs.length === 0) return
          const replaced = refs.length > 0
          const blob = blobs[0]
          // 原图多大都不在这里拒：先转成 PNG 并缩到长边上限，再按压完的体积判。
          // 以前这里按原图字节直接拒，一张十几 MB 的照片压完只剩几百 KB，却被退回。
          let png
          try {
            png = await bitmapToPng(blob, maxEdge)
          } catch {
            failToast('这张图转不了格式，可以先存成 PNG 再选文件')
            return
          }
          let bytes = dataUrlBytes(png.dataUrl)
          // A JPEG that was small can become a huge PNG; shrink once instead of
          // letting the submit fail an hour later.
          if (bytes > MAX_REF_BYTES) {
            try {
              png = await bitmapToPng(blob, Math.round(maxEdge / 2))
              bytes = dataUrlBytes(png.dataUrl)
            } catch {
              /* keep the first attempt and let the check below speak */
            }
          }
          if (bytes > MAX_REF_BYTES) {
            failToast('这张转成 PNG 后有 ' + mb(bytes) + '，太大了')
            return
          }
          replaceRef({
            id: rid(), name: '粘贴的图片 1', size: bytes, dataUrl: png.dataUrl, w: png.w, h: png.h,
          }, replaced)
          const notes = [replaced ? '已替换为这张图' : '已贴入这张图']
          if (blobs.length > 1) notes.push('一次只用一张，已用第一张')
          notify(notes.join('；'))
        }

        /**
         * Ctrl+V. It must not steal a text paste: when the clipboard holds no
         * image we simply do nothing and the browser pastes the text normally.
         */
        function onPaste(event) {
          if (scenario === 'text' || submitting) return
          const root = rootRef.current
          const active = typeof document !== 'undefined' ? document.activeElement : null
          const inside = Boolean(
            root && (root.contains(event.target) || (active && root.contains(active))),
          )
          // Outside the panel we only listen right after a click in it, and only
          // when nothing specific has focus — pasting into the chat stays intact.
          const armed = inside || (armedRef.current && (!active || active === document.body))
          if (!armed) return
          const data = event.clipboardData
          if (!data) return
          const items = Array.from(data.items || [])
          const imageItems = items.filter((item) => item.kind === 'file' && /^image\//.test(item.type))
          if (imageItems.length === 0) {
            const text = data.getData ? data.getData('text/plain') || '' : ''
            if (!text && inside) failToast('剪贴板里没有图片，可以先截图或复制一张图再试')
            return
          }
          const blobs = []
          for (const item of imageItems) {
            const file = item.getAsFile()
            if (file) blobs.push(file)
          }
          if (blobs.length === 0) {
            failToast('剪贴板里的图片读不出来，可以改用「选择文件」')
            return
          }
          // Only now do we claim the paste; text never reaches this line.
          event.preventDefault()
          addPastedBlobs(blobs)
        }

        /** Button path: needs a one-off permission, so it can be refused. */
        async function pasteFromClipboard() {
          if (scenario === 'text' || submitting) return
          if (!navigator.clipboard || !navigator.clipboard.read) {
            setPasteHint('这个环境不让读剪贴板，请改用 Ctrl+V 或点「选择文件」。')
            failToast('读不了剪贴板，请改用 Ctrl+V 或点「选择文件」')
            return
          }
          let items
          try {
            items = await navigator.clipboard.read()
          } catch (err) {
            const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')
            setPasteHint(
              denied
                ? '读剪贴板的权限被拒了，改用 Ctrl+V 直接粘贴，或点「选择文件」。'
                : '读不出剪贴板（' + ((err && err.message) || '原因不明') + '），改用 Ctrl+V 或「选择文件」。',
            )
            failToast('读剪贴板的权限被拒了，改用 Ctrl+V 直接粘贴，或点「选择文件」')
            return
          }
          setPasteHint('')
          const blobs = []
          for (const item of items) {
            const types = item.types || []
            const type = types.find((value) => /^image\//.test(value))
            if (!type) continue
            try {
              blobs.push(await item.getType(type))
            } catch {
              /* one unreadable item must not kill the whole paste */
            }
          }
          if (blobs.length === 0) {
            failToast('剪贴板里没有图片，可以先截图或复制一张图再试')
            return
          }
          await addPastedBlobs(blobs)
        }

        function removeRef(id) {
          setRefs((current) => current.filter((ref) => ref.id !== id))
          setPreviewText('')
        }

        /** 编号框下面那句：填错时当场说，不等到提交后被悄悄改掉。 */
        function seedNoteOf(value) {
          const raw = String(value === undefined || value === null ? '' : value).trim()
          if (!raw) return '留空按 0 处理；想每张都不同，把上面切回「每次不同」'
          const number = Number(raw)
          if (!Number.isFinite(number) || number < 0) return '编号要填 0 或正整数；不填就是随机编号'
          if (!Number.isInteger(number)) return '编号要整数，会按 ' + Math.trunc(number) + ' 处理'
          return ''
        }

        /**
         * 编号（种子）：只认 0 或正整数。小数取整、负数或乱码当没填——为什么被改，
         * 由框下面那句话说明（`seedNoteOf`），这里只负责算出真正发出去的值。
         */
        function resolveSeed() {
          if (seedMode === 'random') return undefined
          const raw = String(seedValue === undefined || seedValue === null ? '' : seedValue).trim()
          if (!raw) return 0
          const value = Number(raw)
          if (!Number.isFinite(value) || value < 0) return undefined
          return Math.trunc(value)
        }

        /** Ask the service again about a task whose result stayed behind. */
        async function resumeJob(id) {
          if (resumeBusy) return
          setResumeBusy(id)
          try {
            await call('/jobs/resume', { method: 'POST', body: { id } })
            notify('正在继续取回，结果跑完就会存进作品')
            syncJobs()
          } catch (err) {
            failToast(err.message)
          } finally {
            setResumeBusy('')
          }
        }

        /**
         * Queue a failed submit again, exactly as it was. Only offered when the
         * service says the request is still there (`retryable`), so nothing is
         * rebuilt here — and its own words are what the user sees on a refusal.
         */
        async function retryJob(id) {
          if (retryBusy) return
          setRetryBusy(id)
          try {
            await call('/jobs/retry', { method: 'POST', body: { id } })
            notify('已重新提交，可以在「进行中」看到它')
            syncJobs()
          } catch (err) {
            // 404 / 409 come with an explanation; inventing one would hide the
            // one thing the user needs to know.
            failToast(err.message)
          } finally {
            setRetryBusy('')
          }
        }

        /** Send one already-built payload. Kept separate so 重试 can reuse it. */
        async function runSubmit(payload) {
          if (submitting || !payload) return
          setSubmitting(true)
          setError('')
          try {
            if (payload.kind === 'text') await call('/generate', { method: 'POST', body: payload.body })
            else await call('/edit', { method: 'POST', body: payload.body })
            notify('已排上队了，做好会显示在右边')
            setPreviewText('')
            syncJobs()
          } catch (err) {
            setError(err.message)
          } finally {
            setSubmitting(false)
          }
        }

        function submit() {
          if (submitting) return
          setError('')
          notify('')
          if (!sizeCheck.valid) {
            setError('画面尺寸不对：' + sizeCheck.msg + (sizeCheck.snapTo ? '，可以改成 ' + sizeCheck.snapTo : ''))
            return
          }
          if (tooSlow) {
            setError('这个组合等太久了，超过系统允许的单次时长。把图片减少一点或选小一号的尺寸。')
            return
          }
          const seed = resolveSeed()
          let payload = null
          if (scenario === 'text') {
            if (templateOn) {
              // 打开模板：发的是五个格子，不再发一整句 prompt。
              if (!templateFilled) {
                setError('五格任填一格即可，或者关掉模板直接写一句话')
                return
              }
              const template = {
                hero: templateDraft.hero.trim(),
                look: templateDraft.look.trim(),
                scene: templateDraft.scene.trim(),
                mood: templateDraft.mood === TEMPLATE_MOOD_DEFAULT ? '' : templateDraft.mood,
                text: templateDraft.text.trim(),
              }
              payload = { kind: 'text', body: { template, size: effectiveSize, n: batch, seed, provider } }
            } else {
              const prompt = textPrompt.trim()
              if (!prompt) {
                setError('先写一句你想画的画面')
                return
              }
              payload = { kind: 'text', body: { prompt, size: effectiveSize, n: batch, seed, provider } }
            }
          } else {
            // 精修要两样东西：一张图，一句想让它怎么变的话。少哪样就说哪样，
            // 不含糊其辞，也不让人沿一条走不通的路反复试。
            if (refs.length === 0) {
              setError('先选一张图；只想用文字描述，请切到「写一句话出图」')
              return
            }
            if (!editNote.trim()) {
              setError('先说想让这张图怎么变，比如"背景换成海边日落"')
              return
            }
            // 最小契约：一张图 + 用户原文 + size + seed + 服务。没有预设、没有模板、
            // 没有用途清单——屏幕上看到的那句话就是发出去的全部。
            payload = {
              kind: 'edit',
              body: {
                prompt: editNote.trim(),
                refs: refs.map((ref) => ({ dataUrl: ref.dataUrl })),
                size: effectiveSize,
                seed,
                provider,
              },
            }
          }
          // Remembered so the failure toast can resubmit the same request.
          lastSubmit.current = payload
          runSubmit(payload)
        }

        function retryLast() {
          if (!lastSubmit.current) return
          notify('')
          runSubmit(lastSubmit.current)
        }

        /**
         * 「看看会发出去什么」。一直是直发，所以答案就是输入框里的那一段——
         * 本地就能给，不必再问服务端一次（问出来的只可能是同一句话，
         * 服务端改了写法反而会和真正发出去的对不上）。
         */
        function showPreview() {
          if (refs.length === 0) {
            setError('先选一张图')
            return
          }
          const said = editNote.trim()
          if (!said) {
            setError('先写下想让这张图怎么变')
            return
          }
          setError('')
          setPreviewText(said)
        }

        function askDelete(item) {
          setConfirmDelete({
            name: item.name,
            refs: Array.isArray(item.refFiles) ? item.refFiles.filter(Boolean).length : 0,
          })
        }

        /**
         * 删掉一张：服务端答应之后，**所有正在显示它的列表**一起少这一张。
         *
         * 以前这里只过滤了 `results`（最近结果）。可归档箱的列表是另一个 state
         * `archivedItems`，作品集的「历史」那一栏来自 `history`：从归档箱删一张，
         * 屏幕上那张要等下次进页签重新读才消失（用户报的"点了删除还在"），作品集
         * 那一栏也要等 `refreshHistory` 回来才少。所以三处一起过滤，计数同时维护。
         */
        async function deleteItem(name) {
          try {
            await call('/delete', { method: 'POST', body: { name } })
            setResults((current) => current.filter((item) => item.name !== name))
            // 「我的作品」里历史那一栏：不过滤就要等下一次读历史才消失。
            setHistory((current) => current.filter((item) => item.name !== name))
            // 归档箱：本页已经读到的那一份当场少一张，条数与「到底了没有」跟着算。
            if (archivedItems.some((item) => item.name === name)) {
              const left = archivedItems.filter((item) => item.name !== name)
              // 全量条数少一；已经取尽时，屏幕上剩下的就是全部（「加载更多」该消失）。
              const total = Math.max(left.length, archivedCount - 1)
              setArchivedItems(left)
              setArchivedCount(total)
              setArchivedDrained(total <= left.length)
            }
            // 勾选里别留一张已经不存在的：那个「已选 N 张」会一直挂着，导出时才报错。
            setBatchPicked((current) => {
              if (!Object.prototype.hasOwnProperty.call(current, name)) return current
              const next = Object.assign({}, current)
              delete next[name]
              return next
            })
            // 对比选中里同样别留已经删掉的那张。
            setPairPicked((current) => current.filter((item) => item.name !== name))
            setViewer((current) => {
              if (!current) return current
              const list = current.list.filter((item) => item.name !== name)
              if (list.length === 0) return null
              return { list, index: Math.min(current.index, list.length - 1) }
            })
            notify('已删除')
            refreshHistory()
          } catch (err) {
            failToast('没删掉：' + err.message)
          }
        }

        /** Where a finished result's reference copies can be fetched back from. */
        function refCopyUrlsOf(item) {
          const files = Array.isArray(item.refFiles) ? item.refFiles.filter(Boolean) : []
          if (files.length > 0) return files.map((name) => fileUrl(name))
          // No copy of its own (保留参考图副本 off, or cleaned up): the task
          // directory still keeps them, numbered from 1 as ref-1.png.
          const jobId = String(item.queueJobId || '')
          const count = Number(item.references) || 0
          if (!jobId || count <= 0) return []
          const urls = []
          for (let index = 0; index < count; index += 1) {
            urls.push(ROUTE + '/taskref/' + encodeURIComponent(jobId) + '/' + (index + 1))
          }
          return urls
        }

        /** The name of a stored copy, taken from its address. */
        function copyNameOf(url) {
          const last = String(url || '').split('/').pop() || ''
          try {
            return decodeURIComponent(last)
          } catch {
            return last
          }
        }

        /** One stored copy, fetched back into the shape the reference list uses. */
        async function loadRefCopy(url) {
          const res = await fetch(url)
          if (!res.ok) throw new Error('这张图读不出来（' + res.status + '），刷新一下再试')
          const blob = await res.blob()
          // The same ceiling a picked file has to pass: what comes back is going
          // to be sent again, and an oversized copy would only be refused an
          // hour later by the submit.
          if (blob.size > MAX_REF_BYTES) throw new Error('这张副本超过 8 MB')
          const dataUrl = await readAsDataUrl(blob)
          const dim = await readImageSize(dataUrl)
          return { id: rid(), name: copyNameOf(url), size: blob.size, dataUrl, w: dim.w, h: dim.h }
        }

        /**
         * Put the photo of a finished edit back into the list. 精修 only ever
         * sends one picture, so only the first copy comes back — and a copy can
         * be gone by now, so the answer is honest about it.
         */
        async function restoreRefs(item) {
          const all = refCopyUrlsOf(item)
          const wanted = all.slice(0, 1)
          const dropped = all.length - wanted.length
          const kept = '已把当时的要求、尺寸填回来了；编号不沿用'
          if (wanted.length === 0) {
            notify(kept + '；原来那张图需要你重新选一次')
            return
          }
          notify('正在取回参考图…')
          // Nothing is cleared up front: the list is replaced only once a copy is
          // in hand, so a result whose copies are all gone cannot wipe the photo
          // the user already had attached.
          let restored = null
          try {
            restored = await loadRefCopy(wanted[0])
          } catch {
            restored = null
          }
          if (restored) {
            setRefs([restored])
            setPreviewText('')
          }
          const notes = []
          if (!restored) notes.push(kept, '原来那张图需要你重新选一次')
          else notes.push('已把当时的参考图、要求、尺寸填回来了；编号不沿用，这次会重新画')
          if (dropped > 0) notes.push('另外 ' + dropped + ' 张没填回来（精修只用一张图）')
          notify(notes.join('；'))
        }

        async function reuse(item) {
          // Fetching the copies takes a moment: a second click must not start a
          // second round of downloads.
          if (reuseGuard.current) return
          reuseGuard.current = true
          setReuseBusy(true)
          try {
            await fillReuse(item)
          } finally {
            reuseGuard.current = false
            setReuseBusy(false)
          }
        }

        async function fillReuse(item) {
          // 先还原"当时用的是哪台"：只填尺寸不填服务，会把 Qwen 的参数填进 H3 的
          // 提交里，出来的图不是用户想重做的那张。老记录没有这个字段就不动。
          const taskProvider = providerOfRecord(item)
          if (taskProvider) setProviderChoice(taskProvider)
          if (item.size) {
            // Fill the same table choice back in when it came from the table;
            // anything else goes to the custom field so the size stays exact.
            let matched = false
            for (const choice of RATIOS) {
              for (const key of Object.keys(choice.pixels)) {
                if (choice.pixels[key] === String(item.size).toLowerCase()) {
                  ratioTouched.current = true
                  setRatio(choice.id)
                  setDensity(key)
                  setCustomSize('')
                  matched = true
                }
              }
            }
            if (!matched) setCustomSize(item.size)
          }
          // A redo is a new task, not a reproduction — the recorded seed is
          // deliberately left behind. The service contract says the same prompt,
          // the same seed and the same size give a byte-identical picture, so
          // carrying it over would hand back the very result being rejected.
          // Whatever the panel had pinned before is cleared for the same reason.
          setSeedMode('random')
          setSeedValue('')
          if (item.mode === 'image2image') {
            setScenario('retouch')
            if (!ratioTouched.current) setRatio('source')
            // The user's own words: `note` when the record kept them apart from a
            // composed instruction, `prompt` when the panel sent it as written.
            writeDraft('retouch', item.note || item.prompt || '')
            // The photo is the half of an edit that makes redoing it possible at
            // all, so it comes back too — and the notice says so, because a copy
            // may already be gone.
            await restoreRefs(item)
          } else {
            setScenario('text')
            // The table lookup above has already restored the size; only a
            // result that recorded no size falls back to the default square.
            if (!item.size) setRatio('1:1')
            writeDraft('text', item.prompt || '')
            notify('已把当时的描述和尺寸填回来；编号不沿用，这次会重新画一张')
          }
          setAdvanced(true)
        }

        /** A stored copy address: a bare name is served through the file route. */
        function copyUrlOf(url) {
          const text = String(url || '')
          if (!text) return ''
          return /^(https?:|data:|\/)/.test(text) ? text : fileUrl(text)
        }

        /**
         * 填回面板: put a failed submit's own wording and photos back into the
         * form. The service writes the request down before it calls the queue, so
         * it survives the failure — losing it meant retyping everything.
         */
        async function refillFromJob(job) {
          if (refillGuard.current) return
          refillGuard.current = true
          setRefillBusy(job.id)
          try {
            await fillFromJob(job)
          } finally {
            refillGuard.current = false
            setRefillBusy('')
          }
        }

        async function fillFromJob(job) {
          const request = (job && job.request) || {}
          const target = String(request.mode || '') === 'text2image' ? 'text' : 'retouch'
          setScenario(target)
          // 这条记录是用哪台跑的，就填回哪台：填回面板之后人是直接点"开始"的。
          const taskProvider = providerOfRecord(job)
          if (taskProvider) setProviderChoice(taskProvider)
          setError('')
          notify('')
          setPreviewText('')
          if (request.size) {
            // The same lookup 重做 does: a table size goes back to the table,
            // anything else into the custom field so the pixels stay exact.
            let matched = false
            for (const choice of RATIOS) {
              for (const key of Object.keys(choice.pixels)) {
                if (choice.pixels[key] === String(request.size).toLowerCase()) {
                  ratioTouched.current = true
                  setRatio(choice.id)
                  setDensity(key)
                  setCustomSize('')
                  matched = true
                }
              }
            }
            if (!matched) setCustomSize(request.size)
          }
          // A refill is a new task, not a reproduction: the recorded seed is left
          // behind, because the same prompt with the same seed and size paints the
          // very picture being replaced. Whatever was pinned is cleared too.
          setSeedMode('random')
          setSeedValue('')
          if (target === 'text') {
            writeDraft('text', request.prompt || '')
          } else {
            if (!ratioTouched.current) setRatio('source')
            // The user's own words: `note` when the record kept them apart from a
            // composed instruction, `prompt` when the panel sent it as written.
            writeDraft('retouch', request.note || request.prompt || '')
          }
          setAdvanced(true)
          await refillCopies(job, request, target)
        }

        /**
         * The photo of a failed submit, loaded back into the list. A copy can be
         * gone by now, so the list is replaced only once one is in hand: an
         * answer of "none" must not wipe what the user already attached.
         */
        async function refillCopies(job, request, target) {
          const notes = [target === 'text'
            ? '已把当时的描述'
            : request.note || request.prompt ? '已把当时的要求' : '已把当时的尺寸']
          let restored = 0
          let wanted = 0
          let dropped = 0
          // 文生图 has no reference list at all, so its copies are not touched.
          if (target !== 'text') {
            const all = (Array.isArray(job.refUrls) ? job.refUrls : []).map(copyUrlOf).filter(Boolean)
            const wantedList = all.slice(0, 1)
            wanted = wantedList.length
            dropped = all.length - wantedList.length
            if (wanted > 0) {
              notify('正在取回参考图…')
              try {
                setRefs([await loadRefCopy(wantedList[0])])
                setPreviewText('')
                restored = 1
              } catch {
                restored = 0
              }
            }
          }
          if (restored > 0) notes.push('参考图')
          notes.push('尺寸')
          const said = [notes.join('、') + '填回面板']
          // A photo was part of the request but none came back — either no copy
          // address survived at all, or it is gone. Either way the list is not
          // what it was, and the notice says so instead of claiming a full restore.
          const expected = Number(request.references) || 0
          if (target !== 'text' && restored === 0 && (wanted > 0 || expected > 0)) {
            said.push('参考图没能取回，需要重新选一次')
          }
          if (dropped > 0) said.push('另外 ' + dropped + ' 张没填回来（精修只用一张图）')
          said.push('编号不沿用，改动后点开始即可')
          notify(said.join('；'))
        }

        async function useAsReference(item) {
          try {
            const res = await fetch(item.fileUrl)
            if (!res.ok) throw new Error('这张图读不出来（' + res.status + '），刷新一下再试')
            const blob = await res.blob()
            const dataUrl = await readAsDataUrl(blob)
            // 精修只用一张图：换过来就是换掉手上那张。
            setRefs([{
              id: rid(),
              name: item.name,
              size: blob.size,
              dataUrl,
              w: Number((/^(\d+)x(\d+)$/.exec(String(item.size || '')) || [])[1]) || 0,
              h: Number((/^(\d+)x(\d+)$/.exec(String(item.size || '')) || [])[2]) || 0,
            }])
            setPreviewText('')
            if (scenario === 'text') {
              setScenario('retouch')
              if (!ratioTouched.current) setRatio('source')
            }
            notify('已换成这张图，可以继续改')
          } catch (err) {
            failToast('加入失败：' + err.message)
          }
        }

        // ------------------------------------------------------------- render

        const head = h(
          'header',
          { className: 'mw-head' },
          h('div', { className: 'mw-title' }, t('title')),
          h(
            'div',
            { className: 'mw-headright' },
            h(Pill, {
              label: taskLabel,
              tone: running > 0 ? 'busy' : null,
              title: running > 0 ? '点一下跳到任务区' : '还没有在跑的任务，点一下看看最近记录',
              onClick: jumpToJobs,
            }),
            // 两套队列同时在场：当前选的这套高亮，另一套淡出但仍然看得见、点得动
            // （点它就是切到那个服务）。数据跟着 capabilities 走，不另开轮询。
            queues
              ? PROVIDERS.map((item) =>
                  h(Pill, {
                    key: 'queue-' + item.id,
                    label: queueLabelOf(item),
                    tone: queueToneOf(item),
                    on: provider === item.id,
                    dim: provider !== item.id,
                    title: queueTitleOf(item),
                    onClick: () => pickProvider(item.id),
                  }),
                )
              : null,
            h(Pill, {
              label: connLabel,
              tone: connTone,
              title:
                (imageCaps && imageCaps.error) ||
                '出图服务：' + (capsLoading ? '检查中' : providerAvailable ? '已连接' : '未连接') +
                  '。点一下打开设置。',
              onClick: () => {
                setSettingsOpen(true)
                if (!settingsData) loadSettings()
              },
            }),
            h(
              'button',
              {
                type: 'button', className: 'mw-gear', title: '设置',
                'aria-label': '设置', onClick: () => {
                  setSettingsOpen(true)
                  if (!settingsData) loadSettings()
                },
              },
              // 齿轮画成内联 SVG：字体里的齿轮字符在安卓/Windows 上字号与基线都不稳。
              h(
                'svg',
                {
                  width: 16, height: 16, viewBox: '0 0 24 24',
                  fill: 'currentColor', 'aria-hidden': true,
                },
                h('path', {
                  d: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
                }),
              ),
            ),
          ),
        )

        const scenarioPicker = h(
          'div',
          { className: 'mw-scenarios', role: 'group', 'aria-label': '选一个方式' },
          SCENARIOS.map((item) =>
            h(
              'button',
              {
                key: item.id, type: 'button', role: 'button',
                className: 'mw-scenario' + (scenario === item.id ? ' on' : ''),
                'aria-pressed': scenario === item.id,
                onClick: () => chooseScenario(item.id),
              },
              h('span', { className: 'mw-sicon' }, item.icon),
              h(
                'span',
                null,
                h('div', { className: 'mw-stitle' }, item.title),
                h('div', { className: 'mw-ssum' }, item.summary),
              ),
              scenario === item.id
                ? h('span', { className: 'mw-tick', 'aria-hidden': true }, '✓')
                : null,
            ),
          ),
        )

        /**
         * 用哪个服务出图：**一行**两枚胶囊，紧跟在场景卡下面。
         *
         * 左栏只有 404px，纵向已经排满 8 块，所以这里不铺开：一个 `ChoiceGroup`
         * （aria-pressed 带选中状态，不靠颜色），选中 Qwen 时只在下面补一句它
         * 自己的口径（一次几张、参考图几张、只走队列）——这几个数字来自
         * capabilities 的 providers，界面不写死。Qwen 没有额外参数，所以没有
         * 第二个参数面板。
         */
        const providerRow = h(
          'div',
          { className: 'mw-provider', key: 'provider' },
          h(ChoiceGroup, {
            label: '图像服务',
            items: PROVIDERS.map((item) => ({ id: item.id, label: item.label, note: item.note })),
            value: provider,
            disabled: submitting,
            onPick: pickProvider,
          }),
          provider === 'qwen'
            ? h(
                'div',
                { className: 'mw-hint' },
                'Qwen 只走队列：一次 ' + maxBatch + ' 张、参考图最多 ' + maxRefs +
                  ' 张，进度只报用时和本队列位次。',
              )
            : null,
        )

        const fields = []

        if (capsError) fields.push(h('div', { key: 'ce', className: 'mw-err' }, capsError))

        // ---- scenario ①
        if (scenario === 'text') {
          // 默认直发：写什么发什么。打开模板才开始一格一格地填。
          fields.push(
            h(
              'div',
              { key: 'tpl', className: 'mw-field' },
              h(
                'label',
                { className: 'mw-switch' },
                h('input', {
                  type: 'checkbox', checked: templateOn, disabled: submitting,
                  onChange: (e) => {
                    setTemplateOn(e.target.checked)
                    // 换了一条路：上一句的预览不再适用。
                    setPreviewText('')
                  },
                }),
                h('span', null, '按模板填（不用自己写长句子）'),
              ),
              h('div', { className: 'mw-hint', style: { marginBottom: 6 } },
                templateOn
                  ? '空着的格子会按常识补齐；想控制哪一部分，就填哪一格。'
                  : '现在写什么就发什么，不加任何模板。'),
            ),
          )
          if (templateOn) {
            fields.push(
              h(
                'div',
                { key: 'tp5', className: 'mw-field' },
                h('div', { className: 'mw-label' }, '按模板填（五格任填一格即可）'),
                TEMPLATE_FIELDS.map((field) =>
                  h(
                    'div',
                    { key: field.key, style: { marginBottom: 8 } },
                    h('div', { className: 'mw-label' }, field.label),
                    field.options
                      ? h(
                          'select',
                          {
                            className: 'mw-sel', 'aria-label': field.label, disabled: submitting,
                            value: templateDraft[field.key],
                            onChange: (e) =>
                              setTemplateDraft((current) => ({ ...current, [field.key]: e.target.value })),
                          },
                          field.options.map((option) => h('option', { key: option, value: option }, option)),
                        )
                      : h(field.key === 'text' ? 'input' : 'textarea', {
                          className: field.key === 'text' ? 'mw-in' : 'mw-ta',
                          rows: field.key === 'text' ? undefined : 2,
                          value: templateDraft[field.key], disabled: submitting,
                          'aria-label': field.label,
                          placeholder: field.placeholder,
                          onChange: (e) =>
                            setTemplateDraft((current) => ({ ...current, [field.key]: e.target.value })),
                        }),
                  ),
                ),
                h('div', { className: 'mw-hint' }, '「风格」是下拉，选「默认」就不额外加风格。'),
              ),
            )
          } else {
            // 下拉在输入框**上方**：先选一条再落到框里，比先写再往下找更顺手。
            if (!templateOn) fields.push(favoritesPickerBlock('text'))
            fields.push(
              h(
                'div',
                { key: 'p', className: 'mw-field' },
                h('div', { className: 'mw-label' }, '你想画什么'),
                h('textarea', {
                  className: 'mw-ta', rows: 4, value: textPrompt, disabled: submitting,
                  // 上限按「人眼一个字」算，与宿主 /favorites 同一口径；字数写在下面，
                  // 不再靠「写到某一刻突然写不进去」告诉用户。
                  'aria-label': '你想画什么',
                  placeholder: '用大白话就行，例如：一只戴墨镜的橘猫坐在窗台上晒太阳，下午的光很暖',
                  onChange: (e) => writeDraft('text', limitText(e.target.value, MAX_PROMPT_CHARS)),
                }),
                h(
                  'div',
                  {
                    className: 'mw-count' +
                      (textLength(textPrompt) >= MAX_PROMPT_CHARS - 100 ? ' near' : ''),
                  },
                  textLength(textPrompt) + ' / ' + MAX_PROMPT_CHARS,
                ),
              ),
            )
            // 模板模式下没有可以「存下来」的那一句（五格各有各的格），不显示。
            if (!templateOn) fields.push(favoritesSaveBlock('text'))
            fields.push(
              h(
                'div',
                { key: 'chips', className: 'mw-field' },
                h('div', { className: 'mw-label' }, '加点风格（可选，点一下就加进去）'),
                h(Chips, { items: STYLE_CHIPS, onPick: appendToText }),
                h('div', { style: { height: 6 } }),
                h(Chips, { items: LIGHT_CHIPS, onPick: appendToText }),
                h('div', { style: { height: 6 } }),
                h(Chips, { items: SHOT_CHIPS, onPick: appendToText }),
              ),
            )
          }
        }

        // ---- scenario ② 拿一张图精修
        if (scenario === 'retouch') {
          fields.push(
            h(
              'div',
              { key: 'refs', className: 'mw-field' },
              h('div', { className: 'mw-label' }, '要修改的这张图'),
              refs.length === 0
                ? [
                    h(
                      'button',
                      {
                        key: 'pick', type: 'button', className: 'mw-btn dashed',
                        onClick: () => fileRef.current && fileRef.current.click(),
                      },
                      '先选一张图',
                    ),
                    h(
                      'div',
                      { key: 'pickhint', className: 'mw-hint' },
                      '点上面这里选一张，或直接按 Ctrl+V 把截图贴进来。',
                    ),
                  ]
                : h(
                    'div',
                    { className: 'mw-refs' },
                    refs.map((ref) =>
                      h(
                        'div',
                        { key: ref.id, className: 'mw-ref' },
                        h(
                          'div',
                          { className: 'thumb' },
                          h(Img, { src: ref.dataUrl, alt: '要修改的这张图', fallback: '这张图读不出来' }),
                        ),
                        h(
                          'div',
                          { className: 'mw-refops' },
                          h('button', {
                            type: 'button', className: 'mw-btn tiny', title: '删掉这张',
                            'aria-label': '删掉这张图',
                            onClick: () => removeRef(ref.id),
                          }, '×'),
                        ),
                      ),
                    ),
                  ),
              h('input', {
                ref: fileRef, type: 'file', accept: 'image/png,image/jpeg,image/webp',
                style: { display: 'none' }, onChange: onPickFiles,
                'aria-label': '选择要修改的图',
              }),
              h(
                'div',
                { className: 'mw-refadd' },
                h('button', {
                  type: 'button', className: 'mw-btn', disabled: submitting,
                  onClick: () => fileRef.current && fileRef.current.click(),
                }, refs.length === 0 ? '选择文件' : '换一张'),
                h('button', {
                  type: 'button', className: 'mw-btn', disabled: submitting,
                  onClick: pasteFromClipboard,
                  title: '读一次剪贴板里的图片；拒绝授权就改用 Ctrl+V 或选文件',
                }, '从剪贴板粘贴'),
              ),
              pasteHint ? h('div', { className: 'mw-warn' }, pasteHint) : null,
              h('div', { className: 'mw-hint' }, '只用一张图：再选一次会换掉现在这张，不会多出来一张。'),
            ),
          )

          // 常用提示词的下拉排在输入框**上方**：先选一条，再落到下面的框里。
          fields.push(favoritesPickerBlock('edit'))

          fields.push(
            h(
              'div',
              { key: 'note', className: 'mw-field' },
              h('div', { className: 'mw-label' }, '想让这张图怎么变'),
              h(
                'div',
                { className: 'mw-hint', style: { marginBottom: 6 } },
                '写什么就发什么，一个字都不改写，也不会替你补别的话。'
                  + '用「图1」或 <Picture 1> 指代这张图都认。',
              ),
              h('textarea', {
                className: 'mw-ta', rows: 6, value: editNote, disabled: submitting,
                // 同上：上限按「人眼一个字」算，字数写在下面。
                'aria-label': '想让这张图怎么变',
                placeholder: '例如：背景换成海边日落，保持原来的光线和肤色',
                onChange: (e) => writeDraft('retouch', limitText(e.target.value, MAX_PROMPT_CHARS)),
              }),
              h(
                'div',
                {
                  className: 'mw-count' +
                    (textLength(editNote) >= MAX_PROMPT_CHARS - 100 ? ' near' : ''),
                },
                textLength(editNote) + ' / ' + MAX_PROMPT_CHARS,
              ),
            ),
          )

          // 写完这句就该能存成常用，所以紧跟输入框。
          fields.push(favoritesSaveBlock('edit'))

          // 一直是直发，所以"会发出去的那一段"就是上面那句话，本地就能给。
          fields.push(
            h(
              'div',
              { key: 'pv', className: 'mw-field' },
              h(
                'button',
                { type: 'button', className: 'mw-disclosure', onClick: showPreview },
                '看看会发出去什么',
              ),
              previewText ? h('div', { className: 'mw-code' }, previewText) : null,
            ),
          )
        }

        /**
         * 常用提示词：上面这块只负责「挑一条填进框里」，下面那块负责「把框里
         * 这句存起来」。删除不在这里——所有会改动列表的动作都收进管理面板，
         * 免得左栏既当选择器又当编辑器。
         *
         * 一条词条里存着**每个服务一份文案**，而且整条归在**一份清单**里：
         * 所以这里只列「本场景那份清单 + 当前服务写了那一版」的条目；挑中之后
         * 填进去的也是那一版的原话，不是另一版。
         */
        function favoritesPickerBlock(target) {
          const sceneMode = favoriteModeForScene(target)
          const inScene = favoritesOrdered.filter((item) => favoriteModeOf(item) === sceneMode)
          // 只列**当前服务有这一版**的条目：切服务之后 provider 变了，这一块立刻换一批。
          // 列表本身（favorites / favoritesOrdered）不筛：计数、管理面板都用全量。
          const shown = inScene.filter((item) => favoriteHasVersion(item, provider))
          const picked = shown.find((item) => favoriteKey(item) === favoritePicked)
          const picker = shown.length > 0
            ? h(
                'div',
                { className: 'mw-favrow' },
                h(
                  'select',
                  {
                    className: 'mw-sel', value: picked ? favoritePicked : '',
                    'aria-label': '常用提示词',
                    title: '选一条，就填进下面的输入框',
                    disabled: favoritesBusy || submitting,
                    onChange: (e) => {
                      const key = String(e.target.value)
                      setFavoritePicked(key)
                      const item = shown.find((entry) => favoriteKey(entry) === key)
                      if (!item) return
                      // 填的是**当前服务那一版**的原话；另一版是给另一套服务写的。
                      const version = favoriteVersionOf(item, provider)
                      if (!version) return
                      writeDraft(target === 'text' ? 'text' : 'retouch', version.text)
                      notify('已填入 ' + providerLabel(provider) + ' 版')
                    },
                  },
                  h('option', { value: '' }, '选一条常用提示词…'),
                  shown.map((item) =>
                    h('option', { key: favoriteKey(item), value: favoriteKey(item) }, item.title || '未命名'),
                  ),
                ),
              )
            : null
          // 空态各有各的话：读失败（带重试）／一条都没存／这份清单还没有条目／
          // 有条目但没有当前服务的这一版。后两种以前都会显示成空白，看着像
          // "常用提示词全没了"。
          let emptyState = null
          if (favoritesOrdered.length === 0) {
            emptyState = favoritesError
              ? h(
                  'div',
                  { className: 'mw-err', role: 'alert', style: { marginTop: 6 } },
                  favoritesError,
                  h(
                    'button',
                    {
                      type: 'button', className: 'mw-btn tiny', style: { marginLeft: 8 },
                      disabled: favoritesBusy, onClick: () => loadFavorites(),
                    },
                    '重试',
                  ),
                )
              : h('div', { className: 'mw-hint' }, '存下几句常写的，下次从下拉里选一条填回来。')
          } else if (inScene.length === 0) {
            // 另一种空态：条目有，但一份都不归在这份清单里（改图的条目不会被
            // 文生图的下拉看见）。说清是"这份清单"空，而不是"常用全没了"。
            emptyState = h(
              'div',
              { className: 'mw-hint', style: { marginTop: 6 } },
              FAVORITE_MODES[sceneMode] + '这份清单还没有条目：在「管理常用提示词」里切到这一份，点「＋ 新增一条」。',
            )
          } else if (shown.length === 0) {
            emptyState = h(
              'div',
              { className: 'mw-hint', style: { marginTop: 6 } },
              '这份清单里还没有 ' + providerLabel(provider) + ' 版：切到另一个服务用，或者在「管理常用提示词」里给它们补上这一版。',
            )
          }
          return h(
            'div',
            { key: 'fav', className: 'mw-field' },
            h(
              'div',
              { className: 'mw-label' },
              '常用提示词',
              h(
                'span',
                { style: { fontWeight: 400 } },
                '（' + favoriteModeCount(favorites, sceneMode) + '/' + favoriteLimit + '）',
              ),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny', style: { marginLeft: 'auto' },
                  disabled: favoritesBusy || submitting,
                  title: '左边选一条，右边改它的名字和内容',
                  'aria-label': '管理常用提示词',
                  onClick: openFavoritesManager,
                },
                '管理常用提示词',
              ),
            ),
            picker,
            // Only above a list: with nothing listed, the error takes the empty
            // state's place below and offers a retry there.
            favoritesError && favoritesOrdered.length > 0
              ? h('div', { className: 'mw-err', style: { marginTop: 6 } }, favoritesError)
              : null,
            emptyState,
          )
        }

        /** 把输入框里这句存成常用：名字是存下来的依据，列表只显示名字。 */
        function favoritesSaveBlock(target) {
          const current = target === 'text' ? textPrompt : editNote
          // 10 条上限按清单分别算：这份清单满了，另一份照样能存。
          const modeCount = favoriteModeCount(favorites, favoriteModeForScene(target))
          const modeFull = modeCount >= favoriteLimit
          return h(
            'div',
            { key: 'favsave', className: 'mw-field' },
            // 40 是后端的上限，这里按同一口径（人眼一个字）先截住，免得点下去才收到 400。
            h('input', {
              className: 'mw-in',
              value: favoriteTitle,
              disabled: favoritesBusy || submitting,
              placeholder: '给这条起个名字，比如：换背景',
              'aria-label': '给这条常用提示词起个名字',
              onChange: (e) => setFavoriteTitle(limitText(e.target.value, MAX_TITLE_CHARS)),
            }),
            h(
              'div',
              {
                className: 'mw-count' +
                  (textLength(favoriteTitle) >= MAX_TITLE_CHARS - 5 ? ' near' : ''),
              },
              textLength(favoriteTitle) + ' / ' + MAX_TITLE_CHARS,
            ),
            // 一句话说清这段存到哪：只存成当前这个服务的版本。同一标题下另一个
            // 服务可以另存一份——两版并存，不是把这一条改掉。
            h(
              'div',
              { className: 'mw-favsavenote' },
              '这段只存成 ' + providerLabel(provider) + ' 的版本；同标题下另一套服务可以另存一份。',
            ),
            h('div', { style: { height: 6 } }),
            modeFull
              ? h('div', { className: 'mw-hint' }, '这份清单已满 ' + favoriteLimit + ' 条，删一条才能再存')
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'mw-btn',
                style: { width: '100%' },
                disabled: favoritesBusy || submitting || !current.trim() ||
                  !favoriteTitle.trim() || modeFull,
                title: current.trim() ? '把上面这句存起来，下次点一下就能填回来' : '先写一句再存',
                onClick: () => saveFavorite(target),
              },
              '把上面这句存为常用',
            ),
          )
        }

        /**
         * 管理常用提示词：顶部两份清单（文生图 / 改图），左边是这一份的名字列表，
         * 右边编辑选中的那条。
         *
         * 排序的主路径是**长按把手拖动**；左栏底部那对「上移 / 下移」留着做键盘和
         * 读屏的替代路径。顺序只记在本机。删除仍然先问一句，写清删的是哪一条。
         */
        function favoritesManagerDialog() {
          // 关着的时候不建这一层：面板里的东西只在你打开时才存在。
          if (!favoritesManageOpen) return null
          const inMode = favoritesInMode
          const full = inMode.length >= favoriteLimit
          const selected = favoriteAdding ? null : favoriteEntry()
          const at = selected ? inMode.indexOf(selected) : -1
          const canEdit = favoriteAdding || Boolean(selected)
          const dirty = dirtyVersions()
          // 名字也参与「有改动」：只改了标题时页签上没有圆点，但状态行要说清。
          const dirtyTitle = canEdit &&
            favoriteDraft.title !== (favoriteAdding ? '' : String((selected && selected.title) || ''))
          // 这条还剩几版：只剩一版时「删除这一版」禁用并说明原因。
          const lastOne = selected
            ? favoriteVersionList(selected).filter((each) => each.version).length <= 1
            : true
          const activeProvider = PROVIDERS.find((each) => each.id === favoriteVersion) || PROVIDERS[0]
          const activeText = String((favoriteDraft.texts[activeProvider.id] || {}).text || '')
          const activeWritten = Boolean(activeText.trim())
          const dirtyShort = dirty
            .map((id) => (PROVIDERS.find((each) => each.id === id) || {}).short || id)
            .join('、')
          const dirtyWords = [
            dirtyTitle ? '名字' : '',
            dirty.length ? dirtyShort + ' 版' : '',
          ].filter(Boolean).join('、')
          const statusText = dirtyWords
            ? '有未保存的改动：' + dirtyWords
            : favoriteSavedAt
              ? '已保存 · ' + favoriteSavedAt
              : ''

          // ---- 顶部两份清单页签：条数与上限按 mode 分别算。
          const modeTabs = h(
            'div',
            {
              className: 'mw-favmodes', role: 'tablist',
              'aria-label': '按出图模式分两份清单',
              onKeyDown: onFavoriteModeKeyDown,
            },
            FAVORITE_MODE_LIST.map((mode) => {
              const count = favoriteModeCount(favorites, mode.id)
              const on = favoriteMode === mode.id
              return h(
                'button',
                {
                  key: mode.id, type: 'button', role: 'tab',
                  id: 'glow-fav-mode-' + mode.id,
                  className: 'mw-favmode' + (on ? ' on' : ''),
                  'data-favmode': mode.id,
                  'aria-selected': on,
                  tabIndex: on ? 0 : -1,
                  // 读屏名字带上条数与上限，别和标签粘成一句读不出来。
                  'aria-label': mode.label + '，' + count + ' 条，上限 ' + favoriteLimit + ' 条',
                  disabled: favoritesBusy,
                  onClick: () => requestFavoriteMode(mode.id),
                },
                h('span', null, mode.label),
                h('span', { className: 'mw-favmodecount' }, count + '/' + favoriteLimit),
              )
            }),
          )

          // ---- 左栏：一个动作行（＋ 新增一条）、一列条目、底部一对排序按钮。
          // 「新增」是独立动作行，**不占列表里的一行**：和条目同款时，
          // 分不清哪个是"再加一条"、哪个是已有的那条（用户原话）。
          const leftColumn = h(
            'div',
            {
              className: 'mw-favlist' + (favoriteDragKey ? ' dragging' : ''),
              role: 'group', 'aria-label': '常用提示词列表',
            },
            h(
              'div',
              { className: 'mw-favhead' },
              h(
                'button',
                {
                  type: 'button', className: 'mw-favadd', disabled: favoritesBusy || full,
                  'aria-label': '新增一条常用提示词',
                  title: full
                    ? '这份清单已经满 ' + favoriteLimit + ' 条，先删一条再新增'
                    : '在这份清单里再存一条常用的',
                  onClick: beginAddFavorite,
                },
                h('span', { className: 'mw-favaddicon', 'aria-hidden': true }, '＋'),
                h('span', null, '新增一条'),
              ),
            ),
            inMode.length === 0
              ? h('div', { className: 'mw-favempty' }, '这份清单还是空的')
              : h(
                  'ul',
                  {
                    className: 'mw-favitems', ref: favItemsRef,
                    // list-style: none + flex 在 Safari 里会丢掉列表语义，显式补回来。
                    role: 'list',
                    title: '按住条目左边的 ⠿ 可以拖动排序；键盘用「上移 / 下移」',
                    'aria-label': '这一份清单里的提示词',
                    onKeyDown: onFavoritesListKeyDown,
                  },
                  inMode.map((item, index) => {
                    const key = favoriteKey(item)
                    const current = !favoriteAdding && key === favoriteSel
                    const title = item.title || '未命名'
                    return h(
                      'li',
                      {
                        key: key || 'item-' + index,
                        className: 'mw-favitem' + (current ? ' current' : '') +
                          (favoriteDragKey && favoriteDragKey === key ? ' dragging' : ''),
                        // 拖拽时按这个认节点：顺序一变，节点本身还是同一条。
                        'data-favkey': key,
                        // 鼠标在整条上按住都能拖；把手上按下时走把手那一路（见下）。
                        onPointerDown: (event) => onFavoriteRowDown(key, event),
                      },
                      h(
                        'button',
                        {
                          type: 'button', className: 'mw-favdrag', 'data-favdrag': 'true',
                          // 列表只占一次 Tab：把手不参与 Tab 顺序，键盘拖动走 Alt+↑/↓。
                          tabIndex: -1,
                          disabled: favoritesBusy,
                          // 把手自己的名字要带上是哪一条，读屏才知道拖的是什么。
                          'aria-label': '拖动排序：「' + title + '」',
                          title: '按住这里拖动可以换位置；键盘用 Alt+↑ / Alt+↓',
                          onPointerDown: (event) => {
                            // 别让这一下再冒到整条上，免得同一次按下起两次长按。
                            if (event && typeof event.stopPropagation === 'function') {
                              event.stopPropagation()
                            }
                            onFavoriteHandleDown(key, event)
                          },
                          onKeyDown: (event) => onFavoriteHandleKey(key, event),
                          // 快速点一下把手＝选中这条，和点名字一样；长按才会变成拖动。
                          onClick: () => switchFavorite(key),
                        },
                        '⠿',
                      ),
                      h(
                        'div',
                        { className: 'mw-favwrap' },
                        h(
                          'button',
                          {
                            type: 'button', className: 'mw-favlabel',
                            tabIndex: current ? 0 : -1,
                            // 选中态交给读屏：aria-current，配合左侧色条 + 填充，不靠颜色单独表达
                            'aria-current': current ? 'true' : undefined,
                            disabled: favoritesBusy,
                            title,
                            onClick: () => switchFavorite(key),
                            onKeyDown: (event) => onFavoriteHandleKey(key, event),
                          },
                          h('span', { className: 'mw-favrowtitle' }, title),
                        ),
                        // 这条有哪几版：写了的那版实心、没写的「未设」。列表本身
                        // 不按服务筛——不然没法给另一个服务补一条。
                        h(FavVersionChips, { key: 'chips', item }),
                      ),
                    )
                  }),
                ),
            // 拖动是主路径；这一对按钮是键盘和读屏的替代路径，不能删。
            // 那行「按住 ⠿ 可以拖动」的说明去掉了：列表已经有把手和给读屏的 aria-label，
            // 再压一行小字在列表底下，条目一多就贴着被切掉的那半行，显乱。
            h(
              'div',
              { className: 'mw-favmove' },
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny',
                  disabled: favoritesBusy || !selected || at <= 0,
                  'aria-label': selected ? '把「' + (selected.title || '未命名') + '」上移' : '上移',
                  title: '把选中的这条往前挪一位',
                  onClick: () => moveFavorite(favoriteSel, -1),
                },
                '上移',
              ),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny',
                  disabled: favoritesBusy || !selected || at < 0 || at >= inMode.length - 1,
                  'aria-label': selected ? '把「' + (selected.title || '未命名') + '」下移' : '下移',
                  title: '把选中的这条往后挪一位',
                  onClick: () => moveFavorite(favoriteSel, 1),
                },
                '下移',
              ),
            ),
            // 播报区：每挪一次说一句「「X」移到第 N 位」。放在列表外面——
            // 给列表本身挂 aria-live 的话，一挪就会把每个被挪的条目都念一遍。
            h(
              'div',
              { className: 'mw-sr', role: 'status', 'aria-live': 'polite' },
              favoriteMoveNotice,
            ),
          )

          // ---- 右栏：名字输入直接当标题，下面是版本页签和正文。
          const editorBody = canEdit
            ? [
                h(
                  'div',
                  { key: 'head', className: 'mw-favedithead' },
                  h('input', {
                    id: 'glow-fav-name', className: 'mw-favname',
                    value: favoriteDraft.title, disabled: favoritesBusy,
                    placeholder: '给这条起个名字，比如：换背景',
                    'aria-label': '名字',
                    onChange: (e) => {
                      setFavoriteNotice('')
                      setFavoriteDraft((current) => ({
                        ...current,
                        title: limitText(e.target.value, MAX_TITLE_CHARS),
                      }))
                    },
                  }),
                  h('span', { className: 'mw-favnamecount' }, textLength(favoriteDraft.title) + '/' + MAX_TITLE_CHARS),
                ),
                h(
                  'div',
                  {
                    key: 'vers', className: 'mw-favvers', role: 'tablist',
                    'aria-label': '内容版本',
                    onKeyDown: onFavoriteVersionKeyDown,
                  },
                  PROVIDERS.map((each) => {
                    const text = String((favoriteDraft.texts[each.id] || {}).text || '')
                    const written = Boolean(text.trim())
                    const on = favoriteVersion === each.id
                    return h(
                      'button',
                      {
                        key: each.id, type: 'button', role: 'tab',
                        id: 'glow-fav-ver-' + each.id,
                        className: 'mw-favver' + (on ? ' on' : ''),
                        'data-ver': each.id,
                        'data-empty': written ? 'false' : 'true',
                        'aria-selected': on,
                        tabIndex: on ? 0 : -1,
                        'aria-label': each.label + ' 版，' +
                          (written ? '已维护，' + text.length + ' 字' : '还没维护'),
                        disabled: favoritesBusy,
                        onClick: () => setFavoriteVersion(each.id),
                      },
                      h('span', null, each.label),
                      h('span', { className: 'mw-favvermeta' }, written ? text.length + ' 字' : '未设'),
                      // 这一版有没保存的改动：圆点是装饰，底部状态行会念出来。
                      dirty.indexOf(each.id) >= 0
                        ? h('span', {
                            className: 'mw-favdot', 'aria-hidden': true,
                            title: '这一版有未保存的改动',
                          })
                        : null,
                    )
                  }),
                ),
                // 没维护的那一版也直接给空框：写一段、点保存就是补上这一版，
                // 不再需要先点一次「补一份」。
                h(
                  'div',
                  {
                    key: 'panel', className: 'mw-favpanel', role: 'tabpanel',
                    'aria-label': activeProvider.label + ' 版',
                    'data-panel': activeProvider.id,
                  },
                  h('textarea', {
                    id: 'glow-fav-text-' + activeProvider.id,
                    className: 'mw-favbody',
                    value: activeText, disabled: favoritesBusy,
                    'aria-label': activeProvider.label + ' 版的文案',
                    placeholder: favoriteAdding || activeWritten
                      ? '写这段话：它会原样填进工作台的输入框，不经过任何改写。'
                      : activeProvider.label + ' 版还没维护：写一段、点「保存修改」，就是给这条补上这一版。',
                    onChange: (e) => {
                      const value = limitText(e.target.value, MAX_PROMPT_CHARS)
                      setFavoriteNotice('')
                      setFavoriteDraft((current) => ({
                        ...current,
                        texts: {
                          ...current.texts,
                          [activeProvider.id]: { text: value },
                        },
                      }))
                    },
                  }),
                  h(
                    'div',
                    {
                      className: 'mw-count' +
                        (textLength(activeText) >= MAX_PROMPT_CHARS - 100 ? ' near' : ''),
                    },
                    textLength(activeText) + ' / ' + MAX_PROMPT_CHARS,
                  ),
                  h(
                    'div',
                    { className: 'mw-favverfoot' },
                    // 没写的那一版不显示「删除这一版」——写之前没有东西可删。
                    activeWritten && !favoriteAdding
                      ? h(
                          'button',
                          {
                            type: 'button', className: 'mw-favlink danger',
                            disabled: favoritesBusy || lastOne,
                            title: lastOne
                              ? '这是这条唯一的版本，删掉它就空了；整条不要请点「删除这条」'
                              : '只删掉 ' + activeProvider.label + ' 这一版，另一版留着',
                            'aria-label': '删掉这一条的 ' + activeProvider.label + ' 版',
                            onClick: () => requestRemoveFavoriteVersion(selected, activeProvider.id),
                          },
                          '删除这一版',
                        )
                      : null,
                    h('span', { className: 'mw-favtextcount' }, activeText.length + ' / 2000'),
                  ),
                ),
              ]
            : null

          const rightColumn = h(
            'div',
            { className: 'mw-favedit', role: 'group', 'aria-label': '编辑选中的常用提示词' },
            canEdit
              ? editorBody
              : h(
                  'div',
                  { className: 'mw-favemptypane' },
                  h('strong', null, inMode.length === 0 ? '这份清单还是空的' : '从左边选一条开始改'),
                  h(
                    'p',
                    null,
                    inMode.length === 0
                      ? '先写一条；它只会出现在这份清单里，不会跑到另一份清单。'
                      : '选中之后，这里显示它的名字、两版文案，以及哪一版还没维护。',
                  ),
                ),
            canEdit && favoriteNotice
              ? h('div', { className: 'mw-warn mw-favnotice' }, favoriteNotice)
              : null,
            canEdit
              ? h(
                  'div',
                  { className: 'mw-faveditops' },
                  selected
                    ? h(
                        'button',
                        {
                          type: 'button', className: 'mw-favlink danger',
                          disabled: favoritesBusy,
                          'aria-label': '删掉「' + (selected.title || '未命名') + '」',
                          onClick: () => setConfirmFavorite(selected),
                        },
                        '删除这条',
                      )
                    : h('span', { className: 'mw-favopsnote' }, '还没保存的新条目'),
                  h(
                    'button',
                    {
                      type: 'button', className: 'mw-btn primary', disabled: favoritesBusy,
                      onClick: saveFavoriteDraft,
                    },
                    favoriteAdding ? '保存这条' : '保存修改',
                  ),
                )
              : null,
          )

          return h(
            Modal,
            {
              open: favoritesManageOpen,
              className: 'mw-dlg wide',
              labelledBy: 'glow-fav-manage-title',
              onClose: closeFavoritesManager,
              // 有没保存的改动时，Esc / 返回手势先弹确认；上面一层确认框开着时
              // 让浏览器先关那一层（它自己会处理）。
              onCancel: () => {
                if (confirmFavorite || confirmFavoriteVersion) return true
                if (favoriteLeave) return false
                if (!draftDirty()) return true
                setFavoriteLeave({ kind: 'close' })
                return false
              },
            },
            h(
              'div',
              { className: 'mw-favshell', onKeyDown: onFavoritesShellKeyDown },
              h(
                'div',
                { className: 'mw-dlghead mw-favheadbar' },
                h('h1', { className: 'mw-dlgtitle', id: 'glow-fav-manage-title' }, '管理常用提示词'),
                modeTabs,
                h(
                  'button',
                  {
                    type: 'button', className: 'mw-btn tiny mw-favclose', 'aria-label': '关闭',
                    onClick: requestCloseFavoritesManager,
                  },
                  '关闭',
                ),
              ),
              favoritesError ? h('div', { className: 'mw-err mw-favtop' }, favoritesError) : null,
              h('div', { className: 'mw-favsplit' }, leftColumn, rightColumn),
              h(
                'div',
                { className: 'mw-dlgfoot mw-favfoot' },
                h('div', { className: 'mw-favstatus' }, statusText),
                h(
                  'button',
                  {
                    // 次要按钮：整块浮层只留「保存修改」一颗实心底，两颗叠着在深色主题里
                    // 就是两块白板。
                    type: 'button', className: 'mw-btn',
                    onClick: requestCloseFavoritesManager,
                  },
                  '完成',
                ),
              ),
            ),
          )
        }
        // ---- 输出尺寸：默认只是一行摘要，点开才是弹层
        fields.push(
          h(
            'div',
            { key: 'size', className: 'mw-field' },
            h('div', { className: 'mw-label' }, '输出尺寸'),
            h(
              'button',
              {
                type: 'button', className: 'mw-sizeline', disabled: submitting,
                'aria-haspopup': 'dialog',
                title: '点一下选择比例、清晰度和张数',
                onClick: () => setSizeOpen(true),
              },
              h('span', { className: 'fill' }, sizeLine),
              h('span', { className: 'px' }, sizeCap + ' ›'),
            ),
            sizeCheck.valid ? null : h('div', { className: 'mw-warn' }, sizeCheck.msg),
            batchFell
              ? h(
                  'div',
                  { className: 'mw-hint' },
                  '这个服务一次只出 ' + batchFell.to + ' 张，已把「' + batchFell.from +
                    ' 张」改成 ' + batchFell.to + ' 张',
                )
              : null,
            tooSlow
              ? h('div', { className: 'mw-warn' }, '这个组合超出单次允许时长，请减少图片数量或选低一档清晰度。')
              : null,
          ),
        )

        fields.push(
          h(
            'div',
            { key: 'adv', className: 'mw-field' },
            h(
              'button',
              {
                type: 'button', className: 'mw-disclosure', onClick: () => setAdvanced(!advanced),
                'aria-expanded': advanced,
              },
              advanced ? '收起更多设置' : '更多设置（一般不用动）',
            ),
            advanced
              ? h(
                  'div',
                  { style: { marginTop: 10 } },
                  customSize.trim()
                    ? h(
                        'div',
                        { className: 'mw-note' },
                        '现在用的是自定义尺寸 ' + prettySize(customSize.trim()),
                        h('div', { style: { marginTop: 6 } },
                          h('button', {
                            type: 'button', className: 'mw-btn tiny',
                            disabled: submitting, onClick: () => setCustomSize(''),
                          }, '改回固定档位'),
                        ),
                      )
                    : null,
                  h(
                    'div',
                    { className: 'mw-field' },
                    h('div', { className: 'mw-label' }, '重复编号（种子）'),
                    h(
                      'div',
                      { className: 'mw-row' },
                      h(
                        'select',
                        {
                          className: 'mw-sel', style: { flex: '0 0 104px' }, value: seedMode, disabled: submitting,
                          onChange: (e) => setSeedMode(e.target.value),
                        },
                        h('option', { value: 'random' }, '每次不同'),
                        h('option', { value: 'fixed' }, '固定不变'),
                      ),
                      h('input', {
                        className: 'mw-in', type: 'number', min: 0, value: seedValue,
                        disabled: submitting || seedMode === 'random', placeholder: '编号',
                        onChange: (e) => {
                          setSeedValue(e.target.value)
                          setSeedNote(seedNoteOf(e.target.value))
                        },
                      }),
                    ),
                    seedNote ? h('div', { className: 'mw-warn' }, seedNote) : null,
                    h(
                      'div',
                      { className: 'mw-hint' },
                      seedMode === 'fixed'
                        ? '固定后再配合同样的描述和尺寸，会画出逐字节相同的一张；想换一张就别固定。'
                        : '每张图都会记下自己的编号。想照某个编号再画一次，把它切成「固定不变」并填入那个编号；「重做」不会沿用它。',
                    ),
                  ),
                )
              : null,
          ),
        )

        function settingsDialog() {
          const draft = settingsDraft
          const setField = (patch) => setSettingsDraft((current) => ({ ...current, ...patch }))
          // Children of a closed <dialog> are still built, so everything below
          // has to survive settingsData being absent or partial.
          const ready = Boolean(settingsData && settingsData.settings && settingsData.defaults)
          const defaults = ready ? settingsData.defaults : {}
          // Qwen 只走队列：选中它时「出图方式」的两个胶囊不可选，下面改填它的队列地址。
          const draftProvider = draft.imageProvider === 'qwen' ? 'qwen' : 'h3'
          const qwenOnly = draftProvider === 'qwen'
          return h(
            Modal,
            {
              open: settingsOpen,
              className: 'mw-dlg',
              labelledBy: 'glow-settings-title',
              onClose: () => setSettingsOpen(false),
            },
            h(
              'div',
              { className: 'mw-dlghead' },
              h('h1', { className: 'mw-dlgtitle', id: 'glow-settings-title' }, '设置'),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny', style: { marginLeft: 'auto' },
                  onClick: () => setSettingsOpen(false),
                },
                '关闭',
              ),
            ),
            h(
              'div',
              { className: 'mw-dlgbody' },
              settingsError ? h('div', { className: 'mw-err' }, settingsError) : null,
              !ready
                ? h('div', { className: 'mw-hint' }, '正在读设置…')
                : h(
                    'div',
                    null,
                  h(
                    'div',
                    { className: 'mw-field' },
                    h('div', { className: 'mw-label' }, '用哪个服务出图'),
                    h(ChoiceGroup, {
                      label: '用哪个服务出图',
                      items: PROVIDERS.map((item) => ({ id: item.id, label: item.label, note: item.note })),
                      value: draftProvider,
                      disabled: settingsBusy,
                      // Qwen 只走队列，切过去时顺手把出图方式落成「排队」。
                      onPick: (id) => setField(
                        id === 'qwen'
                          ? { imageProvider: 'qwen', imageApiMode: 'queue' }
                          : { imageProvider: 'h3' },
                      ),
                    }),
                    h(
                      'div',
                      { className: 'mw-hint' },
                      qwenOnly
                        ? 'Qwen-Image-2.1 只走队列：一次 1 张、参考图最多 1 张，进度只报用时和本队列位次。'
                        : 'H3-Image：可以用后台排队，也可以直连（旧方式）。',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'mw-field' },
                    h('div', { className: 'mw-label' }, '出图方式'),
                    h(
                      'div',
                      { className: 'mw-chips' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'mw-chip' + (draft.imageApiMode !== 'sync' ? ' on' : ''),
                          disabled: settingsBusy || qwenOnly,
                          onClick: () => setField({ imageApiMode: 'queue' }),
                        },
                        '后台排队（推荐）',
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          // 选了 Qwen 就没有直连这条路：不让点，也不假装点了有用。
                          className: 'mw-chip' + (!qwenOnly && draft.imageApiMode === 'sync' ? ' on' : ''),
                          disabled: settingsBusy || qwenOnly,
                          onClick: () => setField({ imageApiMode: 'sync' }),
                        },
                        '直连出图（旧方式）',
                      ),
                    ),
                    h(
                      'div',
                      { className: 'mw-hint' },
                      qwenOnly
                        ? 'Qwen 只走队列，队列 / 直连在这里不可选。'
                        : draft.imageApiMode === 'sync'
                          ? '旧方式：一次请求一直等到出图，编辑大图容易被超时掐断。只在对新方式有疑问时临时切回来。'
                          : '提交后立刻返回，服务端在自己的队列里慢慢做；页面关掉、DSH 重启都不会丢，回来还能拿到结果。',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'mw-field' },
                    h(
                      'div',
                      { className: 'mw-label' },
                      qwenOnly
                        ? 'Qwen 队列地址'
                        : draft.imageApiMode === 'sync' ? '出图服务地址（直连）' : '队列服务地址',
                    ),
                    qwenOnly
                      ? h('input', {
                          className: 'mw-in', disabled: settingsBusy,
                          'aria-label': 'Qwen 队列地址',
                          value: draft.imageQwenBaseUrl || '',
                          placeholder: defaults.imageQwenBaseUrl || 'http://127.0.0.1:9745',
                          onChange: (e) => setField({ imageQwenBaseUrl: e.target.value }),
                        })
                      : h('input', {
                          className: 'mw-in', disabled: settingsBusy,
                          // Each mode has its own address; the field edits the one in use.
                          value: draft.imageApiMode === 'sync' ? draft.imageSyncBaseUrl || '' : draft.imageBaseUrl || '',
                          placeholder: settingsData
                            ? draft.imageApiMode === 'sync'
                              ? defaults.imageSyncBaseUrl
                              : defaults.imageBaseUrl
                            : draft.imageApiMode === 'sync'
                              ? 'http://127.0.0.1:9741'
                              : 'http://127.0.0.1:9742',
                          onChange: (e) =>
                            setField(
                              draft.imageApiMode === 'sync'
                                ? { imageSyncBaseUrl: e.target.value }
                                : { imageBaseUrl: e.target.value },
                            ),
                        }),
                    h(
                      'div',
                      { className: 'mw-hint' },
                      qwenOnly
                        ? 'Qwen 的队列服务地址，通常是 9745。它没有直连、也没有单独的参数。'
                        : draft.imageApiMode === 'sync'
                          ? '直连方式下填 9741（模型服务本身）。'
                          : '队列服务地址，通常和模型服务同一台机器、端口 9742。',
                    ),
                  ),
                  qwenOnly || draft.imageApiMode === 'sync'
                    ? null
                    : h(
                        'div',
                        { className: 'mw-field' },
                        h('div', { className: 'mw-label' }, '模型服务地址（回滚用）'),
                        h('input', {
                          className: 'mw-in', disabled: settingsBusy,
                          value: draft.imageSyncBaseUrl || '',
                          placeholder: defaults.imageSyncBaseUrl || 'http://127.0.0.1:9741',
                          onChange: (e) => setField({ imageSyncBaseUrl: e.target.value }),
                        }),
                        h('div', { className: 'mw-hint' }, '原来的模型服务，切回直连时用这个地址，也用来读取它支持的尺寸上限。'),
                      ),
                  qwenOnly
                    ? null
                    : h(
                    'div',
                    { className: 'mw-field' },
                    draft.imageApiMode === 'sync'
                      ? h('div', { className: 'mw-label' }, '直连出图时一次请求最多等多久（秒）')
                      : null,
                    draft.imageApiMode === 'sync'
                      ? h('input', {
                          className: 'mw-in', type: 'number', min: 60, step: 60, disabled: settingsBusy,
                          value: Math.round((Number(draft.imageTimeoutMs) || 1800000) / 1000),
                          onChange: (e) => setField({ imageTimeoutMs: Number(e.target.value) * 1000 }),
                        })
                      : null,
                    h(
                      'div',
                      { className: 'mw-hint' },
                      draft.imageApiMode === 'sync'
                        ? '直连方式下这是一次请求的最长等待，出图时间超过它就会被切断。'
                        : '排队方式下这个值不起作用：任务在后台排队，没有总时长上限，只有结果保留天数。',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'mw-field' },
                    h('div', { className: 'mw-label' }, '图片保存目录'),
                    h('input', {
                      className: 'mw-in', disabled: settingsBusy,
                      value: draft.outputDir || '',
                      placeholder: '留空 = 用默认目录',
                      onChange: (e) => setField({ outputDir: e.target.value }),
                    }),
                    h('div', { className: 'mw-hint' }, '切换目录后画廊会跟着换，旧目录里的图和归档不会自动搬过来。'),
                  ),
                  h(
                    'div',
                    { className: 'mw-field' },
                    h(
                      'div',
                      { className: 'mw-label' },
                      h('input', {
                        type: 'checkbox', disabled: settingsBusy,
                        checked: draft.keepReferenceCopies !== false,
                        onChange: (e) => setField({ keepReferenceCopies: e.target.checked }),
                      }),
                      '保留参考图副本',
                    ),
                    h(
                      'div',
                      { className: 'mw-hint' },
                      '开着的时候，"这张是怎么改出来的"才能在图上看参考图；关掉能省空间，但旧图就再也对不上原图了。',
                    ),
                  ),
                  // ---- 配置搬家：换设备时把这一套地址和常用提示词带走
                  // 放在现有设置项之后：导出的正是上面这几项，文件里没有别的东西。
                  h(
                    'div',
                    { className: 'mw-field' },
                    h('div', { className: 'mw-label' }, '配置'),
                    h(
                      'div',
                      { className: 'mw-row', style: { marginTop: 4 } },
                      h(
                        'button',
                        {
                          type: 'button', className: 'mw-btn', 'aria-label': '导出配置文件',
                          disabled: settingsBusy || configBusy, onClick: exportConfig,
                        },
                        '导出配置文件',
                      ),
                      h(
                        'button',
                        {
                          type: 'button', className: 'mw-btn', 'aria-label': '从文件导入',
                          disabled: settingsBusy || configBusy,
                          onClick: () => configInputRef.current && configInputRef.current.click(),
                        },
                        '从文件导入',
                      ),
                      h('input', {
                        ref: configInputRef, type: 'file', accept: 'application/json,.json',
                        style: { display: 'none' }, onChange: pickConfigFile,
                        'aria-label': '选择配置文件',
                      }),
                    ),
                    // 覆盖会把本机这一套整个换掉，所以先把文件里的内容摆出来：
                    // 选错文件、拿到别人的文件，在这一步就能看出来。
                    configFile
                      ? h(
                          'div',
                          { className: 'mw-note', style: { marginTop: 8 } },
                          h('div', null, '要导入的文件：' + configFile.name),
                          h('div', null, '导出时间：' + fileTimeText(configFile.data.exportedAt)),
                          h(
                            'div',
                            null,
                            '队列服务地址：' + (configFile.data.settings.imageBaseUrl || '文件里没填'),
                          ),
                          h(
                            'div',
                            null,
                            '模型服务地址（回滚用）：' + (configFile.data.settings.imageSyncBaseUrl || '文件里没填'),
                          ),
                          h(
                            'div',
                            null,
                            '常用提示词：' +
                              (Array.isArray(configFile.data.favorites) ? configFile.data.favorites.length : 0) +
                              ' 条',
                          ),
                          h(
                            'div',
                            { className: 'mw-row', style: { marginTop: 8 } },
                            h(
                              'button',
                              {
                                type: 'button', className: 'mw-btn primary', 'aria-label': '确认覆盖本机配置',
                                disabled: configBusy, onClick: () => setConfigAsk(true),
                              },
                              '确认覆盖',
                            ),
                            h(
                              'button',
                              {
                                type: 'button', className: 'mw-btn', 'aria-label': '换一个文件',
                                disabled: configBusy, onClick: () => setConfigFile(null),
                              },
                              '换一个文件',
                            ),
                          ),
                        )
                      : h(
                          'div',
                          { className: 'mw-hint' },
                          '导出得到一份 .json 文件，里面是上面这 ' + SETTING_KEYS.length +
                            ' 项和常用提示词（导出端自己的保存目录不带走）。' +
                            '导入会把本机这一套整个换掉，不是合并。',
                        ),
                    // 这条错误是异步出现的（读完文件、或被服务端拒了），
                    // role=alert 让读屏软件把它念出来，而不是只留在屏上。
                    configError ? h('div', { className: 'mw-err', role: 'alert' }, configError) : null,
                    configTruncated > 0
                      ? h(
                          'div',
                          { className: 'mw-warn' },
                          '文件里的常用提示词超过上限，只导入了前 ' +
                            favoriteLimit +
                            ' 条，其余 ' +
                            configTruncated +
                            ' 条没有进来。',
                        )
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'mw-row' },
                    h(
                      'button',
                      {
                        type: 'button', className: 'mw-btn', style: { flex: '1 1 auto' },
                        disabled: settingsBusy,
                        onClick: () => {
                          refreshCaps()
                          refreshHistory()
                          syncJobs()
                          notify('正在重新检查出图服务')
                        },
                      },
                      '重新检查服务',
                    ),
                  ),
                  settingsTest
                    ? h(
                        'div',
                        { className: 'mw-note', style: { marginTop: 8 } },
                        h(
                          'div',
                          null,
                          '出图服务：' + (settingsTest.image.ok ? '连上了' : '连不上 — ' + (settingsTest.image.error || '原因不明')),
                        ),
                      )
                    : null,
                  settingsData
                    ? h('div', { className: 'mw-hint', style: { marginTop: 8 } },
                        '设置存在 ' + ((settingsData.stored && settingsData.stored.path) || '本机') + '，不进仓库')
                    : null,
                  h(
                    'div',
                    { style: { marginTop: 8 } },
                    h(
                      'button',
                      { type: 'button', className: 'mw-disclosure', disabled: settingsBusy, onClick: resetSettingsDraft },
                      '恢复默认地址',
                    ),
                  ),
                ),
            ),
            h(
              'div',
              { className: 'mw-dlgfoot' },
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn',
                  disabled: settingsBusy, onClick: testSettingsDraft,
                },
                settingsBusy ? '检测中…' : '测试连接',
              ),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn primary', style: { flex: '1 1 auto', width: 'auto' },
                  disabled: settingsBusy, onClick: saveSettingsDraft,
                },
                '保存并生效',
              ),
            ),
          )
        }

        // ---- 任务区：进行中（进度 / 排队）+ 最近记录（跨重启仍在）
        // Three rows is about what fits above the fold; the rest is one click away.
        const ACTIVE_PREVIEW = 3
        // 最近记录先铺 12 行；记录多一点时，剩下的用「展开另外 N 条」读出来，
        // 和上面「进行中」同一个做法。
        const RECENT_PREVIEW = 12
        const recentShown = recentAllOpen ? recentJobs.length : RECENT_PREVIEW
        // 显示顺序就是执行顺序：正在做的钉在最上面，其余按提交先后往下排，
        // 所以最后提交的那条沉到最底——折叠掉的也正是它。
        const activeOrdered = React.useMemo(
          () =>
            activeJobs.slice().sort((a, b) => {
              const runningA = a.status === 'running' ? 0 : 1
              const runningB = b.status === 'running' ? 0 : 1
              if (runningA !== runningB) return runningA - runningB
              return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)
            }),
          [activeJobs],
        )
        const activeShown = activeOpen ? activeOrdered : activeOrdered.slice(0, ACTIVE_PREVIEW)
        const activeFolded = activeOrdered.length - ACTIVE_PREVIEW
        const activeBox = activeJobs.length
          ? h(
              'div',
              { key: 'active' },
              activeShown.map((job) => {
                const queued = job.status === 'queued'
                // null 就是"这个服务不报百分比"（Qwen），不是 0：不许写成 0%，
                // 也不许让 Number(null) 变成 NaN%。
                const percent = percentOf(job)
                const eta = Number(job.etaSeconds) || 0
                const elapsed = elapsedSecondsOf(job)
                const position = Number(job.queuePosition) || 0
                const waitingOn = [
                  elapsed === null ? '' : '已用 ' + formatElapsed(elapsed),
                  // 位次从 1 起算，而且**只是这条任务自己那条队列**里的位次：
                  // H3 和 Qwen 两条队列互不相干，一边在跑不会让另一边等，把两边的
                  // 任务加在一起数出来的"第 N 位"是假的。
                  position > 0 ? '本队列第 ' + position + ' 位' : '',
                ].filter(Boolean).join(' · ')
                return h(
                  'div',
                  { key: job.id, className: 'mw-job' },
                  h('span', { className: 'mw-spin', 'aria-hidden': true }),
                  h(
                    'span',
                    { className: 'grow' },
                    h(
                      'span',
                      null,
                      // 这条任务当初提交到哪条队列：跟着任务自己的归属，不看设置。
                      serviceBadgeOf(job),
                      queued
                        ? job.queuePosition > 1
                          ? '排队中 · 本队列前面还有 ' + (job.queuePosition - 1) + ' 个'
                          : '排队中 · 本队列下一个就轮到'
                        : percent === null
                          // 没有百分比就把"它确实在动"的证据换成用时与位次。
                          ? ('正在做' + (waitingOn ? ' · ' + waitingOn : '')) +
                            (eta > 0 ? ' · 大约还要 ' + formatDuration(eta) : '')
                          : '正在做' +
                            (percent > 0 ? ' · ' + percent + '%' : '') +
                            (eta > 0 ? ' · 大约还要 ' + formatDuration(eta) : ''),
                    ),
                    h(
                      'div',
                      { className: 'mw-jobnote' },
                      job.note || asSent(job.request && job.request.prompt).slice(0, 60),
                    ),
                    // A real <progress> so the bar is not just a coloured div. With no
                    // percentage there is nothing to fill: leaving `value` off makes it
                    // the native indeterminate bar, which is honest — a `value="0"` bar
                    // would sit still for the whole run and read as "stuck".
                    h('progress', {
                      className: 'mw-progress', max: 100,
                      value: queued ? 0 : percent === null ? undefined : percent,
                      'aria-label': queued
                        ? '排队中 0%'
                        : percent === null
                          ? '生成进度（这个服务不报百分比）' + (waitingOn ? '：' + waitingOn : '')
                          : '生成进度 ' + percent + '%',
                    }),
                  ),
                )
              }),
              activeJobs.length > ACTIVE_PREVIEW
                ? h(
                    'button',
                    {
                      type: 'button', className: 'mw-btn tiny', style: { marginTop: 6 },
                      onClick: () => setActiveOpen(!activeOpen),
                    },
                    activeOpen ? '收起' : '展开另外 ' + activeFolded + ' 个',
                  )
                : null,
            )
          : null

        const recentBox = recentJobs.length
          ? h(
              'div',
              { key: 'recent', className: 'mw-jobs' },
              // Records waiting to be claimed float to the top: there are only
              // twelve rows, and one that scrolls away is one the user cannot act
              // on. Order inside each group stays newest-first.
              recentJobs
                .slice()
                .sort((a, b) => {
                  const waitA = a.status === 'unretrieved' ? 0 : 1
                  const waitB = b.status === 'unretrieved' ? 0 : 1
                  if (waitA !== waitB) return waitA - waitB
                  return (b.finishedAt || b.createdAt || 0) - (a.finishedAt || a.createdAt || 0)
                })
                .slice(0, recentShown)
                .map((job) => {
                const status = jobStatusOf(job)
                const stamp = shortTime(job.finishedAt || job.createdAt)
                const reason = job.error || (job.status === 'canceled'
                  ? '这条旧任务已经结束，没有可取的图'
                  : job.status === 'unretrieved'
                    ? '任务还在服务端，只是暂时连不上；重新打开面板会自动再取一次，也可以点「继续取回」'
                    : '')
                const items = Array.isArray(job.items) ? job.items : []
                const canResume = (job.resumable || job.status === 'unretrieved') && job.remoteId
                // Only a failed submit can be redone: a success has a result, a
                // cancel is what the user asked for, 待取回 is still on the way.
                const isFailed = job.status === 'failed'
                const canRetry = isFailed && job.retryable === true
                // A record written by an older version carries `{}` where the
                // request used to be. An empty shell has nothing to put back, so
                // it gets no button — a click would only clear the form.
                const requestOf = job.request && typeof job.request === 'object' ? job.request : null
                const canRefill = isFailed && Boolean(requestOf) && (
                  Boolean(requestOf.mode) ||
                  Boolean(requestOf.note) ||
                  Boolean(requestOf.prompt) ||
                  Boolean(requestOf.size) ||
                  (Array.isArray(job.refUrls) && job.refUrls.length > 0)
                )
                return h(
                  'div',
                  { key: job.id, className: 'mw-jobsrow' },
                  h('span', { className: 'mw-stat ' + status.tone }, status.word),
                  // 已完成 / 没成功 / 已取消的记录也写清它当初排的是哪条队列。
                  serviceBadgeOf(job),
                  h('span', null, stamp),
                  h(
                    'span',
                    { className: 'grow', title: reason || job.note || '' },
                    reason || job.note || asSent(job.request && job.request.prompt).slice(0, 40),
                  ),
                  canRetry
                    ? h(
                        'button',
                        {
                          type: 'button', className: 'mw-btn tiny', disabled: retryBusy === job.id,
                          title: '这次的请求服务端还留着，可以原样再提交一遍',
                          'aria-label': '重试这条没成功的任务',
                          onClick: () => retryJob(job.id),
                        },
                        retryBusy === job.id ? '重试中…' : '重试',
                      )
                    : null,
                  canRefill
                    ? h(
                        'button',
                        {
                          type: 'button', className: 'mw-btn tiny', disabled: refillBusy === job.id,
                          title: '把当时的要求、参考图和尺寸填回左边的面板，改完再提交',
                          'aria-label': '把这条没成功的任务的参数填回面板',
                          onClick: () => refillFromJob(job),
                        },
                        refillBusy === job.id ? '填回中…' : '填回面板',
                      )
                    : null,
                  canResume
                    ? h(
                        'button',
                        {
                          type: 'button', className: 'mw-btn tiny', disabled: submitting,
                          title: '按任务号再去问一次服务端，把结果取回来',
                          onClick: () => resumeJob(job.id),
                        },
                        '继续取回',
                      )
                    : null,
                  items.length > 0
                    ? h(
                        'button',
                        {
                          type: 'button', className: 'mw-btn tiny',
                          title: '看看这次做出来的图',
                          onClick: async () => {
                            const name = items[0] && (items[0].name || items[0].file || '')
                            const found = history.find((entry) => entry.name === name)
                            if (found) {
                              openViewer(history, history.indexOf(found))
                              return
                            }
                            // 记录比作品栏长：这张可能排在首屏 60 张之外，也可能已经
                            // 收进归档箱。按名字往下翻着找，找不到就如实说一声——
                            // 点了没反应会让人以为按钮坏了、图丢了。
                            try {
                              const hit = await findPictureByName(name)
                              if (hit) openViewer(hit.list, hit.index)
                              else notify('这张已经不在了（可能已经删掉）')
                            } catch (err) {
                              notify('暂时读不到作品列表：' + err.message)
                            }
                          },
                        },
                        '查看结果',
                      )
                    : null,
                )
              }),
              // 「共 N 条」里的 N 比这一屏多时，多出来的在这里展开——不是没显示。
              recentJobs.length > RECENT_PREVIEW
                ? h(
                    'button',
                    {
                      type: 'button', className: 'mw-btn tiny', style: { marginTop: 6 },
                      onClick: () => setRecentAllOpen(!recentAllOpen),
                    },
                    recentAllOpen
                      ? '收起另外 ' + (recentJobs.length - RECENT_PREVIEW) + ' 条'
                      : '展开另外 ' + (recentJobs.length - RECENT_PREVIEW) + ' 条',
                  )
                : null,
            )
          : null

        const jobsBox = activeJobs.length || recentJobs.length
          ? h(
              'div',
              { key: 'jobs' },
              h(
                'div',
                { className: 'mw-sec' },
                '进行中',
                activeJobs.length > 0
                  ? h('span', { className: 'mw-hint', style: { fontWeight: 400 } }, activeJobs.length + ' 个')
                  : null,
              ),
              activeJobs.length === 0
                ? h('div', { className: 'mw-hint' }, '现在没有在跑的。')
                : activeBox,
              h(
                'div',
                { className: 'mw-sec' },
                // With nothing recorded there is nothing to fold, so the title
                // stays text: a button that expands onto nothing reads as broken.
                recentJobs.length > 0
                  ? h(
                      'button',
                      {
                        type: 'button', className: 'mw-disclosure',
                        onClick: () => setRecentOpen(!recentOpen),
                        'aria-expanded': recentOpen,
                      },
                      recentOpen ? '收起最近记录' : '最近记录',
                    )
                  : '最近记录',
                // The count stays visible while folded: it is the only sign
                // that there is something under the title.
                h(
                  'span',
                  { className: 'mw-hint', style: { fontWeight: 400 } },
                  '共 ' + recentJobs.length + ' 条（本机留 ' + recordLimit + ' 条）· 重启也还在',
                ),
              ),
              recentJobs.length === 0
                ? h('div', { className: 'mw-hint' }, '还没有做完的任务。')
                : recentOpen
                  ? recentBox
                  : null,
            )
          : null

        // ---- 批量导出：勾几张，拼成一个 PDF（手机上好翻）
        // Selection is keyed by picture name, not by list position: switching the
        // range reloads the list, and what was picked in the previous range has
        // to stay picked.
        const [batchOn, setBatchOn] = React.useState(false)
        const [batchRange, setBatchRange] = React.useState('0')
        const [batchItems, setBatchItems] = React.useState([])
        const [batchPicked, setBatchPicked] = React.useState({})
        const [batchBusy, setBatchBusy] = React.useState(false)
        const [batchNote, setBatchNote] = React.useState('')
        // 这个范围里的图比一屏读得下的多：导出/全选只到 4000 张（20 页 × 200），
        // 剩下多少张必须说出来，否则"全选导出"会少一大批还不吭声。
        const [batchLimited, setBatchLimited] = React.useState(0)
        const [batchTier, setBatchTier] = React.useState('phone')
        // One export at a time: the ref answers before the state has landed.
        const batchBusyRef = React.useRef(false)
        const batchPickedList = Object.keys(batchPicked).map((name) => batchPicked[name])

        // ---- 对比两张已完成作品：作品集与归档箱都能选，选中的两张跨页签保留。
        // pairPicked 是数组（保留点选顺序）：第 1 张在左（滑动时是上层），第 2 张在右（下层）。
        const [pairPickOn, setPairPickOn] = React.useState(false)
        const [pairPicked, setPairPicked] = React.useState([])

        // 导出要的是「这个范围里的全部」，所以一页一页读到读不满为止：
        // 服务端每页最多 200 条，只取一页的话归档一多就会悄悄漏掉后面的图。
        const BATCH_PAGE = 200
        const BATCH_MAX_PAGES = 20

        async function loadBatch(range) {
          setBatchRange(range)
          setBatchItems([])
          setBatchLimited(0)
          setBatchNote('读取中…')
          const seen = new Set()
          const all = []
          /** 这个范围一共多少张（服务端每一页都给全量计数）。 */
          let reported = null
          try {
            for (let page = 0; page < BATCH_MAX_PAGES; page += 1) {
              const data = await call(
                '/history?limit=' + BATCH_PAGE + '&archived=' + range + '&offset=' + all.length,
              )
              const items = Array.isArray(data.items) ? data.items : []
              if (data.counts) {
                const counts = data.counts
                const total =
                  range === '1'
                    ? Number(counts.archived)
                    : range === 'all'
                      ? Number(counts.active) + Number(counts.archived)
                      : Number(counts.active)
                if (Number.isFinite(total)) reported = total
              }
              for (const item of items) {
                if (!item || !item.name || seen.has(item.name)) continue
                seen.add(item.name)
                all.push(item)
              }
              if (items.length < BATCH_PAGE) break
            }
            setBatchItems(all)
            // 读满 20 页还没读完：剩下的不是"没有"，是这一屏读不到。
            setBatchLimited(reported === null ? 0 : Math.max(0, reported - all.length))
            setBatchNote('')
          } catch (err) {
            setBatchItems([])
            setBatchLimited(0)
            setBatchNote('读不到列表：' + err.message)
          }
        }

        function enterBatch() {
          if (pairPickOn) {
            setPairPickOn(false)
            setPairPicked([])
          }
          setBatchPicked({})
          setBatchOn(true)
          loadBatch(batchRange)
        }

        function exitBatch() {
          if (batchBusyRef.current) return
          setBatchOn(false)
          setBatchPicked({})
          setBatchNote('')
        }

        function toggleBatch() {
          if (batchOn) exitBatch()
          else enterBatch()
        }

        function pickItem(item) {
          if (batchBusyRef.current) return
          setBatchPicked((current) => {
            const next = Object.assign({}, current)
            if (next[item.name]) delete next[item.name]
            else next[item.name] = item
            return next
          })
        }

        /** 全选：当前范围里的全部，连同之前勾的；选择不设上限，导出时按组分文件。 */
        function pickAll() {
          if (batchBusyRef.current) return
          const next = Object.assign({}, batchPicked)
          for (const item of batchItems) next[item.name] = item
          setBatchPicked(next)
          setBatchNote('')
        }

        function clearPicked() {
          if (batchBusyRef.current) return
          setBatchPicked({})
          setBatchNote('')
        }

        /** 进入「选两张对比」：与批量导出互斥；清掉上次的选择。 */
        function enterPairPick() {
          if (batchBusyRef.current) return
          if (batchOn) {
            setBatchOn(false)
            setBatchPicked({})
            setBatchNote('')
          }
          setPairPicked([])
          setPairPickOn(true)
        }

        function exitPairPick() {
          setPairPickOn(false)
          setPairPicked([])
        }

        function togglePairPick() {
          if (pairPickOn) exitPairPick()
          else enterPairPick()
        }

        /** 选/取消一张用于对比：最多两张；第三张不替换已选的，提示先取消一张。 */
        function pickPairItem(item) {
          const at = pairPicked.findIndex((entry) => entry.name === item.name)
          if (at >= 0) {
            setPairPicked(pairPicked.filter((entry) => entry.name !== item.name))
            return
          }
          if (pairPicked.length >= 2) {
            notify('一次只能对比两张作品：先取消一张，再选下一张')
            return
          }
          setPairPicked(pairPicked.concat([item]))
        }

        /** 选满两张后开始对比：默认并排；退出选择态并清空勾选。 */
        function openPairCompare() {
          if (pairPicked.length !== 2) return
          setPairViewer({ left: pairPicked[0], right: pairPicked[1] })
          setViewer(null)
          setViewerActual(false)
          setCompareLayout('side')
          setCut(50)
          resetZoom()
          setPairPickOn(false)
          setPairPicked([])
        }

        /** A picture on disk, ready to be drawn; throws when it cannot be read. */
        async function fetchBitmap(url) {
          const res = await fetch(url)
          if (!res.ok) throw new Error('这张图读不出来（' + res.status + '），刷新一下再试')
          const blob = await res.blob()
          const bitmap = await createImageBitmap(blob)
          if (!bitmap || !bitmap.width || !bitmap.height) {
            if (bitmap && bitmap.close) bitmap.close()
            throw new Error('这张图读不出尺寸')
          }
          return bitmap
        }

        /**
         * The pages of one result: its original first (only the first one, the
         * same one the viewer's comparison shows), then the result itself.
         */
        async function pagesOf(item, tier) {
          const result = await fetchBitmap(item.fileUrl)
          try {
            const pages = []
            const refUrl = refCopyUrlsOf(item)[0]
            if (refUrl) {
              try {
                const original = await fetchBitmap(refUrl)
                try {
                  pages.push(await paintImagePage(original, tier))
                } finally {
                  if (original.close) original.close()
                }
              } catch {
                // The original is gone: the result page still stands on its own.
              }
            }
            pages.push(await paintImagePage(result, tier))
            return pages
          } finally {
            if (result.close) result.close()
          }
        }

        /**
         * Paint every picked picture, then hand the files over: one PDF per
         * `PDF_GROUP_SIZE` pictures, each after a short gap, so a long pick
         * still arrives in files a reader can open. A picture that cannot be
         * read is skipped and named: one dead file must not cost the user the
         * other fifty.
         */
        async function exportBatch() {
          if (batchBusyRef.current) return
          const picked = Object.keys(batchPicked).map((name) => batchPicked[name])
          if (picked.length === 0) return
          const tier = pdfTier(batchTier)
          // Fixed-size slices, not grouping by a key: every file gets 50 (or 1).
          const groups = []
          for (let at = 0; at < picked.length; at += PDF_GROUP_SIZE) {
            groups.push(picked.slice(at, at + PDF_GROUP_SIZE))
          }
          const now = new Date()
          batchBusyRef.current = true
          setBatchBusy(true)
          const missing = []
          let exported = 0
          let files = 0
          try {
            for (let group = 0; group < groups.length; group += 1) {
              const slice = groups[group]
              const pages = []
              let taken = 0
              for (let index = 0; index < slice.length; index += 1) {
                const item = slice[index]
                setBatchNote(
                  '正在导出 ' + (group + 1) + '/' + groups.length + ' 份 · 第 ' +
                    (index + 1) + '/' + slice.length + ' 张…',
                )
                try {
                  pages.push(...(await pagesOf(item, tier)))
                  taken += 1
                } catch {
                  missing.push(item.name)
                }
              }
              if (pages.length === 0) continue
              // One file at a time: the gap is what keeps the browser from
              // treating the whole batch as a pop-up storm.
              if (files > 0) await pdfPause(PDF_GAP_MS)
              savePdfFile(
                buildPdf(pages),
                pdfFileName(taken, now, groups.length > 1 ? { index: group + 1, total: groups.length } : null),
              )
              files += 1
              exported += taken
            }
            if (files === 0) {
              failToast('一张都没取到，没有导出：' + missing.slice(0, 3).join('、'))
              return
            }
            setBatchOn(false)
            setBatchPicked({})
            setBatchNote('')
            const counts = '已导出 ' + exported + ' 张，共 ' + files + ' 份'
            if (missing.length > 0) {
              const names = missing.slice(0, 3).join('、') + (missing.length > 3 ? ' 等' : '')
              failToast(counts + '，' + missing.length + ' 张没取到（' + names + '）')
            } else {
              notify(counts)
            }
          } finally {
            batchBusyRef.current = false
            setBatchBusy(false)
          }
        }

        /**
         * 服务短标签（「H3」「Qwen」）。任务卡和作品卡共用这一个，两处写法不会跑偏；
         * 归属变了也跟着这张卡自己的记录走，不看当前设置。
         */
        function serviceBadgeOf(record) {
          const tag = providerTagOf(record)
          if (!tag) return null
          return h(
            'span',
            { className: 'mw-svc', title: '这张用的是 ' + (PROVIDER_FULL[tag] || tag) },
            tag,
          )
        }

        function renderCard(item, list, index) {
          const picked = Boolean(batchPicked[item.name])
          const pairIndex = pairPickOn
            ? pairPicked.findIndex((entry) => entry.name === item.name)
            : -1
          return h(
            'div',
            { key: item.name, className: 'mw-card' },
            batchOn
              ? h(
                  'button',
                  {
                    type: 'button', className: 'mw-check', role: 'checkbox',
                    'aria-checked': picked, 'aria-label': '选中这张',
                    title: picked ? '取消选中这张' : '选中这张',
                    disabled: batchBusy,
                    onClick: () => pickItem(item),
                  },
                  picked ? '✓' : '',
                )
              : pairPickOn
                ? h(
                    'button',
                    {
                      type: 'button', className: 'mw-check', role: 'checkbox',
                      'aria-checked': pairIndex >= 0,
                      'aria-label': pairIndex >= 0
                        ? '取消对比第 ' + (pairIndex + 1) + ' 张'
                        : '选中这张用于对比',
                      title: pairIndex >= 0 ? '取消选中这张' : '选中这张用于对比',
                      disabled: batchBusy,
                      onClick: () => pickPairItem(item),
                    },
                    pairIndex >= 0 ? String(pairIndex + 1) : '',
                  )
                : null,
            h(
              'button',
              {
                type: 'button', className: 'mw-thumbbtn',
                // In picking mode the picture is a checkbox, not a door.
                title: pairPickOn
                  ? '点一下选中或取消对比'
                  : batchOn ? '点一下选中或取消' : '点一下放大查看',
                'aria-label': pairPickOn
                  ? '点一下选中或取消对比'
                  : batchOn ? '点一下选中或取消' : '放大查看这张图片',
                onClick: () => (pairPickOn
                  ? pickPairItem(item)
                  : batchOn ? pickItem(item) : openViewer(list, index)),
              },
              h(
                // 统一方框：两栏共用这一个容器类，卡片高度因此一样齐。
                'span',
                { className: 'mw-thumb' },
                h(Img, {
                  className: 'mw-thumbimg', src: item.fileUrl,
                  alt: item.prompt || '生成的图片', loading: 'lazy',
                  fallback: '这张图打不开了',
                }),
              ),
            ),
            h(
              'div',
              { className: 'mw-cardbody' },
              h(
                'div',
                { className: 'mw-meta' },
                // 这张是哪条队列出的：归档箱是分页读的，标签跟着每一条自己的
                // provider 走，所以第二页也不会写错。
                serviceBadgeOf(item),
                h('span', null, prettySize(resultSizeOf(item))),
                item.seconds ? h('span', null, formatDuration(item.seconds)) : null,
                item.note ? h('span', null, '你的要求：' + item.note.slice(0, 18)) : null,
              ),
              h(
                'div',
                { className: 'mw-cardact' },
                h('button', {
                  type: 'button', className: 'mw-btn tiny', disabled: submitting || reuseBusy,
                  title: '把当时的要求、参考图、尺寸填回去（编号不沿用）',
                  onClick: () => reuse(item),
                }, '按这张的参数重做'),
                h('button', {
                  type: 'button', className: 'mw-btn tiny', disabled: submitting,
                  title: '当成素材，继续在这张上改',
                  onClick: () => useAsReference(item),
                }, '继续改这张'),
                h('a', {
                  className: 'mw-btn tiny', href: item.fileUrl, download: item.name,
                }, '下载'),
                h('button', {
                  type: 'button', className: 'mw-btn tiny', disabled: submitting,
                  title: item.archived ? '移回主列表' : '收进归档，主界面不再显示（不会删除）',
                  onClick: () => setArchived(item.name, !item.archived),
                }, item.archived ? '移出归档' : '归档'),
                h('button', {
                  type: 'button', className: 'mw-btn tiny', disabled: submitting,
                  title: '先问一句再删',
                  onClick: () => askDelete(item),
                }, '删除'),
              ),
            ),
          )
        }

        const historyOnly = history.filter((entry) => !results.some((item) => item.name === entry.name))
        const gridClass = batchOn || pairPickOn ? 'mw-grid mw-picking' : 'mw-grid'

        // ---- 作品栏的计数与分页。屏上 = 这一次的结果 + 历史里已读到的几页。
        // 与归档箱同一套「已显示 X / 共 N 张」，作品多到不止首屏 60 张时也读得到底。
        const worksShown = results.length + historyOnly.length
        // 与归档箱同一个写法：已经判定到底时以实际读到的为准，counts 比列表旧时
        // 不该还挂着「加载更多」。
        const worksDisplayTotal = worksDrained ? worksShown : Math.max(worksTotal, worksShown)
        const worksRemaining = Math.max(0, worksDisplayTotal - worksShown)
        const worksCountLine = worksShown > 0
          ? h('div', { className: 'mw-archcount' }, '已显示 ' + worksShown + ' / 共 ' + worksDisplayTotal + ' 张')
          : null
        const worksMoreNode = worksRemaining > 0
          ? h(
              'div',
              { className: 'mw-archmore' },
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny',
                  // 正在读下一页时点不动：宁可禁用，也不收一次点了没反应的点击。
                  disabled: worksMoreBusy,
                  title: worksMoreBusy
                    ? '正在读下一批作品'
                    : '再读 ' + Math.min(WORKS_PAGE, worksRemaining) + ' 张作品',
                  onClick: () => loadMoreWorks(),
                },
                worksMoreBusy ? '读取中…' : '加载更多',
              ),
            )
          : null

        // ---- 批量导出的操作条：数量、全选 / 清空、范围、清晰度、取消、导出
        const batchBar = !batchOn
          ? null
          : h(
              'div',
              { className: 'mw-batchbar', role: 'region', 'aria-label': '批量导出' },
              h('span', { className: 'mw-batchcount' }, '已选 ' + batchPickedList.length + ' 张 / 共 ' + batchItems.length + ' 张'),
              h(
                'button',
                { type: 'button', className: 'mw-btn tiny', disabled: batchBusy, onClick: pickAll },
                '全选',
              ),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny',
                  disabled: batchBusy || batchPickedList.length === 0, onClick: clearPicked,
                },
                '清空',
              ),
              h('span', { className: 'mw-hint' }, '范围'),
              h(
                'span',
                { className: 'mw-seg', role: 'group', 'aria-label': '导出范围' },
                EXPORT_RANGES.map((range) =>
                  h(
                    'button',
                    {
                      key: range.id, type: 'button', className: 'mw-segbtn',
                      'aria-pressed': batchRange === range.id, disabled: batchBusy,
                      onClick: () => loadBatch(range.id),
                    },
                    range.label,
                  ),
                ),
              ),
              h('span', { className: 'mw-hint' }, '清晰度：'),
              h(
                'span',
                { className: 'mw-seg', role: 'group', 'aria-label': '清晰度' },
                PDF_TIERS.map((tier) =>
                  h(
                    'button',
                    {
                      key: tier.id, type: 'button', className: 'mw-segbtn',
                      'aria-pressed': batchTier === tier.id, disabled: batchBusy,
                      onClick: () => setBatchTier(tier.id),
                    },
                    tier.label,
                  ),
                ),
              ),
              batchNote ? h('span', { className: 'mw-hint' }, batchNote) : null,
              // 「全选」只能勾到已经读进来的这些，所以上限必须说在前面：
              // 少导的那一批不是没选中，而是这一屏没读到。
              batchLimited > 0
                ? h(
                    'span',
                    { className: 'mw-hint' },
                    '范围里还有 ' + batchLimited + ' 张没读到（一次最多读 ' +
                      BATCH_PAGE * BATCH_MAX_PAGES + ' 张）：这次只能导前 ' + batchItems.length +
                      ' 张，请按「未归档 / 已归档」分开导',
                  )
                : null,
              h(
                'button',
                { type: 'button', className: 'mw-btn tiny', disabled: batchBusy, onClick: exitBatch },
                '取消',
              ),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny primary',
                  disabled: batchBusy || batchPickedList.length === 0,
                  onClick: exportBatch,
                },
                batchBusy ? '正在导出…' : '导出 PDF',
              ),
            )

        // ---- 对比两张的操作条：与批量导出的操作条同一套位置与样式，两个页签都挂。
        const pairBar = !pairPickOn
          ? null
          : h(
              'div',
              { className: 'mw-batchbar', role: 'region', 'aria-label': '对比两张作品' },
              h('span', { className: 'mw-batchcount' }, '已选 ' + pairPicked.length + ' / 2 张'),
              h(
                'span',
                { className: 'mw-hint' },
                pairPicked.length === 2
                  ? '先选的在左（滑动时在上），后选的在右（在下）'
                  : '点两张已完成的作品；先选的在左，后选的在右',
              ),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny',
                  disabled: batchBusy || pairPicked.length === 0,
                  onClick: () => setPairPicked([]),
                },
                '清空',
              ),
              h(
                'button',
                { type: 'button', className: 'mw-btn tiny', disabled: batchBusy, onClick: exitPairPick },
                '取消',
              ),
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny primary',
                  disabled: batchBusy || pairPicked.length !== 2,
                  onClick: openPairCompare,
                },
                '开始对比',
              ),
            )

        // ---- 右侧两栏：页签决定看到哪一栏，树上只挂当前这一栏。
        const worksEmpty = results.length === 0 && historyOnly.length === 0
        const tabsNode = h(
          'div',
          {
            className: 'mw-tabs', role: 'tablist', 'aria-label': '作品',
            onKeyDown: onTabKeyDown,
          },
          h(
            'button',
            {
              type: 'button', role: 'tab', id: 'glow-tab-works', className: 'mw-tab',
              'aria-selected': pane === 'works', tabIndex: pane === 'works' ? 0 : -1,
              ref: worksTabRef, onClick: () => selectPane('works'),
            },
            '我的作品',
          ),
          h(
            'button',
            {
              type: 'button', role: 'tab', id: 'glow-tab-archive', className: 'mw-tab',
              'aria-selected': pane === 'archive', tabIndex: pane === 'archive' ? 0 : -1,
              ref: archiveTabRef, onClick: () => selectPane('archive'),
            },
            '归档箱（' + archivedCount + '）',
          ),
        )

        const worksPane = h(
          'div',
          {
            className: 'mw-pane', role: 'tabpanel', id: 'glow-pane-works',
            'aria-labelledby': 'glow-tab-works',
          },
          h(
            'div',
            { className: 'mw-sec' },
            t('results.current'),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn tiny', style: { marginLeft: 'auto' },
                'aria-pressed': pairPickOn, disabled: batchBusy,
                title: pairPickOn ? '退出对比选择' : '选两张已完成的作品对比（并排 / 滑动）',
                onClick: togglePairPick,
              },
              '对比两张',
            ),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn tiny',
                'aria-pressed': batchOn, disabled: batchBusy,
                title: batchOn ? '退出勾选，回到看图的用法' : '勾几张，拼成 PDF（每 50 张一份，手机上好翻）',
                onClick: toggleBatch,
              },
              '批量导出',
            ),
          ),
          // 「已显示 X / 共 N 张」放在网格上方：先给全貌，再让用户看图。
          worksCountLine,
          results.length === 0
            ? historyError
              // 读失败不等于没有作品：上面那条错误已经说清楚了，不再补一句空态
              ? null
              : h(
                  'div',
                  { className: 'mw-empty' },
                  activeJobs.length > 0
                    ? '正在做，好了会自动出现在这里。'
                    : worksEmpty
                      ? '还没有作品。左边选一个方式，再点最下面的按钮。'
                      : '还没有结果。左边选一个方式，再点最下面的按钮。',
                )
            : h('div', { className: gridClass }, results.map((item, index) => renderCard(item, results, index))),
          results.length > 0 || historyOnly.length > 0
            ? historyOnly.length === 0
              ? h('div', { className: 'mw-hint' }, '还没有历史记录。')
              : h('div', { className: gridClass }, historyOnly.map((item, index) => renderCard(item, historyOnly, index)))
            : null,
          worksMoreNode,
          pairBar,
          batchBar,
        )

        // ---- 归档箱分页：已读到的条数 vs 全量条数。都写出来，因为页签上的数字
        // 只会说「一共多少」，不会说「屏幕上还有多少没显示」。
        // 到底了之后以实际读到的为准：counts 比列表旧时，不该还挂着「加载更多」。
        const archiveTotal = archivedDrained ? archivedItems.length : Math.max(archivedCount, archivedItems.length)
        const archiveRemaining = Math.max(0, archiveTotal - archivedItems.length)
        const archiveCountLine =
          '已显示 ' + archivedItems.length + ' / 共 ' + archiveTotal + ' 张'
        const archiveMoreNode =
          archiveRemaining > 0
            ? h(
                'div',
                { className: 'mw-archmore' },
                h(
                  'button',
                  {
                    type: 'button', className: 'mw-btn tiny',
                    // 正在读下一页或正在重读第一页时都点不动：宁可禁用，也不收一次
                    // 点了没反应的点击。
                    disabled: archivedMoreBusy || archivedBusy,
                    title: archivedMoreBusy
                      ? '正在读下一批归档'
                      : '再读 ' + Math.min(ARCHIVE_PAGE, archiveRemaining) + ' 张归档',
                    onClick: () => loadMoreArchived(),
                  },
                  archivedMoreBusy ? '读取中…' : '加载更多',
                ),
              )
            : null

        // 归档箱的内容区：首次读取 / 读失败 / 空的 / 有卡片，四选一。
        // 已经有卡片时读失败，错误和卡片一起留着：整屏换成错误会让人以为归档
        // 全没了。
        const archiveErrorNode = archivedError
          ? h(
              'div',
              { className: 'mw-err', role: 'alert' },
              archivedError,
              h(
                'button',
                {
                  type: 'button', className: 'mw-btn tiny', style: { marginLeft: 8 },
                  onClick: () => refreshArchived(),
                },
                '重试',
              ),
            )
          : null
        const archiveBody =
          archivedBusy && archivedItems.length === 0
            ? h('div', { className: 'mw-hint' }, '读取中…')
            : archivedError && archivedItems.length === 0
              ? archiveErrorNode
              : archivedItems.length === 0
                ? h(
                    'div',
                    { className: 'mw-empty' },
                    '归档箱是空的。点任意作品上的「归档」可以把它们收进来。',
                  )
                : h(
                    'div',
                    { className: gridClass },
                    archivedItems.map((item, index) => renderCard(item, archivedItems, index)),
                  )

        const archivePane = h(
          'div',
          {
            className: 'mw-pane', role: 'tabpanel', id: 'glow-pane-archive',
            'aria-labelledby': 'glow-tab-archive',
          },
          h(
            'div',
            { className: 'mw-sec' },
            '归档作品',
            h(
              'button',
              {
                type: 'button', className: 'mw-btn tiny', style: { marginLeft: 'auto' },
                'aria-pressed': pairPickOn, disabled: batchBusy,
                title: pairPickOn ? '退出对比选择' : '选两张归档作品对比（并排 / 滑动）',
                onClick: togglePairPick,
              },
              '对比两张',
            ),
          ),
          // 「已显示 X / 共 N 张」放在网格上方：先告诉用户全貌，再让他看图。
          // 它是一句普通文字，不是 live region：面板已经有一个 polite 播报（toast），
          // 再挂一个会把整块数字反复念成噪音；翻页的结果由那一条 toast 播报。
          archivedItems.length > 0
            ? h('div', { className: 'mw-archcount' }, archiveCountLine)
            : null,
          archivedItems.length > 0 ? archiveErrorNode : null,
          archiveBody,
          archivedItems.length > 0 ? archiveMoreNode : null,
          pairBar,
        )

        const resultsPane = h(
          'section',
          { className: 'mw-results', ref: resultsRef, onScroll: onResultsScroll },
          pollError ? h('div', { className: 'mw-err' }, pollError + '（可以点右上角齿轮里的「重新检查服务」，或刷新页面）') : null,
          // 作品列表读失败时，两栏都看得见这一条：只藏在「我的作品」里，切到归档箱就
          // 会以为一切正常，而页签上的条数其实已经过期了。
          historyError
            ? h(
                'div',
                { className: 'mw-err', role: 'alert' },
                historyError,
                h(
                  'button',
                  {
                    type: 'button', className: 'mw-btn tiny', style: { marginLeft: 8 },
                    onClick: () => refreshHistory(),
                  },
                  '重试',
                ),
              )
            : null,
          h('div', { ref: jobsAnchor }, jobsBox),
          tabsNode,
          pane === 'works' ? worksPane : archivePane,
          caps && caps.outputDir ? h('div', { className: 'mw-sec' }, '图片存在这里') : null,
          caps && caps.outputDir ? h('div', { className: 'mw-path mw-mono' }, caps.outputDir) : null,
        )

        const footer = h(
          'div',
          { className: 'mw-footer' },
          error ? h('div', { className: 'mw-err' }, error) : null,
          h(
            'button',
            {
              type: 'button', className: 'mw-btn primary',
              disabled: submitting || !sizeCheck.valid || tooSlow,
              onClick: submit,
            },
            submitting
              ? '提交中…'
              : scenario === 'text'
                ? '生成图片'
                : '开始修改',
          ),
          h(
            'div',
            { className: 'mw-hint', style: { textAlign: 'center', marginTop: 6 } },
            busy
              // 两条队列各排各的：这里说的是"你手上还有几个在跑"，不是"它们在同一条
              // 队伍里"，所以写"按各自的服务排队"。
              ? activeJobs.length + ' 个任务在跑，可以继续提交，会按各自的服务排队'
              : '大约要等 ' + formatDuration(expected),
          ),
        )

        // ---- 提示条：失败留在屏幕上等你看，提示 3 秒后自己走
        const toastNode = toast
          ? h(
              'div',
              { className: 'mw-toasts', role: 'status', 'aria-live': 'polite' },
              h(
                'div',
                { className: 'mw-toast' + (toast.kind === 'bad' ? ' bad' : '') },
                h('span', { className: 'grow' }, toast.text),
                toast.kind === 'bad' && lastSubmit.current
                  ? h('button', {
                      type: 'button', className: 'mw-btn tiny', disabled: submitting,
                      onClick: retryLast,
                    }, submitting ? '重试中…' : '重试')
                  : null,
                h(
                  'button',
                  {
                    type: 'button', className: 'mw-btn tiny', 'aria-label': '关掉这条提示',
                    onClick: () => notify(''),
                  },
                  '知道了',
                ),
              ),
            )
          : null

        const viewed = viewer && viewer.list.length > 0
          ? viewer.list[Math.min(viewer.index, viewer.list.length - 1)]
          : null

        // ---- 对比：这张图带的原图（自己的副本优先，其次是任务目录里的）。
        const viewedRefs = React.useMemo(() => {
          if (!viewed) return []
          return refCopyUrlsOf(viewed).map((url, index) => ({
            key: (viewed.name || '') + ':' + index,
            src: url,
          }))
        }, [viewed])

        const canCompare = viewedRefs.length > 0
        // 对比真的在显示：选了对比但这张没有原图时，退回只看结果。
        const comparing = viewerMode === 'compare' && canCompare
        // 三张参考图已经把一列挤满，再多每张就太小了。
        const refShown = viewedRefs.slice(0, 3)

        /**
         * 滑动对比要一个两层都能填满的矩形。形状取**结果图**的，因为被判断的
         * 是这张：修图应该整张看到，比例不一样的原图宁可被裁掉两边，也不能
         * 把两张挤歪。形状优先用解码后的真实尺寸，记录的 size 只是我们要求的。
         */
        // 滑动对比的底图（也是矩形比例的依据）：原图对比里是结果图；
        // 两张已完成作品对比里是后选的那张（第 2 张）。
        const wipeTarget = pairViewer ? pairViewer.right : viewed
        const [wipeNatural, setWipeNatural] = React.useState(null)
        React.useEffect(() => setWipeNatural(null), [wipeTarget])

        const wipeAspect = React.useMemo(() => {
          if (wipeNatural && wipeNatural.w > 0 && wipeNatural.h > 0) {
            return wipeNatural.w / wipeNatural.h
          }
          const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(resultSizeOf(wipeTarget))
          if (!match) return null
          const w = Number(match[1])
          const hgt = Number(match[2])
          return w > 0 && hgt > 0 ? w / hgt : null
        }, [wipeTarget, wipeNatural])

        const [wipeArea, setWipeArea] = React.useState({ w: 0, h: 0 })
        React.useEffect(() => {
          const el = fitRef.current
          if (!el) return undefined
          const measure = () => {
            // 用 offsetWidth/Height，不用 getBoundingClientRect：这个元素带着缩放
            // 变换，被变换过的矩形会让盒子每放大一次就再撑大一圈。
            const w = el.offsetWidth
            const hgt = el.offsetHeight
            setWipeArea((prev) =>
              Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - hgt) < 0.5 ? prev : { w, h: hgt },
            )
          }
          measure()
          // 对话框是子组件 effect 里才 showModal 的，第一次量的时候它可能还是
          // display:none。再等一帧就够。
          const raf = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(measure)
            : 0
          if (typeof ResizeObserver !== 'function') {
            return () => {
              if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
            }
          }
          const observer = new ResizeObserver(measure)
          observer.observe(el)
          return () => {
            if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
            observer.disconnect()
          }
        }, [viewer, pairViewer, viewerMode, compareLayout, viewerActual])

        /** 把结果的宽高比放进量到的区域里，绝不裁结果本身。 */
        const wipeBox = React.useMemo(() => {
          const { w, h: areaH } = wipeArea
          if (!w || !areaH) return null
          if (!wipeAspect) return { width: w, height: areaH }
          const byWidth = { width: w, height: w / wipeAspect }
          return byWidth.height <= areaH ? byWidth : { width: areaH * wipeAspect, height: areaH }
        }, [wipeArea, wipeAspect])

        // 没有原图时说清楚为什么，而不是留一组灰按钮。
        const noRefReason = !viewed
          ? ''
          : viewed.mode === 'text2image'
            ? '这张没有原图：它是用一句话画出来的，本来就没有。'
            : '这张没有原图：当时没留下原图副本。'

        function zoomBy(factor) {
          const next = Math.min(5, Math.max(1, Math.round(zoomRef.current * factor * 100) / 100))
          zoomRef.current = next
          setZoom(next)
          if (next <= 1) setPan({ x: 0, y: 0 })
        }

        const zoomStyle = {
          transform: 'translate(' + pan.x + 'px, ' + pan.y + 'px) scale(' + zoom + ')',
        }

        function onStagePointerDown(event) {
          if (event.button !== 0 || viewerActual) return
          const isWipe = (comparing || Boolean(pairViewer)) && compareLayout === 'wipe'
          const rect = isWipe && wipeRef.current &&
            typeof wipeRef.current.getBoundingClientRect === 'function'
            ? wipeRef.current.getBoundingClientRect()
            : null
          const nearDivider = rect
            ? Math.abs(event.clientX - (rect.left + (rect.width * cut) / 100)) <= 26
            : false
          let kind = 'pan'
          // 滑动对比：压在分界线上就拖分界线；1× 时没有可平移的余量，
          // 整张照片拖动也是挪分界线。其余情况 1× 拖动是翻页，放大后是平移。
          if (isWipe && (nearDivider || zoom <= 1)) kind = 'cut'
          else if (!isWipe && zoom <= 1) kind = 'swipe'
          if (kind === 'pan' && zoom <= 1) return
          dragRef.current = {
            kind, id: event.pointerId, startX: event.clientX, startY: event.clientY,
            pan, cut, rect,
          }
          setDragging(true)
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {
            /* pointer capture is a nicety, not a requirement */
          }
        }

        function onStagePointerMove(event) {
          const drag = dragRef.current
          if (!drag || drag.id !== event.pointerId) return
          if (drag.kind === 'cut') {
            const rect = drag.rect
            if (!rect || rect.width <= 0) return
            const percent = ((event.clientX - rect.left) / rect.width) * 100
            setCut(Math.min(100, Math.max(0, Math.round(percent))))
          } else if (drag.kind === 'pan') {
            setPan({
              x: drag.pan.x + (event.clientX - drag.startX),
              y: drag.pan.y + (event.clientY - drag.startY),
            })
          }
        }

        function onStagePointerUp(event) {
          const drag = dragRef.current
          dragRef.current = null
          setDragging(false)
          if (!drag || drag.id !== event.pointerId) return
          if (drag.kind === 'swipe' && viewer && !pairViewer && viewer.list.length > 1) {
            const dx = event.clientX - drag.startX
            const dy = event.clientY - drag.startY
            if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) stepViewer(dx < 0 ? 1 : -1)
          }
        }

        // ---- 画廊：大图区 + 下方可横向滑动的缩略图带；动作竖排贴在右侧
        function viewerLabel(text) {
          return h('span', { className: 'mw-vlabel' }, text)
        }

        function viewerGlyph(glyph) {
          return h('span', { className: 'mw-vglyph', 'aria-hidden': true, 'data-glyph': glyph })
        }

        /** 一颗工具栏按钮：文字给读屏与桌面，图形只在窄屏顶上来（都写在 title 里）。 */
        function viewerLabelButton(label, glyph, props) {
          return h(
            'button',
            Object.assign({ type: 'button' }, props),
            viewerLabel(label),
            viewerGlyph(glyph),
          )
        }

        /** 三种方式共用一套手势：拖动分界线、平移、双击复位。 */
        const stageProps = {
          ref: stageRef,
          onPointerDown: onStagePointerDown,
          onPointerMove: onStagePointerMove,
          onPointerUp: onStagePointerUp,
          onPointerCancel: onStagePointerUp,
          onDoubleClick: resetZoom,
        }

        const resultTitle = viewed
          ? (viewed.name || '') + (resultSizeOf(viewed) ? ' · ' + prettySize(resultSizeOf(viewed)) : '')
          : ''

        /**
         * 并排对比的一栏。缩放/平移只作用在照片自己身上，栏框是固定大小的窗；
         * 原图对比（参考图 N + 生成结果）与两张已完成作品对比共用这一套布局。
         */
        function sideStageOf(cols) {
          return h(
            'div',
            Object.assign(
              { className: 'mw-stage' + (dragging ? ' dragging' : '') },
              stageProps,
            ),
            h(
              'div',
              { className: 'mw-cmprow' },
              cols.map((col) =>
                h(
                  'div',
                  { key: col.key, className: 'mw-cmpcol' },
                  h(
                    'div',
                    { className: 'mw-zoom' },
                    h(Img, {
                      className: 'mw-viewerimg',
                      src: col.src,
                      alt: col.alt,
                      title: col.title,
                      fallback: col.fallback,
                      style: zoomStyle,
                    }),
                  ),
                  h('div', { className: 'mw-cmpcap' }, col.caption),
                ),
              ),
            ),
          )
        }

        /** 原图对比的并排两/多栏：先最多三张参考图，最后是结果图。 */
        function compareColsOf(item, refs) {
          return refs
            .map((ref, index) => ({
              key: ref.key,
              src: ref.src,
              alt: '参考图 ' + (index + 1),
              fallback: '这张参考图读不出来',
              caption: '参考图 ' + (index + 1),
            }))
            .concat([
              {
                key: 'result:' + (item.name || ''),
                src: item.fileUrl,
                alt: '生成结果',
                title: resultTitle,
                fallback: '这张图打不开了，可以试试下载或刷新',
                caption: '生成结果',
              },
            ])
        }

        /**
         * 滑动对比：底图在下、上层图盖在上面，两层填同一个矩形（按底图的比例），
         * 分界线一拖就露出下面的图。原图对比里上层是原图；两张作品对比里是第 1 张、
         * 底图是第 2 张（沿用同一套矩形与分界线逻辑）。
         */
        function wipeStageOf(item, refs, pairMode) {
          const bottomAlt = pairMode ? '作品 2' : '生成结果'
          const topAlt = pairMode ? '作品 1' : '原图'
          const bottomFallback = pairMode ? '第二张作品读不出来' : '结果图没打开'
          const topFallback = pairMode ? '第一张作品读不出来' : '原图读不出来了'
          return h(
            'div',
            Object.assign(
              { className: 'mw-stage' + (dragging ? ' dragging' : '') },
              stageProps,
            ),
            h(
              'div',
              { className: 'mw-zoom', ref: fitRef, style: zoomStyle },
              h(
                'div',
                {
                  className: 'mw-wipebox',
                  ref: wipeRef,
                  style: wipeBox
                    ? { width: wipeBox.width + 'px', height: wipeBox.height + 'px' }
                    : undefined,
                },
                h(Img, {
                  src: item.fileUrl,
                  alt: bottomAlt,
                  fallback: bottomFallback,
                  onLoad: (event) => {
                    const el = event.currentTarget
                    if (!el || !el.naturalWidth) return
                    setWipeNatural((prev) =>
                      prev && prev.w === el.naturalWidth && prev.h === el.naturalHeight
                        ? prev
                        : { w: el.naturalWidth, h: el.naturalHeight },
                    )
                  },
                }),
                h(
                  'span',
                  {
                    className: 'mw-wipeover',
                    style: { clipPath: 'inset(0 ' + (100 - cut) + '% 0 0)' },
                  },
                  h(Img, {
                    src: refs[0].src, alt: topAlt, fallback: topFallback,
                  }),
                ),
                // 分界线画在照片上，不是图片下面的一条滑块。
                h('div', {
                  className: 'mw-divider',
                  style: { left: cut + '%' },
                  role: 'slider', tabIndex: 0,
                  'aria-label': '对比分界线，左右方向键微调',
                  'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': cut,
                }),
              ),
            ),
          )
        }

        /** 只看结果：一张大图，按实际像素看只在这种方式下才有意义。 */
        function singleStageOf(item) {
          return h(
            'div',
            Object.assign(
              {
                className: 'mw-stage' + (viewerActual ? ' actual' : '') +
                  (dragging ? ' dragging' : ''),
              },
              stageProps,
            ),
            h(
              'div',
              { className: 'mw-zoom', style: viewerActual ? undefined : zoomStyle },
              h(Img, {
                className: 'mw-viewerimg' + (viewerActual ? ' actual' : ''),
                src: item.fileUrl,
                alt: item.prompt || '图片',
                title: resultTitle,
                fallback: '这张图打不开了，可以试试下载或刷新',
              }),
            ),
          )
        }

        /** 两张作品对比的显示方式：沿用同一套并排 / 滑动布局，切换时复位缩放。 */
        function setPairLayout(layout) {
          setCompareLayout(layout)
          resetZoom()
        }

        /** 点一下切换显示方式：并排 / 滑动 / 只看结果。 */
        const onMode = (mode, layout) => () => {
          // 用户自己选了「只看结果」就不是被逼的，换图时别再自作主张切回来。
          if (mode === 'single') forcedSingleRef.current = false
          // 对比时没有「按实际像素看」：从只看结果带着 1:1 切回来要把这个状态关掉，
          // 否则滚轮、缩放按钮与拖动都被旧状态挡住，键盘却还能放大。
          if (mode === 'compare') setViewerActual(false)
          setViewerMode(mode)
          if (layout) setCompareLayout(layout)
          resetZoom()
        }

        const viewerNode =
          viewer && viewed
            ? h(
                Modal,
                {
                  open: true,
                  className: 'mw-viewer',
                  label: '查看图片',
                  initialFocus: closeViewerRef,
                  onClose: () => setViewer(null),
                },
                h(
                  'div',
                  { className: 'mw-viewerbody' },
                  comparing
                    ? compareLayout === 'side'
                      ? sideStageOf(compareColsOf(viewed, refShown))
                      : wipeStageOf(viewed, viewedRefs, false)
                    : singleStageOf(viewed),
                  h(
                    'div',
                    { className: 'mw-strip', role: 'group', 'aria-label': '全部图片', ref: stripRef },
                    viewer.list.map((entry, index) =>
                      h(
                        'button',
                        {
                          key: entry.name, type: 'button', className: 'mw-vthumb',
                          'aria-label': '第 ' + (index + 1) + ' 张：' + (entry.name || ''),
                          'aria-current': index === viewer.index ? 'true' : undefined,
                          title: '第 ' + (index + 1) + ' 张：' + (entry.name || ''),
                          onClick: () => showViewerIndex(index),
                        },
                        h(Img, { src: entry.fileUrl, alt: '', fallback: '打不开' }),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    {
                      className: 'mw-viewerbar mw-vrail mw-vrail-center',
                      role: 'group', 'aria-label': '看图与操作',
                    },
                    // 页码是第一件事，完整写出来；窄屏缩成「3 / 6」，但不删。
                    h(
                      'div',
                      {
                        className: 'mw-vpage',
                        title: '第 ' + (viewer.index + 1) + ' / ' + viewer.list.length + ' 张',
                      },
                      h(
                        'span',
                        { className: 'mw-vpagefull' },
                        '第 ' + (viewer.index + 1) + ' / ' + viewer.list.length + ' 张',
                      ),
                      h(
                        'span',
                        { className: 'mw-vpageshort' },
                        (viewer.index + 1) + ' / ' + viewer.list.length,
                      ),
                    ),
                    viewerLabelButton('关闭', '✕', {
                      className: 'mw-vbtn', ref: closeViewerRef,
                      title: '关闭（Esc）', onClick: () => setViewer(null),
                    }),
                    viewer.list.length > 1
                      ? viewerLabelButton('上一张', '‹', {
                          className: 'mw-vbtn',
                          title: '上一张（← 键）', onClick: () => stepViewer(-1),
                        })
                      : null,
                    viewer.list.length > 1
                      ? viewerLabelButton('下一张', '›', {
                          className: 'mw-vbtn',
                          title: '下一张（→ 键）', onClick: () => stepViewer(1),
                        })
                      : null,
                    // 显示方式：并排对比 / 滑动对比 / 只看结果。没有原图就不摆这一组，
                    // 换成一句话说明为什么，而不是留三个灰按钮。
                    canCompare
                      ? h(
                          'div',
                          { className: 'mw-vcmpgroup', role: 'group', 'aria-label': '显示方式' },
                          viewerLabelButton('并排对比', '并排', {
                            className: 'mw-vbtn' + (comparing && compareLayout === 'side' ? ' on' : ''),
                            'aria-pressed': comparing && compareLayout === 'side',
                            title: '并排对比：原图和结果左右各一张（默认）',
                            onClick: onMode('compare', 'side'),
                          }),
                          viewerLabelButton('滑动对比', '滑动', {
                            className: 'mw-vbtn' + (comparing && compareLayout === 'wipe' ? ' on' : ''),
                            'aria-pressed': comparing && compareLayout === 'wipe',
                            title: '滑动对比：原图盖在结果上，拖分界线看差别',
                            onClick: onMode('compare', 'wipe'),
                          }),
                          viewerLabelButton('只看结果', '单图', {
                            className: 'mw-vbtn' + (viewerMode === 'single' ? ' on' : ''),
                            'aria-pressed': viewerMode === 'single',
                            title: '只看结果：一张大图，可以按实际像素看',
                            onClick: onMode('single'),
                          }),
                        )
                      : h('div', { className: 'mw-vnoRef' }, noRefReason),
                    h(
                      'div',
                      { className: 'mw-zoomgroup', role: 'group', 'aria-label': '缩放' },
                      h('button', {
                        type: 'button', className: 'mw-vbtn', disabled: zoom <= 1 || viewerActual,
                        'aria-label': '缩小', title: '缩小（- 键）',
                        onClick: () => zoomBy(1 / 1.25),
                      }, '−'),
                      h('span', { className: 'mw-zoomval' }, Math.round(zoom * 100) + '%'),
                      h('button', {
                        type: 'button', className: 'mw-vbtn', disabled: zoom >= 5 || viewerActual,
                        'aria-label': '放大', title: '放大（+ 键）',
                        onClick: () => zoomBy(1.25),
                      }, '+'),
                    ),
                    h(
                      'div',
                      { className: 'mw-vgroup', role: 'group', 'aria-label': '这张图能做的事' },
                      h(
                        'a',
                        {
                          className: 'mw-vbtn', href: viewed.fileUrl, download: viewed.name,
                          title: '下载这张图',
                        },
                        viewerLabel('下载'),
                        viewerGlyph('↓'),
                      ),
                      viewerLabelButton(viewerActual ? '适应屏幕' : '按实际像素看', viewerActual ? '全图' : '1:1', {
                        className: 'mw-vbtn',
                        // 对比时看的是「两张放一起」，切成 1:1 会各自溢出，所以先禁用；
                        // 切回「只看结果」就恢复。
                        disabled: comparing,
                        title: comparing
                          ? '对比时看整张；切到「只看结果」才能按实际像素看'
                          : viewerActual ? '回到整张图' : '按实际像素看（1:1）',
                        onClick: () => {
                          setViewerActual(!viewerActual)
                          resetZoom()
                        },
                      }),
                      viewerLabelButton(viewed.archived ? '移出归档' : '归档', viewed.archived ? '移出' : '归档', {
                        className: 'mw-vbtn',
                        title: viewed.archived
                          ? '移回我的作品'
                          : '收进归档，我的作品里不再显示（不会删除）',
                        onClick: async () => {
                          const next = !viewed.archived
                          const done = await setArchived(viewed.name, next)
                          if (!done) return
                          setViewer((current) =>
                            current
                              ? {
                                  list: current.list.map((entry) =>
                                    entry.name === viewed.name ? { ...entry, archived: next } : entry,
                                  ),
                                  index: current.index,
                                }
                              : current,
                          )
                        },
                      }),
                      viewerLabelButton('删除', '删除', {
                        className: 'mw-vbtn danger',
                        title: '删除这张图（会先问一句）',
                        onClick: () => askDelete(viewed),
                      }),
                    ),
                    h('span', { className: 'mw-viewerhint' }, '滚轮或 + / − 缩放 · 双击复位 · 拖动平移'),
                  ),
                ),
              )
            : null

        // 两张已完成作品对比：沿用原图对比的并排栏（固定画幅、栏内裁切）与滑动矩形，
        // 只保留对比需要的操作（关闭 / 显示方式 / 缩放），不混入单张作品的下载、归档、删除。
        const pairCompareCols = pairViewer
          ? [
              {
                key: 'pair-left:' + (pairViewer.left.name || ''),
                src: pairViewer.left.fileUrl,
                alt: pairCaptionOf(0, pairViewer.left),
                title: pairViewer.left.name || '',
                fallback: '第一张作品读不出来',
                caption: pairCaptionOf(0, pairViewer.left),
              },
              {
                key: 'pair-right:' + (pairViewer.right.name || ''),
                src: pairViewer.right.fileUrl,
                alt: pairCaptionOf(1, pairViewer.right),
                title: pairViewer.right.name || '',
                fallback: '第二张作品读不出来',
                caption: pairCaptionOf(1, pairViewer.right),
              },
            ]
          : []

        const pairViewerNode =
          pairViewer && pairViewer.left && pairViewer.right
            ? h(
                Modal,
                {
                  open: true,
                  className: 'mw-viewer mw-pairviewer',
                  label: '对比两张作品',
                  initialFocus: closeViewerRef,
                  onClose: () => setPairViewer(null),
                },
                h(
                  'div',
                  { className: 'mw-viewerbody' },
                  compareLayout === 'side'
                    ? sideStageOf(pairCompareCols)
                    : wipeStageOf(
                        pairViewer.right,
                        [{ key: 'pair-left', src: pairViewer.left.fileUrl }],
                        true,
                      ),
                  h(
                    'div',
                    {
                      className: 'mw-viewerbar mw-vrail mw-vrail-center',
                      role: 'group', 'aria-label': '对比操作',
                    },
                    h(
                      'div',
                      { className: 'mw-vpage', title: '对比两张已完成的作品' },
                      h('span', { className: 'mw-vpagefull' }, '作品对比（2 张）'),
                      h('span', { className: 'mw-vpageshort' }, '对比 2 张'),
                    ),
                    viewerLabelButton('关闭', '✕', {
                      className: 'mw-vbtn', ref: closeViewerRef,
                      title: '关闭（Esc）', onClick: () => setPairViewer(null),
                    }),
                    h(
                      'div',
                      { className: 'mw-vcmpgroup', role: 'group', 'aria-label': '显示方式' },
                      viewerLabelButton('并排对比', '并排', {
                        className: 'mw-vbtn' + (compareLayout === 'side' ? ' on' : ''),
                        'aria-pressed': compareLayout === 'side',
                        title: '并排对比：两张作品左右各一张（默认）',
                        onClick: () => setPairLayout('side'),
                      }),
                      viewerLabelButton('滑动对比', '滑动', {
                        className: 'mw-vbtn' + (compareLayout === 'wipe' ? ' on' : ''),
                        'aria-pressed': compareLayout === 'wipe',
                        title: '滑动对比：两张作品叠在一起，拖分界线看差别',
                        onClick: () => setPairLayout('wipe'),
                      }),
                    ),
                    h(
                      'div',
                      { className: 'mw-zoomgroup', role: 'group', 'aria-label': '缩放' },
                      h('button', {
                        type: 'button', className: 'mw-vbtn', disabled: zoom <= 1,
                        'aria-label': '缩小', title: '缩小（- 键）',
                        onClick: () => zoomBy(1 / 1.25),
                      }, '−'),
                      h('span', { className: 'mw-zoomval' }, Math.round(zoom * 100) + '%'),
                      h('button', {
                        type: 'button', className: 'mw-vbtn', disabled: zoom >= 5,
                        'aria-label': '放大', title: '放大（+ 键）',
                        onClick: () => zoomBy(1.25),
                      }, '+'),
                    ),
                    h('span', { className: 'mw-viewerhint' }, '滚轮或 + / − 缩放 · 双击复位 · 拖动平移'),
                  ),
                ),
              )
            : null

        // ---- 尺寸选择器：底部弹层，原生 <dialog>
        const sizeSheet = h(
          Modal,
          {
            open: sizeOpen,
            className: 'mw-sheet',
            labelledBy: 'glow-size-title',
            onClose: () => setSizeOpen(false),
          },
          h('div', { className: 'mw-sheetgrab', 'aria-hidden': true }),
          h(
            'div',
            { className: 'mw-dlghead' },
            h('h1', { className: 'mw-dlgtitle', id: 'glow-size-title' }, '输出尺寸'),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn tiny', style: { marginLeft: 'auto' },
                onClick: () => setSizeOpen(false),
              },
              '完成',
            ),
          ),
          h(
            'div',
            { className: 'mw-dlgbody' },
            h(
              'div',
              { className: 'mw-field' },
              h('div', { className: 'mw-label' }, '比例'),
              h(ChoiceGroup, {
                label: '比例',
                items: scenario === 'text' ? RATIOS : [SOURCE_RATIO].concat(RATIOS),
                value: ratio,
                disabled: submitting,
                onPick: (id) => {
                  ratioTouched.current = true
                  setRatio(id)
                },
              }),
              followSource && !autoSize && firstRef === null
                ? h('div', { className: 'mw-hint' }, '先选一张照片，系统会按它的真实比例算出输出尺寸。')
                : null,
              followSource && autoSize
                ? h(
                    'div',
                    { className: 'mw-hint' },
                    '原图 ' + firstRef.w + '×' + firstRef.h + '（' + ratioLabel(firstRef.w, firstRef.h) +
                      '），输出 ' + autoSize.width + '×' + autoSize.height +
                      '（' + autoSize.ratio + '）',
                  )
                : null,
            ),
            h(
              'div',
              { className: 'mw-field' },
              h('div', { className: 'mw-label' }, '清晰度'),
              h(ChoiceGroup, {
                label: '清晰度', items: DENSITY, value: density,
                disabled: submitting, onPick: setDensity,
              }),
              h('div', { className: 'mw-hint' }, densityChoice.note +
                (followSource ? '。比例永远跟原图一致，这里只决定清晰度。' : '。')),
            ),
            scenario === 'text'
              ? h(
                  'div',
                  { className: 'mw-field' },
                  h('div', { className: 'mw-label' }, '一次出几张'),
                  // 上限跟着服务走：Qwen 只给 1 张（maxBatch＝1），这里就不能出现
                  // 一个选不出来的「2 张」——那会让下一次提交按旧上限发出去。
                  h(ChoiceGroup, {
                    label: '一次出几张',
                    items: maxBatch >= 2
                      ? [{ id: '1', label: '1 张' }, { id: '2', label: '2 张（更慢，但可以挑一张）' }]
                      : [{ id: '1', label: '1 张（这个服务一次只出 1 张）' }],
                    value: String(batch),
                    disabled: submitting,
                    onPick: (id) => {
                      setBatch(Number(id))
                      // 用户自己选了，那句「已把 2 张改成 1 张」就该消失。
                      setBatchFell(null)
                    },
                  }),
                )
              : null,
            h(
              'div',
              { className: 'mw-field' },
              h(
                'button',
                {
                  type: 'button', className: 'mw-disclosure',
                  onClick: () => setSizeAdvanced(!sizeAdvanced), 'aria-expanded': sizeAdvanced,
                },
                sizeAdvanced ? '收起高级' : '高级：自己填一个尺寸',
              ),
              sizeAdvanced
                ? h(
                    'div',
                    { style: { marginTop: 8 } },
                    h('input', {
                      className: 'mw-in', value: customSize, disabled: submitting,
                      placeholder: '留空就用上面选的，例如 1024x1536',
                      'aria-label': '自定义尺寸',
                      onChange: (e) => setCustomSize(e.target.value),
                    }),
                    h('div', { className: 'mw-hint' }, '宽和高要是 ' + multiple +
                      ' 的整数倍，落在 256–' + maxEdge + ' 之间。'),
                    customSize.trim()
                      ? h('div', { style: { marginTop: 6 } }, h('button', {
                          type: 'button', className: 'mw-btn tiny', onClick: () => setCustomSize(''),
                        }, '不要自定义了'))
                      : null,
                  )
                : null,
            ),
            h('div', { className: 'mw-hint' }, '这一档会是 ' + sizeCap +
              '，大约要等 ' + formatDuration(expected) + '。'),
          ),
        )

        // ---- 删除确认：说清会一起删掉什么，默认焦点在「不删了」
        const deleteDialog = h(
          Modal,
          {
            open: Boolean(confirmDelete),
            className: 'mw-dlg',
            labelledBy: 'glow-delete-title',
            initialFocus: deleteCancelRef,
            onClose: () => setConfirmDelete(null),
          },
          h(
            'div',
            { className: 'mw-dlghead' },
            h('h1', { className: 'mw-dlgtitle', id: 'glow-delete-title' }, '要删掉这张图吗'),
          ),
          h(
            'div',
            { className: 'mw-dlgbody' },
            h(
              'p',
              { style: { margin: '0 0 10px' } },
              confirmDelete
                ? '会删掉这张图和它的描述' +
                  (confirmDelete.refs > 0
                    ? '，以及 ' + confirmDelete.refs + ' 张参考图副本。'
                    : '。') +
                  '删了恢复不了。'
                : '',
            ),
          ),
          h(
            'div',
            { className: 'mw-dlgfoot' },
            h(
              'button',
              {
                type: 'button', className: 'mw-btn', ref: deleteCancelRef,
                onClick: () => setConfirmDelete(null),
              },
              '不删了',
            ),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn danger',
                onClick: () => {
                  const target = confirmDelete
                  setConfirmDelete(null)
                  if (target) deleteItem(target.name)
                },
              },
              '删掉',
            ),
          ),
        )

        // ---- 删除常用提示词：说清删的是哪一条，默认焦点在「不删了」。
        // A saved prompt is one click away from being gone, so it asks first.
        const favoriteDeleteDialog = h(
          Modal,
          {
            open: Boolean(confirmFavorite),
            className: 'mw-dlg',
            labelledBy: 'glow-fav-delete-title',
            initialFocus: favoriteCancelRef,
            onClose: () => setConfirmFavorite(null),
          },
          h(
            'div',
            { className: 'mw-dlghead' },
            h('h1', { className: 'mw-dlgtitle', id: 'glow-fav-delete-title' }, '要删掉这条常用提示词吗'),
          ),
          h(
            'div',
            { className: 'mw-dlgbody' },
            h(
              'p',
              { style: { margin: '0 0 10px' } },
              confirmFavorite
                ? '删掉「' + (confirmFavorite.title || '未命名') + '」以后就找不回来了，要用得重新存一遍。'
                : '',
            ),
          ),
          h(
            'div',
            { className: 'mw-dlgfoot' },
            h(
              'button',
              {
                type: 'button', className: 'mw-btn', ref: favoriteCancelRef,
                onClick: () => setConfirmFavorite(null),
              },
              '不删了',
            ),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn danger',
                onClick: () => {
                  const target = confirmFavorite
                  setConfirmFavorite(null)
                  if (target) removeFavorite(target.id)
                },
              },
              '删掉',
            ),
          ),
        )

        // ---- 有没保存的改动时离开：切条目 / 切清单 / 关窗 / Esc 都先问一句。
        // 默认焦点在「留下继续改」——手一抖按回车不会把改动丢掉。
        const favoriteLeaveCase = favoriteLeave || null
        const favoriteLeaveText = favoriteLeaveCase ? favoriteLeaveCopy(favoriteLeaveCase) : null
        const favoriteLeaveDialog = h(
          Modal,
          {
            open: Boolean(favoriteLeaveCase),
            className: 'mw-dlg',
            labelledBy: 'glow-fav-leave-title',
            describedBy: 'glow-fav-leave-text',
            initialFocus: favoriteLeaveRef,
            onClose: () => setFavoriteLeave(null),
          },
          h(
            'div',
            { className: 'mw-dlghead' },
            h(
              'h1',
              { className: 'mw-dlgtitle', id: 'glow-fav-leave-title' },
              favoriteLeaveText ? favoriteLeaveText.title : '要丢掉没保存的改动吗',
            ),
          ),
          h(
            'div',
            { className: 'mw-dlgbody' },
            h(
              'p',
              { id: 'glow-fav-leave-text', style: { margin: '0 0 10px' } },
              favoriteLeaveText ? favoriteLeaveText.text : '',
            ),
          ),
          h(
            'div',
            { className: 'mw-dlgfoot' },
            h(
              'button',
              {
                type: 'button', className: 'mw-btn', ref: favoriteLeaveRef,
                onClick: () => setFavoriteLeave(null),
              },
              '留下继续改',
            ),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn danger',
                onClick: () => applyFavoriteLeave(favoriteLeaveCase),
              },
              favoriteLeaveText ? favoriteLeaveText.ok : '不保存',
            ),
          ),
        )

        // ---- 删除某一版：只删这一版，另一版和名字都不动；默认焦点在「不删了」。
        const favoriteVersionCase = confirmFavoriteVersion || null
        const favoriteVersionDialog = h(
          Modal,
          {
            open: Boolean(favoriteVersionCase),
            className: 'mw-dlg',
            labelledBy: 'glow-fav-version-title',
            describedBy: 'glow-fav-version-text',
            initialFocus: favoriteVersionCancelRef,
            onClose: () => setConfirmFavoriteVersion(null),
          },
          h(
            'div',
            { className: 'mw-dlghead' },
            h(
              'h1',
              { className: 'mw-dlgtitle', id: 'glow-fav-version-title' },
              favoriteVersionCase
                ? '删掉 ' + providerLabel(favoriteVersionCase.provider) + ' 版？'
                : '要删掉这一版吗',
            ),
          ),
          h(
            'div',
            { className: 'mw-dlgbody' },
            h(
              'p',
              { id: 'glow-fav-version-text', style: { margin: '0 0 10px' } },
              favoriteVersionCase
                ? '只删这一版的文案，另一版和这条的名字都不动；删完不能撤回。'
                : '',
            ),
          ),
          h(
            'div',
            { className: 'mw-dlgfoot' },
            h(
              'button',
              {
                type: 'button', className: 'mw-btn', ref: favoriteVersionCancelRef,
                onClick: () => setConfirmFavoriteVersion(null),
              },
              '不删了',
            ),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn danger',
                onClick: () => {
                  const target = confirmFavoriteVersion
                  setConfirmFavoriteVersion(null)
                  if (target) removeFavoriteVersionNow(target.id, target.provider, target.title)
                },
              },
              '删掉这一版',
            ),
          ),
        )

        // ---- 导入配置：第二次确认。选文件不算确认，点「确认覆盖」也还没写，
        // 真正替换本机这一套的是这里，所以默认焦点落在「不导入」。
        // 条数用「实际会进来多少」：文件 13 条时说的是 10 条，丢掉的那几条在下面一行。
        const configCounts = configImportCounts(configFile ? configFile.data.favorites : [])
        // 丢掉的那几条只在真的在问的时候才说；没有丢的就整行不出现。
        const configDropped = configAsk && configFile ? configDroppedText(configCounts) : ''
        const configConfirmDialog = h(
          Modal,
          {
            open: configAsk,
            className: 'mw-dlg',
            labelledBy: 'glow-config-import-title',
            initialFocus: configCancelRef,
            onClose: () => setConfigAsk(false),
          },
          h(
            'div',
            { className: 'mw-dlghead' },
            h('h1', { className: 'mw-dlgtitle', id: 'glow-config-import-title' }, '要用这份文件覆盖本机配置吗'),
          ),
          h(
            'div',
            { className: 'mw-dlgbody' },
            h(
              'p',
              { style: { margin: '0 0 10px' } },
              // 只有真的在问的时候才写这几句：对话框开着才有覆盖这回事。
              configAsk && configFile
                ? '会覆盖本机 ' + SETTING_KEYS.length + ' 项配置与 ' +
                    configCounts.incoming +
                    ' 条常用提示词：原来的地址和这些提示词都会被替换，换完不能撤回。'
                : '',
            ),
            configDropped
              ? h('p', { className: 'mw-hint', style: { margin: 0 } }, configDropped)
              : null,
          ),
          h(
            'div',
            { className: 'mw-dlgfoot' },
            h(
              'button',
              {
                type: 'button', className: 'mw-btn', ref: configCancelRef,
                onClick: () => setConfigAsk(false),
              },
              '不导入',
            ),
            h(
              'button',
              {
                type: 'button', className: 'mw-btn danger', 'aria-label': '确认用文件覆盖本机配置',
                onClick: importConfig,
              },
              '覆盖本机配置',
            ),
          ),
        )

        return h(
          'div',
          // `data-glow-root` + tabIndex -1 give the window-wide notice somewhere
          // to land focus after it opens this panel and removes itself.
          {
            className: batchOn || pairPickOn ? 'mw-root mw-batch' : 'mw-root',
            ref: rootRef, 'data-glow-root': '', tabIndex: -1,
          },
          h('style', null, CSS),
          head,
          h(
            'div',
            { className: 'mw-body' },
            h(
              'div',
              { className: 'mw-controls' },
              h(
                'div',
                { className: 'mw-fields' },
                h('div', { className: 'mw-step' }, '① 先选做什么'),
                scenarioPicker,
                // 服务选择只有一行，就在场景卡下面：先定"做什么"，再定"用哪台做"。
                providerRow,
                h('div', { className: 'mw-step' }, scenario === 'text' ? '② 写一句描述' : '② 放一张图、说怎么改'),
                fields.filter(Boolean),
              ),
              footer,
            ),
            // 提示条贴在结果区底部，不压住左下角的「生成图片」大按钮
            h('div', { className: 'mw-right' }, resultsPane, backToTop, toastNode),
          ),
          sizeSheet,
          deleteDialog,
          favoriteDeleteDialog,
          favoriteLeaveDialog,
          favoriteVersionDialog,
          favoritesManagerDialog(),
          configConfirmDialog,
          settingsDialog(),
          viewerNode,
          pairViewerNode,
        )
      }
    }

    // ------------------------------------------------------- frame-wide notices

    /**
     * Follows finished jobs for the frame-wide notice.
     *
     * The panel's own poller dies with the panel, which is exactly when someone
     * is most likely waiting elsewhere. This watcher polls **only while the panel
     * is closed**, so the two never run at the same time and one job is never
     * announced twice.
     */
    function createJobWatch() {
      const listeners = new Set()
      const seen = new Set()
      let notices = []
      let seq = 0
      let primed = false
      let panelOpen = 0
      let timer = null
      let busy = false

      function emit() {
        for (const listener of [...listeners]) listener()
      }

      function dismiss(id) {
        const next = notices.filter((notice) => notice.id !== id)
        if (next.length === notices.length) return
        notices = next
        emit()
      }

      function push(notice) {
        // The panel came back while this read was in flight: its own list says
        // the same thing in more detail, so drop it instead of covering the page.
        if (panelOpen > 0) return
        seq += 1
        // Three at most: a taller stack would cover the page it informs about.
        notices = notices.concat(Object.assign({ id: 'n' + seq }, notice)).slice(-3)
        emit()
      }

      /** What to say about one settled job, or null when it is not worth saying. */
      function noticeFor(job) {
        if (job.status === 'done' && Array.isArray(job.items) && job.items.length > 0) {
          return { kind: 'ok', count: job.items.length }
        }
        if (job.status === 'unretrieved') return { kind: 'unretrieved' }
        if (job.status === 'failed') return { kind: 'failed', detail: job.error || '' }
        // A cancel is what the user asked for; it stays quiet, like the panel.
        return null
      }

      async function poll() {
        if (busy || panelOpen > 0) return
        busy = true
        try {
          // A read that never returns would hold `busy` forever and silence the
          // watcher for the rest of the session; 10 s is far past a local answer.
          const data = await call('/jobs', { timeoutMs: 10000 })
          const finished = Array.isArray(data.recent) ? data.recent : []
          // No hand-off list (the panel never mounted): the first look only
          // catches up, since those jobs settled before anyone was watching.
          if (!primed) {
            primed = true
            for (const job of finished) seen.add(job.id)
            return
          }
          // The panel came back while this read was in flight. Return before
          // marking anything: a job marked as seen here would never be announced
          // by either side.
          if (panelOpen > 0) return
          const fresh = []
          for (const job of finished) {
            if (seen.has(job.id)) continue
            seen.add(job.id)
            const notice = noticeFor(job)
            if (notice) fresh.push(notice)
          }
          // Oldest first so the newest ends up at the bottom of the stack.
          for (const notice of fresh.reverse()) push(notice)
        } catch {
          // A watcher that cannot reach the plugin stays quiet: connection
          // trouble is the open panel's story to tell, and a notice about the
          // notifier itself would be one more thing to dismiss.
        } finally {
          busy = false
        }
      }

      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        snapshot() {
          return notices
        },
        dismiss,
        /**
         * @param open - true while the panel mounts, false as it unmounts.
         * @param handoff - what the panel leaves behind: `seen` are the ids it
         *   looked at, `owed` are jobs it saw but never got to tell the user
         *   about (its own round runs every 2.5 s). Without `owed`, a job that
         *   settled in that last slice would be announced by neither side.
         */
        setPanelOpen(open, handoff) {
          panelOpen = Math.max(0, panelOpen + (open ? 1 : -1))
          if (panelOpen > 0) {
            // The panel shows the same news in more detail; a leftover toast
            // pointing at what is now on screen is just something to dismiss.
            if (notices.length > 0) {
              notices = []
              emit()
            }
            return
          }
          if (handoff) {
            for (const id of handoff.seen || []) seen.add(id)
            primed = true
            for (const job of handoff.owed || []) {
              if (seen.has(job.id)) continue
              seen.add(job.id)
              const notice = noticeFor(job)
              if (notice) push(notice)
            }
          } else {
            primed = false
          }
          void poll()
        },
        start() {
          if (timer) return
          timer = setInterval(() => {
            if (panelOpen === 0) void poll()
          }, 4000)
        },
        stop() {
          if (timer) clearInterval(timer)
          timer = null
        },
      }
    }

    /** `{count}` in a dictionary string, filled without assuming an ICU format. */
    function fill(template, vars) {
      return String(template).replace(/\{(\w+)\}/g, (whole, key) =>
        Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : whole,
      )
    }

    function createJobNotices(ctx, watch) {
      /**
       * Open the panel and put focus inside it.
       *
       * The button that asked for this disappears with its toast, so without a
       * landing spot a keyboard user would be dropped at the top of the document
       * with no idea where they ended up.
       */
      function showPanel() {
        try {
          ctx.layout.selectPanel(PANEL_ID)
        } catch {
          /* the panel is not registered during shutdown; nothing to open */
        }
        // The panel mounts on the next frames, not synchronously.
        let tries = 0
        const land = () => {
          const root = document.querySelector('[data-glow-root]')
          if (root && typeof root.focus === 'function') {
            root.focus()
            return
          }
          tries += 1
          if (tries < 10) requestAnimationFrame(land)
        }
        requestAnimationFrame(land)
      }

      /** Title and detail for a notice: a headline the eye catches, then the fact. */
      function noticeText(t, notice) {
        if (notice.kind === 'ok') {
          return [t('notice.doneTitle'), fill(t('notice.doneBody'), { count: notice.count })]
        }
        if (notice.kind === 'unretrieved') {
          return [t('notice.unretrievedTitle'), t('notice.unretrievedBody')]
        }
        if (notice.kind === 'failed') {
          const reason = String(notice.detail || '').trim().slice(0, 60)
          // The panel already refuses to show a bare colon; the toast must not
          // show a blank second line either when the reason came back empty.
          return [t('notice.failedTitle'), reason || t('notice.failedPlain')]
        }
        return ['', '']
      }

      /** What a screen reader hears: one sentence, not two boxes. */
      function noticeSpeech(t, notice) {
        const parts = noticeText(t, notice).filter(Boolean)
        return parts.join('，')
      }

      function Notice(props) {
        const { notice, t, onDismiss } = props
        const [held, setHeld] = React.useState(false)
        const dismiss = React.useCallback(() => onDismiss(notice.id), [onDismiss, notice.id])

        // Pausing while the pointer or the keyboard is on the toast: taking away
        // something being read or reached for is how toasts become hostile.
        React.useEffect(() => {
          if (held) return undefined
          const id = setTimeout(dismiss, 15000)
          return () => clearTimeout(id)
        }, [held, dismiss])

        const parts = noticeText(t, notice)

        return h(
          'div',
          {
            className: 'gl-toast ' + notice.kind,
            onFocus: () => setHeld(true),
            onBlur: () => setHeld(false),
            onMouseEnter: () => setHeld(true),
            onMouseLeave: () => setHeld(false),
          },
          h(
            'div',
            { className: 'gl-toast-body' },
            h('span', { className: 'gl-toast-title' }, parts[0]),
            h('span', { className: 'gl-toast-text' }, parts[1]),
          ),
          h(
            'button',
            {
              type: 'button', className: 'gl-toast-open',
              onClick: () => {
                dismiss()
                showPanel()
              },
            },
            t('notice.view'),
          ),
          h(
            'button',
            {
              type: 'button', className: 'gl-toast-close', 'aria-label': t('notice.close'),
              onClick: dismiss,
            },
            '×',
          ),
        )
      }

      return function JobNotices(props) {
        const t = props.t
        const source = props.watch || watch
        const [notices, setNotices] = React.useState(source.snapshot())
        // Where focus was before the first toast appeared, so dismissing the last
        // one does not drop a keyboard user at the top of the document.
        const returnFocus = React.useRef(null)

        React.useEffect(() => source.subscribe(() => setNotices(source.snapshot())), [])

        React.useEffect(() => {
          if (notices.length === 0 || returnFocus.current) return
          returnFocus.current = document.activeElement
          return () => {
            returnFocus.current = null
          }
        }, [notices.length === 0])

        const onDismiss = React.useCallback((id) => {
          const wasLast = source.snapshot().length <= 1
          source.dismiss(id)
          // After the state settles: next toast, or back where the user was.
          requestAnimationFrame(() => {
            const next = document.querySelector('.gl-toast-close')
            if (next && typeof next.focus === 'function') {
              next.focus()
              return
            }
            if (!wasLast) return
            const back = returnFocus.current
            if (back && back !== document.body && typeof back.focus === 'function' && back.isConnected) back.focus()
          })
        }, [])

        const latest = notices.length > 0 ? notices[notices.length - 1] : null

        return h(
          'div',
          { className: 'gl-notices' },
          // Mounted from boot and only ever re-texted: a live region created at
          // the same moment as its content is a region screen readers miss. The
          // text, not the internal id, is what gets read out.
          h(
            'div',
            { className: 'gl-sr', role: 'status', 'aria-live': 'polite' },
            latest ? noticeSpeech(t, latest) : '',
          ),
          notices.length === 0
            ? null
            : h(
                'div',
                { className: 'gl-toasts', role: 'region', 'aria-label': t('notice.region') },
                notices.map((notice) =>
                  h(Notice, { key: notice.id, notice, t, onDismiss }),
                ),
              ),
        )
      }
    }

    // ------------------------------------------------------------------- apply

    return {
      inject: ['slots', 'layout', 'locale'],
      apply(ctx) {
        ctx.effect(
          () =>
            ctx.locale.register(NS, {
              zh: {
                title: '阁楼',
                'results.current': '本次结果',
                'panel.label': '阁楼',
                'notice.region': '阁楼任务通知',
                'notice.doneTitle': '做好了',
                'notice.doneBody': '{count} 张已存到本机',
                'notice.failedTitle': '这次没成功',
                'notice.failedPlain': '没有给出原因，换个描述再试一次',
                'notice.unretrievedTitle': '结果待取回',
                'notice.unretrievedBody': '任务还在服务端，重新打开面板会自动再取一次，也可以点「继续取回」',
                'notice.view': '查看',
                'notice.close': '关闭这条通知',
              },
            }),
          'glow: dictionaries',
        )

        const watch = createJobWatch()
        ctx.effect(() => {
          watch.start()
          // 插件随客户端重新加载时也补拉一次：面板没开时任务可能已经追丢了。
          void call('/jobs/refresh', { method: 'POST' }).catch(() => {})
          return () => watch.stop()
        }, 'glow: job watch')

        // The notice outlives the panel, so its rules cannot ride on the panel's
        // own <style> element: they live in the document instead, for exactly as
        // long as this plugin is loaded.
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-glow-notices', '')
          style.textContent = NOTICE_CSS
          document.head.appendChild(style)
          return () => style.remove()
        }, 'glow: notice styles')

        const Workbench = createWorkbench(ctx, watch)
        const JobNotices = createJobNotices(ctx, watch)

        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay', id: 'glow.notices', order: 90, locale: NS,
              // The watcher goes in through the injection face so it can be
              // driven without a browser; the component reads it from props.
              inject: () => ({ watch }),
            },
            JobNotices,
          ),
        )

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 30,
              label: () => ctx.locale.bind(NS)('panel.label'),
            },
            PanelIcon,
          ),
        )

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, Workbench),
        )
      },
      /**
       * 只给 `tools/check-client-rules.mjs` 用：假 DOM 没有布局，拖拽里"挪对了
       * 没有""该不该写本机存储"只能靠这两段纯函数证明。宿主只认上面的
       * `inject` / `apply`，这个键不参与装配。
       */
      __test: {
        planFavoriteMove, dropIndexAt, favoriteDropToIndex,
        FAV_LONG_PRESS_MS, FAV_LONG_PRESS_SLOP,
        favoriteTextsOf, favoriteVersionOf, favoriteHasVersion, favoriteVersionList,
        favoriteModeOf, favoriteModeCount, favoriteModeForScene, favoriteFirstVersion,
        FAV_OPEN_FOCUS,
        FAVORITE_MODES, FAVORITE_MODE_LIST,
      },
    }
  },
})






