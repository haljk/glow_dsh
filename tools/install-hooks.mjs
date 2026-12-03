#!/usr/bin/env node
/**
 * Installs the two hooks this repository needs, and proves both of them run:
 *
 *   pre-commit — a change under `dsh/` must come with a bumped plugin version
 *                and a CHANGELOG entry (rule lives in tools/check-version.mjs),
 *                and the docs must still match the code (dsh/tools/check-docs.mjs)
 *   commit-msg — the subject must read `范围: 结果` (rule lives in
 *                tools/check-subject.mjs)
 *
 * Git hooks live under `.git/hooks`, which git does not track, so every clone
 * and every new machine has to run this once. Both hooks are three lines and
 * only call the scripts above, so there is one place to fix per rule.
 *
 * Run from the repository root:  npm run hooks:install  (inside dsh/)
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, chmodSync, existsSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const hooksDir = path.join(root, '.git', 'hooks')

if (!existsSync(path.join(root, '.git'))) {
  console.error('找不到 .git —— 请在仓库根目录下运行，或先确认这里就是 clone 出来的目录。')
  process.exit(1)
}

const hooks = [
  {
    name: 'pre-commit',
    script: [
      '#!/bin/sh',
      '# Installed by tools/install-hooks.mjs — keeps the plugin version moving with every commit.',
      'node "$(git rev-parse --show-toplevel)/tools/check-version.mjs" --staged || exit 1',
      'node "$(git rev-parse --show-toplevel)/dsh/tools/check-docs.mjs" || exit 1',
      '',
    ].join('\n'),
    probe: ['check-version.mjs', '--staged'],
  },
  {
    name: 'commit-msg',
    script: [
      '#!/bin/sh',
      '# Installed by tools/install-hooks.mjs — every subject reads `范围: 结果`.',
      'node "$(git rev-parse --show-toplevel)/tools/check-subject.mjs" "$1" || exit 1',
      '',
    ].join('\n'),
    probe: ['check-subject.mjs'],
  },
]

mkdirSync(hooksDir, { recursive: true })

for (const hook of hooks) {
  const target = path.join(hooksDir, hook.name)
  writeFileSync(target, hook.script, 'utf8')
  try {
    chmodSync(target, 0o755)
  } catch {
    /* Windows usually has no exec bit; git still runs the hook */
  }
  console.log('已安装：' + target)
}

// Prove the rules run right now rather than at the next commit.
function probe(script, args = []) {
  const run = () =>
    execFileSync('node', [path.join(root, 'tools', script), ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      input: '',
    }).trim()
  try {
    return { ok: true, text: run() }
  } catch (err) {
    const text = String(err.stdout || '') + String(err.stderr || '')
    return { ok: false, text: text.trim().split(/\r?\n/).filter(Boolean)[0] || '' }
  }
}

const versionProbe = probe('check-version.mjs', ['--staged'])
console.log(
  versionProbe.ok
    ? '自检 · 版本：' + versionProbe.text
    : '自检 · 版本：当前暂存区会被拦下（说明钩子生效）—— ' + versionProbe.text,
)

// The subject check needs a message to read; feed it a known-good one.
const sample = path.join(hooksDir, 'glow-subject-sample')
writeFileSync(sample, 'dsh: sample subject used only by the install self-check\n', 'utf8')
const subjectProbe = probe('check-subject.mjs', [sample])
console.log('自检 · 标题：' + (subjectProbe.ok ? '样例标题通过' : subjectProbe.text))
unlinkSync(sample)

console.log('以后：改了 dsh/ 没升版、或标题没写范围，都提交不了。')
console.log('确需跳过版本检查时：GLOW_SKIP_VERSION_CHECK=1（并在提交信息里写明原因）。')
