#!/usr/bin/env node
import fs from 'fs'
import path from 'path'

function printHelp() {
  console.log(`Merge CC-CEDICT pinyin into a VocabTap JSON dictionary

Usage:
  node tools/merge-cedict-pinyin.mjs --dict data/zh-vi.json --cedict D:/dict/cedict_ts.u8 --out data/zh-vi-pinyin.json

Options:
  --dict path.json        VocabTap JSON dictionary with { words: [{ word, definitions[] }] }.
  --cedict path.u8        CC-CEDICT file: Traditional Simplified [pin1 yin1] /definitions/.
  --out path.json         Output JSON path.
`)
}

function getArg(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  return process.argv[index + 1] ?? fallback
}

function hasArg(name) {
  return process.argv.includes(`--${name}`)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

const toneMarks = {
  a: ['ā', 'á', 'ǎ', 'à'],
  e: ['ē', 'é', 'ě', 'è'],
  i: ['ī', 'í', 'ǐ', 'ì'],
  o: ['ō', 'ó', 'ǒ', 'ò'],
  u: ['ū', 'ú', 'ǔ', 'ù'],
  ü: ['ǖ', 'ǘ', 'ǚ', 'ǜ'],
}

function convertPinyinSyllable(syllable) {
  const match = syllable.match(/^([a-zü:]+)([1-5])$/i)
  if (!match) return syllable.replace(/u:/gi, 'ü').replace(/v/gi, 'ü')
  let body = match[1].toLowerCase().replace(/u:/g, 'ü').replace(/v/g, 'ü')
  const tone = Number(match[2])
  if (tone === 5) return body

  let markIndex = -1
  if (body.includes('a')) markIndex = body.indexOf('a')
  else if (body.includes('e')) markIndex = body.indexOf('e')
  else if (body.includes('ou')) markIndex = body.indexOf('o')
  else {
    for (let i = body.length - 1; i >= 0; i--) {
      if ('ioüu'.includes(body[i])) {
        markIndex = i
        break
      }
    }
  }

  if (markIndex === -1) return body
  const char = body[markIndex]
  const marked = toneMarks[char]?.[tone - 1]
  if (!marked) return body
  return body.slice(0, markIndex) + marked + body.slice(markIndex + 1)
}

function convertPinyin(raw) {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map(convertPinyinSyllable)
    .join(' ')
}

function parseCedict(file) {
  const text = fs.readFileSync(file, 'utf8')
  const map = new Map()
  const lineRe = /^(\S+)\s+(\S+)\s+\[([^\]]+)]\s+\/(.+)\/\s*$/

  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    const match = line.match(lineRe)
    if (!match) continue
    const traditional = match[1]
    const simplified = match[2]
    const reading = convertPinyin(match[3])
    const entry = { traditional, simplified, reading }

    if (!map.has(simplified)) map.set(simplified, entry)
    if (!map.has(traditional)) map.set(traditional, entry)
  }

  return map
}

function main() {
  if (hasArg('help') || hasArg('h')) {
    printHelp()
    return
  }

  const dictFile = getArg('dict')
  const cedictFile = getArg('cedict')
  const outFile = getArg('out')

  if (!dictFile) fail('Missing --dict path')
  if (!cedictFile) fail('Missing --cedict path')
  if (!outFile) fail('Missing --out path')
  if (!fs.existsSync(dictFile)) fail(`File not found: ${dictFile}`)
  if (!fs.existsSync(cedictFile)) fail(`File not found: ${cedictFile}`)

  const dict = JSON.parse(fs.readFileSync(dictFile, 'utf8'))
  const words = Array.isArray(dict.words) ? dict.words : Array.isArray(dict) ? dict : []
  if (words.length === 0) fail('Dictionary has no words array')

  const cedict = parseCedict(cedictFile)
  let matched = 0

  const mergedWords = words.map((item) => {
    if (!item || typeof item !== 'object') return item
    const word = String(item.word ?? '').trim()
    const cedictEntry = cedict.get(word)
    if (!cedictEntry) return item
    matched++
    return {
      ...item,
      traditional: item.traditional || cedictEntry.traditional,
      reading: item.reading || cedictEntry.reading,
    }
  })

  const output = Array.isArray(dict)
    ? mergedWords
    : {
        ...dict,
        meta: {
          ...(dict.meta || {}),
          pinyinSource: 'cc-cedict',
          pinyinMatched: matched,
          pinyinMergedAt: new Date().toISOString(),
        },
        words: mergedWords,
      }

  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify(output, null, 2), 'utf8')
  const pct = ((matched / words.length) * 100).toFixed(1)
  const sizeMB = (fs.statSync(outFile).size / 1024 / 1024).toFixed(1)
  console.log(`Merged pinyin for ${matched.toLocaleString()} / ${words.length.toLocaleString()} words (${pct}%)`)
  console.log(`Output: ${outFile} (${sizeMB} MB)`)
}

main()
