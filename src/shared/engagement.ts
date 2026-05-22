const DAY_MS = 24 * 60 * 60 * 1000
const REVIEW_PROMPT_LATER_DELAY_MS = 3 * DAY_MS

export const ENGAGEMENT_STORAGE_KEY = 'engagement'

export interface EngagementState {
  firstSeenAt: number
  onboardingDone: boolean
  reviewPromptDismissed: boolean
  reviewPromptRated: boolean
  reviewPromptLastShownAt: number
  reviewPromptShowCount: number
}

export const DEFAULT_ENGAGEMENT_STATE: EngagementState = {
  firstSeenAt: 0,
  onboardingDone: false,
  reviewPromptDismissed: false,
  reviewPromptRated: false,
  reviewPromptLastShownAt: 0,
  reviewPromptShowCount: 0,
}

function sanitizeEngagementState(value?: Partial<EngagementState>): EngagementState {
  return {
    firstSeenAt: typeof value?.firstSeenAt === 'number' && Number.isFinite(value.firstSeenAt) ? value.firstSeenAt : 0,
    onboardingDone: value?.onboardingDone === true,
    reviewPromptDismissed: value?.reviewPromptDismissed === true,
    reviewPromptRated: value?.reviewPromptRated === true,
    reviewPromptLastShownAt: typeof value?.reviewPromptLastShownAt === 'number' && Number.isFinite(value.reviewPromptLastShownAt) ? value.reviewPromptLastShownAt : 0,
    reviewPromptShowCount: typeof value?.reviewPromptShowCount === 'number' && Number.isFinite(value.reviewPromptShowCount) ? Math.max(0, Math.floor(value.reviewPromptShowCount)) : 0,
  }
}

export async function getEngagementState(): Promise<EngagementState> {
  const result = await chrome.storage.local.get(ENGAGEMENT_STORAGE_KEY)
  return sanitizeEngagementState(result[ENGAGEMENT_STORAGE_KEY] as Partial<EngagementState> | undefined)
}

export async function updateEngagementState(patch: Partial<EngagementState>): Promise<EngagementState> {
  const current = await getEngagementState()
  const next = sanitizeEngagementState({ ...current, ...patch })
  await chrome.storage.local.set({ [ENGAGEMENT_STORAGE_KEY]: next })
  return next
}

export async function ensureFirstSeenAt(now = Date.now()): Promise<EngagementState> {
  const current = await getEngagementState()
  if (current.firstSeenAt > 0) return current
  return updateEngagementState({ firstSeenAt: now })
}

export function shouldShowReviewPrompt(state: EngagementState, now = Date.now()): boolean {
  if (state.reviewPromptDismissed || state.reviewPromptRated) return false
  if (state.firstSeenAt <= 0) return false
  if (now - state.firstSeenAt < DAY_MS) return false
  if (state.reviewPromptLastShownAt > 0 && now - state.reviewPromptLastShownAt < REVIEW_PROMPT_LATER_DELAY_MS) return false
  return state.reviewPromptShowCount < 3
}

export async function markReviewPromptShown(now = Date.now()): Promise<EngagementState> {
  const current = await getEngagementState()
  return updateEngagementState({
    reviewPromptLastShownAt: now,
    reviewPromptShowCount: current.reviewPromptShowCount + 1,
  })
}
