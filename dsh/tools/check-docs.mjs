#!/usr/bin/env node
/**
 * 文档与代码的一致性检查。
 *
 * 一次迭代里代码改了、文档没跟上，靠人肉通读一遍能查出问题，但代价是一整个上午，
 * 而且下个月还会再漂一次。这个脚本把「文档里那些能被机器判断的说法」钉住：
 *
 *   一、代码里的常量 → 文档里的数字
 *       常用提示词上限、导出每组张数、3:4 高清档、默认清晰度、预设标签集合。
 *   二、断言总数 → 各文档里写的数字
 *       数字本身无法从源码静态算出（很多断言写在循环里），所以由
 *       tools/doc-counts.json 记下上一次 `npm run verify` 的真实输出，
 *       文档必须与它一致；跑一次 `npm run docs:sync` 可以把这份记录刷新。
 *   三、已经被推翻的旧说法
 *       例如「超过 50 张只导前 50」「默认推荐」「9 个预设」「直发会把图1换成
 *       模型认的写法」——这些句子在文档里出现就是错的，除非同句写明了「过去」。
 *
 * 用法：
 *   node tools/check-docs.mjs            只检查（提交前钩子用这个）
 *   node tools/check-docs.mjs --sync     先跑一遍回归，把断言数写回 doc-counts.json
 *
 * 退出码 1 表示有文档与代码不一致；输出逐条给出 文件:行号 与实际值。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { __test } from '../index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const repoRoot = path.resolve(pluginRoot, '..')

// ---------------------------------------------------------------- 代码里的事实

const indexSource = readFileSync(path.join(pluginRoot, 'index.js'), 'utf8')
const clientSource = readFileSync(path.join(pluginRoot, 'client.js'), 'utf8')
const pkg = JSON.parse(readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'))

function grab(source, pattern, fallback) {
  const match = pattern.exec(source)
  return match ? match[1] : fallback
}

const facts = {
  version: pkg.version,
  favoritesLimit: Number(grab(indexSource, /const MAX_FAVORITES = (\d+)/, '0')),
  exportGroupSize: Number(grab(clientSource, /const PDF_GROUP_SIZE = (\d+)/, '0')),
  size34Sharp: grab(clientSource, /\{ id: '3:4'[^}]*sharp: '([^']+)'/, '').replace('x', '×'),
  defaultDensity: grab(clientSource, /const \[density, setDensity\] = React\.useState\('(\w+)'\)/, ''),
  // 2.0 起没有预设这一层；保留字段是为了让「0 个预设」这类说法也能被校验。
  presets: [],
  submitBudgetSeconds: Number(grab(indexSource, /submitBudgetMs \|\| (\d+)/, '0')) / 1000,
}

const problems = []
function bad(file, line, message) {
  problems.push(`${file}:${line} ${message}`)
}

// ---------------------------------------------------------------- 文档清单

/**
 * 参与检查的文档（相对于仓库根）。CHANGELOG 是历史记录，允许保留旧说法，
 * 所以它只参与版本号那一项检查。
 */
const DOCS = [
  'README.md',
  'dsh/README.md',
  'dsh/DESIGN.md',
  'dsh/VERIFICATION.md',
  'dsh/docs/DETAIL.md',
  'dsh/docs/PRODUCT-DESIGN.md',
]

function readDoc(relative) {
  try {
    return readFileSync(path.join(repoRoot, relative), 'utf8').split(/\r?\n/)
  } catch {
    return null
  }
}

const docs = new Map()
for (const relative of DOCS) {
  const lines = readDoc(relative)
  if (lines) docs.set(relative, lines)
}

/** 逐行扫，回调拿到 (relative, 行号, 这一行)。 */
function eachLine(callback) {
  for (const [relative, lines] of docs) {
    lines.forEach((line, index) => callback(relative, index + 1, line))
  }
}

/** 历史叙述在这几种句子里可以保留旧说法。 */
const PAST_TENSE = /过去|曾经|早期|早先|原来|原先|旧版|已撤|撤掉|不再|改前|以前|历史|当时|另有一轮|这一节记录|1\.\d\.\d/

