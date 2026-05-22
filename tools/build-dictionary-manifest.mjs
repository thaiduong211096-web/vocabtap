#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

const dir = process.argv[2] || 'dictionary-packs'
const out = process.argv[3] || path.join(dir, 'manifest.json')

if (!fs.existsSync(dir)) {
  console.error(`Directory not found: ${dir}`)
  process.exit(1)
}

const packs = []
for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.json') && !name.startsWith('manifest')).sort()) {
  const fullPath = path.join(dir, file)
  const raw = fs.readFileSync(fullPath)
  const parsed = JSON.parse(raw.toString('utf8'))
  const meta = parsed.meta || {}
  packs.push({
    id: meta.id || path.basename(file, '.json'),
    label: meta.label || meta.id || file,
    sourceLang: meta.sourceLang,
    targetLang: meta.targetLang,
    version: meta.version,
    wordCount: meta.wordCount || (Array.isArray(parsed.words) ? parsed.words.length : 0),
    sizeBytes: raw.length,
    file,
    sha256: crypto.createHash('sha256').update(raw).digest('hex'),
    format: meta.format || 'vocabtap-dict-pack-v1',
  })
}

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  packs,
}

fs.writeFileSync(out, JSON.stringify(manifest, null, 2), 'utf8')
console.log(`Created manifest: ${out}`)
console.log(`${packs.length} packs`)
