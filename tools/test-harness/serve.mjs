// Tiny static HTTP server for the built `dist/` so Playwright can render the
// extension UI without actually loading it as a chrome extension. We pair
// this with a chrome API shim injected via Playwright `addInitScript`.
//
// Usage: `node tools/test-harness/serve.mjs [port]`
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join, extname, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const ROOT = normalize(join(__dirname, '..', '..', 'dist'))
const PORT = Number(process.argv[2] || 4477)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json; charset=utf-8',
}

const SHIM_PATH = normalize(join(__dirname, 'chrome-shim.js'))

const server = createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
    if (urlPath === '/__shim__.js') {
      const data = await readFile(SHIM_PATH)
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(data)
      return
    }
    let rel = urlPath === '/' ? '/index.html' : urlPath
    let abs = normalize(join(ROOT, rel))
    if (!abs.startsWith(ROOT + sep) && abs !== ROOT) {
      res.statusCode = 403
      res.end('Forbidden')
      return
    }
    let s
    try { s = await stat(abs) } catch { s = null }
    if (s && s.isDirectory()) {
      abs = join(abs, 'index.html')
      try { s = await stat(abs) } catch { s = null }
    }
    if (!s || !s.isFile()) {
      res.statusCode = 404
      res.end('Not found: ' + rel)
      return
    }
    const ext = extname(abs).toLowerCase()
    let data = await readFile(abs)
    const mime = MIME[ext] || 'application/octet-stream'
    if (ext === '.html') {
      // Inject the chrome API shim BEFORE the bundle so React components
      // that read chrome.* on import don't crash. We inject a synchronous
      // <script src="/__shim__.js"> in <head>; the original module scripts
      // are deferred (type=module) and run after the shim is parsed.
      const html = data.toString('utf8')
      const injected = html.replace(/<head>/i, '<head>\n    <script src="/__shim__.js"></script>')
      data = Buffer.from(injected, 'utf8')
    }
    res.statusCode = 200
    res.setHeader('Content-Type', mime)
    res.setHeader('Cache-Control', 'no-store')
    res.end(data)
  } catch (err) {
    res.statusCode = 500
    res.end('Server error: ' + (err?.message || err))
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[harness] serving ${ROOT} at http://127.0.0.1:${PORT}/`)
  console.log('[harness] open: http://127.0.0.1:' + PORT + '/src/options/index.html')
  console.log('[harness] open: http://127.0.0.1:' + PORT + '/src/quiz/index.html')
})

process.on('SIGINT', () => { server.close(); process.exit(0) })
process.on('SIGTERM', () => { server.close(); process.exit(0) })
