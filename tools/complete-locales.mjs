import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const root = path.resolve('src/shared/locales')
const sourceFile = path.join(root, 'en.ts')
const requestedTargets = process.argv.slice(2)
const allTargets = {
  es: 'es',
  it: 'it',
  th: 'th',
  pt: 'pt',
  ru: 'ru',
  ar: 'ar',
}
const targets = requestedTargets.length
  ? Object.fromEntries(requestedTargets.map(code => [code, allTargets[code]]).filter(([, lang]) => lang))
  : allTargets
const names = {
  zh: 'Chinese', ja: 'Japanese', ko: 'Korean', fr: 'French', de: 'German', es: 'Spanish', it: 'Italian', th: 'Thai', pt: 'Portuguese', ru: 'Russian', ar: 'Arabic',
}

function loadEnglish() {
  let code = fs.readFileSync(sourceFile, 'utf8')
  code = code.replace(/^import[^\n]+\n/gm, '')
  code = code.replace(/const en: Translations\s*=\s*/, 'module.exports = ')
  code = code.replace(/\nexport default en\s*$/m, '')
  code = code.replace(/\s+as Record<string, string>/g, '')
  code = code.replace(/:\s*(?:number|string)(?=[,)])/g, '')
  const sandbox = { module: { exports: {} } }
  vm.runInNewContext(code, sandbox, { filename: sourceFile })
  return sandbox.module.exports
}

const cacheFile = path.resolve('tools/.locale-translation-cache.json')
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

let translatedCount = 0

async function translate(text, lang) {
  if (!text || !/[A-Za-z]/.test(text)) return text
  const key = `${lang}\u0000${text}`
  if (cache[key]) return cache[key]
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=' + encodeURIComponent(lang) + '&dt=t&q=' + encodeURIComponent(text)
  for (let i = 0; i < 4; i++) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 12000)
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: controller.signal })
      clearTimeout(timer)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      const out = data[0].map(x => x[0]).join('')
      cache[key] = out
      translatedCount += 1
      if (translatedCount % 25 === 0) {
        fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2), 'utf8')
        console.log(`  translated ${translatedCount} strings for current run`)
      }
      return out
    } catch (err) {
      if (i === 3) throw err
      await sleep(500 * (i + 1))
    }
  }
  return text
}

function esc(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
}

function fnArgCount(fn) {
  return Math.max(fn.length, 1)
}

async function translateValue(value, lang, keyPath = []) {
  if (typeof value === 'string') return await translate(value, lang)
  if (Array.isArray(value)) return await Promise.all(value.map(v => translateValue(v, lang, keyPath)))
  if (typeof value === 'function') {
    const argc = fnArgCount(value)
    const args = Array.from({ length: argc }, (_, i) => `__ARG${i + 1}__`)
    const sample = String(value(...args))
    const translated = await translate(sample, lang)
    return { __fn: true, argc, body: translated }
  }
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = await translateValue(v, lang, keyPath.concat(k))
    return out
  }
  return value
}

function emitKey(k) {
  return /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)
}
function emit(value, indent = '  ') {
  const next = indent + '  '
  if (typeof value === 'string') return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`
  if (Array.isArray(value)) return `[${value.map(v => emit(v, indent)).join(', ')}]`
  if (value && value.__fn) {
    const params = Array.from({ length: value.argc }, (_, i) => ['n', 'g', 'word', 'suggestions', 'date', 'reviews', 'days', 'pools', 'words', 'm', 't', 'label', 'id', 'target'][i] || `arg${i + 1}`)
    let body = esc(value.body)
    params.forEach((p, i) => { body = body.replaceAll(`__ARG${i + 1}__`, '${' + p + '}') })
    return `(${params.join(', ')}: ${params.length === 1 && ['n','p','reviews','days','pools','words','m','t'].includes(params[0]) ? 'number' : 'string'}) => \`${body}\``
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([k, v]) => `${next}${emitKey(k)}: ${emit(v, next)}`)
    return `{\n${entries.join(',\n')},\n${indent}}`
  }
  return JSON.stringify(value)
}

const en = loadEnglish()
for (const [code, lang] of Object.entries(targets)) {
  const targetFile = path.join(root, `${code}.ts`)
  if (fs.existsSync(targetFile) && fs.readFileSync(targetFile, 'utf8').includes('Fully generated')) {
    console.log(`Skipping ${code}; already generated`)
    continue
  }
  console.log(`Translating ${code} (${lang})...`)
  const translated = await translateValue(en, lang)
  const content = `// ${names[code]} translations. Fully generated from the English locale; do not inherit English fallback strings.\n\nimport type { Translations } from './vi'\n\nconst ${code}: Translations = ${emit(translated, '')}\n\nexport default ${code}\n`
  fs.writeFileSync(path.join(root, `${code}.ts`), content, 'utf8')
  fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2), 'utf8')
}
console.log('Done')
