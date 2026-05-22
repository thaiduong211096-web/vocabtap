import fs from 'node:fs'
import path from 'node:path'

const targetName = process.argv[2]

if (!targetName) {
  console.error('Usage: node tools/snapshot-dist.mjs <target-dir>')
  process.exit(1)
}

const sourceDir = path.resolve('dist')
const targetDir = path.resolve(targetName)

if (!fs.existsSync(sourceDir)) {
  console.error('Missing dist directory. Run build first.')
  process.exit(1)
}

fs.rmSync(targetDir, { recursive: true, force: true })
fs.cpSync(sourceDir, targetDir, { recursive: true })
console.log(`Snapshot created: ${targetName}`)
