/**
 * Regression checks for the Glow host half.
 *
 * Everything asserted here is pure: the two prompt composers (文生图 的五格模板、
 * 精修 的原样直发), size snapping, settings migration and the config file's shape
 * (export → import, and every way a file is refused). None of it needs a running
 * plugin context or a live image service, so the whole file is safe to run
 * anywhere Node is installed:
 *
 *   node tools/check-glow.mjs
 *
 * It exits non-zero when any assertion fails, so it can gate a commit.
 */

import { __test } from '../index.js'

const {
  MAX_EDIT_REFERENCES,
  composeEditPrompt,
  composeTextPrompt,
  normalizeSize,
  snapEdge,
  parsePositiveInt,
  resolveSettings,
  migrateSettings,
  ratioLabel,
  IMAGE_PROVIDERS,
  EDITABLE_FIELDS,
  resolveProvider,
  percentFrom,
  buildConfigExport,
  applyConfigImport,
  // 一条常用提示词里两个内容版本（H3 一份、Qwen 一份）：常量、归一、写盘形状、
  // 以及导入时逐版本的校验。断言全按这里的真函数算，不在脚本里另抄一份规则。
  FAVORITE_PROVIDER_KEYS,
  favoriteProviderLabel,
  favoriteTextVersions,
  savedFavoriteShape,
  readImportedFavorite,
  // 两份清单（文生图 / 改图）：取值、归属、说人话的标签，以及存一条时的宽松归一。
  FAVORITE_MODES,
  DEFAULT_FAVORITE_MODE,
  favoriteModeLabel,
  favoriteEntryMode,
  readFavoriteDraft,
} = __test

let failed = 0
let passed = 0

function ok(name, condition, detail) {
  if (condition) {
    passed++
    return
  }
  failed++
  console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
}

