#!/usr/bin/env node
/**
 * Installs the one hook this repository needs: a pre-commit check that the DSH
 * plugin's version moved forward together with the change.
 *
 * Git hooks live under `.git/hooks`, which git does not track, so every clone
 * (and every new machine) has to run this once. The hook itself is three lines
 * and only calls `tools/check-version.mjs`, so there is one place to fix if the
 * rule ever changes.
 *
 * Run from the repository root:  npm run hooks:install  (inside dsh/)
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, chmodSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const hooksDir = path.join(root, '.git', 'hooks')
const hookFile = path.join(hooksDir, 'pre-commit')

if (!existsSync(path.join(root, '.git'))) {
  console.error('找不到 .git —— 请在仓库根目录下运行，或先确认这里就是 clone 出来的目录。')
  process.exit(1)
}

const script = [
  '#!/bin/sh',
  '# Installed by tools/install-hooks.mjs — keeps the plugin version moving with every commit.',
  'node "$(git rev-parse --show-toplevel)/tools/check-version.mjs" --staged || exit 1',
  '',
].join('\n')

mkdirSync(hooksDir, { recursive: true })
writeFileSync(hookFile, script, 'utf8')
try {
  chmodSync(hookFile, 0o755)
} catch {
  /* Windows usually has no exec bit; git still runs the hook */
}

// Prove the hook path works right now rather than at the next commit.
let sample = ''
try {
  sample = execFileSync('node', [path.join(root, 'tools', 'check-version.mjs'), '--staged'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
} catch (err) {
  console.error('钩子已写入，但自检失败：')
  console.error(String(err.stdout || '') + String(err.stderr || ''))
  process.exit(1)
}

console.log('提交前钩子已安装：' + hookFile)
console.log('自检一次：' + sample)
console.log('以后凡改动 dsh/ 的提交，版本没升、或 CHANGELOG 没记，都会被拦下。')
console.log('确需跳过时：GLOW_SKIP_VERSION_CHECK=1（并在提交信息里写明原因）。')
