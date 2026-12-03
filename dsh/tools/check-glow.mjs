/**
 * Regression checks for the Glow host half.
 *
 * Everything asserted here is pure: presets, the kept list, the role
 * sentences, the two prompt composers, size snapping, settings migration and
 * the config file's shape (export → import, and every way a file is refused).
 * None of it needs a running plugin context or a live image service, so the
 * whole file is safe to run anywhere Node is installed:
 *
 *   node tools/check-glow.mjs
 *
 * It exits non-zero on the first failed group, so it can gate a commit.
 */

import { __test } from '../index.js'

const {
  PRESETS,
  ROLES,
  PRESERVE_ITEMS,
  BG_CHOICES,
  buildPreserveClause,
  buildSubjectSentence,
  bindPictureTokens,
  normalizeSize,
  snapEdge,
  resolveSettings,
  migrateSettings,
  composeEditPrompt,
  composeTextPrompt,
  EDIT_RULES,
  EDIT_REDRAW_RULES,
  assistRules,
  presetById,
  resolvePreset,
  ratioLabel,
  buildConfigExport,
  applyConfigImport,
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

/** The five jobs a non-technical user can pick from, and nothing else. */
const PRESET_IDS = ['bg-replace', 'outfit-replace', 'clean-up', 'restore', 'to-real']

/** The sentence that must always close an edit prompt. */
const CLOSING = '画面不含任何文字、字母、数字与水印。'

/** The old wording that summoned what it named, and must not come back. */
const OLD_OBJECTS_TEXT = '不增加也不删除任何物体'

// --------------------------------------------------------------- 结构常量

/**
 * These counts are the contract the two clients share: five presets, six
 * roles, twelve protected aspects. A silent edit here changes what every
 * generated instruction says, which is why it is pinned.
 */
equal('预设是 5 个', PRESETS.length, 5)
equal('预设就是这五件事', PRESETS.map((preset) => preset.id), PRESET_IDS)
equal('角色是 6 种', ROLES.length, 6)
equal('受保护项是 12 个', PRESERVE_ITEMS.length, 12)
ok(
  '预设 id 不重复',
  new Set(PRESETS.map((preset) => preset.id)).size === PRESETS.length,
)
ok(
  '角色 id 不重复',
  new Set(ROLES.map((role) => role.id)).size === ROLES.length,
)
ok(
  '每个预设都声明了 allowed changes',
  PRESETS.every((preset) => Array.isArray(preset.mayChange)),
)
ok(
  '编辑类预设都要求主体参考图',
  PRESETS.filter((preset) => preset.scene === 'retouch').every((preset) =>
    (preset.needs || []).includes('subject'),
  ),
)

// ------------------------------------------------- 界面要的业务字段都在预设里

/**
 * The panel draws one row of buttons and one box under them. Every field it
 * needs has to exist on the preset, or the row renders a blank label.
 */
for (const preset of PRESETS) {
  ok(`「${preset.label}」有名称`, Boolean(preset.label), preset.id)
  ok(`「${preset.label}」有一句话说明`, Boolean(preset.summary), preset.id)
  ok(`「${preset.label}」有输入框标题`, Boolean(preset.focusLabel), preset.id)
  ok(`「${preset.label}」有输入框提示语`, Boolean(preset.focusPlaceholder), preset.id)
  ok(`「${preset.label}」有注意事项`, Boolean(preset.caution), preset.id)
  ok(`「${preset.label}」写了要什么参考图`, Array.isArray(preset.needs), preset.id)
  ok(
    `「${preset.label}」的按钮文字不带专业词`,
    !/[a-z]{3,}|mayChange|presetId|variant/i.test(preset.label + preset.summary + preset.focusLabel),
    preset.label,
  )
}

// 换背景是唯一有四个选项的预设
const bgPreset = PRESETS.find((preset) => preset.id === 'bg-replace')
equal(
  '换背景的四个选项就是这四种',
  (bgPreset.choices || []).map((choice) => choice.id),
  ['describe', 'photo', 'solid', 'id-photo'],
)
ok(
  '换背景的每个选项都有中文标签',
  (bgPreset.choices || []).every((choice) => Boolean(choice.label) && !/[a-z]/i.test(choice.label)),
  JSON.stringify((bgPreset.choices || []).map((choice) => choice.label)),
)
equal('选项表与预设用的是同一份', (bgPreset.choices || []).length, BG_CHOICES.length)
ok(
  '其余预设没有选项',
  PRESETS.filter((preset) => preset.id !== 'bg-replace').every(
    (preset) => !Array.isArray(preset.choices) || preset.choices.length === 0,
  ),
)
ok(
  '每个预设都声明了默认选项',
  PRESETS.every((preset) => (preset.choices || []).length > 0 ? Boolean(preset.defaultVariant) : true),
)
equal('换背景默认按一句话描述', bgPreset.defaultVariant, 'describe')

// ------------------------------------------------------- 保留清单由预设派生

/**
 * The kept list must be the total table minus whatever the preset is allowed
 * to change. A preset that both changes and freezes the light is the classic
 * bug this guards: the instruction contradicts itself and the model obeys
 * whichever half it reads last.
 */
for (const preset of PRESETS) {
  const clause = buildPreserveClause(preset.mayChange)
  const allowed = new Set(preset.mayChange)
  for (const [id, label] of PRESERVE_ITEMS) {
    if (allowed.has(id)) {
      ok(`「${preset.label}」的保留清单不含自己允许改的「${label}」`, !clause.includes(label), clause)
    } else {
      ok(`「${preset.label}」的保留清单含「${label}」`, clause.includes(label), clause)
    }
  }
}

ok('换背景的保留清单不含背景内容', !buildPreserveClause(['background', 'lighting', 'palette']).includes('背景内容'))
ok('换衣服的保留清单不含服装', !buildPreserveClause(['outfit']).includes('服装其余部分'))
ok('转真实世界的保留清单不含清晰度', !buildPreserveClause(['sharpness']).includes('画面清晰度与噪点'))
ok(
  '物体不再用否定句表达',
  buildPreserveClause([]).includes('画面中的物体数量与位置保持不变'),
  buildPreserveClause([]),
)
ok('旧的否定句已经不在了', !buildPreserveClause([]).includes(OLD_OBJECTS_TEXT), buildPreserveClause([]))
ok('允许增删物体时没有物体句', !buildPreserveClause(['objects']).includes('物体数量与位置'))
ok(
  '保留句是正向表达：没有「不」开头的分句',
  !/；不/.test(buildPreserveClause([])),
  buildPreserveClause([]),
)

// 先前说过的项不再重复
const deduped = buildPreserveClause([], ['identity', 'skin', 'hair', 'expression', 'pose', 'camera'])
ok('已经说过的项不再重复', !deduped.includes('发型') && !deduped.includes('人物身份'), deduped)
ok('没有重复时对象数句仍然保留', deduped.includes('画面中的物体数量与位置保持不变'), deduped)

// ------------------------------------------------------------- 主体句与角色

ok(
  '主体句始终以 Picture n 开头',
  buildSubjectSentence(1, []).startsWith('以 <Picture 1> 为主体'),
)
ok('主体句要求保留身份与五官比例', buildSubjectSentence(1, []).includes('五官比例'), buildSubjectSentence(1, []))
ok('主体句要求保留发型', buildSubjectSentence(1, []).includes('发型'))
ok(
  '姿态允许改时主体句不再要求保留姿态',
  !buildSubjectSentence(1, ['pose']).includes('姿态'),
  buildSubjectSentence(1, ['pose']),
)
ok(
  '主体句补齐了「只取…不取…」',
  buildSubjectSentence(1, [], '旧背景与画面文字').includes('只取这些，不取该图的旧背景与画面文字'),
  buildSubjectSentence(1, [], '旧背景与画面文字'),
)

// ---------------------------------------------- 五个预设都能拼出完整提示词

/**
 * One pass over the five presets with the references each one actually asks
 * for. These are the assertions that describe the product: every preset ends
 * on the closing sentence, stays inside the length the service likes, and
 * never says anything its own table forbids.
 */
const REFS_FOR = {
  'bg-replace': [{ role: 'subject' }, { role: 'background' }],
  'outfit-replace': [{ role: 'subject' }, { role: 'outfit' }],
  'clean-up': [{ role: 'subject' }],
  restore: [{ role: 'subject' }],
  'to-real': [{ role: 'subject' }],
}

const NOTE_FOR = {
  'bg-replace': '换成海边的日落',
  'outfit-replace': '米白色针织开衫',
  'clean-up': '去掉背景里的两个路人',
  restore: '修到能看清脸就行',
  'to-real': '像手机随手拍的生活照',
}

const composedByPreset = {}
for (const preset of PRESETS) {
  const refs = REFS_FOR[preset.id]
  const note = NOTE_FOR[preset.id]
  const out = composeEditPrompt({ presetId: preset.id, note, refs })
  composedByPreset[preset.id] = out
  const prompt = out.prompt
  const length = chars(prompt)

  equal(`「${preset.label}」拼出的预设 id 正确`, out.presetId, preset.id)
  equal(`「${preset.label}」记下了参考图数量`, out.references, refs.length)
  ok(
    `「${preset.label}」从正确的开头句开始`,
    prompt.startsWith(
      preset.redraw ? '以 <Picture 1> 为参考，在真实世界用数码单反直出拍一张照片' : '以 <Picture 1> 为底图做局部编辑',
    ),
    prompt.slice(0, 40),
  )
  ok(`「${preset.label}」带上了用户的补充`, prompt.includes(`另外，${note}。`), note)
  ok(`「${preset.label}」有保留句`, prompt.includes('保持不变'), prompt.slice(-120))
  ok(`「${preset.label}」不再用旧的否定句`, !prompt.includes(OLD_OBJECTS_TEXT), OLD_OBJECTS_TEXT)
  ok(`「${preset.label}」最后一句是封闭句`, prompt.endsWith(CLOSING), prompt.slice(-40))
  // 重绘类（转真实世界）要同时写脸、造型、背景与光，允许到 900；其余仍在 300–800。
  const ceiling = preset.redraw ? 900 : 800
  ok(`「${preset.label}」长度落在 300–${ceiling} 字`, length >= 300 && length <= ceiling, String(length))
  // 最常见的真实路径是「选个处理方式就直接出图」，一句补充都不写——长度也得够。
  const bare = chars(composeEditPrompt({ presetId: preset.id, refs }).prompt)
  ok(`「${preset.label}」不写补充也落在 300–${ceiling} 字`, bare >= 300 && bare <= ceiling, String(bare))
  ok(`「${preset.label}」只有一句封闭句`, prompt.split(CLOSING).length === 2, prompt)

  // 每张图一句职责，且每句都写了「只取…不取…」（开头两句不算职责句）
  const duties = prompt
    .split('。')
    .filter(
      (line) =>
        /<Picture \d+>/.test(line) &&
        !line.startsWith('以 <Picture 1> 为底图') &&
        !line.includes('不做描摹上色'),
    )
  equal(`「${preset.label}」每张参考图一句职责`, duties.length, refs.length)
  ok(
    `「${preset.label}」职责句都带「只取」与「不取」`,
    duties.every((line) => line.includes('只取') && line.includes('不取')),
    JSON.stringify(duties),
  )

  // 保留句不重复前面已经说过的身份、五官、发型
  const clause = prompt.slice(prompt.indexOf('除上述改动外'))
  ok(
    `「${preset.label}」的保留句不重复身份与发型`,
    !clause.includes('人物身份与面部特征') && !clause.includes('发型'),
    clause,
  )
  if (preset.id === 'clean-up') {
    ok(`「${preset.label}」的保留句不拦着删东西`, !clause.includes('画面中的物体数量与位置保持不变'), clause)
  } else {
    ok(`「${preset.label}」的保留句保留物体数量`, clause.includes('画面中的物体数量与位置保持不变'), clause)
  }
}

// 长度：五个预设都在各自上限内（重绘类允许到 900，因为它要同时写脸、造型、背景与光），最短的也在 300 以上
ok(
  '五个预设的字数都在各自上限以内（重绘类到 900）',
  PRESETS.every((preset) => {
    const length = chars(composedByPreset[preset.id].prompt)
    return length >= 300 && length <= (preset.redraw ? 900 : 800)
  }),
  JSON.stringify(PRESETS.map((preset) => chars(composedByPreset[preset.id].prompt))),
)

// ------------------------------------------------------ 每个预设刻意不加什么

/**
 * The table of "deliberately not added" is the part a future edit is most
 * likely to undo by accident, so each line is pinned on its own.
 */
const solid = composeEditPrompt({ presetId: 'bg-replace', variant: 'solid', refs: [{ role: 'subject' }] }).prompt
ok('纯色底不加阴影句', !/阴影/.test(solid), solid)
ok('纯色底不加倒影句', !/倒影/.test(solid), solid)
ok('纯色底要求四周留白均匀', solid.includes('四周留白均匀'), solid)
ok('纯色底说的是单色背景', solid.includes('单色背景'), solid)

const idPhoto = composeEditPrompt({
  presetId: 'bg-replace',
  variant: 'id-photo',
  refs: [{ role: 'subject' }],
}).prompt
ok('证件照底不加阴影句', !/阴影/.test(idPhoto), idPhoto)
ok('证件照底不加倒影句', !/倒影/.test(idPhoto), idPhoto)
ok('证件照底要求正面端正', idPhoto.includes('正面端正'), idPhoto)
ok('证件照底要求光线均匀', idPhoto.includes('光线均匀'), idPhoto)

const photoBg = composeEditPrompt({
  presetId: 'bg-replace',
  variant: 'photo',
  refs: [{ role: 'subject' }, { role: 'background' }],
}).prompt
ok('照片背景写了倒影只在有玻璃金属水面时出现', /玻璃、金属或水面/.test(photoBg), photoBg)
ok('照片背景要求受光方向一致', photoBg.includes('受光方向与新背景的光线方向一致'), photoBg)
// 指南里「像贴上去」的头号修复项：人物要踩在地上。纯色底没有地面，所以只有这两条有。
ok('照片背景补了接触阴影', photoBg.includes('收紧的深色接触阴影'), photoBg)
const describedBg = composeEditPrompt({
  presetId: 'bg-replace',
  variant: 'describe',
  note: '海边日落',
  refs: [{ role: 'subject' }],
}).prompt
ok('一句话说的地方也补了接触阴影', describedBg.includes('收紧的深色接触阴影'), describedBg)

// 传了背景图却没选变体：按「照片当背景」办，而不是让用户再描述一遍
const inferred = composeEditPrompt({ presetId: 'bg-replace', refs: [{ role: 'subject' }, { role: 'background' }] })
equal('带背景图时自动按照片背景处理', inferred.variant, 'photo')
ok('自动判定后说的是照片里的场景', inferred.prompt.includes('另一张照片里的场景'), inferred.prompt)
const described = composeEditPrompt({ presetId: 'bg-replace', refs: [{ role: 'subject' }], note: '海边日落' })
equal('没带背景图时按一句话描述处理', described.variant, 'describe')
const explicitVariant = composeEditPrompt({
  presetId: 'bg-replace',
  variant: 'solid',
  refs: [{ role: 'subject' }, { role: 'background' }],
})
equal('明说的变体优先于推断', explicitVariant.variant, 'solid')

const outfit = composeEditPrompt({ presetId: 'outfit-replace', refs: [{ role: 'subject' }, { role: 'outfit' }] }).prompt
ok('换衣服不加阴影句', !/阴影/.test(outfit), outfit)
ok('换衣服不加倒影句', !/倒影/.test(outfit), outfit)
ok('换衣服要求褶皱跟原场景一致', outfit.includes('褶皱走向跟原场景一致'), outfit)

const cleanup = composeEditPrompt({ presetId: 'clean-up', refs: [{ role: 'subject' }] }).prompt
ok('去杂物没有人头计数句', !cleanup.includes('头 1、躯干 1'), cleanup)
ok('去杂物没有人物数量句', !cleanup.includes('人物数量与原图一致'), cleanup)
ok('去杂物不给补出来的东西加影子', !/影子|阴影/.test(cleanup), cleanup)
ok('去杂物要求补上的区域自然衔接', cleanup.includes('自然衔接'), cleanup)
ok('去杂物保留原光向', cleanup.includes('原来的光线方向'), cleanup)

const restore = composeEditPrompt({ presetId: 'restore', refs: [{ role: 'subject' }] }).prompt
ok('老照片修复没有融合句', !restore.includes('融合'), restore)
ok('老照片修复不重新打光', !/受光|重新打光/.test(restore), restore)
ok('老照片修复保留年代颗粒', restore.includes('年代颗粒'), restore)
ok('老照片修复保留人物神态', restore.includes('人物神态'), restore)
ok('老照片修复去掉噪点与划痕', restore.includes('噪点与划痕'), restore)

const toReal = composeEditPrompt({ presetId: 'to-real', refs: [{ role: 'subject' }] }).prompt
ok('转真实世界不是只转人物', !/只转人物|只把人物|只转换人物/.test(toReal), toReal)
ok('转真实世界把可识别性放在造型上（发蜡毛束）', toReal.includes('发蜡抓出的毛束'), toReal)
ok('转真实世界把服装写成真实成衣', toReal.includes('服装是真实成衣'), toReal)
ok('转真实世界把道具写成真实加工件', toReal.includes('道具是真实加工件'), toReal)
ok('转真实世界写了建筑与地面', toReal.includes('建筑与地面'), toReal)
ok('转真实世界写了天空与光', toReal.includes('天空与光'), toReal)
ok('转真实世界要求整幅重画、只借原图的构图', toReal.includes('都照原图') && toReal.includes('其余按真实世界重画'), toReal)
ok('转真实世界点明是重画不是上色', toReal.includes('不做描摹上色'), toReal)
ok('转真实世界明确不取原图的画风与五官比例', toReal.includes('不取它的画风、五官比例与人体比例'), toReal)
// 以下八条对着产品给的参考稿逐句钉：借什么、脸怎么造、造型承担认人、年龄与表情、光与镜头。
ok('站位与朝向照原图', toReal.includes('站位与朝向'), toReal.slice(0, 80))
ok('场景内容也照原图', toReal.includes('场景内容'), toReal.slice(0, 80))
ok(
  '人物与背景的关系用正向陈述（不写「背景不抢脸」）',
  !toReal.includes('背景不抢脸') && toReal.includes('背景在其后方'),
  toReal,
)
ok('面部是画面里最实的区域', toReal.includes('面部是画面最实的区域'), toReal)
ok('给了年龄规则（中老年照原图，其余 22–38）', toReal.includes('22–38') && toReal.includes('中老年'), toReal)
ok('表情收敛成真人幅度', toReal.includes('表情收敛到真人幅度'), toReal)
ok('光位沿用原图', toReal.includes('光沿用原图的光位'), toReal)
ok('暗侧用反光板补亮', toReal.includes('反光板补亮'), toReal)
ok('物体共用同一视平线', toReal.includes('同一视平线'), toReal)
ok('写了关节方向与承重脚', toReal.includes('肘与膝关节') && toReal.includes('重心落在承重的脚'), toReal)
ok(
  '转真实世界不出现"完整保留五官比例"这种把动画脸搬过去的说法',
  !toReal.includes('完整保留其身份、面部特征与五官比例'),
  toReal,
)
ok('转真实世界按真人比例重画', toReal.includes('头身比') && toReal.includes('按真人比例'), toReal)
ok('转真实世界写了真实皮肤质感', toReal.includes('毛孔') && toReal.includes('细小绒毛'), toReal)
ok('转真实世界写了碎发与毛躁', toReal.includes('碎发') && toReal.includes('毛躁'), toReal)
ok('转真实世界要求数码单反直出', toReal.includes('数码单反直出'), toReal)
ok('转真实世界不再锁住整体色调（真实色彩要重建）', !toReal.includes('整体色调'), toReal)
ok('转真实世界不再用"底图做局部编辑"的描摹口吻', !toReal.includes('为底图做局部编辑'), toReal)

// 计数句：除「去杂物」外都有
for (const preset of PRESETS) {
  const prompt = composedByPreset[preset.id].prompt
  if (preset.id === 'clean-up') {
    ok('「去掉路人或杂物」没有计数句', !prompt.includes('头 1、躯干 1'), prompt)
  } else {
    ok(`「${preset.label}」有计数句`, prompt.includes('头 1、躯干 1、手臂 2 条、手 2 只、每手 5 指'), prompt)
    ok(`「${preset.label}」的计数句说不多不少`, prompt.includes('不多不少'), prompt)
  }
}

// ------------------------------------------------ 缺参考图时用文字顶上

/**
 * A missing picture is a perfectly normal request ("换成海边日落"), so the
 * composer has to fill the hole in words instead of refusing to work.
 */
const withPlace = composeEditPrompt({
  presetId: 'bg-replace',
  refs: [{ role: 'subject' }],
  note: '换成海边日落',
  missing: { place: '海边日落' },
})
ok('缺背景图时用文字描述场景', withPlace.prompt.includes('场景按文字描述：海边日落'), withPlace.prompt)
ok('缺背景图时受光跟着场景走', withPlace.prompt.includes('人物受光方向随该场景统一'), withPlace.prompt)

const withAction = composeEditPrompt({
  presetId: 'bg-replace',
  refs: [{ role: 'subject' }],
  note: '换成海边日落',
  missing: { action: '双手插兜站着' },
})
ok('缺姿态时用文字描述姿态', withAction.prompt.includes('姿态按文字描述：双手插兜站着'), withAction.prompt)
ok('缺姿态时计数句接管手脚', withAction.prompt.includes('手脚数量按上面的计数句执行'), withAction.prompt)

const noSubject = composeEditPrompt({
  presetId: 'bg-replace',
  refs: [{ role: 'background' }],
  missing: { person: '三十岁左右的短发女性' },
})
ok('缺主体图时用文字描述人物', noSubject.prompt.includes('人物按文字描述：三十岁左右的短发女性'), noSubject.prompt)
ok(
  '缺主体图时说明参考图只管外观与环境',
  noSubject.prompt.includes('其余参考图只提供外观与环境'),
  noSubject.prompt,
)
ok('缺主体图时不给底图句（没有可编辑的主体图）', !noSubject.prompt.startsWith('以 <Picture 1> 为底图'), noSubject.prompt.slice(0, 30))
ok('缺主体图时仍然落在 300–800 字', chars(noSubject.prompt) >= 300, String(chars(noSubject.prompt)))

// 有主体图时不硬塞人物文字
const subjectAndPerson = composeEditPrompt({
  presetId: 'bg-replace',
  refs: [{ role: 'subject' }],
  note: '换成海边日落',
  missing: { person: '三十岁左右的短发女性' },
})
ok('有主体图时不用文字盖掉照片里的人', !subjectAndPerson.prompt.includes('人物按文字描述'), subjectAndPerson.prompt)

// 三个字段可以一次全用
const allMissing = composeEditPrompt({
  presetId: 'bg-replace',
  refs: [{ role: 'detail' }],
  missing: { place: '雨夜街口', action: '侧身回望', person: '穿风衣的中年男士' },
})
ok('三个文字兜底可以同时生效', allMissing.prompt.includes('场景按文字描述：雨夜街口'), allMissing.prompt)
ok('三个文字兜底里姿态也生效', allMissing.prompt.includes('姿态按文字描述：侧身回望'), allMissing.prompt)
ok('三个文字兜底里人物也生效', allMissing.prompt.includes('人物按文字描述：穿风衣的中年男士'), allMissing.prompt)
ok('三个文字兜底时仍然收在封闭句', allMissing.prompt.endsWith(CLOSING), allMissing.prompt.slice(-30))

// 既没有主体图也没有人物文字，才报错
const refused = (() => {
  try {
    composeEditPrompt({ presetId: 'bg-replace', refs: [{ role: 'background' }] })
    return 'no-throw'
  } catch (error) {
    return error.status
  }
})()
equal('既没主体图也没人物文字时拒绝', refused, 400)
const refusedEmpty = (() => {
  try {
    composeEditPrompt({ presetId: 'bg-replace', refs: [] })
    return 'no-throw'
  } catch (error) {
    return error.message
  }
})()
equal('一句图都没有时给的是可照做的提示', refusedEmpty, '至少要放一张要改的图；只想用文字描述，请改用「写一句话出图」')
const refusedPerson = (() => {
  try {
    composeEditPrompt({ refs: [{ role: 'background' }], missing: { person: '短发女性' } })
    return 'no-throw'
  } catch (error) {
    return error.status
  }
})()
const plainEdit = composeEditPrompt({ refs: [{ role: 'subject' }], note: '把背景换成海边日落' })
equal('没选预设也能拼出提示词', plainEdit.presetId, '')
ok('没选预设时用户原话照样进提示词', plainEdit.prompt.includes('另外，把背景换成海边日落。'), plainEdit.prompt)
ok('没选预设时仍然收在封闭句', plainEdit.prompt.endsWith(CLOSING), plainEdit.prompt.slice(-30))
ok('没选预设时长度仍在 300–800 字', chars(plainEdit.prompt) >= 300 && chars(plainEdit.prompt) <= 800, String(chars(plainEdit.prompt)))
equal('没主体图但有文字描述时照常合成', refusedPerson, 'no-throw')

// ------------------------------------------------------ 老作品的旧预设 id

/**
 * An old piece of work says "hair change" or "cutout". Redoing it must not
 * fail: the ids that still map onto a live preset map, the rest fall back to a
 * plain edit.
 */
equal('旧的抠图 id 映射到换背景', presetById('cutout-white').id, 'bg-replace')
equal('旧的抠图 id 映射到纯色底', resolvePreset('cutout-white').variant, 'solid')
equal('旧的证件照 id 映射到换背景', presetById('id-photo').id, 'bg-replace')
equal('旧的证件照 id 映射到证件照底', resolvePreset('id-photo').variant, 'id-photo')
ok(
  '旧的抠图 id 拼出的是纯色底提示词',
  composeEditPrompt({ presetId: 'cutout-white', note: '换个底', refs: [{ role: 'subject' }] }).prompt.includes(
    '单色背景',
  ),
  composeEditPrompt({ presetId: 'cutout-white', note: '换个底', refs: [{ role: 'subject' }] }).prompt,
)
equal('已经撤掉的旧 id 不抛错', presetById('hair-change'), null)
equal('换光线这个旧预设也查不到了', presetById('light-change'), null)
equal('空 id 就是没有预设', presetById(''), null)
const retired = (() => {
  try {
    return composeEditPrompt({ presetId: 'expression', note: '笑得自然一点', refs: [{ role: 'subject' }] })
  } catch (error) {
    return { failed: error.status }
  }
})()
equal('旧 id 按没选预设处理', retired.presetId, '')
ok('旧 id 也不会被当成错误', !retired.failed, JSON.stringify(retired))
ok('旧 id 仍然带着用户原话', String(retired.prompt).includes('另外，笑得自然一点。'), String(retired.prompt))
ok('旧 id 拼出来的仍然收在封闭句', String(retired.prompt).endsWith(CLOSING), String(retired.prompt).slice(-30))

// --------------------------------------------------- 直接发送（不套模板）

/**
 * The switch on the panel promises "your words go out as written". These
 * assertions are the promise: if a preset line, a role sentence, the kept list
 * or any of the new fallbacks ever sneaks back in, this group fails.
 */
const own = '把图1里的人放到图2的沙滩上，保持原来的光线和肤色'
// 直发一个字都不改：连「图1」也不换成 <Picture 1>（本机实测「图1」同样有效）。
const unchangedText = '把图1里的人放到图2的沙滩上，保持原来的光线和肤色'
const verbatim = composeEditPrompt({
  refs: [{ role: 'subject' }, { role: 'scene' }],
  note: own,
  verbatim: true,
})
equal('直接发送时一个字都不改（含「图1」）', verbatim.prompt, unchangedText)
ok('直接发送时不带底图句', !verbatim.prompt.includes('为底图做局部编辑'), verbatim.prompt)
ok('直接发送时不带预设指令', !verbatim.prompt.includes('把人物从原背景中干净地分离出来'))
ok('直接发送时不带保留清单', !verbatim.prompt.includes('保持不变'))
ok('直接发送时不带旧的否定句', !verbatim.prompt.includes(OLD_OBJECTS_TEXT))
ok('直接发送时不带角色句式', !verbatim.prompt.includes('为主体'))
ok('直接发送时不带封闭句', !verbatim.prompt.includes(CLOSING), verbatim.prompt)
ok('直接发送时不带计数句', !verbatim.prompt.includes('头 1、躯干 1'), verbatim.prompt)
ok('直接发送时不带「只取…不取…」', !verbatim.prompt.includes('只取'), verbatim.prompt)
equal('直接发送时不带预设 id', verbatim.presetId, '')
equal('直接发送时标记为 verbatim', verbatim.verbatim, true)

const verbatimPreset = composeEditPrompt({
  refs: [{ role: 'subject' }],
  presetId: 'restore',
  note: '把划痕修掉',
  verbatim: true,
})
ok('直接发送时即使选了预设也不叠加预设指令', !verbatimPreset.prompt.includes('修复到清晰自然的样子'))
equal('直接发送时不因为预设的 needs 而报错', verbatimPreset.prompt, '把划痕修掉')

const verbatimBlank = (() => {
  try {
    composeEditPrompt({ refs: [{ role: 'subject' }], note: '   ', verbatim: true })
    return 'no-throw'
  } catch (error) {
    return error.status
  }
})()
equal('直接发送时空指令被拒绝', verbatimBlank, 400)

const verbatimNoRefs = (() => {
  try {
    composeEditPrompt({ refs: [], note: own, verbatim: true })
    return 'no-throw'
  } catch (error) {
    return error.status
  }
})()
equal('直接发送时仍要求至少一张参考图', verbatimNoRefs, 400)

// 编号越界不臆造
equal('指向不存在的图时原样保留', bindPictureTokens('图5 和 图1', 2), '图5 和 <Picture 1>')
equal('「第2张」这种说法也能认', bindPictureTokens('把第2张的背景换掉', 3), '把<Picture 2>的背景换掉')
equal('已经是 token 的不再重复替换', bindPictureTokens('<Picture 3> 里的猫', 3), '<Picture 3> 里的猫')
// 地图1 / 示意图2 are descriptions, not image references.
equal('含「图」的词不被拆开', bindPictureTokens('地图1上的标记去掉', 2), '地图1上的标记去掉')
equal('示意图2 也不被拆开', bindPictureTokens('照示意图2摆', 2), '照示意图2摆')
equal('流程图 / 效果图 也不被拆开', bindPictureTokens('按流程图1和效果图2走', 2), '按流程图1和效果图2走')
equal('户型图 / 路线图 也不被拆开', bindPictureTokens('对照户型图1和路线图2', 2), '对照户型图1和路线图2')
equal('「把图1」这种正常说法照常替换', bindPictureTokens('把图1里的人换个背景', 2), '把<Picture 1>里的人换个背景')

// 字符串 "true" 与布尔 true 同义（/preview 与 /edit 必须一致）
const twoRefs = [{ role: 'subject' }, { role: 'scene' }]
const stringFlag = composeEditPrompt({ refs: twoRefs, note: own, verbatim: 'true' })
equal('字符串 "true" 也走直发', stringFlag.prompt, unchangedText)
ok('字符串 "true" 不带模板', !stringFlag.prompt.includes('保持不变'))

// 参考图里混进空值不应崩
const dirty = composeEditPrompt({ refs: [null, { role: 'subject' }], note: own, verbatim: true })
equal('空参考图被忽略后仍能直发', dirty.references, 1)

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

// 「帮我写成精准的修改要求」必须跟着处理方式换规则：转真实世界那一档如果还让
// 模型锁定「五官比例」，用户点一下就会把那段旧话拼进提示词，重画又变成动画脸。
ok('普通那套规则仍然锁五官比例', EDIT_RULES.includes('五官比例'), EDIT_RULES.slice(0, 60))
ok('重绘那一档明确不许锁五官比例', EDIT_REDRAW_RULES.includes('不得要求'), EDIT_REDRAW_RULES.slice(0, 60))
ok('重绘那一档要求按真人比例重画', EDIT_REDRAW_RULES.includes('按真人比例'), EDIT_REDRAW_RULES.slice(0, 60))
ok('重绘那一档给的是真实质感词', EDIT_REDRAW_RULES.includes('毛孔'), EDIT_REDRAW_RULES.slice(0, 60))
ok('两套规则不是同一份', EDIT_RULES !== EDIT_REDRAW_RULES)
// 真正要看的是「按标记取哪一套」，不是「文本存在」
ok('转真实世界这一档切到重绘规则', assistRules(presetById('to-real')) === EDIT_REDRAW_RULES)
ok('换背景仍然用普通规则', assistRules(presetById('bg-replace')) === EDIT_RULES)
ok('没选处理方式时用普通规则', assistRules(null) === EDIT_RULES)
ok('两套规则内容确实不同', EDIT_RULES !== EDIT_REDRAW_RULES)

// 模板模式允许统一编号写法；直发不改（这一点由 check-edit-verbatim 钉住）
const noted = composeEditPrompt({
  presetId: 'bg-replace',
  refs: [{ role: 'subject' }, { role: 'background' }],
  note: '照着图1的样子',
}).prompt
ok('模板模式下补充里的「图1」统一成 <Picture 1>', noted.includes('照着<Picture 1>的样子'), noted.slice(0, 60))

// --------------------------------------------------------------- 配置搬家文件

/**
 * 一份和契约示例同形的设置。9 个键就是面板能改的那 9 个，顺序固定——
 * Android 端按名字读也按这份顺序读，两边都不许悄悄多一项。
 */
const CONFIG_SETTINGS = {
  imageApiMode: 'queue',
  imageBaseUrl: 'http://100.99.63.62:9742',
  imageSyncBaseUrl: 'http://100.99.63.62:9741',
  llmBaseUrl: 'http://100.99.63.62:9730',
  llmModel: 'minimax-h3-image',
  outputDir: '',
  imageTimeoutMs: 600000,
  llmTimeoutMs: 120000,
  keepReferenceCopies: true,
}
const CONFIG_SETTINGS_KEYS = [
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
equal('设置正好 9 项', Object.keys(EXPORTED.settings).length, 9)
equal('设置的键就是面板能改的那 9 个，顺序也固定', Object.keys(EXPORTED.settings), CONFIG_SETTINGS_KEYS)
equal('设置的值原样写出', EXPORTED.settings.imageBaseUrl, 'http://100.99.63.62:9742')
equal('模型名原样写出', EXPORTED.settings.llmModel, 'minimax-h3-image')
equal('常用提示词每条只有名字、原话、模式三项', Object.keys(EXPORTED.favorites[0]), ['title', 'text', 'mode'])
ok('导出的常用提示词不带本机 id', EXPORTED.favorites.every((item) => !('id' in item)), JSON.stringify(EXPORTED.favorites))
equal('导出的常用提示词条数不变', EXPORTED.favorites.length, 2)
equal('导出的第一条原话没被改写', EXPORTED.favorites[0].text, '背景换成海边日落')

// 没有名字的旧条目也要能出门：文件里那条规矩是「每条都有名字」，
// 导出时用原话开头当名字，原话本身一个字不动。
const legacyExport = buildConfigExport({
  settings: CONFIG_SETTINGS,
  favorites: [{ id: 'p-old', text: '很早以前存的一句', mode: 'text2image' }],
  at: EXPORT_AT,
})
equal('没有名字的旧条目用原话开头当名字', legacyExport.favorites[0].title, '很早以前存的一句')
equal('旧条目没带模式时补成文生图', legacyExport.favorites[0].mode, 'text2image')

// ------------------------------------------------------ 导出 → 导入 原样回来

const ROUND_TRIP = applyConfigImport(EXPORTED, { local: CONFIG_SETTINGS, at: 1764771900000 })
equal('导入回来的 9 项设置和导出前一致', ROUND_TRIP.settings, CONFIG_SETTINGS)
equal('导入回来的设置仍是 9 项', Object.keys(ROUND_TRIP.settings).length, 9)
equal(
  '导入回来的常用提示词与导出前一致',
  ROUND_TRIP.items.map((item) => ({ title: item.title, text: item.text, mode: item.mode })),
  CONFIG_FAVORITES.map((item) => ({ title: item.title, text: item.text, mode: item.mode })),
)
equal('导入回来的条数写进响应', ROUND_TRIP.favorites.count, 2)
equal('没有超上限时截断数是 0', ROUND_TRIP.favorites.truncated, 0)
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
  '其余 8 项照旧被替换',
  Object.fromEntries(Object.entries(LOCAL_IMPORT.settings).filter(([key]) => key !== 'outputDir')),
  Object.fromEntries(Object.entries(CONFIG_SETTINGS).filter(([key]) => key !== 'outputDir')),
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

const badUrl = importRefusal({ ...EXPORTED, settings: { ...CONFIG_SETTINGS, llmBaseUrl: 'ftp://example.com' } })
equal('地址不是 http(s) 时拒绝', badUrl.status, 400)
ok('拒绝时点名是哪个设置项', badUrl.message.includes('llmBaseUrl') && badUrl.message.includes('提示词服务地址'), badUrl.message)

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
  { local: { ...CONFIG_SETTINGS, llmModel: '别的模型', imageTimeoutMs: 900000 }, at: 1764771900000 },
)
equal('文件里没写的模型名回到默认', missingFields.settings.llmModel, 'default_model')
equal('文件里没写的等待上限回到默认', missingFields.settings.imageTimeoutMs, 1800000)
equal('文件里没有常用提示词就是一条都不留', missingFields.favorites.count, 0)
equal('设置项里超范围的等待时间按夹取写回', applyConfigImport(
  { format: 'glow-config', version: 1, settings: { ...CONFIG_SETTINGS, imageTimeoutMs: 1 } },
  { local: CONFIG_SETTINGS },
).settings.imageTimeoutMs, 60000)

// ------------------------------------------------------------ 超条数与去重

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

const DEDUPED = applyConfigImport(
  {
    ...EXPORTED,
    favorites: [
      { title: '第一次', text: '同一句话', mode: 'text2image' },
      { title: '第二次', text: '同一句话', mode: 'image2image' },
      { title: '另一句', text: '另一句话', mode: 'text2image' },
    ],
  },
  { local: CONFIG_SETTINGS },
)
equal('同一句原话只留一条（和面板的去重规则一致）', DEDUPED.items.length, 2)
equal('去重保留的是先出现的那条', DEDUPED.items[0].title, '第一次')
equal('去重吃掉的不算进截断数', DEDUPED.favorites.truncated, 0)

// 先截断、后校验（契约 §5）：只校验真的会进来的前 10 条。一份攒了 13 条的文件，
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
    text: `第${index + 1}条原话`,
    // 第 11 条（下标 10）故意写错：它本来就进不来。
    ...(index === badIndex ? { mode: 'video' } : { mode: 'text2image' }),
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
ok('说明 mode 只能是那两个值', sixthBad.message.includes('text2image'), sixthBad.message)



if (failed > 0) {
  console.error(`\n${failed} 项不通过，${passed} 项通过`)
  process.exit(1)
}
console.log(`Glow 回归检查通过：${passed} 项断言全部成立`)