function equal(name, actual, expected) {
  const same = JSON.stringify(actual) === JSON.stringify(expected)
  ok(name, same, same ? '' : `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}

/** A prompt is measured the way the service pays for it: one character each. */
const chars = (text) => [...String(text)].length

/** 用户原话：一个字都不许被改写，几处断言直接拿它逐字比对。 */
const OWN = '把图1里的人放到图2的沙滩上，保持原来的光线和肤色'

const singleRef = () => [{ role: 'subject' }]

/** 某个调用抛出来的状态码；没抛就是 no-throw。 */
function statusOf(fn) {
  try {
    fn()
    return 'no-throw'
  } catch (error) {
    return error.status
  }
}

/** 某个调用抛出来的那句话；没抛就是 no-throw。 */
function messageOf(fn) {
  try {
    fn()
    return 'no-throw'
  } catch (error) {
    return String(error.message || '')
  }
}

// ------------------------------------------------------- 精修：只发用户原文

/**
 * 精修只剩一条路：一张图 + 一句用户自己写的话，原样发出去。
 * 这一组钉的是「不发」——任何一句模板话术回来了，这里就红。
 */
const direct = composeEditPrompt({ refs: singleRef(), note: OWN })
equal('直发时 prompt 与用户原文逐字相同（含「图1」）', direct.prompt, OWN)
equal('直发时记下参考图张数', direct.references, 1)
ok('直发不带底图句', !direct.prompt.includes('为底图做局部编辑'), direct.prompt)
ok('直发不带保留清单', !direct.prompt.includes('保持不变'), direct.prompt)
ok('直发不带角色句式', !direct.prompt.includes('为主体'), direct.prompt)
ok('直发不带「只取…不取…」', !direct.prompt.includes('只取'), direct.prompt)
ok('直发不带人物计数句', !direct.prompt.includes('头 1、躯干 1'), direct.prompt)
ok('直发不带收尾的封闭句', !direct.prompt.includes('画面不含任何文字、字母、数字与水印'), direct.prompt)

// prompt 与 note 是同一个入口的两个名字：给哪个都能发，同时给以 prompt 为准。
equal('用 prompt 字段发也一样逐字相同', composeEditPrompt({ refs: singleRef(), prompt: OWN }).prompt, OWN)
equal(
  'prompt 与 note 同时给时以 prompt 为准',
  composeEditPrompt({ refs: singleRef(), prompt: '把天空换成晚霞', note: OWN }).prompt,
  '把天空换成晚霞',
)
equal('两边的空白被去掉，正文一个字不动', composeEditPrompt({ refs: singleRef(), note: `  ${OWN}  ` }).prompt, OWN)
equal(
  '多行指令原样保留换行',
  composeEditPrompt({ refs: singleRef(), note: '第一句话\n第二句话' }).prompt,
  '第一句话\n第二句话',
)

// --------------------------------------------------------- 精修：只收一张图

equal('一张图就能提交', composeEditPrompt({ refs: singleRef(), note: OWN }).references, 1)
equal('一张图的上限就是 1', MAX_EDIT_REFERENCES, 1)
equal(
  '两张参考图被拒绝',
  statusOf(() => composeEditPrompt({ refs: [{ role: 'subject' }, { role: 'background' }], note: OWN })),
  400,
)
ok(
  '拒绝时说清精修一次只处理一张图',
  messageOf(() => composeEditPrompt({ refs: [{ role: 'subject' }, { role: 'scene' }], note: OWN })).includes(
    '精修一次只处理一张图',
  ),
  messageOf(() => composeEditPrompt({ refs: [{ role: 'subject' }, { role: 'scene' }], note: OWN })),
)
equal('一张图都没有时拒绝', statusOf(() => composeEditPrompt({ refs: [], note: OWN })), 400)
equal(
  '一张图都没有时给的是可照做的提示',
  messageOf(() => composeEditPrompt({ refs: [], note: OWN })),
  '至少要放一张要修的图；只想用文字描述，请改用「写一句话出图」',
)
equal(
  '参考图里混了空值时按一张算',
  composeEditPrompt({ refs: [null, { role: 'subject' }], note: OWN }).references,
  1,
)

// --------------------------------------------------------- 精修：空指令拒绝

equal('空指令被拒绝', statusOf(() => composeEditPrompt({ refs: singleRef(), note: '   ' })), 400)
equal(
  '空指令的提示是先写下想让这张图怎么变',
  messageOf(() => composeEditPrompt({ refs: singleRef(), note: '' })),
  '先写下想让这张图怎么变',
)
equal('根本没给指令时也拒绝', statusOf(() => composeEditPrompt({ refs: singleRef() })), 400)
equal(
  '只有空行的指令同样按「没内容」报',
  messageOf(() => composeEditPrompt({ refs: singleRef(), note: '\n\n' })),
  '先写下想让这张图怎么变',
)
equal(
  '两张图又没写指令时先报张数',
  messageOf(() => composeEditPrompt({ refs: [{ role: 'subject' }, { role: 'scene' }], note: ' ' })),
  '精修一次只处理一张图：这次放了 2 张，请只留一张再试',
)

// ------------------------------------------- 文生图：五格模板拼成一段话

/**
 * 主角 / 外观 / 场景 / 风格 / 文字. The user fills boxes, the host writes the
 * instruction: this service has no prompt enhancer, so every gap the user
 * leaves has to be filled here or the model fills it itself.
 */
const fullTemplate = composeTextPrompt({
  size: '896x1216',
  template: {
    hero: '一位抱着芍药的女生',
    look: '圆短发、左耳金豆耳钉、米白针织衫',
    scene: '下午四点的老城门口',
    mood: '温暖',
    text: '春和花事',
  },
})
ok('模板第一句交代比例与用途', fullTemplate.startsWith('生成一张3:4 竖版图片，用于温暖风格的画面。'), fullTemplate.slice(0, 40))
ok('模板写了画面主体', fullTemplate.includes('画面主体：一位抱着芍药的女生。'), fullTemplate)
ok('模板写了外观', fullTemplate.includes('外观：圆短发、左耳金豆耳钉、米白针织衫。'), fullTemplate)
ok('模板写了场景', fullTemplate.includes('场景：下午四点的老城门口。'), fullTemplate)
ok('模板把风格词补成一句光', fullTemplate.includes('光线偏暖，画面明亮'), fullTemplate)
ok('模板写了风格', fullTemplate.includes('风格：温暖。'), fullTemplate)
ok('有文字时逐字加引号', fullTemplate.includes('‘春和花事’'), fullTemplate)
ok('有文字时最后是封闭句', fullTemplate.includes('以上引号内为画面全部文字'), fullTemplate)
ok('有文字时写明不增字不减字', fullTemplate.includes('不增字、不减字、不改字、不重复'), fullTemplate)
ok('有文字时排除伪英文与乱码', fullTemplate.includes('不出现乱码与伪英文'), fullTemplate)
ok('有文字时最后一句仍然是封闭句', fullTemplate.trim().endsWith('字母与数字。'), fullTemplate.slice(-30))
ok('五格模板长度落在 120–400 字', chars(fullTemplate) >= 120 && chars(fullTemplate) <= 400, String(chars(fullTemplate)))

const noTextTemplate = composeTextPrompt({
  size: '1024x1024',
  template: { hero: '一只橘猫', look: '橘色短毛', scene: '午后木桌上', mood: '', text: '' },
})
ok('没填文字时写不含任何文字', noTextTemplate.includes('画面不含任何文字、字母、数字与水印。'), noTextTemplate)
ok('没填文字时没有引号文字块', !noTextTemplate.includes('画面文字逐字为'), noTextTemplate)
ok('没填风格时不写风格段', !noTextTemplate.includes('风格：'), noTextTemplate)
ok('没填风格时用途回落到日常分享', noTextTemplate.includes('用于日常分享'), noTextTemplate)
ok('方图读作 1:1 方形', noTextTemplate.startsWith('生成一张1:1 方形图片'), noTextTemplate.slice(0, 30))

const emptyTemplate = composeTextPrompt({ size: '', template: {} })
ok('空模板也能拼出完整提示词', chars(emptyTemplate) >= 120, String(chars(emptyTemplate)))
ok('空模板补上通用外观', emptyTemplate.includes('外观自然真实'), emptyTemplate)
ok('空模板补上通用人物', emptyTemplate.includes('画面主体：一位自然真实的人物'), emptyTemplate)
ok('空模板补上通用场景', emptyTemplate.includes('场景：简洁的生活场景'), emptyTemplate)
ok('空模板也收在不含文字上', emptyTemplate.endsWith('画面不含任何文字、字母、数字与水印。'), emptyTemplate.slice(-30))
ok('空模板不超过 400 字', chars(emptyTemplate) <= 400, String(chars(emptyTemplate)))

const trimmed = composeTextPrompt({
  size: '1536x864',
  template: { hero: '咖啡杯。', look: '白陶瓷杯身，', scene: '浅灰平铺桌面。', mood: '清冷', text: '5.20 开业' },
})
ok('用户自己带的句号不重复', !trimmed.includes('咖啡杯。。') && !trimmed.includes('桌面。。'), trimmed)
ok('横图读作 16:9 横版', trimmed.startsWith('生成一张16:9 横版图片'), trimmed.slice(0, 30))
ok('清冷补成偏冷的光', trimmed.includes('光线偏冷，画面安静'), trimmed)
ok('数字与日期原样进引号', trimmed.includes('‘5.20 开业’'), trimmed)

equal('3:4 竖图读作 3:4 竖版', ratioLabel('896x1216'), '3:4 竖版')
equal('方图读作 1:1 方形', ratioLabel('1024x1024'), '1:1 方形')
equal('16:9 读作横版', ratioLabel('1536x864'), '16:9 横版')
equal('9:16 读作竖版', ratioLabel('864x1536'), '9:16 竖版')
equal('不认识的尺寸回落到方图', ratioLabel('不是尺寸'), '1:1 方形')

// --------------------------------------------------------------- 尺寸归一

const GRID = 32
const MIN_EDGE = 256
const MAX_EDGE = 2048

/** The five ratios and three tiers the panel offers must all be legal. */
const TABLE = [
  ['768x768', '1024x1024', '1536x1536'],
  ['672x896', '896x1216', '1152x1536'],
  ['896x672', '1216x896', '1536x1152'],
  ['576x1024', '864x1536', '1152x2048'],
  ['1024x576', '1536x864', '2048x1152'],
]

for (const row of TABLE) {
  for (const size of row) {
    const result = normalizeSize(size)
    equal(`尺寸表里的 ${size} 不被改写`, result.size, size)
    ok(
      `尺寸表里的 ${size} 是 32 的倍数`,
      result.width % GRID === 0 && result.height % GRID === 0,
      result.size,
    )
    ok(
      `尺寸表里的 ${size} 落在 256–2048`,
      result.width >= MIN_EDGE && result.width <= MAX_EDGE && result.height >= MIN_EDGE && result.height <= MAX_EDGE,
      result.size,
    )
  }
}

const tall = normalizeSize({ width: 3024, height: 4032 })
ok(
  '超限的 3:4 原图按比例缩小而不是压成正方',
  Math.abs(tall.width / tall.height - 3 / 4) < 0.03,
  `${tall.size} 比例 ${(tall.width / tall.height).toFixed(3)}`,
)
equal('超限的 3:4 原图最大边收敛到 2048', Math.max(tall.width, tall.height), 2048)

const wide = normalizeSize({ width: 4032, height: 3024 })
ok('超限的 4:3 原图方向不被颠倒', wide.width > wide.height, wide.size)

equal('空尺寸回落到 1024x1024', normalizeSize('').size, '1024x1024')
equal('非法尺寸抛出可读错误', (() => {
  try {
    normalizeSize('很大')
    return 'no-throw'
  } catch (error) {
    return /宽x高/.test(error.message) ? 'readable' : 'unclear'
  }
})(), 'readable')
equal('吸附走最近的一格', snapEdge(1000, MAX_EDGE), 992)

// ----------------------------------------------------------------- 设置迁移

const migrated = migrateSettings({ imageBaseUrl: 'http://127.0.0.1:9741' })
equal('旧设置迁移到队列端口', migrated.imageBaseUrl, 'http://127.0.0.1:9742')
equal('旧设置迁移后模式是队列', migrated.imageApiMode, 'queue')
equal('旧地址留作回滚地址', migrated.imageSyncBaseUrl, 'http://127.0.0.1:9741')

const kept = migrateSettings({ imageApiMode: 'sync', imageBaseUrl: 'http://192.168.1.9:9741' })
equal('已是新设置时不迁移', kept.imageApiMode, 'sync')

const defaults = resolveSettings({})
equal('保留参考图副本默认开', defaults.keepReferenceCopies, true)
equal('字符串 false 也要关掉', resolveSettings({ keepReferenceCopies: 'false' }).keepReferenceCopies, false)
equal('字符串 true 要打开', resolveSettings({ keepReferenceCopies: 'true' }).keepReferenceCopies, true)
equal('默认模式是队列', defaults.imageApiMode, 'queue')

let rejected = 0
try {
  resolveSettings({ imageBaseUrl: 'ftp://example.com' })
} catch (error) {
  rejected = error.status === 400 ? 400 : 500
}
equal('非 http(s) 地址被拒绝', rejected, 400)

// ------------------------------------------------ 设置里没有写提示词的那三项
//
// 2.1.0 起模型不再替用户写提示词，写提示词用的三个设置项跟着一起删了。
// 这一组盯的是「没有」：谁把 llmBaseUrl / llmModel / llmTimeoutMs 加回默认值
// 或编辑器认的字段里，这里就红。

const LLM_SETTING_KEYS = ['llmBaseUrl', 'llmModel', 'llmTimeoutMs']
const CLEAN_SETTINGS = resolveSettings({})
const CLEAN_SETTING_KEYS = Object.keys(CLEAN_SETTINGS).filter((key) => key !== 'routePrefix')
equal(
  '默认设置里没有 LLM 三项',
  LLM_SETTING_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(CLEAN_SETTINGS, key)),
  [],
)
// 设置项的白名单只有一处（`EDITABLE_FIELDS`），断言按它算而不是另抄一份数字：
// 下一次再加一项，这里不会莫名其妙地红，但少了一项（面板能改、文件里没有）会红。
equal('设置项与白名单一致，不多不少', CLEAN_SETTING_KEYS.slice().sort(), EDITABLE_FIELDS.slice().sort())
equal('设置项数就是白名单长度', CLEAN_SETTING_KEYS.length, EDITABLE_FIELDS.length)
equal(
  '别人塞进来的 LLM 三项也不会被收下',
  LLM_SETTING_KEYS.filter((key) =>
    Object.prototype.hasOwnProperty.call(
      resolveSettings({ llmBaseUrl: 'http://127.0.0.1:9739', llmModel: 'default_model', llmTimeoutMs: 180000 }),
      key,
    ),
  ),
  [],
)

// ------------------------------------------------------- 两套出图服务（档案）

/**
 * H3-Image 与 Qwen-Image-2.1 是同一份队列实现的两套独立副本：接口完全同形，
 * 差别只在模型号、一次能出几张、能带几张参考图、给不给百分比。这些是代码里的
 * 常量（`IMAGE_PROVIDERS`），不是设置——用户不该能改坏模型号。
 */
equal('H3-Image 的模型号', IMAGE_PROVIDERS.h3.model, 'minimax-h3-image')
equal('H3-Image 一次最多两张', IMAGE_PROVIDERS.h3.maxBatch, 2)
equal('H3-Image 最多 16 张参考图', IMAGE_PROVIDERS.h3.maxReferences, 16)
equal('H3-Image 报百分比', IMAGE_PROVIDERS.h3.progressPercent, true)
equal('Qwen-Image-2.1 的模型号', IMAGE_PROVIDERS.qwen.model, 'qwen-image-2.1')
equal('Qwen-Image-2.1 一次只能一张', IMAGE_PROVIDERS.qwen.maxBatch, 1)
equal('Qwen-Image-2.1 只收一张参考图', IMAGE_PROVIDERS.qwen.maxReferences, 1)
equal('Qwen-Image-2.1 不报百分比', IMAGE_PROVIDERS.qwen.progressPercent, false)
equal('两套服务在面板上的名字', [IMAGE_PROVIDERS.h3.label, IMAGE_PROVIDERS.qwen.label], ['H3-Image', 'Qwen-Image-2.1'])
// 参考图张数按档案夹取：精修自己只放行一张，Qwen 档案也只收一张，两边指向同一个数。
// H3 的档案允许 16 张，所以精修那张「只处理一张」的规矩真的是最紧的那条。
equal('精修能带的参考图张数 = min(档案上限, 精修规矩)', Math.min(IMAGE_PROVIDERS.qwen.maxReferences, MAX_EDIT_REFERENCES), 1)
ok('H3 档案的上限比精修规矩宽，紧的是精修那条', IMAGE_PROVIDERS.h3.maxReferences > MAX_EDIT_REFERENCES, String(IMAGE_PROVIDERS.h3.maxReferences))

// 缺省是 H3：老设置文件里没有这个键，读出来必须是它，不能是空字符串。
equal('出图服务缺省是 H3-Image', defaults.imageProvider, 'h3')
equal('可以选 Qwen-Image-2.1', resolveSettings({ imageProvider: 'qwen' }).imageProvider, 'qwen')
equal('空值按缺省处理', resolveSettings({ imageProvider: '' }).imageProvider, 'h3')
equal('Qwen 的队列地址缺省 9745', defaults.imageQwenBaseUrl, 'http://127.0.0.1:9745')
equal('Qwen 的队列地址也走同一套规范化', resolveSettings({ imageQwenBaseUrl: 'http://10.0.0.9:9745/' }).imageQwenBaseUrl, 'http://10.0.0.9:9745')
equal('provider 解析：认识的两个值原样返回', [resolveProvider('h3', 'qwen'), resolveProvider('QWEN', 'h3')], ['h3', 'qwen'])
equal('provider 解析：没给就用兜底', resolveProvider(undefined, 'h3'), 'h3')
equal('provider 解析：非法值报 400', statusOf(() => resolveSettings({ imageProvider: 'dall-e' })), 400)
ok(
  '非法 provider 的中文报错点名两套服务，而不是只说「不合法」',
  (() => {
    const message = messageOf(() => resolveSettings({ imageProvider: 'dall-e' }))
    return message.includes('H3-Image') && message.includes('Qwen-Image-2.1')
  })(),
  messageOf(() => resolveSettings({ imageProvider: 'dall-e' })),
)
equal('Qwen 队列地址不是 http(s) 时同样拒掉', statusOf(() => resolveSettings({ imageQwenBaseUrl: 'ftp://x' })), 400)
equal('设置里两套队列地址互不覆盖', [defaults.imageBaseUrl, defaults.imageQwenBaseUrl], [
  'http://127.0.0.1:9742',
  'http://127.0.0.1:9745',
])

// 进度：Qwen 给的是 null，读成 0 就成了「还没开始」，所以 null 必须一路留成 null。
equal('percent 为 null 时保持 null', percentFrom({ percent: null }), null)
equal('percent 缺席时也是 null', percentFrom({}), null)
equal('percent 是 0 时保留 0（真的还没开始）', percentFrom({ percent: 0 }), 0)
equal('percent 小数取整', percentFrom({ percent: 42.7 }), 43)
equal('percent 超范围被夹到 100', percentFrom({ percent: 140 }), 100)
equal('percent 不是数字时给 null', percentFrom({ percent: '一半' }), null)

// ------------------------------------------------------------------ seed 解析

equal('seed 空值用默认', parsePositiveInt('', 7), 7)
equal('seed 为 null 用默认', parsePositiveInt(null, 7), 7)
equal('seed 允许 0', parsePositiveInt('0', 7), 0)
equal('seed 取整数部分', parsePositiveInt('12.9', undefined), 12)
equal('seed 负数用默认', parsePositiveInt(-3, undefined), undefined)
equal('seed 非数字用默认', parsePositiveInt('随便', undefined), undefined)

// --------------------------------------------------------------- 配置搬家文件

/**
 * 一份和契约示例同形的设置。键就是面板能改的那些（`EDITABLE_FIELDS`），顺序固定
 * —— Android 端按名字读也按这份顺序读，两边都不许悄悄多一项。
 */
const CONFIG_SETTINGS = {
  imageProvider: 'h3',
  imageApiMode: 'queue',
  imageBaseUrl: 'http://100.99.63.62:9742',
  imageQwenBaseUrl: 'http://100.99.63.62:9745',
  imageSyncBaseUrl: 'http://100.99.63.62:9741',
  outputDir: '',
  imageTimeoutMs: 600000,
  keepReferenceCopies: true,
}
const CONFIG_SETTINGS_KEYS = EDITABLE_FIELDS.slice()

/** 两条本地存着的常用提示词：带本机 id，导出后不该再出现。 */
const CONFIG_FAVORITES = [
  { id: 'p-local-1', title: '换背景', text: '背景换成海边日落', mode: 'image2image' },
  { id: 'p-local-2', title: '夜色', text: '夜里霓虹的街道', mode: 'text2image' },
]

const EXPORT_AT = new Date('2026-12-03T19:05:00.000Z')
const EXPORTED = buildConfigExport({ settings: CONFIG_SETTINGS, favorites: CONFIG_FAVORITES, at: EXPORT_AT })

equal('导出文件写明格式是 glow-config', EXPORTED.format, 'glow-config')
equal('导出文件写的版本号是 1', EXPORTED.version, 1)
equal('导出时间按 ISO 写', EXPORTED.exportedAt, '2026-12-03T19:05:00.000Z')
equal('导出文件写明来自 dsh', EXPORTED.source, 'dsh')
equal('设置项数就是白名单长度', Object.keys(EXPORTED.settings).length, EDITABLE_FIELDS.length)
equal('设置的键就是白名单，顺序也固定', Object.keys(EXPORTED.settings), CONFIG_SETTINGS_KEYS)
equal('设置的值原样写出', EXPORTED.settings.imageBaseUrl, 'http://100.99.63.62:9742')
equal('导出不再写 LLM 三项', LLM_SETTING_KEYS.some((key) => key in EXPORTED.settings), false)
equal(
  '常用提示词每条是名字 + 清单 + 两套文案 + 镜像',
  Object.keys(EXPORTED.favorites[0]),
  ['title', 'mode', 'texts', 'text'],
)
ok('导出的常用提示词不带本机 id', EXPORTED.favorites.every((item) => !('id' in item)), JSON.stringify(EXPORTED.favorites))
equal('导出的常用提示词条数不变', EXPORTED.favorites.length, 2)
equal('导出的第一条原话没被改写', EXPORTED.favorites[0].text, '背景换成海边日落')
equal(
  '导出带条目级的清单归属',
  EXPORTED.favorites.map((item) => item.mode),
  ['image2image', 'text2image'],
)
equal(
  '导出时两套文案的 mode 都是条目 mode 的镜像',
  EXPORTED.favorites.map((item) => Object.values(item.texts).map((version) => version.mode)),
  // 老形状（只有扁平 text）进来的条目两套版本同文，两版镜像都等于条目 mode。
  [
    ['image2image', 'image2image'],
    ['text2image', 'text2image'],
  ],
)

// 没有名字的旧条目也要能出门：文件里那条规矩是「每条都有名字」，
// 导出时用原话开头当名字，原话本身一个字不动。
const legacyExport = buildConfigExport({
  settings: CONFIG_SETTINGS,
  favorites: [{ id: 'p-old', text: '很早以前存的一句', mode: 'text2image' }],
  at: EXPORT_AT,
})
equal('没有名字的旧条目用原话开头当名字', legacyExport.favorites[0].title, '很早以前存的一句')
equal('旧条目里那个扁平的 mode 就是清单归属', legacyExport.favorites[0].mode, 'text2image')
// 迁移口径：连 mode 都没有的老条目（更早的版本）一律归改图——用户确认过，
// 文生图那份清单一上来越空越好，别把改图的词搬进去。
const noModeExport = buildConfigExport({
  settings: CONFIG_SETTINGS,
  favorites: [{ id: 'p-old-2', text: '连 mode 都没有的一句' }],
  at: EXPORT_AT,
})
equal('连 mode 都没有的老条目导出时归改图', noModeExport.favorites[0].mode, 'image2image')

// ------------------------------------------------------ 导出 → 导入 原样回来

const ROUND_TRIP = applyConfigImport(EXPORTED, { local: CONFIG_SETTINGS, at: 1764771900000 })
equal('导入回来的设置和导出前一致（含两套服务）', ROUND_TRIP.settings, CONFIG_SETTINGS)
equal('导入回来的设置项数等于白名单长度', Object.keys(ROUND_TRIP.settings).length, EDITABLE_FIELDS.length)
equal(
  '导入回来的常用提示词与导出前一致',
  ROUND_TRIP.items.map((item) => ({ title: item.title, text: item.text, mode: item.mode })),
  CONFIG_FAVORITES.map((item) => ({ title: item.title, text: item.text, mode: item.mode })),
)
equal('导入回来的条数写进响应', ROUND_TRIP.favorites.count, 2)
equal('没有超上限时截断数是 0', ROUND_TRIP.favorites.truncated, 0)
// 往返之后条目的清单归属必须还在，且每一版的镜像都等于条目 mode——导入端要是
// 又按版本上的 mode 去猜，这一条会红。
equal(
  '导出→导入往返：条目的清单归属保住了',
  ROUND_TRIP.items.map((item) => item.mode),
  ['image2image', 'text2image'],
)
equal(
  '导出→导入往返：每一版的 mode 都等于条目 mode',
  ROUND_TRIP.items.map((item) => Object.values(item.texts).map((version) => version.mode)),
  [
    ['image2image', 'image2image'],
    ['text2image', 'text2image'],
  ],
)
ok(
  '导入端自己生成 id，不再用文件里的',
  ROUND_TRIP.items.every((item) => item.id && !CONFIG_FAVORITES.some((fav) => fav.id === item.id)),
  JSON.stringify(ROUND_TRIP.items.map((item) => item.id)),
)
equal('导入端生成的 id 互不相同', new Set(ROUND_TRIP.items.map((item) => item.id)).size, ROUND_TRIP.items.length)
ok(
  '导入写入的每条都带时间',
  ROUND_TRIP.items.every((item) => item.createdAt === 1764771900000),
  JSON.stringify(ROUND_TRIP.items.map((item) => item.createdAt)),
)

// 保存目录是导出端本机的路径，导入端留着它自己的。
const OTHER_MACHINE = buildConfigExport({
  settings: { ...CONFIG_SETTINGS, outputDir: 'D:\\另一台机器\\glow' },
  favorites: [],
  at: EXPORT_AT,
})
const LOCAL_BASE = { ...CONFIG_SETTINGS, outputDir: 'C:\\本机\\glow' }
const LOCAL_IMPORT = applyConfigImport(OTHER_MACHINE, { local: LOCAL_BASE })
equal('导入不带走导出端的保存目录', LOCAL_IMPORT.settings.outputDir, 'C:\\本机\\glow')
equal(
  '其余各项照旧被替换（只有保存目录例外）',
  Object.fromEntries(Object.entries(LOCAL_IMPORT.settings).filter(([key]) => key !== 'outputDir')),
  Object.fromEntries(Object.entries(CONFIG_SETTINGS).filter(([key]) => key !== 'outputDir')),
)

// ------------------------------------------- 1.x 导出的旧文件仍然能导入
//
// 2.0 的文件里多三个写提示词的键。删掉助手以后这些键没有对应的设置项了，
// 但一份旧文件不能被拒——契约是「多出来的键忽略」，不是「多一个就报错」。

const OLD_FILE = {
  ...EXPORTED,
  settings: {
    imageApiMode: 'queue',
    imageBaseUrl: 'http://100.99.63.62:9742',
    imageSyncBaseUrl: 'http://100.99.63.62:9741',
    llmBaseUrl: 'http://100.99.63.62:9739',
    llmModel: 'minimax-h3-image',
    outputDir: '',
    imageTimeoutMs: 600000,
    llmTimeoutMs: 120000,
    keepReferenceCopies: false,
  },
}
let oldFileOutcome
try {
  oldFileOutcome = { status: 200, result: applyConfigImport(OLD_FILE, { local: CONFIG_SETTINGS }) }
} catch (error) {
  oldFileOutcome = { status: error.status || 0, message: String(error.message || '') }
}
equal('带 LLM 三项的 1.x 旧文件仍然导入成功', oldFileOutcome.status, 200)
equal(
  '旧文件里 LLM 三项被忽略，其余设置照常生效',
  oldFileOutcome.result?.settings,
  // 1.x 的文件没有 Qwen 这一项，于是它按文档里的缺省值补上，而不是留着本机的。
  { ...CONFIG_SETTINGS, imageQwenBaseUrl: 'http://127.0.0.1:9745', keepReferenceCopies: false },
)
equal(
  '导入结果里没有 LLM 三项',
  LLM_SETTING_KEYS.filter((key) => key in (oldFileOutcome.result?.settings || {})),
  [],
)
// 连地址都不合法也一样：那个键已经不归这一版管了。
equal(
  '旧文件里 LLM 地址写成 ftp 也不影响导入',
  (() => {
    try {
      applyConfigImport({ ...OLD_FILE, settings: { ...OLD_FILE.settings, llmBaseUrl: 'ftp://example.com' } }, {
        local: CONFIG_SETTINGS,
      })
      return 200
    } catch (error) {
      return error.status || 0
    }
  })(),
  200,
)

// ---------------------------------------------------------------- 拒绝的理由

/** 导入一份坏文件会得到什么：状态码和那句话；没被拒就是 no-throw。 */
function importRefusal(payload) {
  try {
    applyConfigImport(payload, { local: CONFIG_SETTINGS })
    return { status: 0, message: 'no-throw' }
  } catch (error) {
    return { status: error.status || 0, message: String(error.message || '') }
  }
}

const wrongFormat = importRefusal({ ...EXPORTED, format: 'glow-theme' })
equal('format 不对时拒绝', wrongFormat.status, 400)
ok('拒绝时说明 format 应该是什么', wrongFormat.message.includes('format') && wrongFormat.message.includes('glow-config'), wrongFormat.message)

const newerFile = importRefusal({ ...EXPORTED, version: 2 })
equal('版本号大于 1 时拒绝', newerFile.status, 400)
ok('拒绝时说明文件来自更新的版本', newerFile.message.includes('这份文件来自更新的版本'), newerFile.message)

const noVersion = importRefusal({ ...EXPORTED, version: undefined })
equal('没有版本号时拒绝', noVersion.status, 400)
ok('拒绝时说明缺的是版本号', noVersion.message.includes('版本号'), noVersion.message)

// 版本号必须是 JSON 整数。`true` 和 `"1"` 会被 Number() 读成 1，等于放过一份写错的
// 文件；1.5 不是任何一种真实格式；0 不是有效的版本号。
for (const [label, raw] of [
  ['布尔 true', true],
  ['字符串 "1"', '1'],
  ['小数 1.5', 1.5],
  ['整数 0', 0],
]) {
  const refusal = importRefusal({ ...EXPORTED, version: raw })
  equal(`version 是${label}时拒绝`, refusal.status, 400)
  ok(`拒绝时说明 version 必须是整数（${label}）`, refusal.message.includes('version 必须是整数'), refusal.message)
  ok(`拒绝时写出收到的是什么（${label}）`, refusal.message.includes(JSON.stringify(raw)), refusal.message)
}

const badUrl = importRefusal({ ...EXPORTED, settings: { ...CONFIG_SETTINGS, imageSyncBaseUrl: 'ftp://example.com' } })
equal('地址不是 http(s) 时拒绝', badUrl.status, 400)
ok(
  '拒绝时点名是哪个设置项',
  badUrl.message.includes('imageSyncBaseUrl') && badUrl.message.includes('模型服务地址（回滚用）'),
  badUrl.message,
)

const badQwenUrl = importRefusal({ ...EXPORTED, settings: { ...CONFIG_SETTINGS, imageQwenBaseUrl: 'ftp://x' } })
equal('Qwen 队列地址不是 http(s) 时拒绝', badQwenUrl.status, 400)
ok(
  '拒绝时点名是 Qwen 的地址那一项',
  badQwenUrl.message.includes('imageQwenBaseUrl') && badQwenUrl.message.includes('Qwen-Image-2.1'),
  badQwenUrl.message,
)

const badProviderFile = importRefusal({ ...EXPORTED, settings: { ...CONFIG_SETTINGS, imageProvider: 'sd' } })
equal('文件里的出图服务不认识时拒绝', badProviderFile.status, 400)
ok(
  '拒绝时点名 H3-Image 与 Qwen-Image-2.1',
  badProviderFile.message.includes('H3-Image') && badProviderFile.message.includes('Qwen-Image-2.1'),
  badProviderFile.message,
)

// 一份选了 Qwen 的文件搬到另一台机器上：服务选择与两套地址都要跟着走。
const qwenFile = applyConfigImport(
  { ...EXPORTED, settings: { ...CONFIG_SETTINGS, imageProvider: 'qwen', imageQwenBaseUrl: 'http://100.99.63.62:9745' } },
  { local: CONFIG_SETTINGS },
)
equal('导入后出图服务是 Qwen-Image-2.1', qwenFile.settings.imageProvider, 'qwen')
equal('Qwen 的地址跟着文件走', qwenFile.settings.imageQwenBaseUrl, 'http://100.99.63.62:9745')
equal('H3-Image 的地址没有被顺手改掉', qwenFile.settings.imageBaseUrl, CONFIG_SETTINGS.imageBaseUrl)

const noSettings = importRefusal({ ...EXPORTED, settings: undefined })
equal('没有设置项时拒绝', noSettings.status, 400)
ok('拒绝时说明缺的是 settings', noSettings.message.includes('settings'), noSettings.message)

const tooLongTitle = importRefusal({
  ...EXPORTED,
  favorites: [{ title: '换'.repeat(41), text: '背景换成海边日落', mode: 'image2image' }],
})
equal('标题超过 40 个字时拒绝', tooLongTitle.status, 400)
ok('拒绝时说明标题最多 40 个字', tooLongTitle.message.includes('标题最多 40 个字'), tooLongTitle.message)
ok('拒绝时点名是第几条', tooLongTitle.message.includes('第 1 条常用提示词'), tooLongTitle.message)

// ---------------------------------------------------- 字数按「人看到的字符」算
// 一个家族 emoji 是 4 个 emoji + 3 个零宽连接符 = 7 个码点，但人人都读作 1 个字。
// 按码点数，30 个 emoji 的标题会被算成 210 个字、当场拒收。
const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'
const familyTitle = FAMILY.repeat(30)
const familyImport = applyConfigImport(
  { ...EXPORTED, favorites: [{ title: familyTitle, text: '一家四口的合影', mode: 'text2image' }] },
  { local: CONFIG_SETTINGS, at: 1764771900000 },
)
equal('30 个家族 emoji 的标题能导入（算 30 个字，不是 210 个）', familyImport.items[0].title, familyTitle)
const familyTooLong = importRefusal({
  ...EXPORTED,
  favorites: [{ title: FAMILY.repeat(41), text: '一句' }],
})
equal('41 个家族 emoji 的标题被拒', familyTooLong.status, 400)
ok(
  '被拒时报的是「收到 41 个字」，不是一个几百字的大数',
  familyTooLong.message.includes('收到 41 个字'),
  familyTooLong.message,
)
const familyText = FAMILY.repeat(2000)
const familyTextImport = applyConfigImport(
  { ...EXPORTED, favorites: [{ title: '两千个 emoji', text: familyText, mode: 'text2image' }] },
  { local: CONFIG_SETTINGS, at: 1764771900000 },
)
equal('2000 个家族 emoji 的原话能导入（算 2000 个字）', familyTextImport.items[0].text, familyText)
const familyTextTooLong = importRefusal({
  ...EXPORTED,
  favorites: [{ title: '超了', text: FAMILY.repeat(2001) }],
})
equal('2001 个家族 emoji 的原话被拒', familyTextTooLong.status, 400)
ok(
  '被拒时原话报的是「收到 2001 个字」',
  familyTextTooLong.message.includes('收到 2001 个字'),
  familyTextTooLong.message,
)
// 导出时给旧条目现编的名字也按同一个尺子截，不能把 emoji 切成半截。
const familyLegacy = buildConfigExport({
  settings: CONFIG_SETTINGS,
  favorites: [{ text: FAMILY.repeat(50), mode: 'text2image' }],
  at: EXPORT_AT,
})
equal('旧条目现编的名字按 40 个字截，emoji 不会被切断', familyLegacy.favorites[0].title, FAMILY.repeat(40))

const tooLongText = importRefusal({
  ...EXPORTED,
  favorites: [{ title: '长的一条', text: '字'.repeat(2001), mode: 'text2image' }],
})
equal('原话超过 2000 个字时拒绝', tooLongText.status, 400)
ok('拒绝时说明原话最多 2000 个字', tooLongText.message.includes('提示词最多 2000 个字'), tooLongText.message)

const noText = importRefusal({ ...EXPORTED, favorites: [{ title: '只有名字', text: '   ' }] })
equal('原话是空的时拒绝', noText.status, 400)
ok('拒绝时说明提示词是空的', noText.message.includes('提示词是空的'), noText.message)

const noTitle = importRefusal({ ...EXPORTED, favorites: [{ text: '没有名字的一句' }] })
equal('没有名字时拒绝', noTitle.status, 400)
ok('拒绝时说明这条没有名字', noTitle.message.includes('没有名字'), noTitle.message)

const badMode = importRefusal({ ...EXPORTED, favorites: [{ title: '模式错了', text: '一句', mode: 'video' }] })
equal('mode 不是那两个值时拒绝', badMode.status, 400)
ok('拒绝时写明两个合法值', badMode.message.includes('text2image') && badMode.message.includes('image2image'), badMode.message)

const badFavorites = importRefusal({ ...EXPORTED, favorites: { title: '不是列表' } })
equal('常用提示词不是列表时拒绝', badFavorites.status, 400)
ok('拒绝时说明 favorites 应为列表', badFavorites.message.includes('favorites'), badFavorites.message)

// 缺省值也是契约的一部分：文件里没写的项按文档里的默认值补齐，不是留着旧值。
const missingFields = applyConfigImport(
  {
    format: 'glow-config',
    version: 1,
    settings: { imageBaseUrl: 'http://100.99.63.62:9742' },
  },
  { local: { ...CONFIG_SETTINGS, imageApiMode: 'sync', imageTimeoutMs: 900000 }, at: 1764771900000 },
)
equal('文件里没写的模式回到默认', missingFields.settings.imageApiMode, 'queue')
equal('文件里没写的等待上限回到默认', missingFields.settings.imageTimeoutMs, 1800000)
equal('文件里没写的出图服务回到 H3-Image', missingFields.settings.imageProvider, 'h3')
equal('文件里没写的 Qwen 地址回到缺省', missingFields.settings.imageQwenBaseUrl, 'http://127.0.0.1:9745')
equal('文件里没有常用提示词就是一条都不留', missingFields.favorites.count, 0)
equal('设置项里超范围的等待时间按夹取写回', applyConfigImport(
  { format: 'glow-config', version: 1, settings: { ...CONFIG_SETTINGS, imageTimeoutMs: 1 } },
  { local: CONFIG_SETTINGS },
).settings.imageTimeoutMs, 60000)

// ------------------------------------------------------------ 超条数与去重

// 上限按清单分桶：13 条文生图只留 10 条，改图那一桶一条不动。
const MANY = {
  ...EXPORTED,
  favorites: Array.from({ length: 13 }, (_, index) => ({
    title: '第' + (index + 1) + '条',
    text: '第' + (index + 1) + '条常用提示词',
    mode: 'text2image',
  })),
}
const CAPPED = applyConfigImport(MANY, { local: CONFIG_SETTINGS })
equal('超过上限时只留 10 条', CAPPED.favorites.count, 10)
equal('截断数量写在响应里', CAPPED.favorites.truncated, 3)
equal('按顺序保留前面的条目', CAPPED.items.map((item) => item.title), MANY.favorites.slice(0, 10).map((item) => item.title))
ok('被截断的条目真的没写进去', !CAPPED.items.some((item) => item.title === '第11条'), JSON.stringify(CAPPED.items.map((item) => item.title)))

// 两份清单各 10 条：文生图 12 条 + 改图 12 条 → 各留 10 条，共 20 条，丢掉 4 条。
// 这条能反向验证「上限按 mode 分桶」：只要哪天又改回「总共 10 条」，数字立刻不对。
const PER_MODE = {
  ...EXPORTED,
  favorites: [
    ...Array.from({ length: 12 }, (_, index) => ({ title: `文${index + 1}`, text: `文生图的第${index + 1}句`, mode: 'text2image' })),
    ...Array.from({ length: 12 }, (_, index) => ({ title: `改${index + 1}`, text: `改图的第${index + 1}句`, mode: 'image2image' })),
  ],
}
const PER_MODE_IMPORT = applyConfigImport(PER_MODE, { local: CONFIG_SETTINGS })
equal('上限按清单分别计：两份清单各留 10 条', PER_MODE_IMPORT.favorites.count, 20)
equal('按清单分桶后各丢掉 2 条', PER_MODE_IMPORT.favorites.truncated, 4)
equal(
  '每个桶都保住文件里的先后顺序（文生图在前）',
  PER_MODE_IMPORT.items.map((item) => item.title),
  [
    ...Array.from({ length: 10 }, (_, index) => `文${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `改${index + 1}`),
  ],
)
equal(
  '每条读回来都知道自己在哪份清单',
  PER_MODE_IMPORT.items.map((item) => item.mode),
  [...Array.from({ length: 10 }, () => 'text2image'), ...Array.from({ length: 10 }, () => 'image2image')],
)

