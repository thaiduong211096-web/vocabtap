#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'

function printHelp() {
  console.log(`Normalize dictionary sources to VocabTap dictionary pack JSON

Usage:
  node tools/normalize-dictionary-pack.mjs --type app-json --input dictionary.json --out dictionary-packs/ja-vi.json --id ja-vi --sourceLang ja --targetLang vi
  node tools/normalize-dictionary-pack.mjs --type yomichan --input data/raw/JMdict_english --out dictionary-packs/ja-en.json --id ja-en --sourceLang ja --targetLang en
  node tools/normalize-dictionary-pack.mjs --type cedict --input "d:/Từ điển/cedict_ts.u8" --out dictionary-packs/zh-en.json --id zh-en --sourceLang zh --targetLang en
  node tools/normalize-dictionary-pack.mjs --type kedict --input data/raw/cc-kedict-master/kedict.yml --out dictionary-packs/ko-en.json --id ko-en --sourceLang ko --targetLang en
  node tools/normalize-dictionary-pack.mjs --type stardict --input "d:/Từ điển/stardict_en_vi/en_vi.ifo" --out dictionary-packs/en-vi.json --id en-vi --sourceLang en --targetLang vi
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

function unique(items) {
  return [...new Set(items.map(v => String(v || '').trim()).filter(Boolean))]
}

function cleanText(text) {
  return String(text || '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitDefinitions(text) {
  return unique(String(text || '')
    .split(/;|\n/)
    .map(v => cleanText(v).replace(/^[-•]\s*/, '').trim())
    .filter(v => !/^@/.test(v))
    .filter(v => !/^\* /.test(v))
    .filter(v => !/^=/.test(v))
    .filter(v => !/^!/.test(v)))
}

function extractStructuredText(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(extractStructuredText).filter(Boolean).join(' ')
  if (value && typeof value === 'object') {
    if (typeof value.content === 'string') return value.content
    if (Array.isArray(value.content)) return extractStructuredText(value.content)
    if (value.content && typeof value.content === 'object') return extractStructuredText(value.content)
  }
  return ''
}

function mergeEntries(entries) {
  const byWord = new Map()
  for (const entry of entries) {
    const word = cleanText(entry.word)
    if (!word) continue
    const definitions = unique(entry.definitions || [])
    if (definitions.length === 0) continue
    const current = byWord.get(word)
    if (!current) {
      byWord.set(word, {
        ...entry,
        word,
        definitions,
      })
      continue
    }
    current.definitions = unique([...current.definitions, ...definitions])
    if (!current.reading && entry.reading) current.reading = entry.reading
    if (!current.traditional && entry.traditional) current.traditional = entry.traditional
    if (!current.partOfSpeech && entry.partOfSpeech) current.partOfSpeech = entry.partOfSpeech
    if (!current.jlpt && entry.jlpt) current.jlpt = entry.jlpt
    if (!current.hsk && entry.hsk) current.hsk = entry.hsk
  }
  return [...byWord.values()].sort((a, b) => a.word.localeCompare(b.word))
}

function normalizeAppJson(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw.words) ? raw.words : []
  return arr.map(item => ({
    word: item.word,
    reading: item.reading || undefined,
    definitions: Array.isArray(item.definitions)
      ? item.definitions
      : splitDefinitions(item.definition || item.meaning_vi || item.meaning_en || item.meaning || ''),
    jlpt: item.jlpt || undefined,
    partOfSpeech: item.partOfSpeech || item.type || undefined,
  }))
}

function normalizeYomichan(dir) {
  const files = fs.readdirSync(dir)
    .filter(name => /^term_bank_\d+\.json$/i.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0))
  const entries = []
  for (const file of files) {
    const rows = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
    for (const row of rows) {
      if (!Array.isArray(row)) continue
      const word = row[0]
      const reading = row[1]
      const partOfSpeech = row[2]
      const rawDefs = Array.isArray(row[5]) ? row[5] : []
      const definitions = rawDefs.flatMap(def => splitDefinitions(extractStructuredText(def)))
      entries.push({ word, reading: reading && reading !== word ? reading : undefined, definitions, partOfSpeech })
    }
  }
  return entries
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
      if ('ioüu'.includes(body[i])) { markIndex = i; break }
    }
  }
  if (markIndex === -1) return body
  const marked = toneMarks[body[markIndex]]?.[tone - 1]
  return marked ? body.slice(0, markIndex) + marked + body.slice(markIndex + 1) : body
}

function convertPinyin(raw) {
  return String(raw || '').split(/\s+/).filter(Boolean).map(convertPinyinSyllable).join(' ')
}

function normalizeCedict(file) {
  const lineRe = /^(\S+)\s+(\S+)\s+\[([^\]]+)]\s+\/(.+)\/\s*$/
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).flatMap(line => {
    if (!line || line.startsWith('#')) return []
    const match = line.match(lineRe)
    if (!match) return []
    return [{
      word: match[2],
      traditional: match[1],
      reading: convertPinyin(match[3]),
      definitions: unique(match[4].split('/').map(cleanText)),
    }]
  })
}

function normalizeKedict(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  const entries = []
  let current = null
  let inDefs = false
  for (const line of lines) {
    const word = line.match(/^- word:\s*(.+)$/)
    if (word) {
      if (current) entries.push(current)
      current = { word: cleanYamlScalar(word[1]), definitions: [] }
      inDefs = false
      continue
    }
    if (!current) continue
    const romaja = line.match(/^\s*romaja:\s*(.+)$/)
    if (romaja) current.reading = cleanYamlScalar(romaja[1])
    const pos = line.match(/^\s*pos:\s*(.+)$/)
    if (pos) current.partOfSpeech = cleanYamlScalar(pos[1])
    if (/^\s*defs:\s*$/.test(line)) { inDefs = true; continue }
    const def = line.match(/^\s*- def:\s*(.+)$/)
    if (inDefs && def) current.definitions.push(cleanYamlScalar(def[1]).replace(/^:\s*/, ''))
  }
  if (current) entries.push(current)
  return entries
}

function cleanYamlScalar(value) {
  return cleanText(String(value || '').replace(/^['"]|['"]$/g, ''))
}

function readNullTerminated(buffer, offset) {
  let end = offset
  while (end < buffer.length && buffer[end] !== 0) end++
  return { value: buffer.slice(offset, end).toString('utf8'), next: end + 1 }
}

function parseIdx(idxBuffer) {
  const rows = []
  let offset = 0
  while (offset < idxBuffer.length) {
    const word = readNullTerminated(idxBuffer, offset)
    if (!word.value) break
    offset = word.next
    if (offset + 8 > idxBuffer.length) break
    rows.push({ word: word.value, offset: idxBuffer.readUInt32BE(offset), size: idxBuffer.readUInt32BE(offset + 4) })
    offset += 8
  }
  return rows
}

function normalizeStardict(ifoFile) {
  const parsed = path.parse(ifoFile)
  const basePath = path.join(parsed.dir, parsed.name)
  const idxFile = `${basePath}.idx`
  const dictFile = fs.existsSync(`${basePath}.dict`) ? `${basePath}.dict` : `${basePath}.dict.dz`
  if (!fs.existsSync(idxFile)) fail(`Missing index file: ${idxFile}`)
  if (!fs.existsSync(dictFile)) fail(`Missing dict file: ${basePath}.dict or ${basePath}.dict.dz`)
  const dictBuffer = dictFile.endsWith('.dz') ? zlib.gunzipSync(fs.readFileSync(dictFile)) : fs.readFileSync(dictFile)
  return parseIdx(fs.readFileSync(idxFile)).map(row => ({
    word: row.word,
    definitions: splitDefinitions(dictBuffer.slice(row.offset, row.offset + row.size).toString('utf8')),
  }))
}

function normalize(type, input) {
  if (type === 'app-json') return normalizeAppJson(input)
  if (type === 'yomichan') return normalizeYomichan(input)
  if (type === 'cedict') return normalizeCedict(input)
  if (type === 'kedict') return normalizeKedict(input)
  if (type === 'stardict') return normalizeStardict(input)
  fail(`Unsupported --type: ${type}`)
}

function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) { printHelp(); return }
  const type = getArg('type')
  const input = getArg('input')
  const out = getArg('out')
  const id = getArg('id')
  const sourceLang = getArg('sourceLang')
  const targetLang = getArg('targetLang')
  const label = getArg('label', id)
  const version = getArg('version', new Date().toISOString().slice(0, 10))
  if (!type || !input || !out || !id || !sourceLang || !targetLang) fail('Missing required args. Use --help')
  if (!fs.existsSync(input)) fail(`Input not found: ${input}`)

  const words = mergeEntries(normalize(type, input))
  const pack = {
    meta: {
      id,
      label,
      sourceLang,
      targetLang,
      version,
      wordCount: words.length,
      generatedAt: new Date().toISOString(),
      format: 'vocabtap-dict-pack-v1',
    },
    words,
  }
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(pack, null, 2), 'utf8')
  const sizeMB = (fs.statSync(out).size / 1024 / 1024).toFixed(1)
  console.log(`Created ${id}: ${words.length.toLocaleString()} words (${sizeMB} MB)`)
  console.log(out)
}

main()