// ---------------------------------------------------------------- 一、代码常量

eachLine((file, line, text) => {
  // 常用提示词的上限
  if (text.includes('常用提示词')) {
    for (const match of text.matchAll(/(?:最多|上限)\s*(\d+)\s*条/g)) {
      if (Number(match[1]) !== facts.favoritesLimit) {
        bad(file, line, `常用提示词上限写成 ${match[1]} 条，代码是 ${facts.favoritesLimit} 条`)
      }
    }
  }

  // 导出的每组张数
  for (const match of text.matchAll(/每\s*(\d+)\s*张(?:一份|一组|切)/g)) {
    if (Number(match[1]) !== facts.exportGroupSize) {
      bad(file, line, `导出每组写成 ${match[1]} 张，代码是 ${facts.exportGroupSize} 张`)
    }
  }
  if (/只导前\s*\d+\s*张/.test(text)) {
    bad(file, line, '写着「只导前 N 张」，实现是每 50 张切一份、全部导出')
  }

  // 3:4 的高清档
  if (/^\|\s*3:4\s*\|/.test(text)) {
    const cells = text.split('|').map((cell) => cell.trim())
    const sharp = (cells[cells.length - 2] || '').replace(/\*/g, '')
    if (!sharp.includes(facts.size34Sharp)) {
      bad(file, line, `3:4 高清档写成「${sharp}」，代码是 ${facts.size34Sharp}`)
    }
  }
  for (const match of text.matchAll(/(\d+)×(\d+)/g)) {
    if (`${match[1]}×${match[2]}` === '1152×1536' && !PAST_TENSE.test(text)) {
      bad(file, line, '写着旧的 3:4 高清档 1152×1536（代码已是 1440×1920）')
    }
  }

  // 默认清晰度
  if (/默认.{0,6}「?推荐」?/.test(text) && !PAST_TENSE.test(text)) {
    bad(file, line, '写着默认「推荐」，实现默认是「高清」')
  }

  // 已撤掉的预设名（换背景里仍有一个「证件照用的纯色底」选项，所以只认整词列举）
  for (const gone of ['换发型', '微调表情', '换光线']) {
    if (text.includes(gone) && !PAST_TENSE.test(text)) {
      bad(file, line, `提到了已经不存在的处理方式「${gone}」`)
    }
  }
  if (/9\s*个预设|九个预设/.test(text) && !PAST_TENSE.test(text)) {
    bad(file, line, `写着 9 个预设，代码是 ${facts.presets.length} 个`)
  }

  // 直发的旧说法
  if (text.includes('换成模型认的写法')) {
    bad(file, line, '写着直发会把编号换成模型写法，实现是原样发送、一个字都不改')
  }
})

// 默认清晰度：设计文档与用户手册必须写明现在默认高清
for (const file of ['dsh/DESIGN.md', 'dsh/docs/DETAIL.md']) {
  const lines = docs.get(file) || []
  const said = lines.some((line) => /默认[^\n]{0,6}高清/.test(line))
  if (!said) bad(file, 1, '没有写明默认清晰度是「高清」')
}

// ---------------------------------------------------------------- 二、断言数

const countsPath = path.join(here, 'doc-counts.json')
let counts = null
try {
  counts = JSON.parse(readFileSync(countsPath, 'utf8'))
} catch {
  problems.push('tools/doc-counts.json 读不到或不是合法 JSON（跑一次 npm run docs:sync 生成）')
}

