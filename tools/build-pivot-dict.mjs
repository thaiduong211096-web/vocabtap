import fs from 'node:fs'
import path from 'node:path'

const args = parseArgs(process.argv.slice(2))

if (args.help || !args.source || (!args.pivot && !args.direct) || !args.out) {
  printHelp()
  process.exit(args.help ? 0 : 1)
}

const sourceType = args.sourceType ?? detectSourceType(args.source)
const pivotType = args.pivot ? (args.pivotType ?? detectPivotType(args.pivot)) : null
const directType = args.direct ? (args.directType ?? detectDirectType(args.direct)) : null
const reviewPath = args.review ?? args.out.replace(/\.json$/i, '') + '-review.csv'
const minConfidence = Number(args.minConfidence ?? '0.72')
const maxCandidates = Number(args.maxCandidates ?? '5')

if (!fs.existsSync(args.source)) fail(`Không tìm thấy source file: ${args.source}`)
if (args.pivot && !fs.existsSync(args.pivot)) fail(`Không tìm thấy pivot file: ${args.pivot}`)
if (args.direct && !fs.existsSync(args.direct)) fail(`Không tìm thấy direct file: ${args.direct}`)

console.log(`Source: ${args.source} (${sourceType})`)
if (args.direct) console.log(`Direct: ${args.direct} (${directType})`)
if (args.pivot) console.log(`Pivot:  ${args.pivot} (${pivotType})`)
console.log(`Out:    ${args.out}`)
console.log(`Review: ${reviewPath}`)

const sourceEntries = readSourceEntries(args.source, sourceType)
console.log(`Parsed source entries: ${sourceEntries.length.toLocaleString()}`)

const directIndex = args.direct ? readDirectIndex(args.direct, directType) : new Map()
if (args.direct) console.log(`Direct source keys: ${directIndex.size.toLocaleString()}`)

const pivotIndex = args.pivot ? readPivotIndex(args.pivot, pivotType) : new Map()
if (args.pivot) console.log(`Pivot English keys: ${pivotIndex.size.toLocaleString()}`)

const aligned = []
const reviewRows = []
let matched = 0
let high = 0
let medium = 0
let low = 0

for (const entry of sourceEntries) {
  const directDefinitions = lookupDirectDefinitions(entry, directIndex)
  const candidates = directDefinitions.length > 0
    ? directDefinitions.map(vi => ({ en: '', matchedEn: 'direct', vi: [vi], confidence: 1, source: 'direct' }))
    : alignDefinitions(entry.enDefinitions, pivotIndex, maxCandidates)
  const accepted = candidates.filter(c => c.confidence >= minConfidence)
  const selected = dedupeStrings(accepted.flatMap(c => c.vi)).slice(0, maxCandidates)
  const confidence = accepted.length > 0 ? Math.max(...accepted.map(c => c.confidence)) : 0

  if (selected.length > 0) {
    matched++
    if (confidence >= 0.9) high++
    else if (confidence >= minConfidence) medium++
    else low++
  } else {
    low++
  }

  aligned.push({
    word: entry.word,
    traditional: entry.traditional,
    reading: entry.reading,
    definition: selected.join('; '),
    definitions: selected,
    definitionEn: entry.enDefinitions.join('; '),
    translationSource: directDefinitions.length > 0 ? 'direct' : 'pivot',
    confidence: round3(confidence),
    candidates: candidates.map(c => ({
      en: c.en,
      matchedEn: c.matchedEn,
      vi: c.vi,
      confidence: round3(c.confidence),
    })),
  })

  if (selected.length === 0 || confidence < 0.86) {
    reviewRows.push({
      word: entry.word,
      traditional: entry.traditional,
      reading: entry.reading,
      english: entry.enDefinitions.join('; '),
      vietnameseCandidates: selected.join('; '),
      confidence: round3(confidence),
      topMatches: candidates.slice(0, 3).map(c => `${c.matchedEn} => ${c.vi.join('|')} (${round3(c.confidence)})`).join(' || '),
    })
  }
}

