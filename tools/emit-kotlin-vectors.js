/**
 * Emit the recorded conformance vectors as a Kotlin source file.
 *
 * The JSON copy stays for humans; the Kotlin copy exists so the Android unit
 * tests need no JSON parser and no Android runtime — they run on a plain JVM.
 *
 * Shape since 2.0: `edit` (a prompt that must come out unchanged), `text` (the five-box
 * template), `fitting` (size arithmetic) and `rejects` (the guards that are left).
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const jsonPath = path.join(HERE, '..', 'android', 'app', 'src', 'test', 'resources', 'conformance', 'vectors.json')
const outPath = path.join(
  HERE, '..', 'android', 'app', 'src', 'test', 'kotlin', 'dev', 'haljk', 'glow', 'core', 'ConformanceVectors.kt',
)

const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))

/** Kotlin raw string: safe for prompts, which contain no triple quotes. */
function raw(text) {
  const value = String(text ?? '')
  if (value.includes('"""')) throw new Error('prompt contains a triple quote')
  return `"""${value}"""`
}

const lines = []
lines.push('package dev.haljk.glow.core')
lines.push('')
lines.push('// GENERATED FILE — do not edit.')
lines.push('// Produced by tools/emit-kotlin-vectors.js from the recorded DSH implementation.')
lines.push(`// Recorded at ${data.generatedAt}`)
lines.push('//')
lines.push('// These are the product rules as the shipped Node version actually behaves.')
lines.push('// The Android port must reproduce every expected value exactly.')
lines.push('')
lines.push('internal object ConformanceVectors {')
lines.push('')
lines.push('    data class EditCase(')
lines.push('        val name: String,')
lines.push('        val prompt: String,')
lines.push('        val references: Int,')
lines.push('        val expected: String,')
lines.push('    )')
lines.push('')
lines.push('    val edit: List<EditCase> = listOf(')
for (const c of data.edit) {
  lines.push(
    `        EditCase("${c.name}", ${raw(c.prompt)}, ${c.references}, ${raw(c.expected)}),`,
  )
}
lines.push('    )')
lines.push('')
lines.push('    data class TextCase(')
lines.push('        val name: String,')
lines.push('        val size: String,')
lines.push('        val mood: String,')
lines.push('        val hero: String,')
lines.push('        val look: String,')
lines.push('        val scene: String,')
lines.push('        val text: String,')
lines.push('        val expected: String,')
lines.push('    )')
lines.push('')
lines.push('    val text: List<TextCase> = listOf(')
for (const c of data.text) {
  const t = c.template ?? {}
  lines.push(
    `        TextCase("${c.name}", "${c.size}", ${raw(t.mood ?? '')}, ${raw(t.hero ?? '')}, ` +
      `${raw(t.look ?? '')}, ${raw(t.scene ?? '')}, ${raw(t.text ?? '')}, ${raw(c.expected)}),`,
  )
}
lines.push('    )')
lines.push('')
lines.push('    data class FitCase(')
lines.push('        val name: String,')
lines.push('        val sourceWidth: Int,')
lines.push('        val sourceHeight: Int,')
lines.push('        val budget: Int,')
lines.push('        val expectedText: String,')
lines.push('        val expectedRatio: String,')
lines.push('        val expectedPixels: Int,')
lines.push('    )')
lines.push('')
lines.push('    val fitting: List<FitCase> = listOf(')
for (const f of data.fitting) {
  lines.push(
    `        FitCase("${f.name}", ${f.input.sourceWidth}, ${f.input.sourceHeight}, ${f.input.budget}, ` +
      `"${f.expected.text}", "${f.expected.ratio}", ${f.expected.pixels}),`,
  )
}
lines.push('    )')
lines.push('')
lines.push('    data class RejectCase(')
lines.push('        val name: String,')
lines.push('        val references: Int,')
lines.push('        val prompt: String,')
lines.push('        val rejected: Boolean,')
lines.push('        val status: Int,')
lines.push('    )')
lines.push('')
lines.push('    val rejects: List<RejectCase> = listOf(')
for (const r of data.rejects) {
  lines.push(
    `        RejectCase("${r.name}", ${r.refs}, ${raw(r.prompt)}, ${r.expected.rejected === true}, ${r.expected.status ?? 0}),`,
  )
}
lines.push('    )')
lines.push('}')
lines.push('')

fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, lines.join('\n'), 'utf8')
console.log(
  `emitted ${data.edit.length} edit, ${data.text.length} text, ${data.fitting.length} fitting, ${data.rejects.length} reject cases`,
)
console.log(outPath)
