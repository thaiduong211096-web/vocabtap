#!/usr/bin/env node
import fs from 'fs'
import path from 'path'

function printHelp() {
  console.log(`Build a target dictionary pack through English pivot

Usage:
  node tools/build-pivot-pack.mjs --sourcePack dictionary-packs/zh-en.json --targetPack dictionary-packs/en-vi.json --out dictionary-packs/zh-vi-pivot.json --id zh-vi-pivot --label "Chinese - Vietnamese (Pivot)"

Options:
  --maxDefinitions 8       Max target definitions per source word.
  --keepEnglish true       Store source English definitions as definitionEn.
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

function normalizeEnglishKey(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/^to\s+/i, '')
    .replace(/^(a|an|the)\s+/i, '')
    .replace(/[^a-z0-9\- '\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitEnglishDefinitions(definition) {
  return unique(String(definition || '')
    .split(/;|,|\/|\bor\b|\band\b|・|、|，/i)
    .map(normalizeEnglishKey)
    .filter(v => v.length >= 2 && v.length <= 80)
    .filter(v => !/^(sth|sb|etc|one|someone|something)$/i.test(v)))
}

function buildTargetIndex(targetWords) {
  const index = new Map()
  for (const entry of targetWords) {
    const key = normalizeEnglishKey(entry.word)
    if (!key) continue
    const definitions = Array.isArray(entry.definitions) ? entry.definitions : []
    if (definitions.length === 0) continue
    if (!index.has(key)) index.set(key, [])
    index.set(key, unique([...index.get(key), ...definitions]))
  }
  return index
}

function findPivotDefinitions(sourceDefinitions, targetIndex, maxDefinitions) {
  const result = []
  const matchedKeys = []
  for (const definition of sourceDefinitions) {
    const keys = splitEnglishDefinitions(definition)
    for (const key of keys) {
      const defs = targetIndex.get(key)
      if (!defs) continue
      matchedKeys.push(key)
      for (const def of defs) {
        if (result.length >= maxDefinitions) break
        result.push(def)
      }
      if (result.length >= maxDefinitions) break
    }
    if (result.length >= maxDefinitions) break
  }
  return { definitions: unique(result).slice(0, maxDefinitions), matchedKeys: unique(matchedKeys) }
}

function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp()
    return
  }

  const sourcePackPath = getArg('sourcePack')
  const targetPackPath = getArg('targetPack')
  const out = getArg('out')
  const id = getArg('id')
  const label = getArg('label', id)
  const maxDefinitions = Number(getArg('maxDefinitions', '8'))
  const keepEnglish = getArg('keepEnglish', 'true') !== 'false'

  if (!sourcePackPath || !targetPackPath || !out || !id) fail('Missing required args. Use --help')
  if (!fs.existsSync(sourcePackPath)) fail(`Source pack not found: ${sourcePackPath}`)
  if (!fs.existsSync(targetPackPath)) fail(`Target pack not found: ${targetPackPath}`)

  const sourcePack = JSON.parse(fs.readFileSync(sourcePackPath, 'utf8'))
  const targetPack = JSON.parse(fs.readFileSync(targetPackPath, 'utf8'))
  const sourceWords = Array.isArray(sourcePack.words) ? sourcePack.words : []
  const targetWords = Array.isArray(targetPack.words) ? targetPack.words : []
  const targetIndex = buildTargetIndex(targetWords)
  const words = []
  let matched = 0

  for (const entry of sourceWords) {
    const sourceDefinitions = Array.isArray(entry.definitions) ? entry.definitions : []
    const pivot = findPivotDefinitions(sourceDefinitions, targetIndex, maxDefinitions)
    if (pivot.definitions.length === 0) continue
    matched++
    const outputEntry = {
      word: entry.word,
      definitions: pivot.definitions,
      translationSource: 'english-pivot',
    }
    if (entry.reading) outputEntry.reading = entry.reading
    if (entry.traditional) outputEntry.traditional = entry.traditional
    if (entry.partOfSpeech) outputEntry.partOfSpeech = entry.partOfSpeech
    if (entry.jlpt) outputEntry.jlpt = entry.jlpt
    if (entry.hsk) outputEntry.hsk = entry.hsk
    if (keepEnglish) outputEntry.definitionEn = unique(sourceDefinitions).join('; ')
    if (pivot.matchedKeys.length > 0) outputEntry.pivotKeys = pivot.matchedKeys.slice(0, 8)
    words.push(outputEntry)
  }

  const output = {
    meta: {
      id,
      label,
      sourceLang: sourcePack.meta?.sourceLang,
      targetLang: targetPack.meta?.targetLang,
      pivotLang: 'en',
      version: sourcePack.meta?.version || targetPack.meta?.version || new Date().toISOString().slice(0, 10),
      wordCount: words.length,
      sourceWordCount: sourceWords.length,
      matchedSourceWords: matched,
      generatedAt: new Date().toISOString(),
      format: 'vocabtap-dict-pack-v1',
      generatedFrom: [sourcePack.meta?.id || path.basename(sourcePackPath), targetPack.meta?.id || path.basename(targetPackPath)],
    },
    words,
  }

  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(output, null, 2), 'utf8')
  const pct = sourceWords.length ? ((words.length / sourceWords.length) * 100).toFixed(1) : '0.0'
  const sizeMB = (fs.statSync(out).size / 1024 / 1024).toFixed(1)
  console.log(`Created ${id}: ${words.length.toLocaleString()} / ${sourceWords.length.toLocaleString()} words (${pct}%, ${sizeMB} MB)`)
  console.log(out)
}

main()