const output = {
  meta: {
    source: path.basename(args.source),
    direct: args.direct ? path.basename(args.direct) : undefined,
    pivot: args.pivot ? path.basename(args.pivot) : undefined,
    sourceLang: args.sourceLang ?? inferSourceLang(sourceType),
    targetLang: args.targetLang ?? 'vi',
    pivotLang: 'en',
    generatedAt: Date.now(),
    minConfidence,
    totalEntries: aligned.length,
    matchedEntries: matched,
  },
  words: aligned,
}

fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
fs.writeFileSync(args.out, JSON.stringify(output, null, 2), 'utf8')
writeReviewCsv(reviewPath, reviewRows)

const sizeMB = (fs.statSync(args.out).size / 1024 / 1024).toFixed(1)
console.log('')
console.log(`Done: ${aligned.length.toLocaleString()} entries (${sizeMB} MB)`)
console.log(`Matched: ${matched.toLocaleString()} (${pct(matched, aligned.length)}%)`)
console.log(`High confidence: ${high.toLocaleString()}`)
console.log(`Medium confidence: ${medium.toLocaleString()}`)
console.log(`Needs review: ${reviewRows.length.toLocaleString()}`)

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') out.help = true
    else if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) out[key] = 'true'
      else out[key] = argv[++i]
    }
  }
  return out
}

function printHelp() {
  console.log(`English-pivot dictionary alignment tool

Usage:
  node tools/build-pivot-dict.mjs \
    --source C:/Downloads/cedict_ts.u8 \
    --sourceType cedict \
    --direct data/zh-vi.tsv \
    --directType direct-tsv \
    --pivot data/en-vi.tsv \
    --pivotType en-vi-tsv \
    --out data/zh-vi-auto.json

Source types:
  cedict        CC-CEDICT: Traditional Simplified [pinyin] /English/...
  app-json      { words: [{ word, reading, definitions[] }] } or plain array

Pivot types:
  en-vi-json    JSON with { en, vi } or { english, vietnamese } or { word, definitions[] }
  vi-en-json    JSON with { vi, en } or { vietnamese, english }
  en-vi-tsv     text rows: English<TAB>Vietnamese
  vi-en-tsv     text rows: Vietnamese<TAB>English
  en-vi-csv     text rows: English,Vietnamese
  vi-en-csv     text rows: Vietnamese,English

Direct dictionary types:
  direct-json   JSON with { word, reading?, definitions[] } or { word, vi }
  direct-tsv    text rows: Word<TAB>Vietnamese or Word<TAB>Reading<TAB>Vietnamese
  direct-csv    text rows: Word,Vietnamese or Word,Reading,Vietnamese

Options:
  --review path.csv          Review CSV output path
  --minConfidence 0.72       Minimum score accepted for final definitions
  --maxCandidates 5          Max Vietnamese definitions per source word
  --sourceLang zh            Metadata source language
  --targetLang vi            Metadata target language

Examples:
  node tools/build-pivot-dict.mjs --source C:/Downloads/cedict_ts.u8 --pivot data/en-vi.tsv --pivotType en-vi-tsv --out data/zh-vi-auto.json
  node tools/build-pivot-dict.mjs --source C:/Downloads/cedict_ts.u8 --pivot data/vi-en.json --pivotType vi-en-json --out data/zh-vi-auto.json
  node tools/build-pivot-dict.mjs --source C:/Downloads/cedict_ts.u8 --direct data/zh-vi.tsv --pivot data/en-vi.tsv --out data/zh-vi-auto.json
`)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

function detectSourceType(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.u8' || ext === '.txt') return 'cedict'
  if (ext === '.json') return 'app-json'
  return 'cedict'
}

function detectPivotType(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.json') return 'en-vi-json'
  if (ext === '.tsv') return 'en-vi-tsv'
  if (ext === '.csv') return 'en-vi-csv'
  return 'en-vi-tsv'
}

function detectDirectType(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.json') return 'direct-json'
  if (ext === '.csv') return 'direct-csv'
  return 'direct-tsv'
}

function inferSourceLang(type) {
  if (type === 'cedict') return 'zh'
  return 'unknown'
}

function readSourceEntries(file, type) {
  const text = fs.readFileSync(file, 'utf8')
  if (type === 'cedict') return parseCedict(text)
  if (type === 'app-json') return parseAppJson(JSON.parse(text))
  fail(`Unsupported sourceType: ${type}`)
}

function parseCedict(text) {
  const entries = []
  const seen = new Set()
  const lineRe = /^(\S+)\s+(\S+)\s+\[([^\]]+)]\s+\/(.+)\/\s*$/

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(lineRe)
    if (!match) continue

    const traditional = match[1]
    const simplified = match[2]
    const pinyin = match[3]
    const defs = match[4].split('/').map(cleanEnglishDefinition).filter(Boolean)
    if (!simplified || defs.length === 0) continue

    const key = `${simplified}|${pinyin}`
    if (seen.has(key)) continue
    seen.add(key)

    entries.push({
      word: simplified,
      traditional,
      reading: pinyinToMarks(pinyin),
      enDefinitions: dedupeStrings(defs),
    })
  }

  return entries
}