// 去重也按清单分开算：同一句话可以说「文生图这么写、改图这么写」，
// 那是两份清单里的两条，不是重复。
const DEDUPED = applyConfigImport(
  {
    ...EXPORTED,
    favorites: [
      { title: '第一次', text: '同一句话', mode: 'text2image' },
      { title: '第二次', text: '同一句话', mode: 'text2image' },
      { title: '另一句', text: '另一句话', mode: 'text2image' },
      { title: '改图也这么写', text: '同一句话', mode: 'image2image' },
    ],
  },
  { local: CONFIG_SETTINGS },
)
equal('同一份清单里同一句原话只留一条', DEDUPED.items.length, 3)
equal('去重保留的是先出现的那条', DEDUPED.items[0].title, '第一次')
equal('另一份清单里的同一句不算重复', DEDUPED.items[2].title, '改图也这么写')
equal('去重吃掉的不算进截断数', DEDUPED.favorites.truncated, 0)

// 先截断、后校验（契约 §5）：只校验真的会进来的那些。一份攒了 13 条文生图的文件，
// 第 11 条写得不对不该把整份文件退回去——那 3 条本来就要丢掉。
/** 导入一份文件会得到什么；被拒时给出状态码与那句话。 */
function importOutcome(payload) {
  try {
    return { status: 200, result: applyConfigImport(payload, { local: CONFIG_SETTINGS }) }
  } catch (error) {
    return { status: error.status || 0, message: String(error.message || '') }
  }
}

