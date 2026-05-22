#!/usr/bin/env node
import fs from 'fs'
import path from 'path'

function getArg(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  return process.argv[index + 1] ?? fallback
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

function isNoisyWord(value) {
  const word = String(value || '').trim()
  if (!word) return true
  if (/^['`]/.test(word)) return true
  if (/[ʃʒŋɔæəɜɪʊθðː]/.test(word)) return true
  if (/^[?？]+$/.test(word)) return true
  if (/^[a-z]+[0-9]+$/i.test(word)) return true
  return false
}

function main() {
  const input = getArg('input')
  const out = getArg('out')
  if (!input || !out) fail('Usage: node tools/filter-noisy-dict-pack.mjs --input dictionary-packs/vi-en.json --out dictionary-packs/vi-en-clean.json')
  if (!fs.existsSync(input)) fail(`Input not found: ${input}`)

  const pack = JSON.parse(fs.readFileSync(input, 'utf8'))
  const words = Array.isArray(pack.words) ? pack.words : []
  const cleanWords = words.filter(entry => !isNoisyWord(entry.word))
  const removedWords = words.filter(entry => isNoisyWord(entry.word))
  const cleanMeta = {
    ...(pack.meta || {}),
    id: `${pack.meta?.id || path.basename(input, '.json')}-clean`,
    label: `${pack.meta?.label || pack.meta?.id || path.basename(input, '.json')} (clean)`,
    wordCount: cleanWords.length,
    generatedAt: new Date().toISOString(),
    cleanedFrom: pack.meta?.id || path.basename(input),
    removedNoisyEntries: removedWords.length,
  }

  const output = {
    meta: cleanMeta,
    words: cleanWords,
  }

  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(output, null, 2), 'utf8')
  const percent = words.length ? ((removedWords.length / words.length) * 100).toFixed(2) : '0.00'
  console.log(`Created ${out}`)
  console.log(`Removed ${removedWords.length.toLocaleString()} / ${words.length.toLocaleString()} noisy entries (${percent}%)`)
  if (removedWords.length > 0) console.log(`Sample: ${removedWords.slice(0, 12).map(entry => entry.word).join(', ')}`)
}

main()