function parseAppJson(raw) {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.words) ? raw.words : []
  return arr.flatMap(item => {
    const word = stringValue(item.word ?? item.term)
    if (!word) return []
    const definitions = arrayValue(item.definitions ?? item.definitionEn ?? item.meaning_en ?? item.definition)
      .map(cleanEnglishDefinition)
      .filter(Boolean)
    if (definitions.length === 0) return []
    return [{
      word,
      traditional: stringValue(item.traditional),
      reading: stringValue(item.reading),
      enDefinitions: dedupeStrings(definitions),
    }]
  })
}

function readPivotIndex(file, type) {
  const raw = fs.readFileSync(file, 'utf8')
  const pairs = type.endsWith('-json')
    ? parsePivotJson(JSON.parse(raw), type.startsWith('vi-en'))
    : parsePivotDelimited(raw, type.startsWith('vi-en'), type.endsWith('-csv') ? ',' : '\t')

  const index = new Map()
  for (const pair of pairs) {
    const enDefs = arrayValue(pair.en).map(cleanEnglishDefinition).filter(Boolean)
    const viDefs = arrayValue(pair.vi).map(v => v.trim()).filter(Boolean)
    for (const en of enDefs) {
      const keys = expandEnglishKeys(en)
      for (const key of keys) {
        if (!key) continue
        const current = index.get(key) ?? new Set()
        for (const vi of viDefs) current.add(vi)
        index.set(key, current)
      }
    }
  }

  return index
}

function readDirectIndex(file, type) {
  const raw = fs.readFileSync(file, 'utf8')
  const pairs = type === 'direct-json'
    ? parseDirectJson(JSON.parse(raw))
    : parseDirectDelimited(raw, type === 'direct-csv' ? ',' : '\t')

  const index = new Map()
  for (const pair of pairs) {
    const terms = [pair.word, pair.traditional, pair.reading].filter(Boolean)
    const definitions = arrayValue(pair.vi).map(v => v.trim()).filter(Boolean)
    for (const term of terms) {
      const key = normalizeDirectKey(term)
      if (!key) continue
      const current = index.get(key) ?? new Set()
      for (const definition of definitions) current.add(definition)
      index.set(key, current)
    }
  }
  return index
}

function parseDirectJson(raw) {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.words) ? raw.words : Array.isArray(raw?.entries) ? raw.entries : []
  return arr.flatMap(item => {
    const word = item.word ?? item.term ?? item.simplified ?? item.source
    const traditional = item.traditional
    const reading = item.reading ?? item.pinyin
    const vi = item.vi ?? item.vietnamese ?? item.definitions ?? item.definition ?? item.meaning_vi ?? item.meaning
    if (!word || !vi) return []
    return [{ word, traditional, reading, vi }]
  })
}