const THIRTEEN = (badIndex) =>
  Array.from({ length: 13 }, (_, index) => ({
    title: `第${index + 1}条`,
    // 第 11 条（下标 10）故意写坏：它本来就进不来，所以不该把整份文件退回去。
    text: index === badIndex ? '字'.repeat(2001) : `第${index + 1}条原话`,
    mode: 'text2image',
  }))

const eleventhBad = importOutcome({ ...EXPORTED, favorites: THIRTEEN(10) })
equal('第 11 条非法时整份文件仍然导入成功', eleventhBad.status, 200)
equal('只校验会进来的前 10 条：进来 10 条', eleventhBad.result?.favorites.count, 10)
equal('其余 3 条计入截断', eleventhBad.result?.favorites.truncated, 3)
equal(
  '进来的就是文件里靠前的 10 条',
  eleventhBad.result?.items.map((item) => item.title),
  THIRTEEN(10).slice(0, 10).map((item) => item.title),
)
ok(
  '第 11 条那条没有混进来',
  !(eleventhBad.result?.items || []).some((item) => item.title === '第11条'),
  JSON.stringify((eleventhBad.result?.items || []).map((item) => item.title)),
)

const sixthBad = importOutcome({ ...EXPORTED, favorites: THIRTEEN(5) })
equal('前 10 条里有非法条目时仍然拒绝', sixthBad.status, 400)
ok('并点名是第 6 条常用提示词', sixthBad.message.includes('第 6 条常用提示词'), sixthBad.message)
ok('说明提示词最多 2000 个字', sixthBad.message.includes('提示词最多 2000 个字'), sixthBad.message)

