import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = join(process.cwd(), 'src', 'core', 'quiz')
const forbidden = [/from ['"]react['"]/, /from ['"]firebase/, /chrome\./, /from ['"].*shared\/storage/, /from ['"].*shared\/sync/]
const legacyAllowed = new Set(['legacyAdapters.ts', 'legacyAdapterParityTests.ts'])
const files = []

function visit(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) visit(full)
    else if (full.endsWith('.ts')) files.push(full)
  }
}

visit(root)
for (const file of files) {
  const content = readFileSync(file, 'utf8')
  const fileName = file.split(/[\\/]/).at(-1)
  for (const pattern of forbidden) {
    if (legacyAllowed.has(fileName) && /shared\/(storage|sync)/.test(pattern.source)) continue
    if (pattern.test(content)) throw new Error(`Forbidden import/API in ${file}: ${pattern}`)
  }
}
console.log('✓ core modules do not import React/Chrome/Firebase/legacy storage/sync outside adapters/tests')

execFileSync('npx', ['tsc', '--noEmit'], { stdio: 'inherit', shell: process.platform === 'win32' })
execFileSync('npx', ['tsx', 'src/core/quiz/tests/quizCoreInvariantTests.ts'], { stdio: 'inherit', shell: process.platform === 'win32' })
execFileSync('npx', ['tsx', 'src/core/quiz/tests/legacyAdapterParityTests.ts'], { stdio: 'inherit', shell: process.platform === 'win32' })
execFileSync('npx', ['tsx', 'src/core/quiz/tests/v2QuizControllerTests.ts'], { stdio: 'inherit', shell: process.platform === 'win32' })
execFileSync('npx', ['tsx', 'src/core/quiz/tests/v2LearningPolicyTests.ts'], { stdio: 'inherit', shell: process.platform === 'win32' })
execFileSync('npx', ['tsx', 'src/core/quiz/tests/hiddenInternalV2ModeTests.ts'], { stdio: 'inherit', shell: process.platform === 'win32' })
execFileSync('npx', ['tsx', 'src/core/quiz/tests/integrityDiagnosticsTests.ts'], { stdio: 'inherit', shell: process.platform === 'win32' })