function parseDirectDelimited(text, delimiter) {
  const rows = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const cols = splitDelimitedLine(line, delimiter)
    if (cols.length < 2) continue
    if (cols.length >= 3) {
      rows.push({ word: cols[0], reading: cols[1], vi: cols.slice(2).join('; ') })
    } else {
      rows.push({ word: cols[0], vi: cols[1] })
    }
  }
  return rows
}

function lookupDirectDefinitions(entry, directIndex) {
  if (!directIndex || directIndex.size === 0) return []
  const keys = [
    entry.word,
    entry.traditional,
    entry.reading,
  ].map(normalizeDirectKey).filter(Boolean)

  const found = []
  for (const key of keys) {
    const values = directIndex.get(key)
    if (!values) continue
    found.push(...values)
  }
  return dedupeStrings(found)
}

function parsePivotJson(raw, viToEn) {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.words) ? raw.words : Array.isArray(raw?.entries) ? raw.entries : []
  return arr.flatMap(item => {
    if (viToEn) {
      const vi = item.vi ?? item.vietnamese ?? item.word ?? item.term
      const en = item.en ?? item.english ?? item.definitions ?? item.definition ?? item.meaning_en
      if (!vi || !en) return []
      return [{ vi, en }]
    }

    const en = item.en ?? item.english ?? item.word ?? item.term
    const vi = item.vi ?? item.vietnamese ?? item.definitions ?? item.definition ?? item.meaning_vi ?? item.meaning
    if (!vi || !en) return []
    return [{ vi, en }]
  })
}

function parsePivotDelimited(text, viToEn, delimiter) {
  const rows = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const cols = splitDelimitedLine(line, delimiter)
    if (cols.length < 2) continue
    if (viToEn) rows.push({ vi: cols[0], en: cols.slice(1).join('; ') })
    else rows.push({ en: cols[0], vi: cols.slice(1).join('; ') })
  }
  return rows
}

function splitDelimitedLine(line, delimiter) {
  if (delimiter === '\t') return line.split('\t').map(s => s.trim())

  const cols = []
  let current = ''
  let quote = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') quote = !quote
    else if (ch === delimiter && !quote) {
      cols.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cols.push(current.trim())
  return cols
}

function alignDefinitions(enDefinitions, pivotIndex, maxCandidates) {
  const candidates = []
  for (const en of enDefinitions) {
    const keys = expandEnglishKeys(en)
    const seenMatch = new Set()

    for (const key of keys) {
      const exact = pivotIndex.get(key)
      if (exact) {
        const matchKey = `exact:${key}`
        if (!seenMatch.has(matchKey)) {
          candidates.push({ en, matchedEn: key, vi: Array.from(exact), confidence: key === normalizeEnglish(en) ? 1 : 0.92 })
          seenMatch.add(matchKey)
        }
      }
    }

    const enTokens = tokenSet(normalizeEnglish(en))
    if (enTokens.size === 0) continue

    for (const [pivotEn, viSet] of pivotIndex) {
      if (pivotEn.length < 3) continue
      const pivotTokens = tokenSet(pivotEn)
      if (pivotTokens.size === 0) continue
      const score = overlapScore(enTokens, pivotTokens)
      if (score >= 0.62) {
        candidates.push({ en, matchedEn: pivotEn, vi: Array.from(viSet), confidence: score })
      }
    }
  }

  return candidates
    .sort((a, b) => b.confidence - a.confidence || b.vi.length - a.vi.length)
    .filter((item, index, arr) => arr.findIndex(x => x.matchedEn === item.matchedEn && x.vi.join('|') === item.vi.join('|')) === index)
    .slice(0, maxCandidates * 3)
}

function cleanEnglishDefinition(value) {
  return String(value ?? '')
    .replace(/\[[^\]]+]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bCL:[^;,/]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function expandEnglishKeys(value) {
  const raw = cleanEnglishDefinition(value)
  const parts = raw
    .split(/\s*(?:;|,|\/|\bor\b)\s*/i)
    .map(normalizeEnglish)
    .filter(Boolean)

  const keys = new Set([normalizeEnglish(raw), ...parts])
  for (const part of parts) {
    keys.add(part.replace(/^to\s+/, '').trim())
    keys.add(part.replace(/^(a|an|the)\s+/, '').trim())
  }
  return Array.from(keys).filter(Boolean)
}

function normalizeEnglish(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\b(?:sth|sb|etc|esp|fig|lit|abbr|archaic|dialect|bound form)\b/g, ' ')
    .replace(/\b(?:to|a|an|the|of|for|in|on|at|by|with|and)\b/g, ' ')
    .split(/\s+/)
    .map(stemLight)
    .filter(Boolean)
    .join(' ')
    .trim()
}

function normalizeDirectKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
}

