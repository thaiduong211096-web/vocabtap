import fs from 'node:fs'
import path from 'node:path'

const localeDir = path.resolve('src/shared/locales')
const source = fs.readFileSync(path.join(localeDir, 'en.ts'), 'utf8')
const functionSignatures = new Map()
const signatureRegex = /(\w+):\s*\(([^)]*)\)\s*=>/g
let match
while ((match = signatureRegex.exec(source))) {
  const [, key, params] = match
  const parsed = params.split(',').map(param => {
    const [name, type] = param.trim().split(':').map(part => part.trim())
    return { name, type }
  })
  functionSignatures.set(key, parsed)
}

const oldParamNames = ['n', 'g', 'word', 'suggestions', 'date', 'reviews', 'days', 'pools', 'words', 'm', 't', 'label', 'id', 'target', 'pct', 'count']
const targets = ['zh', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'th', 'pt', 'ru', 'ar']

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

for (const code of targets) {
  const file = path.join(localeDir, `${code}.ts`)
  let content = fs.readFileSync(file, 'utf8')
  for (const [key, params] of functionSignatures) {
    const re = new RegExp(`(${key}:\\s*)\\([^)]*\\)\\s*=>\\s*\`([^\`]*)\``, 'g')
    content = content.replace(re, (_, prefix, body) => {
      let fixedBody = body
      params.forEach((param, index) => {
        const oldName = oldParamNames[index]
        fixedBody = fixedBody.replace(new RegExp(`\\$\\{${escapeRegExp(oldName)}\\}`, 'g'), `\${${param.name}}`)
      })
      const fixedParams = params.map(param => {
        const isUsed = fixedBody.includes(`\${${param.name}}`)
        const safeName = isUsed ? param.name : `_${param.name}`
        return `${safeName}: ${param.type}`
      }).join(', ')
      return `${prefix}(${fixedParams}) => \`${fixedBody}\``
    })
  }
  fs.writeFileSync(file, content, 'utf8')
}

console.log(`Fixed function signatures and template placeholders for ${targets.length} generated locale files.`)
