export const STANDARD_JLPT_LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1', 'Khác'] as const

export const JLPT_STYLE: Record<string, { bg: string; color: string; border: string }> = {
  N5: { bg: '#0f5132', color: '#d1fae5', border: '#16a34a' },
  N4: { bg: '#1e3a8a', color: '#dbeafe', border: '#2563eb' },
  N3: { bg: '#854d0e', color: '#fef3c7', border: '#d97706' },
  N2: { bg: '#9a3412', color: '#ffedd5', border: '#ea580c' },
  N1: { bg: '#991b1b', color: '#fee2e2', border: '#dc2626' },
  Khác: { bg: '#334155', color: '#f1f5f9', border: '#64748b' },
}

export const JLPT_FALLBACK_STYLE = { bg: '#243246', color: '#dbe7f4', border: '#5f7288' }

export function getJlptStyle(level?: string | null) {
  if (!level) return JLPT_FALLBACK_STYLE
  return JLPT_STYLE[level] ?? JLPT_FALLBACK_STYLE
}

export function normalizeJlptLabel(level?: string | null): string | undefined {
  const trimmed = level?.trim()
  if (!trimmed) return undefined
  const upper = trimmed.toUpperCase()
  if (/^N[1-5]$/.test(upper)) return upper
  if (trimmed.toLowerCase() === 'khác') return 'Khác'
  return trimmed
}

export function compareJlptLabels(a?: string | null, b?: string | null): number {
  const aLabel = normalizeJlptLabel(a) ?? ''
  const bLabel = normalizeJlptLabel(b) ?? ''
  const aIndex = STANDARD_JLPT_LEVELS.indexOf(aLabel as (typeof STANDARD_JLPT_LEVELS)[number])
  const bIndex = STANDARD_JLPT_LEVELS.indexOf(bLabel as (typeof STANDARD_JLPT_LEVELS)[number])

  if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex
  if (aIndex !== -1) return -1
  if (bIndex !== -1) return 1
  return aLabel.localeCompare(bLabel, 'vi')
}

export function buildJlptFilterOptions(values: Array<string | undefined>): string[] {
  const normalized = new Set<string>()
  for (const value of values) {
    const label = normalizeJlptLabel(value)
    if (label) normalized.add(label)
  }

  const standard = STANDARD_JLPT_LEVELS.filter((level) => normalized.has(level))
  const custom = [...normalized]
    .filter((level) => !STANDARD_JLPT_LEVELS.includes(level as (typeof STANDARD_JLPT_LEVELS)[number]))
    .sort((a, b) => a.localeCompare(b, 'vi'))

  return [...standard, ...custom]
}
