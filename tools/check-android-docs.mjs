/**
 * Check that the Android docs still describe the Android code.
 *
 * The plugin half grew a `docs:check` because prose drifts quietly: a cap changed in code, a
 * size fixed in a table, and the design note keeps asserting the old number. The same drift
 * happens here — `android/DESIGN.md` and the Android section of the root `AGENTS.md` quote
 * counts, caps and sizes — so this checks the few facts those docs actually promise, and
 * fails loudly when they stop being true.
 *
 * Since 2.1 the product is two scenarios and 精修 is always 直发, so the checks that used to
 * guard five treatments and a PDF export are gone with them; what replaced them guards the
 * things that are true now.
 *
 * Deliberately narrow: only claims a reader could act on wrongly.
 *
 *   node tools/check-android-docs.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')
const ANDROID = path.join(ROOT, 'android')
const MAIN = path.join(ANDROID, 'app', 'src', 'main', 'kotlin', 'dev', 'haljk', 'glow')
const TEST = path.join(ANDROID, 'app', 'src', 'test', 'kotlin', 'dev', 'haljk', 'glow')

const design = fs.readFileSync(path.join(ANDROID, 'DESIGN.md'), 'utf8')
// The Android numbers live in the Android section of the one repository guide.
const agents = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8')

function read(file) {
  return fs.readFileSync(file, 'utf8')
}

function kotlinFiles(dir) {
  const found = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...kotlinFiles(full))
    else if (entry.name.endsWith('.kt')) found.push(full)
  }
  return found
}

let failed = 0
let checked = 0

function expect(name, condition, detail) {
  checked++
  if (condition) return
  failed++
  console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
}

// ---- code facts ----------------------------------------------------------

const mainFiles = kotlinFiles(MAIN)
const testFiles = kotlinFiles(TEST)
const mainLines = mainFiles.reduce((sum, file) => sum + read(file).replace(/\n$/, '').split('\n').length, 0)
const testLines = testFiles.reduce((sum, file) => sum + read(file).replace(/\n$/, '').split('\n').length, 0)
const testCount = testFiles.reduce(
  (sum, file) => sum + (read(file).match(/^\s*@Test\b/gm) ?? []).length,
  0,
)

const outputTable = read(path.join(MAIN, 'core', 'OutputTable.kt'))
const tableRows = [...outputTable.matchAll(/to OutputSize\(/g)].length

const settings = read(path.join(MAIN, 'data', 'Settings.kt'))
const favouriteCap = Number((settings.match(/const val MAX = (\d+)/) ?? [])[1] ?? -1)

const configExchange = read(path.join(MAIN, 'data', 'ConfigExchange.kt'))

const chips = read(path.join(MAIN, 'core', 'Chips.kt'))
const chipCounts = ['style', 'light', 'shot'].map((row) => {
  const match = new RegExp(`val ${row}: List<String> = listOf\\(([^)]*)\\)`).exec(chips)
  return match ? match[1].split(',').length : -1
})

const sizeFit = read(path.join(MAIN, 'core', 'SizeFit.kt'))
const defaultDensity = (sizeFit.match(/\?: (SHARP|NORMAL|FAST)/) ?? [])[1] ?? ''

const scenarios = read(path.join(MAIN, 'ui', 'GlowViewModel.kt'))
const scenarioCount = (scenarios.match(/^    (TEXT|RETOUCH|COMBINE)\("/gm) ?? []).length

// ---- what the docs promise ----------------------------------------------

expect('AGENTS quotes the real test count', agents.includes(`| 单元测试 | ${testCount} 例，`), `code has ${testCount}`)
expect(
  'AGENTS quotes the real file and line counts',
  agents.includes(`${mainFiles.length + testFiles.length} 个 Kotlin 文件、${mainLines + testLines} 行`) ||
    agents.includes(`（main ${mainFiles.length} / ${mainLines}`),
  `code has ${mainFiles.length + testFiles.length} files, ${mainLines + testLines} lines`,
)
expect('the code has exactly two scenarios', scenarioCount === 2, `found ${scenarioCount}`)
expect(
  'DESIGN documents the same two scenarios',
  design.includes('两个场景') && design.includes('写一句话出图') && design.includes('拿一张图精修'),
)
expect(
  'DESIGN says 精修 sends the wording as written',
  /精修.{0,20}直发/.test(design) && design.includes('图1'),
)
expect('the five treatments are gone', !fs.existsSync(path.join(MAIN, 'core', 'Preset.kt')))
expect('DESIGN shows the 3:4 sharp row as the table does', outputTable.includes('1440, 1920') && design.includes('1440×1920'))
expect('DESIGN states the real table size', design.includes('| 3:4 | 672×896 | 896×1216 | **1440×1920** |'))
expect('the table still has one row per ratio × quality', tableRows === 15, `found ${tableRows}`)
expect('the panel default is the tier the code defaults to', defaultDensity === 'SHARP' && /默认档是高清/.test(design))
expect('DESIGN states the real favourite cap', design.includes(`上限 ${favouriteCap} 条`) || design.includes(`上限 ${favouriteCap}`), `code has ${favouriteCap}`)
expect(
  'DESIGN states the three chip rows as the code has them',
  chipCounts.every((count) => count > 0) && design.includes(`${chipCounts.join(' / ')}`),
  `code has ${chipCounts.join(' / ')}`,
)
expect(
  'the config file is six settings, and DESIGN says six',
  !configExchange.includes('put("llmBaseUrl"') && /6 项|六项/.test(design),
)
expect(
  'the batch PDF export is gone, and so is its section',
  !fs.existsSync(path.join(MAIN, 'data', 'PdfExport.kt')) && !design.includes('批量导出 PDF'),
)
expect(
  'DESIGN documents the viewer thumbnail strip',
  design.includes('缩略图带') || design.includes('缩略图一排'),
)

// The device run is the delivery gate now, so the rule has to be findable and the script has
// to exist. A rule that only lives in a conversation is not a gate.
expect(
  'AGENTS names the device verification script',
  agents.includes('verify-android-device.ps1'),
)
expect(
  'DESIGN documents the device gate',
  design.includes('11.1 交付前的设备验收') && design.includes('verify-android-device.ps1'),
)
expect(
  'the device verification script exists',
  fs.existsSync(path.join(ROOT, 'tools', 'verify-android-device.ps1')),
)
// The vectors are the product rules; a stale Kotlin copy would silently test the old ones.
const vectors = JSON.parse(
  read(path.join(ANDROID, 'app', 'src', 'test', 'resources', 'conformance', 'vectors.json')),
)
const kotlinVectors = read(path.join(TEST, 'core', 'ConformanceVectors.kt'))
expect(
  'the Kotlin vectors were regenerated from the recorded JSON',
  kotlinVectors.includes(vectors.generatedAt),
  `kotlin copy records ${(kotlinVectors.match(/Recorded at ([^\n]+)/) ?? [])[1]}; JSON says ${vectors.generatedAt}`,
)

if (failed > 0) {
  console.error(`\n${failed} of ${checked} checks failed`)
  process.exit(1)
}
console.log(
  `android docs match the code: ${checked} checks (tests ${testCount}, scenarios ${scenarioCount}, ` +
    `favourites ${favouriteCap}, chips ${chipCounts.join('/')})`,
)