// 写坏的 mode 也一样：它在**留下来**的位置上就必须拒，且点名是文件里的第几条。
const BAD_MODE_HEADS = Array.from({ length: 13 }, (_, index) => ({
  title: `第${index + 1}条`,
  text: `第${index + 1}条原话`,
  mode: index === 5 ? 'video' : 'text2image',
}))
const badModeInside = importOutcome({ ...EXPORTED, favorites: BAD_MODE_HEADS })
equal('留下来的条目里 mode 写错时拒绝', badModeInside.status, 400)
ok('并点名是文件里的第 6 条', badModeInside.message.includes('第 6 条常用提示词'), badModeInside.message)
ok('说明 mode 只能是那两个值', badModeInside.message.includes('text2image') && badModeInside.message.includes('image2image'), badModeInside.message)

// ------------------------------------- 一条词条里两个内容版本（H3 / Qwen 各一份）
/*
 * 用户要的是「同一个标题下，H3 一份文案、Qwen 一份文案，各自可以有、可以没有」，
 * 而不是「一条词条绑一个服务」。这一组钉的是那两句话之间最容易悄悄退回去的地方：
 * 老数据（只有一句扁平的话）读出来必须两套都当有，空版本必须被丢掉，
 * 镜像字段必须永远等于 H3 那份（没有 H3 才轮到 Qwen）。
 */

