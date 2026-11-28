#!/usr/bin/env node
/**
 * The subject line rule, checked by the commit-msg hook: `范围: 结果`.
 *
 * A subject is how the change shows up in `git log` and in any release note
 * generated from it, so it has to say which half of the repository moved and
 * what is true after the change — not which files were touched.
 *
 * Git passes the message file as the first argument.
 */
import { readFileSync } from 'node:fs'

const file = process.argv[2]
if (!file) {
  console.error('用法：node tools/check-subject.mjs <commit-msg 文件路径>（由 commit-msg 钩子调用）')
  process.exit(1)
}

const lines = readFileSync(file, 'utf8')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))

const subject = lines[0] || ''

// Merge and revert subjects are written by git itself.
if (/^(Merge|Revert)\b/.test(subject)) process.exit(0)

const match = /^(dsh|android|repo): (\S.*)$/.exec(subject)

function fail(reason, hints = []) {
  console.error('')
  console.error('提交信息未通过：' + reason)
  console.error('  统一写成「范围: 结果」，范围只有 dsh / android / repo 三种。')
  console.error('  结果写「改完之后是什么样」，不写改了哪几行。')
  console.error('  例：dsh: keep the size a reused result was made with')
  console.error('      repo: check the plugin version before every commit')
  for (const hint of hints) console.error('  ' + hint)
  console.error('')
  process.exit(1)
}

if (!match) fail(`标题是「${subject || '（空）'}」，没有范围前缀`)
if (!match[2].trim()) fail('范围后面没有写结果')
if (subject.length > 100) fail(`标题 ${subject.length} 字符，太长了（上限 100）`)
if (/[.。;；,，]$/.test(match[2].trim())) fail('标题结尾不要加句号或分号')