if (counts) {
  const total = Object.values(counts.scripts).reduce((sum, value) => sum + value, 0)
  if (counts.total !== total) {
    problems.push(
      `tools/doc-counts.json 自己对不上：total 写 ${counts.total}，七支脚本加起来是 ${total}`,
    )
  }

  // 只认文档里真的在「报数」的三种写法，免得把散文里的数字误判成断言数：
  //   ① 结构表：| `tools/check-xxx.mjs` | 418 项…
  //   ② 命令注释：npm run test:host    # 177 项…
  //   ③ 现役总数：现在一条命令跑 1156 项
  // 数字前面那半句「回归脚本」两种写法都认：「回归脚本：284 项」与「回归脚本 284 项」。
  // 冒号与空格可有可无，只认带冒号的那种会让后一种写法整行躲过检查——
  // 264 当初就是这么漏过去的（README 的结构表写的是「回归脚本 264 项：…」）。
  // 反引号用 \u0060 写，避免这段正则被脚本自身的引号层级带偏。
  const COUNT = '(?:回归脚本\\s*[：:]?\\s*)?(\\d+)\\s*项'
  const scriptRow = (script) =>
    new RegExp('\\u0060tools/' + script + '\\u0060[^\\n]*?\\|\\s*' + COUNT)
  const rows = [
    [scriptRow('check-glow\\.mjs'), 'glow', 'check-glow.mjs'],
    [scriptRow('check-host-guards\\.mjs'), 'host', 'check-host-guards.mjs'],
    [scriptRow('check-client-rules\\.mjs'), 'client', 'check-client-rules.mjs'],
    [scriptRow('check-edit-verbatim\\.mjs'), 'verbatim', 'check-edit-verbatim.mjs'],
    [scriptRow('check-recovery\\.mjs'), 'recovery', 'check-recovery.mjs'],
    [scriptRow('check-notice-run\\.mjs'), 'noticeRun', 'check-notice-run.mjs'],
    [scriptRow('check-client-gallery\\.mjs'), 'gallery', 'check-client-gallery.mjs'],
    [scriptRow('check-notice\\.mjs'), 'notice', 'check-notice.mjs'],
    [/npm run test:host[^\n]*#\s*(\d+)\s*项/, 'host', 'test:host'],
    [/npm run test:client[^\n]*#\s*(\d+)\s*项/, 'client', 'test:client'],
    [/npm run test(?![:\w])[^\n]*#\s*(?:回归脚本\s*[：:]?\s*)?(\d+)\s*项/, 'glow', 'test'],
  ]

  eachLine((file, line, text) => {
    for (const [pattern, key, label] of rows) {
      const match = pattern.exec(text)
      if (!match) continue
      const said = Number(match[1])
      if (said !== counts.scripts[key]) {
        bad(file, line, `${label} 写成 ${said} 项，最近一次实跑是 ${counts.scripts[key]} 项`)
      }
    }
    // 总数只在「现役口径」的句子里成立；验证记录里的历史小节允许写当时的数字。
    // `npm run verify` 那行的「全部回归脚本，1156 项」也算现役口径，单独认。
    const verifyLine = /npm run verify[^\n]*回归脚本[^\n]*?(\d+)\s*项/.exec(text)
    if (verifyLine && Number(verifyLine[1]) !== counts.total) {
      bad(file, line, `verify 的总数写成 ${verifyLine[1]} 项，最近一次实跑合计 ${counts.total} 项`)
    }
    if (!/现在|现役|当前/.test(text)) return
    for (const match of text.matchAll(/(?:总数|合计|一条命令跑|现在.*?跑)[^\d\n]{0,8}(\d+)\s*项/g)) {
      if (Number(match[1]) !== counts.total) {
        bad(file, line, `总数写成 ${match[1]} 项，最近一次实跑合计 ${counts.total} 项`)
      }
    }
  })

  // 两种「报数」写法上面的 rows 认不到：结构表把八支脚本塞进一格（脚本名后紧跟数字、
  // 没有竖线），以及现役分工表的行首不带 tools/ 前缀。2026-12-08 就是这两种写法让
  // 三处「32 项」躲过了检查（应为 33），所以单独补两支专门的扫描。
  const SCRIPT_KEYS = {
    'check-glow.mjs': 'glow',
    'check-host-guards.mjs': 'host',
    'check-client-rules.mjs': 'client',
    'check-client-gallery.mjs': 'gallery',
    'check-edit-verbatim.mjs': 'verbatim',
    'check-recovery.mjs': 'recovery',
    'check-notice.mjs': 'notice',
    'check-notice-run.mjs': 'noticeRun',
  }
  const saidAs = (file, line, script, said) => {
    const key = SCRIPT_KEYS[script]
    if (!key) return
    if (Number(said) !== counts.scripts[key]) {
      bad(file, line, `${script} 写成 ${said} 项，最近一次实跑是 ${counts.scripts[key]} 项`)
    }
  }
  for (const file of ['dsh/DESIGN.md', 'dsh/VERIFICATION.md']) {
    const lines = docs.get(file) || []
    lines.forEach((text, index) => {
      for (const match of text.matchAll(
        /\u0060(?:node\s+)?tools\/(check-[a-z-]+\.mjs)\u0060\s*(?:回归脚本\s*[：:]?\s*)?(\d+)\s*项/g,
      )) {
        saidAs(file, index + 1, match[1], match[2])
      }
      // 「通知结构 / 通知行为」合成一格写成 18 / 26，按顺序对两支脚本。
      if (text.includes('check-notice.mjs') && text.includes('check-notice-run.mjs')) {
        const pair = /\|\s*(\d+)\s*\/\s*(\d+)\s*\|/.exec(text)
        if (pair) {
          saidAs(file, index + 1, 'check-notice.mjs', pair[1])
          saidAs(file, index + 1, 'check-notice-run.mjs', pair[2])
        }
      }
      for (const match of text.matchAll(
        /\u0060(check-[a-z-]+\.mjs)\u0060[^|]{0,12}\|\s*(\d{1,4})\s*\|/g,
      )) {
        if (match[1].startsWith('check-notice')) continue
        saidAs(file, index + 1, match[1], match[2])
      }
    })
  }
}
// ---------------------------------------------------------------- 三、版本

const changelog = (readDoc('CHANGELOG.md') || []).join('\n')
const topHeading = /^### (\d+\.\d+\.\d+)/m.exec(changelog)
if (!topHeading) {
  problems.push('CHANGELOG.md 顶部没有 `### x.y.z` 形式的版本标题')
} else if (topHeading[1] !== facts.version) {
  problems.push(
    `CHANGELOG 顶部是 ${topHeading[1]}，package.json 是 ${facts.version}（升版号后忘了补条目？）`,
  )
}

// ---------------------------------------------------------------- --sync：刷新断言数

if (process.argv.includes('--sync')) {
  const scripts = {
    glow: ['check-glow.mjs'],
    host: ['check-host-guards.mjs'],
    client: ['check-client-rules.mjs'],
    gallery: ['check-client-gallery.mjs'],
    verbatim: ['check-edit-verbatim.mjs'],
    recovery: ['check-recovery.mjs'],
    notice: ['check-notice.mjs'],
    noticeRun: ['check-notice-run.mjs'],
  }
  const fresh = {}
  for (const [key, [file]] of Object.entries(scripts)) {
    const output = execFileSync(process.execPath, [path.join(here, file)], {
      cwd: pluginRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const match = /(\d+)\s*项断言/.exec(output.split('\n').filter(Boolean).pop() || '')
    if (!match) throw new Error(`读不出 ${file} 的断言数：${output.slice(-200)}`)
    fresh[key] = Number(match[1])
  }
  const total = Object.values(fresh).reduce((sum, value) => sum + value, 0)
  writeFileSync(
    countsPath,
    `${JSON.stringify({ updated: new Date().toISOString().slice(0, 10), scripts: fresh, total }, null, 2)}\n`,
    'utf8',
  )
  console.log(`已刷新 tools/doc-counts.json：七支脚本合计 ${total} 项`)
}

// ---------------------------------------------------------------- 汇总

if (process.argv.includes('--sync')) process.exit(0)

if (problems.length > 0) {
  console.error(`\n文档与代码有 ${problems.length} 处对不上：`)
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error('\n改文档，或先跑 `npm run docs:sync` 刷新断言数再逐条对齐。')
  process.exit(1)
}

console.log(
  `文档一致性检查通过：7 份文档与代码一致（常用提示词 ${facts.favoritesLimit} 条、` +
    `导出每 ${facts.exportGroupSize} 张、3:4 高清 ${facts.size34Sharp}、` +
    `默认${facts.defaultDensity === 'sharp' ? '高清' : facts.defaultDensity}、` +
    `${facts.presets.length} 个预设、合计 ${counts ? counts.total : '?'} 项断言）`,
)
