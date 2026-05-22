import fs from 'node:fs'
import path from 'node:path'

const rootManifestPath = path.resolve('manifest.json')
const distManifestPath = path.resolve('dist', 'manifest.json')

const rootManifest = JSON.parse(fs.readFileSync(rootManifestPath, 'utf8'))
const distManifest = JSON.parse(fs.readFileSync(distManifestPath, 'utf8'))

if (rootManifest.key) {
  distManifest.key = rootManifest.key
}

fs.writeFileSync(distManifestPath, JSON.stringify(distManifest, null, 2))
console.log('Chrome manifest prepared: key restored in dist/manifest.json')
