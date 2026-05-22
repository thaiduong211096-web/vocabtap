#!/usr/bin/env node
import fs from 'fs'
import path from 'path'

const sourceManifestPath = process.argv[2] || 'dictionary-packs/manifest.json'
const outPath = process.argv[3] || 'dictionary-packs/manifest-public.json'
const suspendedSourceLangs = new Set((process.argv[4] || 'vi').split(',').map(v => v.trim()).filter(Boolean))

if (!fs.existsSync(sourceManifestPath)) {
  console.error(`Manifest not found: ${sourceManifestPath}`)
  process.exit(1)
}

const manifest = JSON.parse(fs.readFileSync(sourceManifestPath, 'utf8'))
const packs = Array.isArray(manifest.packs) ? manifest.packs : []
const packIds = new Set(packs.map(pack => pack.id))
const publicPacks = packs
  .filter(pack => !suspendedSourceLangs.has(pack.sourceLang))
  .filter(pack => !(pack.id === 'zh-vi-pivot' && packIds.has('zh-vi')))
  .map(pack => ({ ...pack, public: true }))
const suspendedPacks = packs
  .filter(pack => suspendedSourceLangs.has(pack.sourceLang))
  .map(pack => ({
    id: pack.id,
    sourceLang: pack.sourceLang,
    targetLang: pack.targetLang,
    reason: `sourceLang ${pack.sourceLang} is temporarily suspended`,
  }))

const publicManifest = {
  version: manifest.version || 1,
  generatedAt: new Date().toISOString(),
  sourceManifest: path.basename(sourceManifestPath),
  suspendedSourceLangs: [...suspendedSourceLangs],
  packs: publicPacks,
  suspendedPacks,
}

fs.writeFileSync(outPath, JSON.stringify(publicManifest, null, 2), 'utf8')
console.log(`Created public manifest: ${outPath}`)
console.log(`Public packs: ${publicPacks.length}`)
console.log(`Suspended packs: ${suspendedPacks.length}`)
