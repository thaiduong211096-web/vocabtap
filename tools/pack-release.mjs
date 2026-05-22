// Pack release ZIPs with forward-slash paths (AMO-compatible).
// Usage: node tools/pack-release.mjs
import fs from 'node:fs'
import path from 'node:path'
import archiver from 'archiver'

const VERSION = JSON.parse(fs.readFileSync('manifest.json', 'utf8')).version
const RELEASE_DIR = path.resolve('release')
fs.mkdirSync(RELEASE_DIR, { recursive: true })

function readManifest(distDir) {
  return JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'))
}

function zip(distDir, outFile, manifestOverride) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(outFile)
    const arc = archiver('zip', { zlib: { level: 9 } })
    out.on('close', () => resolve(arc.pointer()))
    arc.on('error', reject)
    arc.pipe(out)

    if (manifestOverride) {
      arc.append(JSON.stringify(manifestOverride, null, 2), { name: 'manifest.json' })
    }
    arc.glob('**/*', {
      cwd: distDir,
      ignore: manifestOverride ? ['manifest.json'] : [],
      dot: false,
    })
    arc.finalize()
  })
}

const chromeOut = path.join(RELEASE_DIR, `VocabTap-v${VERSION}-chrome-store.zip`)
const firefoxOut = path.join(RELEASE_DIR, `VocabTap-v${VERSION}-firefox.zip`)

const chromeManifest = readManifest('dist-chrome')

zip('dist-chrome', chromeOut, chromeManifest)
  .then((bytes) => console.log(`Chrome (with-key): ${chromeOut} (${bytes.toLocaleString()} bytes)`))
  .then(() => zip('dist-firefox', firefoxOut, null))
  .then((bytes) => console.log(`Firefox:         ${firefoxOut} (${bytes.toLocaleString()} bytes)`))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
