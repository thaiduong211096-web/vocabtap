#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'

function printHelp() {
  console.log(`StarDict to VocabTap JSON converter

Usage:
  node tools/convert-stardict.mjs --ifo "D:/dict/en_vi.ifo" --out data/en-vi.json --sourceLang en --targetLang vi

Options:
  --ifo path.ifo          StarDict .ifo file. The matching .idx and .dict/.dict.dz must be beside it.
  --out path.json         Output JSON path.
  --sourceLang en         Metadata source language.
  --targetLang vi         Metadata target language.
  --limit 1000            Optional: convert only first N entries for testing.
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

function readIfo(file) {
  const text = fs.readFileSync(file, 'utf8')
  const data = {}
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq > 0) data[line.slice(0, eq)] = line.slice(eq + 1)
  }
  return data
}

function findDataFile(basePath) {
  const dict = `${basePath}.dict`
  const dz = `${basePath}.dict.dz`
  if (fs.existsSync(dict)) return { file: dict, compressed: false }
  if (fs.existsSync(dz)) return { file: dz, compressed: true }
  fail(`Missing dictionary data file: ${dict} or ${dz}`)
}

function readDictBuffer(basePath) {
  const dataFile = findDataFile(basePath)
  const raw = fs.readFileSync(dataFile.file)
  return dataFile.compressed ? zlib.gunzipSync(raw) : raw
}

function readNullTerminated(buffer, offset) {
  let end = offset
  while (end < buffer.length && buffer[end] !== 0) end++
  return {
    value: buffer.slice(offset, end).toString('utf8'),
    next: end + 1,
  }
}

function parseIdx(idxBuffer) {
  const rows = []
  let offset = 0
  while (offset < idxBuffer.length) {
    const word = readNullTerminated(idxBuffer, offset)
    if (!word.value) break
    offset = word.next
    if (offset + 8 > idxBuffer.length) break
    const dataOffset = idxBuffer.readUInt32BE(offset)
    const dataSize = idxBuffer.readUInt32BE(offset + 4)
    offset += 8
    rows.push({ word: word.value, offset: dataOffset, size: dataSize })
  }
  return rows
}

function cleanDefinition(text) {
  return text
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r/g, '')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('; ')
    .trim()
}

function extractTextByType(entryBuffer, sametypesequence) {
  if (sametypesequence) {
    const type = sametypesequence[0]
    if (type === 'm' || type === 'h' || type === 'g' || type === 'x' || type === 'y') {
      return entryBuffer.toString('utf8')
    }
  }
  return entryBuffer.toString('utf8')
}

function main() {
  if (hasArg('help') || hasArg('h')) {
    printHelp()
    return
  }

  const ifoFile = getArg('ifo')
  const outFile = getArg('out')
  const sourceLang = getArg('sourceLang', 'unknown')
  const targetLang = getArg('targetLang', 'vi')
  const limitArg = getArg('limit')
  const limit = limitArg ? Number(limitArg) : 0

  if (!ifoFile) fail('Missing --ifo path')
  if (!outFile) fail('Missing --out path')
  if (!fs.existsSync(ifoFile)) fail(`File not found: ${ifoFile}`)

  const parsed = path.parse(ifoFile)
  const basePath = path.join(parsed.dir, parsed.name)
  const idxFile = `${basePath}.idx`
  if (!fs.existsSync(idxFile)) fail(`Missing index file: ${idxFile}`)

  const ifo = readIfo(ifoFile)
  const idxRows = parseIdx(fs.readFileSync(idxFile))
  const dictBuffer = readDictBuffer(basePath)
  const max = limit > 0 ? Math.min(limit, idxRows.length) : idxRows.length
  const words = []

  for (let i = 0; i < max; i++) {
    const row = idxRows[i]
    const entryBuffer = dictBuffer.slice(row.offset, row.offset + row.size)
    const definition = cleanDefinition(extractTextByType(entryBuffer, ifo.sametypesequence || 'm'))
    if (!row.word || !definition) continue
    words.push({
      word: row.word,
      definitions: [definition],
    })
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify({
    meta: {
      source: 'stardict',
      bookname: ifo.bookname || parsed.name,
      sourceLang,
      targetLang,
      wordcount: words.length,
      generatedAt: new Date().toISOString(),
    },
    words,
  }, null, 2), 'utf8')

  const sizeMB = (fs.statSync(outFile).size / 1024 / 1024).toFixed(1)
  console.log(`Converted ${words.length.toLocaleString()} words`)
  console.log(`Output: ${outFile} (${sizeMB} MB)`)
}

main()
