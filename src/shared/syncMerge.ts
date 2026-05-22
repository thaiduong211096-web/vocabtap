import type { Word } from './types'

export interface WordTombstone {
  id: string
  deletedAt: number
  updatedByDeviceId?: string
  syncSchemaVersion?: number
}

export type WordMergeCandidate =
  | { kind: 'upsert'; word: Word; source: 'local' | 'cloud' }
  | { kind: 'delete'; tombstone: WordTombstone; source: 'tombstone' }

function timestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function candidateId(candidate: WordMergeCandidate): string {
  return candidate.kind === 'upsert' ? candidate.word.id : candidate.tombstone.id
}

function candidateDeviceId(candidate: WordMergeCandidate): string {
  return candidate.kind === 'upsert'
    ? candidate.word.updatedByDeviceId ?? ''
    : candidate.tombstone.updatedByDeviceId ?? ''
}

function isValidCandidate(candidate: WordMergeCandidate): boolean {
  if (candidate.kind === 'delete') return candidate.tombstone.id.trim().length > 0
  return candidate.word.id.trim().length > 0 && candidate.word.word.trim().length > 0
}

export function getWordEventAt(word: Partial<Word>): number {
  return Math.max(
    timestamp(word.updatedAt),
    timestamp(word.stats?.progressResetAt),
    timestamp(word.stats?.lastPoolTransitionAt),
    timestamp(word.stats?.lastReviewedAt),
    timestamp(word.createdAt),
  )
}

export function getCandidateEventAt(candidate: WordMergeCandidate): number {
  return candidate.kind === 'upsert'
    ? getWordEventAt(candidate.word)
    : timestamp(candidate.tombstone.deletedAt)
}

export function compareWordMergeCandidates(a: WordMergeCandidate, b: WordMergeCandidate): number {
  const aValid = isValidCandidate(a)
  const bValid = isValidCandidate(b)
  if (aValid !== bValid) return aValid ? 1 : -1

  const aEventAt = getCandidateEventAt(a)
  const bEventAt = getCandidateEventAt(b)
  if (aEventAt !== bEventAt) return aEventAt > bEventAt ? 1 : -1

  if (a.kind !== b.kind) {
    const aExplicitDelete = a.kind === 'delete' && timestamp(a.tombstone.deletedAt) > 0
    const bExplicitDelete = b.kind === 'delete' && timestamp(b.tombstone.deletedAt) > 0
    if (aExplicitDelete !== bExplicitDelete) return aExplicitDelete ? 1 : -1
    if (a.kind === 'delete') return -1
    if (b.kind === 'delete') return 1
  }

  const deviceCompare = candidateDeviceId(a).localeCompare(candidateDeviceId(b))
  if (deviceCompare !== 0) return deviceCompare

  const idCompare = candidateId(a).localeCompare(candidateId(b))
  if (idCompare !== 0) return idCompare

  if (a.source !== b.source) {
    if (a.source === 'local') return 1
    if (b.source === 'local') return -1
  }

  return 0
}

export function chooseWordMergeCandidate(candidates: WordMergeCandidate[]): WordMergeCandidate | null {
  let winner: WordMergeCandidate | null = null
  for (const candidate of candidates) {
    if (!winner || compareWordMergeCandidates(candidate, winner) > 0) winner = candidate
  }
  return winner
}

export function normalizeDeletedWordTombstones(raw: unknown): WordTombstone[] {
  const byId = new Map<string, WordTombstone>()
  const add = (value: unknown, fallbackId?: string) => {
    if (typeof value === 'string') {
      const id = value.trim()
      if (id) byId.set(id, { id, deletedAt: 0 })
      return
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const record = value as Record<string, unknown>
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : fallbackId?.trim()
    if (!id) return
    const tombstone: WordTombstone = {
      id,
      deletedAt: timestamp(record.deletedAt),
      updatedByDeviceId: typeof record.updatedByDeviceId === 'string' ? record.updatedByDeviceId : undefined,
      syncSchemaVersion: typeof record.syncSchemaVersion === 'number' && Number.isFinite(record.syncSchemaVersion) ? record.syncSchemaVersion : undefined,
    }
    const existing = byId.get(id)
    if (!existing || tombstone.deletedAt >= existing.deletedAt) byId.set(id, tombstone)
  }

  if (Array.isArray(raw)) {
    for (const item of raw) add(item)
  } else if (raw && typeof raw === 'object') {
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) add(value, id)
  }

  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id))
}