equal('两个版本的键只有 h3 和 qwen，顺序固定', FAVORITE_PROVIDER_KEYS, ['h3', 'qwen'])

// 老数据：只有扁平 text/mode。两套版本都填同一句，mode 也各存一份。
const LEGACY_SHAPED = savedFavoriteShape({
  id: 'p-old',
  title: '老扁平的',
  text: '老扁平的这一句',
  mode: 'image2image',
  createdAt: 7,
})
equal(
  '老条目没有 texts 时两套版本都填同一句',
  LEGACY_SHAPED.texts,
  {
    h3: { text: '老扁平的这一句', mode: 'image2image' },
    qwen: { text: '老扁平的这一句', mode: 'image2image' },
  },
)
equal('老条目的镜像 text 就是那一句', LEGACY_SHAPED.text, '老扁平的这一句')
equal('老条目的镜像 mode 也跟着', LEGACY_SHAPED.mode, 'image2image')
equal('写出来的键顺序是 id/title/mode/texts/text/createdAt', Object.keys(LEGACY_SHAPED), [
  'id',
  'title',
  'mode',
  'texts',
  'text',
  'createdAt',
])

// 连 mode 都没有的（更早的版本）：读回来一律归改图。用户确认过这条迁移口径：
// 文生图那份清单一上来越空越好，老数据不进那份清单。
const NO_MODE_SHAPED = savedFavoriteShape({ id: 'p-mig', title: '没有清单归属', text: '老的一句', createdAt: 9 })
equal('老数据（没有 mode）读回来是改图', NO_MODE_SHAPED.mode, 'image2image')
equal(
  '老数据（没有 mode）两版镜像也跟着归改图',
  NO_MODE_SHAPED.texts,
  {
    h3: { text: '老的一句', mode: 'image2image' },
    qwen: { text: '老的一句', mode: 'image2image' },
  },
)
const NO_MODE_TEXTS = savedFavoriteShape({
  id: 'p-mig-2',
  title: '只有 texts 没有清单归属',
  texts: { h3: { text: '这一句' }, qwen: { text: '那一句' } },
})
equal('只有 texts 的老条目（没有 mode）同样归改图', NO_MODE_TEXTS.mode, 'image2image')
equal(
  '只有 texts 的老条目两版镜像也归改图',
  [NO_MODE_TEXTS.texts.h3.mode, NO_MODE_TEXTS.texts.qwen.mode],
  ['image2image', 'image2image'],
)
// 写坏的 mode 也一样：只有那两个值是值，别的一律按改图，不许猜成文生图。
equal('mode 写坏时按改图读（不猜成文生图）', savedFavoriteShape({ id: 'p-x', mode: 'video', text: '一句' }).mode, 'image2image')

