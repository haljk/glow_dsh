#!/usr/bin/env node
/**
 * One rule, checked the same way every time: the DSH plugin carries its own
 * version, and any commit that touches `dsh/` has to move it forward — with a
 * matching line in the repository CHANGELOG.
 *
 * The Android half does not use this file: its version is derived from the
 * commit count by `tools/build-android.ps1`, so there is nothing to hand-edit.
 *
 * Used two ways:
 *   node tools/check-version.mjs            # look at everything not yet committed
 *   node tools/check-version.mjs --staged   # look at what git is about to commit
 *
 * Set GLOW_SKIP_VERSION_CHECK=1 to let one commit through without a bump. The
 * hook prints the same reminder so a skip is always a deliberate act.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const PKG = 'dsh/package.json'
const CHANGELOG = 'CHANGELOG.md'
const staged = process.argv.includes('--staged')

function git(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return ''
  }
}

function lines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function readVersion(raw) {
  try {
    return JSON.parse(raw).version || null
  } catch {
    return null
  }
}

function parts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''))
  return match ? match.slice(1).map(Number) : null
}

function compare(left, right) {
  const a = parts(left)
  const b = parts(right)
  if (!a || !b) return 0
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1
  }
  return 0
}

function fail(message, hints = []) {
  console.error('')
  console.error('版本检查未通过：' + message)
  for (const hint of hints) console.error('  ' + hint)
  console.error('')
  process.exit(1)
}

const pkgFile = path.join(root, PKG)
if (!existsSync(pkgFile)) fail('找不到 ' + PKG)

// In `--staged` mode read what git is about to commit, not what is on disk:
// a half-staged commit must not be able to pass by leaving the bump unstaged.
function fromIndex(file, fallbackFile) {
  if (staged) {
    const blob = git(['show', ':' + file])
    if (blob) return blob
  }
  return readFileSync(fallbackFile, 'utf8')
}

const current = readVersion(fromIndex(PKG, pkgFile))
if (!current) fail(PKG + ' 里读不到 version 字段')

const head = readVersion(git(['show', 'HEAD:' + PKG]))
const hasHistory = Boolean(head)

const changed = staged
  ? lines(git(['diff', '--cached', '--name-only']))
  : lines(git(['diff', 'HEAD', '--name-only']) + '\n' + git(['ls-files', '--others', '--exclude-standard']))

const touched = changed.filter((file) => file.startsWith('dsh/') && file !== PKG)
// A commit that only moves the version number is still a plugin change: it has
// to bring its CHANGELOG entry with it, or the record is empty.
const moved = changed.includes(PKG)

if (process.env.GLOW_SKIP_VERSION_CHECK === '1') {
  console.log(`版本检查已跳过（GLOW_SKIP_VERSION_CHECK=1）：插件版本 ${current}`)
  process.exit(0)
}

if (touched.length === 0 && !moved) {
  console.log(`版本检查通过：插件没有改动，版本保持 ${current}`)
  process.exit(0)
}

if (!hasHistory) {
  console.log(`版本检查通过：这是插件的首次提交，版本 ${current}`)
  process.exit(0)
}

if (compare(current, head) <= 0) {
  const where = touched.length > 0 ? `dsh/ 下有 ${touched.length} 处改动` : 'dsh/package.json 有改动'
  fail(`${where}，但版本号还是 ${current}`, [
    '把 ' + PKG + ' 的 version 往前升一位（修复 → 补丁位，新能力 → 次版本位，改契约 → 主版本位）',
    '并在 ' + CHANGELOG + ' 里补一条同名标题',
    '示例：' + touched.slice(0, 3).join('、') + (touched.length > 3 ? ' 等' : ''),
  ])
}

const changelogFile = path.join(root, CHANGELOG)
const changelogText = existsSync(changelogFile) ? fromIndex(CHANGELOG, changelogFile) : (staged ? git(['show', ':' + CHANGELOG]) : '')
const recorded = lines(changelogText).some((line) => line.startsWith('#') && line.includes(current))

if (!recorded) {
  fail(`版本升到了 ${current}，但 ${CHANGELOG} 里没有这一版的条目`, [
    '在 ' + CHANGELOG + ' 的「DSH 插件」一节加一个标题，写上 ' + current + ' 和今天日期',
    '标题里要带上完整版本号，检查就是按这个找的',
  ])
}

console.log(`版本检查通过：插件 ${head} → ${current}，改动 ${touched.length} 处，变更记录已就位`)
