// Pack source code ZIP for AMO review submission.
// Output: release/VocabTap-v<version>-source.zip
// Excludes: node_modules, build outputs, logs, secrets, large dict data, IDE files.
// Usage: node tools/pack-source.mjs
import fs from 'node:fs'
import path from 'node:path'
import archiver from 'archiver'

const VERSION = JSON.parse(fs.readFileSync('manifest.json', 'utf8')).version
const RELEASE_DIR = path.resolve('release')
fs.mkdirSync(RELEASE_DIR, { recursive: true })

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-chrome',
  'dist-firefox',
  'release',
  '.git',
  '.gitnexus',
  '.windsurf',
  '.claude',
  '.firebase',
  '.vite',
  '.cache',
  '.idea',
  '.vscode',
  'temp-ecc',
  'data',
  'dictionary-packs',
])

const EXCLUDED_FILE_PATTERNS = [
  /\.env(\.|$)/,
  /firebase-debug.*\.log$/,
  /firestore-debug.*\.log$/,
  /\.DS_Store$/,
  /Thumbs\.db$/,
  /^dictionary.*\.json$/,
  /^dictionary_import.*\.json$/,
  /\.pem$/i,
]

function shouldInclude(relPath) {
  const parts = relPath.split(/[\\/]/)
  for (const p of parts) {
    if (EXCLUDED_DIRS.has(p)) return false
  }
  const filename = path.basename(relPath)
  for (const re of EXCLUDED_FILE_PATTERNS) {
    if (re.test(filename)) return false
  }
  return true
}

const outFile = path.join(RELEASE_DIR, `VocabTap-v${VERSION}-source.zip`)
if (fs.existsSync(outFile)) fs.unlinkSync(outFile)

const out = fs.createWriteStream(outFile)
const arc = archiver('zip', { zlib: { level: 9 } })

out.on('close', () => {
  console.log(`Source: ${outFile} (${arc.pointer().toLocaleString()} bytes)`)
})
arc.on('error', (err) => {
  console.error(err)
  process.exit(1)
})
arc.pipe(out)

function walk(root, relRoot = '') {
  const entries = fs.readdirSync(root, { withFileTypes: true })
  for (const entry of entries) {
    const abs = path.join(root, entry.name)
    const rel = relRoot ? path.posix.join(relRoot, entry.name) : entry.name
    if (!shouldInclude(rel)) continue
    if (entry.isDirectory()) {
      walk(abs, rel)
    } else if (entry.isFile()) {
      arc.file(abs, { name: rel })
    }
  }
}

walk(process.cwd())
arc.finalize()