// 两套都在。**版本上原来的 mode 一律忽略**：条目属于哪份清单由条目说了算，
// 两版镜像永远等于条目 mode（同一个标题下两版各写各的清单这一版已经没有了）。
const BOTH_SHAPED = savedFavoriteShape({
  id: 'p-both',
  title: '两套都在',
  mode: 'text2image',
  texts: { qwen: { text: 'Qwen 那版', mode: 'image2image' }, h3: { text: 'H3 那版', mode: 'image2image' } },
  createdAt: 8,
})
equal('两版镜像都等于条目 mode（版本自己的 mode 不算数）', BOTH_SHAPED.texts, {
  h3: { text: 'H3 那版', mode: 'text2image' },
  qwen: { text: 'Qwen 那版', mode: 'text2image' },
})
equal('镜像跟着 H3 那版走（归属取条目 mode）', [BOTH_SHAPED.text, BOTH_SHAPED.mode], ['H3 那版', 'text2image'])
equal('两套版本的存储顺序是 h3 在前（文件里也这么写）', Object.keys(BOTH_SHAPED.texts), ['h3', 'qwen'])

// 只有 Qwen 那版：镜像的文案要跟着它，否则界面显示的那一句会是空的；
// 但清单归属仍然取条目，不取版本。
const QWEN_ONLY = savedFavoriteShape({
  id: 'p-q',
  title: '只有 Qwen',
  mode: 'text2image',
  texts: { qwen: { text: '只有 Qwen 的这句', mode: 'image2image' } },
})
equal('只有 Qwen 版本时镜像文案取 Qwen 那份', [QWEN_ONLY.text, QWEN_ONLY.mode], ['只有 Qwen 的这句', 'text2image'])
equal('只有 Qwen 版本时 texts 里也只留一个键', Object.keys(QWEN_ONLY.texts), ['qwen'])

// 空版本被丢掉：那是「这一套没有文案」，不是「有一套空文案」。
const EMPTY_H3 = savedFavoriteShape({
  id: 'p-e',
  mode: 'image2image',
  texts: { h3: { text: '   ', mode: 'text2image' }, qwen: { text: 'Qwen 顶上来', mode: 'text2image' } },
})
equal('H3 那一版是空的就被丢掉，只剩 Qwen', Object.keys(EMPTY_H3.texts), ['qwen'])
equal('丢掉空版本后镜像文案换成 Qwen 那份', [EMPTY_H3.text, EMPTY_H3.texts.qwen.mode], ['Qwen 顶上来', 'image2image'])

// 一个版本都不剩：整条丢掉，和以前丢掉空 text 是同一条规矩。
equal('一个可用版本都没有时不写出这一条', savedFavoriteShape({ id: 'p-none', texts: {} }), null)
equal('texts 两版都空时同样不写出这一条', savedFavoriteShape({ id: 'p-none', texts: { h3: { text: '' }, qwen: { text: ' ' } } }), null)
equal('扁平 text 也是空的时候不写出这一条', savedFavoriteShape({ id: 'p-none', text: '  ' }), null)

// 读磁盘时的宽容：texts 写坏了、混进未知键，都不能让一条词条凭空消失。
const BROKEN_TEXTS = savedFavoriteShape({ id: 'p-b', texts: 'h3', text: '写坏时退回这一句', mode: 'text2image' })
equal('texts 不是对象时按老的扁平 text 算', BROKEN_TEXTS.text, '写坏时退回这一句')
equal('texts 不是对象时两套版本都填同一句', Object.keys(BROKEN_TEXTS.texts), ['h3', 'qwen'])
const UNKNOWN_KEY = favoriteTextVersions({ texts: { h3: { text: '认得的' }, 'dall-e': { text: '不认得的' } } })
equal('读磁盘时只认 h3 / qwen，多余的键丢掉', Object.keys(UNKNOWN_KEY), ['h3'])
// 版本上那个 mode 是历史遗留的兼容镜像：任何读逻辑都不许再按它判断归属。
equal('版本上带的 mode 不再被读进来', favoriteTextVersions({ texts: { h3: { text: '一句', mode: 'video' } } }).h3.mode, undefined)

// 存一条（POST）时请求里的 mode 是宽松的：只认两个值，缺省或写错都按改图。
equal('存一条时不写 mode 按改图', readFavoriteDraft({ title: '一句', text: '一句' }).mode, 'image2image')
equal('存一条时 mode 写错也按改图', readFavoriteDraft({ title: '一句', text: '一句', mode: 'video' }).mode, 'image2image')
equal('存一条时 mode 是文生图就按文生图', readFavoriteDraft({ title: '一句', text: '一句', mode: 'text2image' }).mode, 'text2image')
equal('两份清单只有那两个值', FAVORITE_MODES, ['text2image', 'image2image'])
equal('缺省清单是改图', DEFAULT_FAVORITE_MODE, 'image2image')
equal('清单标签说人话', [favoriteModeLabel('text2image'), favoriteModeLabel('image2image')], ['文生图', '改图'])
equal('归属读法：文生图就是文生图', favoriteEntryMode({ mode: 'text2image' }), 'text2image')
equal('归属读法：没有 mode、写坏了都是改图', [favoriteEntryMode({}), favoriteEntryMode({ mode: 'video' })], ['image2image', 'image2image'])

// 导出的每条必须同时带 texts 与镜像：安卓只认扁平三键，镜像保证它读到 H3 那版。
const TWO_VERSION_EXPORT = buildConfigExport({
  settings: CONFIG_SETTINGS,
  favorites: [
    {
      id: 'p-local',
      title: '两套都在',
      mode: 'image2image',
      texts: { h3: { text: 'H3 那版', mode: 'text2image' }, qwen: { text: 'Qwen 那版', mode: 'image2image' } },
    },
  ],
  at: EXPORT_AT,
})
equal('导出带 texts，两版 mode 是条目 mode 的镜像', TWO_VERSION_EXPORT.favorites[0].texts, {
  h3: { text: 'H3 那版', mode: 'image2image' },
  qwen: { text: 'Qwen 那版', mode: 'image2image' },
})
equal('导出的镜像 text 是 H3 那版', TWO_VERSION_EXPORT.favorites[0].text, 'H3 那版')
equal('导出带条目级的清单归属', TWO_VERSION_EXPORT.favorites[0].mode, 'image2image')
equal('只有 Qwen 版本的条目导出时镜像文案取 Qwen', buildConfigExport({
  settings: CONFIG_SETTINGS,
  favorites: [{ title: '只有 Qwen', mode: 'text2image', texts: { qwen: { text: 'Qwen 那份', mode: 'image2image' } } }],
  at: EXPORT_AT,
}).favorites[0].text, 'Qwen 那份')

