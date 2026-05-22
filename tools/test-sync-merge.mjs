import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = process.cwd()
const sourcePath = path.join(root, 'src', 'shared', 'syncMerge.ts')
const source = fs.readFileSync(sourcePath, 'utf8')
const transpiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
    importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
  },
}).outputText

const module = { exports: {} }
vm.runInNewContext(transpiled, { module, exports: module.exports, require }, { filename: sourcePath })

const {
  chooseWordMergeCandidate,
  compareWordMergeCandidates,
  normalizeDeletedWordTombstones,
} = module.exports

function word(id, eventAt, extra = {}) {
  return {
    id,
    word: extra.word ?? id,
    reading: '',
    definition: '',
    notes: '',
    context: '',
    sourceUrl: '',
    tags: {},
    createdAt: eventAt,
    updatedAt: eventAt,
    stats: {
      easeFactor: 2.5,
      interval: 0,
      repetitions: 0,
      nextReviewAt: 0,
      lastReviewedAt: 0,
      correctCount: 0,
      wrongCount: 0,
      recentHistory: [],
    },
    ...extra,
  }
}

const oldLocal = { kind: 'upsert', source: 'local', word: word('w1', 100) }
const newCloud = { kind: 'upsert', source: 'cloud', word: word('w1', 200) }
assert.equal(chooseWordMergeCandidate([oldLocal, newCloud]), newCloud)

const live = { kind: 'upsert', source: 'local', word: word('w2', 300) }
const newerDelete = { kind: 'delete', source: 'tombstone', tombstone: { id: 'w2', deletedAt: 400 } }
assert.equal(chooseWordMergeCandidate([live, newerDelete]), newerDelete)

const newerLive = { kind: 'upsert', source: 'local', word: word('w3', 500) }
const olderDelete = { kind: 'delete', source: 'tombstone', tombstone: { id: 'w3', deletedAt: 450 } }
assert.equal(chooseWordMergeCandidate([newerLive, olderDelete]), newerLive)

const sameTimeLive = { kind: 'upsert', source: 'local', word: word('w4', 600) }
const sameTimeDelete = { kind: 'delete', source: 'tombstone', tombstone: { id: 'w4', deletedAt: 600 } }
assert.equal(chooseWordMergeCandidate([sameTimeLive, sameTimeDelete]), sameTimeDelete)

const deviceA = { kind: 'upsert', source: 'cloud', word: word('w5', 700, { updatedByDeviceId: 'a' }) }
const deviceB = { kind: 'upsert', source: 'local', word: word('w5', 700, { updatedByDeviceId: 'b' }) }
assert.equal(compareWordMergeCandidates(deviceB, deviceA) > 0, true)
assert.equal(chooseWordMergeCandidate([deviceA, deviceB]), deviceB)

const localFallback = { kind: 'upsert', source: 'local', word: word('w6', 800) }
const cloudTie = { kind: 'upsert', source: 'cloud', word: word('w6', 800) }
assert.equal(chooseWordMergeCandidate([cloudTie, localFallback]), localFallback)

const plain = (value) => JSON.parse(JSON.stringify(value))
assert.deepEqual(plain(normalizeDeletedWordTombstones(['b', 'a']).map(t => t.id)), ['a', 'b'])
assert.deepEqual(
  plain(normalizeDeletedWordTombstones({ z: { deletedAt: 1 }, a: { id: 'a', deletedAt: 2 }, z2: { id: 'z', deletedAt: 3 } })),
  [{ id: 'a', deletedAt: 2 }, { id: 'z', deletedAt: 3 }],
)

console.log('syncMerge tests passed')
