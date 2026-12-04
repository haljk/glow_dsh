/**
 * Record conformance vectors straight from the shipped DSH host, offline.
 *
 * `make-conformance-vectors.js` records over HTTP and therefore needs the plugin to be
 * running. This reads the same code path the plugin uses: `dsh/index.js` exports its pure
 * functions as `__test`, and the host's own regression suite imports them the same way.
 *
 * 2.0/2.1 shrank the product to two scenarios, so the vectors shrank with it:
 *   edit  — 精修 never composes anything. One picture, one sentence, sent as written.
 *   text  — 文生图's five-box template, the only place that still assembles a prompt.
 *   fitting — unchanged; size snapping is arithmetic, not product policy.
 *   rejects — the guards that are left: no picture, more than one, no words.
 *
 * Writes `vectors.next.json` by default. `--write` replaces `vectors.json`; then run
 * `node tools/emit-kotlin-vectors.js` to regenerate the Kotlin copy the tests read.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { __test } from '../dsh/index.js'

const { composeEditPrompt, composeTextPrompt } = __test

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT_DIR = path.join(HERE, '..', 'android', 'app', 'src', 'test', 'resources', 'conformance')
const OUT_FILE = path.join(OUT_DIR, process.argv.includes('--write') ? 'vectors.json' : 'vectors.next.json')

// ---------------------------------------------------------------------------
// Size fitting. client.js owns `fitSize`; this is the same arithmetic.
// ---------------------------------------------------------------------------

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

function fitSize(sourceWidth, sourceHeight, budget, multiple, minEdge, maxEdge) {
  const clamp = (value) => Math.max(minEdge, Math.min(maxEdge, Math.round(value / multiple) * multiple))
  const aspect = sourceWidth / sourceHeight
  const width = clamp(Math.sqrt(budget * aspect))
  const height = clamp(width / aspect)
  const alternative = clamp(height * aspect)
  const relativeError = (a, b) => Math.abs(a - b) / b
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

// ---------------------------------------------------------------------------

const ref = (role = 'subject') => ({ role })

const EDIT_CASES = [
  { name: 'edit-plain', prompt: '把背景换成海边日落，其余不动' },
  { name: 'edit-keeps-figure-one', prompt: '把图1的人放到画面左边，右边留出街道' },
  { name: 'edit-keeps-map-words', prompt: '画面里不要出现地图与示意图' },
  { name: 'edit-trims-edges', prompt: '  去掉右下角的日期水印  ' },
  { name: 'edit-long-sentence', prompt: '把咖啡馆的暖光换成傍晚的自然光；桌上的杯子与人物都保持在原位，不要加人。' },
]

const TEXT_CASES = [
  { name: 'text-empty-template', size: '1024x1024', template: {} },
  {
    name: 'text-full',
    size: '1440x1920',
    template: {
      mood: '温暖',
      hero: '一位穿白衬衫的女性，正面朝向镜头',
      look: '短发，浅色毛衣，皮肤与衣料纹理自然',
      scene: '老城区咖啡馆靠窗位，午后侧光',
      text: '今日咖啡',
    },
  },
  {
    name: 'text-words-only',
    size: '1024x1024',
    template: { text: '阁楼' },
  },
  {
    name: 'text-style-only',
    size: '1536x1536',
    template: { mood: '高级' },
  },
  {
    name: 'text-odd-ratio',
    size: '1000x1000',
    template: { hero: '一只橘猫坐在窗台上', scene: '午后' },
  },
  {
    name: 'text-trailing-punctuation',
    size: '896x1216',
    template: { hero: '一位老人。', scene: '海边，风很大；' },
  },
]

const REJECTS = [
  { name: 'no-picture', refs: [], prompt: '把背景换成海边' },
  { name: 'two-pictures', refs: [ref(), ref()], prompt: '把两张合起来' },
  { name: 'empty-prompt', refs: [ref()], prompt: '   ' },
]

const SOURCES = [
  ['square-1024', 1024, 1024],
  ['landscape-16x9', 1920, 1080],
  ['landscape-3x2', 6000, 4000],
  ['classic-4x3', 4000, 3000],
  ['portrait-3x4', 3024, 4032],
  ['portrait-9x16', 1080, 1920],
  ['panorama-5x1', 4000, 800],
  ['tall-1x5', 800, 4000],
]

const DENSITIES = [
  ['fast', 640 * 640],
  ['normal', 1024 * 1024],
  ['sharp', 1440 * 1440],
]

function status(error) {
  return Number(String(error && error.status ? error.status : error.message).slice(0, 3)) || 0
}

// ---------------------------------------------------------------------------

const edit = EDIT_CASES.map((testCase) => {
  const result = composeEditPrompt({ refs: [ref()], prompt: testCase.prompt })
  return {
    name: testCase.name,
    prompt: testCase.prompt,
    references: result.references,
    expected: result.prompt,
  }
})

const text = TEXT_CASES.map((testCase) => ({
  name: testCase.name,
  size: testCase.size,
  template: testCase.template,
  expected: composeTextPrompt({ size: testCase.size, template: testCase.template }),
}))

const fitting = []
for (const [label, w, h] of SOURCES) {
  for (const [density, area] of DENSITIES) {
    fitting.push({
      name: `${label}-${density}`,
      input: { sourceWidth: w, sourceHeight: h, budget: area, multiple: 32, minEdge: 256, maxEdge: 2048 },
      expected: fitSize(w, h, area, 32, 256, 2048),
    })
  }
}

const rejects = REJECTS.map((testCase) => {
  try {
    composeEditPrompt({ refs: testCase.refs, prompt: testCase.prompt })
    return { name: testCase.name, refs: testCase.refs.length, prompt: testCase.prompt, expected: { rejected: false, status: 0 } }
  } catch (error) {
    return { name: testCase.name, refs: testCase.refs.length, prompt: testCase.prompt, expected: { rejected: true, status: status(error) } }
  }
})

const payload = {
  generatedAt: new Date().toISOString(),
  source: 'recorded from dsh/index.js __test (offline)',
  note: 'The Android port must reproduce every expected value exactly.',
  edit,
  text,
  fitting,
  rejects,
}

fs.mkdirSync(OUT_DIR, { recursive: true })
fs.writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2) + '\n')
console.log(
  `wrote ${edit.length} edit + ${text.length} text + ${fitting.length} fitting + ${rejects.length} reject vectors ` +
    `to ${path.relative(process.cwd(), OUT_FILE)}`,
)