// 老条目的导出：老文件只有扁平 text，导出时两套版本都写上同一句。
equal(
  '老条目导出时两套版本同文（老文件不丢内容）',
  legacyExport.favorites[0].texts,
  {
    h3: { text: '很早以前存的一句', mode: 'text2image' },
    qwen: { text: '很早以前存的一句', mode: 'text2image' },
  },
)

// 导入：新文件优先读 texts，条目 mode 决定归属，两版镜像都归一到条目 mode。
const TEXTS_IMPORT = applyConfigImport(
  {
    ...EXPORTED,
    favorites: [
      {
        title: '两套都在',
        mode: 'image2image',
        texts: { h3: { text: 'H3 那版', mode: 'text2image' }, qwen: { text: 'Qwen 那版', mode: 'image2image' } },
      },
      { title: '只有 Qwen', mode: 'text2image', texts: { qwen: { text: 'Qwen 那份', mode: 'image2image' } } },
    ],
  },
  { local: CONFIG_SETTINGS, at: 1764771900000 },
)
equal('导入按 texts 读，两版镜像都归一到条目 mode', TEXTS_IMPORT.items[0].texts, {
  h3: { text: 'H3 那版', mode: 'image2image' },
  qwen: { text: 'Qwen 那版', mode: 'image2image' },
})
equal('导入保住条目的清单归属', [TEXTS_IMPORT.items[0].mode, TEXTS_IMPORT.items[1].mode], ['image2image', 'text2image'])
equal('导入后的镜像文案跟着 H3 那版', [TEXTS_IMPORT.items[0].text, TEXTS_IMPORT.items[0].mode], ['H3 那版', 'image2image'])
equal('导入只有 Qwen 版本的条目', TEXTS_IMPORT.items[1].texts, { qwen: { text: 'Qwen 那份', mode: 'text2image' } })
equal('只有 Qwen 版本时镜像文案跟着 Qwen', TEXTS_IMPORT.items[1].text, 'Qwen 那份')

// 导入：条目上没有 mode、但版本上带着（分两份清单之前的老文件）→ 按那个值归。
// 两个都没有（更老的文件）→ 改图。这一组钉的是「不许一律当改图」和「不许一律
// 当文生图」两头的错法。
const VERSION_MODE_IMPORT = applyConfigImport(
  {
    ...EXPORTED,
    favorites: [
      { title: '版本上说是文生图', texts: { h3: { text: '文生图那句', mode: 'text2image' } } },
      { title: '版本上说是改图', texts: { qwen: { text: '改图那句', mode: 'image2image' } } },
      { title: '哪儿都没说', texts: { h3: { text: '没说的那句' } } },
    ],
  },
  { local: CONFIG_SETTINGS, at: 1764771900000 },
)
equal('没有条目 mode 时按版本上的 mode 归清单', VERSION_MODE_IMPORT.items[0].mode, 'text2image')
equal('版本上的 mode 是改图就归改图', VERSION_MODE_IMPORT.items[1].mode, 'image2image')
equal('哪儿都没有 mode 时归改图', VERSION_MODE_IMPORT.items[2].mode, 'image2image')
equal(
  '按版本 mode 归一之后，两版镜像都等于这个清单',
  VERSION_MODE_IMPORT.items[0].texts,
  { h3: { text: '文生图那句', mode: 'text2image' } },
)

// 导入：老文件（只有扁平 text/mode）两套版本填同一句。
const FLAT_IMPORT = applyConfigImport(
  { ...EXPORTED, favorites: [{ title: '老的', text: '老文件这一句', mode: 'image2image' }] },
  { local: CONFIG_SETTINGS, at: 1764771900000 },
)
equal('老文件导入后两套版本同文', FLAT_IMPORT.items[0].texts, {
  h3: { text: '老文件这一句', mode: 'image2image' },
  qwen: { text: '老文件这一句', mode: 'image2image' },
})
equal('老文件导入后的镜像', [FLAT_IMPORT.items[0].text, FLAT_IMPORT.items[0].mode], ['老文件这一句', 'image2image'])
// 连 mode 都没有的老文件：归改图，不进文生图那份清单。
const NO_MODE_FLAT = applyConfigImport(
  { ...EXPORTED, favorites: [{ title: '更老的', text: '连 mode 都没有' }] },
  { local: CONFIG_SETTINGS, at: 1764771900000 },
)
equal('老文件没有 mode 时归改图', NO_MODE_FLAT.items[0].mode, 'image2image')
// 同一标题在两份清单里各一条：导入之后仍然是两条，互不合并，各占各的名额。
const SAME_TITLE_TWO_LISTS = applyConfigImport(
  {
    ...EXPORTED,
    favorites: [
      { title: '夜色', text: '文生图说法', mode: 'text2image' },
      { title: '夜色', text: '改图说法', mode: 'image2image' },
    ],
  },
  { local: CONFIG_SETTINGS, at: 1764771900000 },
)
equal('同名两条分别落在两份清单里，不合并', SAME_TITLE_TWO_LISTS.items.length, 2)
equal(
  '同名两条各自知道自己属于哪份清单',
  SAME_TITLE_TWO_LISTS.items.map((item) => [item.title, item.mode]),
  [
    ['夜色', 'text2image'],
    ['夜色', 'image2image'],
  ],
)

// 导入拒收：texts 里出现第三个键、某版本文案为空、texts 不是对象、一个版本都没有。
const unknownVersionKey = importRefusal({
  ...EXPORTED,
  favorites: [{ title: '多了键', texts: { h3: { text: '一句' }, 'dall-e': { text: '另一句' } } }],
})
equal('texts 里出现 h3/qwen 之外的键时拒绝', unknownVersionKey.status, 400)
ok('拒绝时点名是第几条常用提示词', unknownVersionKey.message.includes('第 1 条常用提示词'), unknownVersionKey.message)
ok(
  '拒绝时写清只认 h3 和 qwen',
  unknownVersionKey.message.includes('h3') && unknownVersionKey.message.includes('qwen'),
  unknownVersionKey.message,
)
ok(
  '拒绝时说明 h3/qwen 分别是哪套服务',
  unknownVersionKey.message.includes('H3-Image') && unknownVersionKey.message.includes('Qwen-Image-2.1'),
  unknownVersionKey.message,
)

const emptyVersionText = importRefusal({
  ...EXPORTED,
  favorites: [{ title: '空版本', texts: { h3: { text: '   ', mode: 'text2image' } } }],
})
equal('某套文案是空的时候拒绝', emptyVersionText.status, 400)
ok('并点名是第几条、哪一套', emptyVersionText.message.includes('第 1 条常用提示词') && emptyVersionText.message.includes('H3-Image'), emptyVersionText.message)
ok('说的是提示词是空的', emptyVersionText.message.includes('提示词是空的'), emptyVersionText.message)

const textsNotObject = importRefusal({
  ...EXPORTED,
  favorites: [{ title: 'texts 写坏', texts: ['一句'] }],
})
equal('texts 不是对象时拒绝', textsNotObject.status, 400)
ok('拒绝时说明 texts 里放两套文案', textsNotObject.message.includes('texts'), textsNotObject.message)

const noVersions = importRefusal({ ...EXPORTED, favorites: [{ title: '没有版本', texts: {} }] })
equal('texts 里一个版本都没有时拒绝', noVersions.status, 400)
ok('拒绝时说明至少要有一套文案', noVersions.message.includes('至少要有一套文案'), noVersions.message)

// 每版本各自校验 mode：同一标题下，Qwen 那份写错了也要拒，不能因为 H3 那份对就放过。
const secondVersionBadMode = importRefusal({
  ...EXPORTED,
  favorites: [{ title: '两版', texts: { h3: { text: '一句' }, qwen: { text: '另一句', mode: 'video' } } }],
})
equal('第二个版本的 mode 写错时同样拒绝', secondVersionBadMode.status, 400)
ok('并点名是哪一套的 mode 错了', secondVersionBadMode.message.includes('Qwen-Image-2.1'), secondVersionBadMode.message)

equal('版本标签说人话', [favoriteProviderLabel('h3'), favoriteProviderLabel('qwen')], ['H3-Image', 'Qwen-Image-2.1'])

if (failed > 0) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
console.log(`Glow 回归检查通过：${passed} 项断言全部成立`)
