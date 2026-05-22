#!/usr/bin/env node
import fs from 'fs'
import path from 'path'

function printHelp() {
  console.log(`Reverse a VocabTap dictionary pack

Usage:
  node tools/reverse-dictionary-pack.mjs --input dictionary-packs/ja-en.json --out dictionary-packs/en-ja.json --id en-ja --label "English - Japanese"

Notes:
  This is a fallback reverse index. It maps definition keywords/phrases back to source words.
`)
}

function getArg(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  return process.argv[index + 1] ?? fallback
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

function cleanText(value) {
  return String(value || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function unique(items) {
  return [...new Set(items.map(v => String(v || '').trim()).filter(Boolean))]
}

function splitDefinitionKeys(definition) {
  const text = cleanText(definition)
  if (!text) return []
  return unique(text
    .split(/;|,|\/|\bor\b|\band\b|・|、|，/i)
    .map(v => cleanText(v).replace(/^to\s+/i, '').trim())
    .filter(v => v.length >= 2 && v.length <= 80)
    .filter(v => !/^(a|an|the|one|sth|sb|etc)$/i.test(v)))
}

function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp()
    return
  }

  const input = getArg('input')
  const out = getArg('out')
  const id = getArg('id')
  const label = getArg('label', id)
  const maxDefinitions = Number(getArg('maxDefinitions', '20'))

  if (!input || !out || !id) fail('Missing required args. Use --help')
  if (!fs.existsSync(input)) fail(`Input not found: ${input}`)

  const pack = JSON.parse(fs.readFileSync(input, 'utf8'))
  const sourceMeta = pack.meta || {}
  const sourceWords = Array.isArray(pack.words) ? pack.words : []
  const index = new Map()

  for (const entry of sourceWords) {
    const word = String(entry.word || '').trim()
    if (!word) continue
    const reading = entry.reading ? String(entry.reading).trim() : ''
    const definitions = Array.isArray(entry.definitions) ? entry.definitions : []
    for (const definition of definitions) {
      for (const key of splitDefinitionKeys(definition)) {
        const bucket = index.get(key) || []
        if (bucket.length < maxDefinitions) {
          bucket.push(reading && reading !== word ? `${word} (${reading})` : word)
        }
        index.set(key, bucket)
      }
    }
  }

  const words = [...index.entries()]
    .map(([word, definitions]) => ({ word, definitions: unique(definitions) }))
    .filter(entry => entry.definitions.length > 0)
    .sort((a, b) => a.word.localeCompare(b.word))

  const output = {
    meta: {
      id,
      label,
      sourceLang: sourceMeta.targetLang,
      targetLang: sourceMeta.sourceLang,
      version: sourceMeta.version || new Date().toISOString().slice(0, 10),
      wordCount: words.length,
      generatedAt: new Date().toISOString(),
      format: 'vocabtap-dict-pack-v1',
      generatedFrom: sourceMeta.id || path.basename(input),
      reverseIndex: true,
    },
    words,
  }

  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(output, null, 2), 'utf8')
  const sizeMB = (fs.statSync(out).size / 1024 / 1024).toFixed(1)
  console.log(`Created ${id}: ${words.length.toLocaleString()} words (${sizeMB} MB)`)
  console.log(out)
}

main()
