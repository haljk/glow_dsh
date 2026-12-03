/**
 * Record conformance vectors straight from the shipped DSH host, offline.
 *
 * `make-conformance-vectors.js` records over HTTP and therefore needs the plugin to be
 * running. After the panel was rebuilt (5 treatments, a nine-part instruction, verbatim that
 * rewrites nothing) that HTTP server is not always up, so this script reads the same code
 * path the plugin uses: `dsh/index.js` exports its pure functions as `__test`, and the
 * host's own regression suite imports them the same way.
 *
 * Writes to `vectors.next.json` by default. Pass `--write` to replace `vectors.json`, then
 * run `node tools/emit-kotlin-vectors.js` to regenerate the Kotlin copy the unit tests read.
 * Replacing the file is a deliberate act: the Android port has to be changed to match it in
 * the same commit, or the suite goes red.
 *
 *   node tools/record-conformance.mjs            # draft, for diffing
 *   node tools/record-conformance.mjs --write    # replace the recorded gold standard
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { __test } from '../dsh/index.js'

const {
  ROLES,
  PRESETS,
  BG_CHOICES,
  LEGACY_PRESET_MAP,
  composeEditPrompt,
} = __test

/** `imageRatioLabel` in the panel takes "WxH" alone, so the arithmetic lives here. */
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

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT_DIR = path.join(HERE, '..', 'android', 'app', 'src', 'test', 'resources', 'conformance')
const OUT_FILE = path.join(OUT_DIR, process.argv.includes('--write') ? 'vectors.json' : 'vectors.next.json')

// ---------------------------------------------------------------------------
// Size fitting. client.js owns `fitSize`; this is the same arithmetic, kept in
// step with it by the fitting vectors themselves (both sides must agree).
// ---------------------------------------------------------------------------

function gcd(a, b) {
  return b ? gcd(b, a % b) : a
}

function snap(value) {
  return Math.max(256, Math.min(2048, Math.round(value / 32) * 32))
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
// Cases
// ---------------------------------------------------------------------------

const ref = (role) => ({ role })

const roles = ROLES.map((role) => role.id)
const roleName = (id) => (ROLES.find((role) => role.id === id) || { label: id }).label

const CASES = []
const add = (name, body) => CASES.push({ name, body })

// No treatment: the strictest form, one case per role so a role sentence cannot drift alone.
add('no-preset-subject-only', { note: '把头发染成亚麻色', refs: [ref('subject')] })
add('no-preset-no-note', { refs: [ref('subject')] })
add('no-preset-two-roles', { note: '把图1的人放到图2里', refs: [ref('subject'), ref('background')] })
for (const role of roles) {
  add(`no-preset-role-${role}`, { note: roleName(role), refs: [ref('subject'), ref(role)] })
}
add('no-preset-all-roles', { note: '合成', refs: roles.map((role) => ref(role)) })

// Every treatment, every variant, with and without the words that carry it.
for (const preset of PRESETS) {
  const variants = preset.variants ? Object.keys(preset.variants) : ['']
  for (const variant of variants) {
    const suffix = variant ? `-${variant}` : ''
    add(`${preset.id}${suffix}`, {
      presetId: preset.id,
      variant,
      note: '',
      refs: (preset.needs || []).map((role) => ref(role)),
    })
    add(`${preset.id}${suffix}-with-note`, {
      presetId: preset.id,
      variant,
      note: preset.focusPlaceholder ? '按我写的来' : '按这句来',
      refs: (preset.needs || []).map((role) => ref(role)),
    })
  }
  // The optional reference is what the treatment borrows from, when it takes one.
  if (preset.optional && preset.optional.length) {
    add(`${preset.id}-optional-ref`, {
      presetId: preset.id,
      note: '',
      refs: [...(preset.needs || []), ...preset.optional].map((role) => ref(role)),
    })
  }
}

// Everything a merge can leave out: the sentences that fill the gap.
add('missing-person', {
  note: '把他放进这个场景',
  refs: [ref('background')],
  missing: { person: '三十岁左右、短发的女性' },
})
add('missing-place', {
  note: '加一条街',
  refs: [ref('subject'), ref('scene')],
  missing: { place: '老城区的街道' },
})
add('missing-action', {
  note: '让他坐下',
  refs: [ref('subject'), ref('scene')],
  missing: { action: '坐在窗边' },
})

// Verbatim: nothing is added, rewritten or renumbered.
add('verbatim-plain', {
  verbatim: true,
  prompt: '把图1的人物放到图2的街道上，电影感，35mm，人物占画面三分之一',
  refs: [ref('subject'), ref('background')],
})
add('verbatim-keeps-省-作', {
  verbatim: true,
  prompt: '画面里不要出现地图，也不要出现示意图形',
  refs: [ref('subject')],
})

// Order is the submit order: the numbering follows the list.
add('order-flipped', { presetId: 'bg-replace', note: '', refs: [ref('background'), ref('subject')] })

// Legacy ids must keep working after the rebuild.
for (const legacy of Object.keys(LEGACY_PRESET_MAP || {})) {
  add(`legacy-${legacy}`, { presetId: legacy, note: '', refs: [ref('subject')] })
}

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

// Cases that must be refused. The status is what the panel shows, so it is recorded too.
const REJECTS = [
  ['no-refs', { note: 'x', refs: [] }],
  ['unknown-preset', { presetId: 'nope', refs: [ref('subject')] }],
  ['verbatim-empty', { verbatim: true, prompt: '   ', refs: [ref('subject')] }],
]

function status(error) {
  return Number(String(error && error.status ? error.status : error.message).slice(0, 3)) || 0
}

// ---------------------------------------------------------------------------

const compose = []
for (const testCase of CASES) {
  const result = composeEditPrompt(testCase.body)
  compose.push({
    name: testCase.name,
    input: testCase.body,
    expected: {
      prompt: result.prompt,
      presetId: result.presetId,
      variant: result.variant || '',
      references: result.references,
      roles: result.roles,
    },
  })
}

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

const rejects = []
for (const [name, body] of REJECTS) {
  try {
    composeEditPrompt(body)
    rejects.push({ name, input: body, expected: { rejected: false } })
  } catch (error) {
    rejects.push({ name, input: body, expected: { rejected: true, status: status(error) } })
  }
}

const payload = {
  generatedAt: new Date().toISOString(),
  source: 'recorded from dsh/index.js __test (offline)',
  note: 'The Android port must reproduce every expected value exactly.',
  treatments: PRESETS.map((preset) => preset.id),
  backgroundChoices: BG_CHOICES.map((choice) => choice.id),
  legacyPresets: Object.keys(LEGACY_PRESET_MAP || {}),
  compose,
  fitting,
  rejects,
}

fs.mkdirSync(OUT_DIR, { recursive: true })
fs.writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2) + '\n')
console.log(
  `wrote ${compose.length} compose + ${fitting.length} fitting + ${rejects.length} reject vectors ` +
    `to ${path.relative(process.cwd(), OUT_FILE)}`,
)
