/**
 * Merge nhiều file JSON từ điển (Yomichan hoặc app format) thành 1 file JSON.
 * Chạy: node tools/merge-dict.mjs <thư-mục-chứa-json> [output.json]
 *
 * Ví dụ:
 *   node tools/merge-dict.mjs ./jmdict-viettien  merged-dict.json
 *   node tools/merge-dict.mjs C:/Downloads/dict  dist-dict.json
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const inputDir  = process.argv[2] ?? '.'
const outputFile = process.argv[3] ?? path.join(__dirname, '../merged-dict.json')

if (!fs.existsSync(inputDir)) {
  console.error(`Không tìm thấy thư mục: ${inputDir}`)
  process.exit(1)
}

const jsonFiles = fs.readdirSync(inputDir)
  .filter(f => f.endsWith('.json'))
  .sort()   // giữ thứ tự term_bank_1 → term_bank_10

if (jsonFiles.length === 0) {
  console.error('Không có file .json nào trong thư mục đó.')
  process.exit(1)
}

console.log(`Tìm thấy ${jsonFiles.length} file: ${jsonFiles.join(', ')}`)

// ---------- Parsers ----------

function parseYomichan(arr) {
  return arr.flatMap(row => {
    if (!Array.isArray(row)) return []
    const word    = typeof row[0] === 'string' ? row[0].trim() : ''
    if (!word) return []
    const reading = typeof row[1] === 'string' ? row[1].trim() : ''
    const defTags = typeof row[2] === 'string' ? row[2] : ''
    const termTags = typeof row[7] === 'string' ? row[7] : ''
    const allTags = `${defTags} ${termTags}`

    // Definitions
    const rawDefs = Array.isArray(row[5]) ? row[5] : []
    const definitions = rawDefs.flatMap(d => {
      if (typeof d === 'string') return d ? [d] : []
      if (d && typeof d === 'object') return [extractText(d)].filter(Boolean)
      return []
    })

    // JLPT
    const jm = allTags.match(/\b(N[1-5])\b/i)
    const jlpt = jm ? jm[1].toUpperCase() : undefined

    // PoS
    const partOfSpeech = guessPos(defTags)

    return [{
      word,
      reading: reading && reading !== word ? reading : undefined,
      definitions,
      jlpt,
      partOfSpeech,
    }]
  })
}

function extractText(obj) {
  if (typeof obj.content === 'string') return obj.content
  if (Array.isArray(obj.content)) return obj.content.map(c => typeof c === 'string' ? c : extractText(c)).join('')
  return ''
}

const POS_MAP = [
  [/\bv[1-5k-z]\b|\bvs\b|\bvi\b|\bvt\b/, 'động từ'],
  [/\bn\b/, 'danh từ'],
  [/\badj-i\b/, 'tính từ'],
  [/\badj-na\b/, 'tính từ-na'],
  [/\badv\b/, 'phó từ'],
  [/\bconj\b/, 'liên từ'],
  [/\bprt\b/, 'trợ từ'],
  [/\bint\b/, 'thán từ'],
  [/\bpref\b/, 'tiếp đầu ngữ'],
]
function guessPos(tags) {
  for (const [re, pos] of POS_MAP) if (re.test(tags)) return pos
  return undefined
}

function parseAppFormat(arr) {
  return arr.map(item => ({
    word: item.word?.trim(),
    reading: item.reading?.trim() || undefined,
    definitions: Array.isArray(item.definitions)
      ? item.definitions
      : item.meaning_vi ? [item.meaning_vi] : [],
    jlpt: item.jlpt || undefined,
    partOfSpeech: item.partOfSpeech || item.type || undefined,
  })).filter(e => e.word)
}

// ---------- Main ----------

const allEntries = []
const seen = new Set()

for (const fname of jsonFiles) {
  const fp = path.join(inputDir, fname)
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(fp, 'utf8'))
  } catch (e) {
    console.warn(`  [SKIP] ${fname}: JSON parse error — ${e.message}`)
    continue
  }

  let entries = []
  // Detect format
  if (Array.isArray(raw)) {
    if (raw.length > 0 && Array.isArray(raw[0])) {
      entries = parseYomichan(raw)         // Yomichan
    } else {
      entries = parseAppFormat(raw)        // plain array
    }
  } else if (raw && Array.isArray(raw.words)) {
    entries = parseAppFormat(raw.words)    // { words: [...] }
  }

  let added = 0
  for (const e of entries) {
    if (!e.word || seen.has(e.word)) continue
    seen.add(e.word)
    allEntries.push(e)
    added++
  }
  console.log(`  ${fname}: ${added} từ mới (tổng ${allEntries.length})`)
}

console.log(`\nTổng cộng: ${allEntries.length} từ`)

fs.writeFileSync(outputFile, JSON.stringify(allEntries), 'utf8')
const sizeMB = (fs.statSync(outputFile).size / 1024 / 1024).toFixed(1)
console.log(`\nXuất ra: ${outputFile}  (${sizeMB} MB)`)
console.log('\n--- Bước tiếp theo ---')
console.log('1. Mở Firebase Console → Storage → Upload file JSON này')
console.log('2. Sau khi upload, lấy "Download URL" của file')
console.log('3. Cập nhật DICT_STORAGE_URL trong src/shared/firebase.ts')
console.log('4. npm run build → reload extension')