function stemLight(token) {
  if (token.length > 5 && token.endsWith('ies')) return token.slice(0, -3) + 'y'
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3)
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2)
  if (token.length > 4 && token.endsWith('s')) return token.slice(0, -1)
  return token
}

function tokenSet(value) {
  return new Set(normalizeEnglish(value).split(/\s+/).filter(Boolean))
}

function overlapScore(a, b) {
  let intersection = 0
  for (const token of a) if (b.has(token)) intersection++
  if (intersection === 0) return 0
  const precision = intersection / b.size
  const recall = intersection / a.size
  return (2 * precision * recall) / (precision + recall)
}

function arrayValue(value) {
  if (Array.isArray(value)) return value.flatMap(arrayValue)
  if (value == null) return []
  return String(value)
    .split(/\s*(?:;|\/|\|)\s*/)
    .map(s => s.trim())
    .filter(Boolean)
}

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function dedupeStrings(values) {
  const seen = new Set()
  const out = []
  for (const value of values) {
    const normalized = String(value).trim().replace(/\s+/g, ' ')
    const key = normalized.toLowerCase()
    if (!normalized || seen.has(key)) continue
    seen.add(key)
    out.push(normalized)
  }
  return out
}

function writeReviewCsv(file, rows) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  const header = ['word', 'traditional', 'reading', 'english', 'vietnameseCandidates', 'confidence', 'topMatches']
  const body = rows.map(row => header.map(key => csvCell(row[key])).join(','))
  fs.writeFileSync(file, [header.join(','), ...body].join('\n'), 'utf8')
}

function csvCell(value) {
  const s = String(value ?? '')
  return `"${s.replace(/"/g, '""')}"`
}

function pct(a, b) {
  if (!b) return '0.0'
  return ((a / b) * 100).toFixed(1)
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

function pinyinToMarks(pinyin) {
  return String(pinyin ?? '').split(' ').map(syllable => {
    const tone = syllable.match(/[1-4]$/)?.[0]
    if (!tone) return syllable.replace(/5$/, '').replace(/v/g, 'ü')
    const base = syllable.slice(0, -1).replace(/v/g, 'ü')
    const lower = base.toLowerCase()
    let idx = -1
    if (lower.includes('a')) idx = lower.indexOf('a')
    else if (lower.includes('e')) idx = lower.indexOf('e')
    else if (lower.includes('ou')) idx = lower.indexOf('o')
    else {
      for (let i = lower.length - 1; i >= 0; i--) {
        if ('aeiouü'.includes(lower[i])) { idx = i; break }
      }
    }
    if (idx === -1) return base
    const vowel = lower[idx]
    const marked = toneMap()[vowel]?.[tone] ?? base[idx]
    return base.slice(0, idx) + marked + base.slice(idx + 1)
  }).join(' ')
}

function toneMap() {
  return {
    a: { 1: 'ā', 2: 'á', 3: 'ǎ', 4: 'à' },
    e: { 1: 'ē', 2: 'é', 3: 'ě', 4: 'è' },
    i: { 1: 'ī', 2: 'í', 3: 'ǐ', 4: 'ì' },
    o: { 1: 'ō', 2: 'ó', 3: 'ǒ', 4: 'ò' },
    u: { 1: 'ū', 2: 'ú', 3: 'ǔ', 4: 'ù' },
    ü: { 1: 'ǖ', 2: 'ǘ', 3: 'ǚ', 4: 'ǜ' },
  }
}
