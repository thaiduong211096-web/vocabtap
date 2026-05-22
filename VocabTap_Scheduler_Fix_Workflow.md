# VocabTap Scheduler Fix Workflow

> Architect/reviewer pass. Reconciles `vocabtap_v2_scheduler_report.md` and `vocabtap_fix_plan.md` against the actual TypeScript source in `vocabtap-1.7.0-src-extracted/`. **No code is changed by this document.**

## 0. Sources of truth

This workflow treats the following as authoritative:

1. **`vocabtap_v2_scheduler_report.md`** — bug taxonomy (BUG-1..BUG-7), behavioral evidence from 21 quiz rounds, proposed fix shapes (FIX-1..FIX-7).
2. **`vocabtap_fix_plan.md`** — phase decomposition, dependencies, rollback strategy.
3. **Live source under `src/`** in this repo. This document overrides the minified-bundle file/line references in the plan/report wherever they conflict with the live source.

The plan/report were written against `dist-v2-dev.zip` (minified). All function references like `Yt()`, `Gr()`, `Rt()`, `bl()` etc. are bundler-renamed. The mapping table in section 1 is the single source of truth for "what to actually edit".

## 1. Minified → real TypeScript mapping

### 1.1. Files

| Plan/report path | Real TypeScript path |
|---|---|
| `storage-CT1mnd2L.js` (scheduler part) | `src/shared/rotatingScheduler.ts` |
| `storage-CT1mnd2L.js` (persistence part) | `src/shared/storage.ts` |
| `QuizCard-CWwbSQYO.js` | `src/quiz/QuizCard.tsx` |
| `sync.js` / `sync-DY3-87iY.js` | `src/shared/sync.ts` |
| `dailyStats-CZVTiF9V.js` | `src/shared/dailyStats.ts` |
| `index.ts-B72FbhqJ.js` | `src/background/index.ts` |
| `index.html.js` / `index.html-CwLTbB3M.js` (Options "Today" table) | `src/options/DailyStatsPanel.tsx` (rendered inside `src/options/StatsPanel.tsx`, fed by `src/options/Options.tsx`) |
| V2 dry-run controller (in QuizCard chunk) | `src/core/quiz/controllers/v2QuizController.ts` + `src/core/quiz/controllers/hiddenInternalV2Mode.ts` |
| `dailyStatsSync` | `src/shared/dailyStatsSync.ts` |
| `syncCounterBuffer` (`VT`, `CT`) | `src/shared/syncCounterBuffer.ts` |
| Milestone gate (`IT`) | `src/shared/syncMilestone.ts` |

### 1.2. Functions / identifiers

| Plan/report symbol | Real TypeScript symbol | Location |
|---|---|---|
| `Yt()` build round | `buildRoundScheduleFromPersistentPool` (production path) and `buildRoundSchedule` | `src/shared/rotatingScheduler.ts:453`, `:434` |
| `$t()` auto-quiz round | `buildAutoQuizSession` | `src/shared/rotatingScheduler.ts:957` |
| `Le()` priority list | `buildPriorityCandidates` | `src/shared/rotatingScheduler.ts:340` |
| `At()` swap-in / rotate | `rotateActivePool` | `src/shared/rotatingScheduler.ts:403` |
| `ae()` eligibility | `isEligibleForPersistentActive` (round selection) and `isWordReviewableByScheduler` (top-level due check) | `src/shared/rotatingScheduler.ts:327`, `:900` |
| `j()` due check | `isDueByTime` | `src/shared/rotatingScheduler.ts:295` |
| `Rt()` pool transitions | `getNextSchedulerPoolAfterAnswer` | `src/shared/rotatingScheduler.ts:639` |
| `Gr()` apply review outcome (QuizCard) | `applyReviewOutcome` (private fn) | `src/quiz/QuizCard.tsx:252` |
| `Xt()` auto-quiz answer | `applyAutoQuizAnswer` | `src/shared/rotatingScheduler.ts:1064` |
| `nt()` minNewPerRound | `settings.minNewPerRound` (read directly) + `getAutoQuizQuota` | `src/shared/types.ts:152` (default), `src/shared/rotatingScheduler.ts:912` |
| `De()` apply word + persist | `applySingleWordUpdate` | `src/quiz/QuizCard.tsx:826` |
| `Ct()` debounced disk save | `scheduleWordsWrite` | `src/quiz/QuizCard.tsx:789` |
| `St()` 45s flush | `pendingWordsFlushRef` `setTimeout(..., 45_000)` inside `scheduleWordsWrite` | `src/quiz/QuizCard.tsx:796–800` |
| `xt()` write `wordProgressPatches` | `saveWordProgressPatches` (storage) wrapped by `persistProgressPatchesImmediate` (QuizCard) | `src/shared/storage.ts:315`, `src/quiz/QuizCard.tsx:778` |
| `Et()` merge patches into `words` | `flushWordProgressPatchesToWords` (storage) wrapped by `writeWordsImmediate` (QuizCard) | `src/shared/storage.ts:339`, `src/quiz/QuizCard.tsx:785` |
| `te()` read words (with patches) | `getWords` | `src/shared/storage.ts:271` |
| `er()` record daily attempt | `recordDailyAttempt` | `src/shared/dailyStats.ts:118` |
| `tr()` record daily quiz session | `recordDailyQuizSession` | `src/shared/dailyStats.ts:172` |
| `bl()` / `qw()` sync update progress | `updateWordProgressInCloud` → `routeProgressPatch` | `src/shared/sync.ts:1120`, `:1144` |
| `IT()` milestone change check | `isMilestoneChange` | `src/shared/syncMilestone.ts:66` |
| `VT()` syncCounterBuffer write | `appendCounterPatch` | `src/shared/syncCounterBuffer.ts:142` |
| `CT()` last-synced read | `getLastSyncedStats` | `src/shared/syncCounterBuffer.ts:49` |
| `fw()` mark dirty | `markWordDirty` + `scheduleDirtyWordMark` | `src/shared/sync.ts:1063` |
| `lf()` cloud push flush | `flushPendingWordProgressSync` | `src/shared/sync.ts:1214` |
| `Te.current` pending map | `pendingWordProgressByIdRef` | `src/quiz/QuizCard.tsx:758` |
| `appendIntegrityLog` (Phase 0 telemetry) | `appendIntegrityLog` | `src/quiz/QuizCard.tsx:802` |

### 1.3. Important corrections to the plan/report assumptions

- **The plan assumed Daily-UI bypasses `getWords()`.** Live source: `src/options/Options.tsx:112` already calls `getWords()` which merges `wordProgressPatches` internally (`src/shared/storage.ts:271`). The remaining persistence gap is *upstream* of `getWords`: QuizCard's `pendingWordProgressByIdRef` holds answered words for up to **350 ms** before any `chrome.storage.local["wordProgressPatches"]` write, and up to **45 s** before merge into `words`. If the user closes the popup inside that window, the in-memory pending map is lost. `beforeunload` *tries* to call `flushWordsWriteNow()` (`src/quiz/QuizCard.tsx:1242–1248`) but it's not awaited, matching BUG-1.
- **`isWordReviewableByScheduler` (`:900`) already implements proper mastered due/stale handling.** The actual BUG-2 lives at two other places:
  1. `isEligibleForPersistentActive` (`:331`) — `if (pool === 'masteredPool') return true` unconditionally re-admits mastered words into the persistent active pool every round.
  2. `buildPriorityCandidates` (`:387`) — `pickFromPool(allMastered, totalCount, used, selected)` dumps the entire mastered pool into the candidate list after the quota-controlled `dueMastered` and `masteredRandomCandidates` already ran. This is the "x(l, y, s, a)" line in the report.
- **`isDueByTime` (`:295`)** matches BUG-4 exactly: `return nextReviewAt <= 0 || nextReviewAt <= now`.
- **`applyReviewOutcome` in `QuizCard.tsx:252`** does not touch `autoLearnType / autoLearnProgress` — confirms BUG-3.
- **No `firstSeenAt` field on `Word['stats']`.** Plan section 3.3 references it but the live equivalent is `autoLearnStartedAt` (`src/shared/types.ts:81`) which is already populated by `applyAutoQuizAnswer`. `firstSeenAt` exists only on `DailyWordEntry` (`src/shared/dailyStats.ts:29`) and `EngagementState` (`src/shared/engagement.ts:7`).
- **No `maxNewPerRound` setting exists.** Phase 3.2 adaptive `nt()` will need to add it to `Settings` in `src/shared/types.ts` and to `sanitizeSettings` in `src/shared/storage.ts`.
- **`routeProgressPatch` (`src/shared/sync.ts:1144`) already buffers counter-only patches into `syncCounterBuffer` unconditionally** (via `appendCounterPatch`). The behaviour described in plan section "Phase 1.2 — Thay đổi trong sync" is **already partially in place**: it does NOT skip local write when `!currentUser`. The real gap is that `appendCounterPatch` writes to `syncCounterBuffer` *not* `words`. So the report's framing of BUG-1 stands; the proposed `bl()` rewrite in plan 1.2 is largely a no-op against current source — Phase 1 should focus on QuizCard's flush timing, not on rewriting `routeProgressPatch`.
- **V2 status**: `enableV2QuizCore` is `false` by default everywhere; `hiddenInternalV2Mode.ts` enforces `dryRunOnly: true` and `allowProductionWrites: false`. Production is V1 only. V2 core tests already pass (`tools/test-v2-quiz-core.mjs`, 47/47).

## 2. Non-negotiable constraints

These apply to every phase:

- **Do not enable V2 production.** V2 stays dry-run/shadow until Phase 5 explicitly evaluates it. Hidden V2 config defaults (`enabled: false`, `dryRunOnly: true`, `allowProductionWrites: false`) must remain intact.
- **Do not rewrite unrelated UI.** No restyling, no component splitting, no Tailwind/i18n refactors. Only touch code paths named in the phase.
- **Do not optimise for short-term accuracy only.** Stable cards being demoted from saturation will *reduce* observed accuracy temporarily. That is expected. Do not add band-aids that inflate accuracy at the cost of scheduler correctness.
- **Do not implement all phases at once.** One phase = one commit (or one small commit cluster) = one verification pass before the next starts.
- **Preserve user data.** No destructive migrations. Any data healer (e.g. clearing stale `autoLearnType`) must be idempotent and gated on conditions that cannot trigger false-positive deletions. Always read-modify-write through the existing `sanitizeSettings` / migration helpers in `src/shared/storage.ts`.
- **Do not weaken or delete existing tests.** Specifically `tools/test-v2-quiz-core.mjs`, `tools/test-auto-quiz.mjs`, `tools/test-sync-merge.mjs`. New tests are additive.
- **Touch only what's required.** Every changed line must trace to a phase deliverable. If you notice unrelated dead code or style drift, note it but do not fix it.

## 3. Phase order (preserved from `vocabtap_fix_plan.md`)

```
Phase 0  →  Phase 1  →  Phase 2  →  Phase 3  →  Phase 4  →  Phase 5
telemetry   atomic     masteredPool  newFollowUp  autoLearn   V2 decision
baseline    persist    eligibility   + cooldown   / MỚI         (gate)
                       + cap                       parity
```

Phase 4 can run in parallel with Phase 2 / Phase 3 once Phase 1 lands (matches plan section "Tổng kết timeline"). Phase 5 only starts after Phases 1–4 are merged and verified.

## 4. Phase details

Each phase below uses the format requested:

- **Files to edit** (live TS source)
- **Exact functions to inspect**
- **Intended behavior change**
- **Tests to run**
- **Manual verification**
- **Rollback plan**

### Phase 0 — Telemetry / verification baseline

Source-of-truth: report §3 (BUG-1 evidence requires telemetry to confirm); plan §"Phase 0".

- **Files to edit**
  - `src/quiz/QuizCard.tsx` (expose existing integrity log; optionally add one debug-only counter)
  - `src/options/StatsPanel.tsx` *or* `src/options/DailyStatsPanel.tsx` (add a dev-only "Export integrity log" button — gated on a non-default condition so it doesn't ship to normal users)
  - `src/shared/storage.ts` (optional: add one `console.debug` inside `flushWordProgressPatchesToWords` reporting `{patchedCount, wordIds.length}`; remove before Phase 1 lands if noisy)
- **Exact functions to inspect**
  - `appendIntegrityLog` (`src/quiz/QuizCard.tsx:802`) — already writes to `chrome.storage.local[INTERNAL_V2_INTEGRITY_LOG_KEY]`
  - `flushWordProgressPatchesToWords` (`src/shared/storage.ts:339`) — confirm what it logs today
  - `recordDailyAttempt` (`src/shared/dailyStats.ts:118`) — confirm timestamp ordering vs `applySingleWordUpdate`
- **Intended behavior change**
  - **None to logic.** Pure observability. Output: an export path for the existing integrity log + one breadcrumb when patch→words merge runs. Goal is to be able to *prove* whether a "0/0/0" row in DailyStatsPanel happened because (a) `wordProgressPatches` never got written, (b) `flushWordProgressPatchesToWords` never ran, or (c) Daily UI snapshotted before the merge.
  - Also: create a "scheduler test deck" workflow — written instructions in this document, not code. User creates a deck with 30–40 fresh words; that deck is used to verify every later phase without touching production data.
- **Tests to run**
  - `npm exec tsc -- --noEmit`
  - `npm run test:auto-quiz`
  - `npm run test:sync-merge`
  - `node tools/test-v2-quiz-core.mjs`
  - (`npm run test:quiz-outcome` remains a known-stale harness — do not auto-fix it in Phase 0)
- **Manual verification**
  - Open extension, run 1 quiz of 10 questions on the test deck. Click new "Export integrity log" button. Confirm log has 10 entries with `wordId`, `correctnessBefore`, `correctnessAfter`, `schedulerPoolBefore`, `schedulerPoolAfter`.
  - Close popup mid-quiz at question 5. Reopen popup. Confirm whether questions 1–5 made it to `words` (lifetime) or not. This baseline is needed to measure Phase 1's fix.
- **Rollback plan**
  - Revert the single Phase 0 commit. No data risk because Phase 0 is observation-only.

### Phase 1 — Atomic persistence (BUG-1)

Source-of-truth: report §3.1, §4.1; plan §"Phase 1".

- **Files to edit**
  - `src/quiz/QuizCard.tsx` (primary)
  - Possibly `src/shared/storage.ts` (only if a new helper is needed; do not change `getWords`/`saveWordProgressPatches`/`flushWordProgressPatchesToWords` semantics)
  - `src/shared/sync.ts` — **do not touch unless Phase 0 proves a missing local-write path**. The live `routeProgressPatch` already buffers unconditionally; the gap diagnosed in plan §1.2 is largely closed.
- **Exact functions to inspect**
  - `applySingleWordUpdate` (`src/quiz/QuizCard.tsx:826`) — currently calls `scheduleWordsWrite` (debounced 350 ms patch, 45 s merge). The fix is to make patch-write `await`-ed before `recordDailyAttempt` runs.
  - `scheduleWordsWrite` (`src/quiz/QuizCard.tsx:789`) — likely **kept** but called only as a fallback after sync write succeeds. Decide whether to keep the 45 s safety net.
  - `persistProgressPatchesImmediate` (`src/quiz/QuizCard.tsx:778`) — already exists; reuse it.
  - `writeWordsImmediate` (`src/quiz/QuizCard.tsx:785`) — already exists; reuse it.
  - `flushWordsWriteNow` (`src/quiz/QuizCard.tsx:815`) — already used in `beforeunload`; verify it still fires after the change.
  - The two call sites that invoke `applySingleWordUpdate` followed by `sendWordProgressSyncMessage` and `recordDailyAttempt` near `src/quiz/QuizCard.tsx:1326` and `:1034`.
  - `selfWroteWordsAtRef` / `SELF_ECHO_WINDOW_MS` (`src/quiz/QuizCard.tsx:772–777`) — must continue to suppress self-echo after the change.
- **Intended behavior change**
  - After every answer (not just the last question), the lifetime stats for that word are written to `chrome.storage.local["wordProgressPatches"]` **before** `recordDailyAttempt` returns. Optionally also merged into `words` per answer, or per micro-batch of N answers, whichever keeps perf acceptable.
  - `beforeunload` no longer races; the only thing left in-memory at unload is the cloud-sync side, which is best-effort by design.
  - Daily UI should never again show `0/0/0/X.Xs` for a word that *was* answered.
- **Tests to run**
  - Same 4 safe checks as Phase 0.
  - Add a new test under `tools/` (e.g. `tools/test-quizcard-persistence.mjs`) that simulates an answer flow against an in-memory `chrome.storage` shim and asserts that `wordProgressPatches` contains the answered word before `recordDailyAttempt` resolves. Reuse the existing harness in `tools/test-auto-quiz.mjs` as a template.
- **Manual verification**
  - On the test deck: answer 5 questions, close popup, reopen → all 5 must show non-zero lifetime in DailyStatsPanel.
  - Answer 10 questions, do not close → DailyStatsPanel shows the full 10 with lifetime counts.
  - Export integrity log; for every entry `correctnessAfter === true` must correspond to `correctCount` increment visible in DailyStatsPanel after refresh.
- **Rollback plan**
  - Revert Phase 1 commit. Behaviour returns to the debounced 350 ms + 45 s model. No data is lost: pre-Phase-1 data in `words` and `wordProgressPatches` keeps the same shape (no schema change in this phase).
  - If a regression is found after Phase 2+ are landed, Phase 1 alone can still be reverted because Phases 2–4 do not depend on the *internals* of `applySingleWordUpdate`, only on `getNextSchedulerPoolAfterAnswer` / scheduler logic.

### Phase 2 — masteredPool eligibility / cap (BUG-2, BUG-4)

Source-of-truth: report §3.2, §3.4, §4.2, §4.4; plan §"Phase 2".

- **Files to edit**
  - `src/shared/rotatingScheduler.ts` (primary, the only file in this phase if possible)
- **Exact functions to inspect**
  - `isEligibleForPersistentActive` (`:327`) — change `if (pool === 'masteredPool') return true` to honour `isDueByTime` + new `isStaleMastered` predicate.
  - `buildPriorityCandidates` (`:340`) — remove or strongly cap the `pickFromPool(allMastered, totalCount, used, selected)` line at `:387`. Keep `dueMastered` (`:353`) and `masteredRandomCandidates` (`:356–362`) as the only mastered admission paths.
  - `isDueByTime` (`:295`) — change to `return nextReviewAt > 0 && nextReviewAt <= now`. Audit every call site (six in this file plus `isWordReviewableByScheduler`).
  - `isWordReviewableByScheduler` (`:900`) — verify still correct after `isDueByTime` change.
  - `buildRoundScheduleFromPersistentPool` (`:453`) — add hard cap: mastered words in final `roundWords` may not exceed `max(1, floor(roundSize * 0.15))`. Refill from learning / relearn / newQueue / non-mastered review if cap is hit.
  - Constants `MASTERED_REVIEW_INTERVAL_DAYS` (`:28`), `MASTERED_RANDOM_REVIEW_MIN_AGE_DAYS` (`:29`) — leave values alone, only ensure they are honoured.
- **Intended behavior change**
  - Mastered cards with `nextReviewAt` in the future and `lastReviewedAt` recent (< `MASTERED_RANDOM_REVIEW_MIN_AGE_DAYS` ago) are excluded from the priority list entirely.
  - Each 10-question round contains at most 1–2 mastered words.
  - Cards whose `nextReviewAt === 0` (legacy / migration) are NOT auto-considered due. A migration in `src/shared/storage.ts` (inside the existing `migrateWordsForScheduler` flow) sets `nextReviewAt = now` for words with pool ∈ `{recentReviewPool, masteredPool}` and `nextReviewAt <= 0` — once, idempotently.
- **Tests to run**
  - All 4 safe checks.
  - Add scheduler unit tests under `tools/` (e.g. `tools/test-scheduler-mastered-cap.mjs`) that build a synthetic word list with 50 mastered words and verify a 10-card round contains ≤ 2 mastered.
  - Add a `nextReviewAt = 0` migration test.
- **Manual verification**
  - On test deck (pre-populated with ≥ 20 mastered words), run 10 rounds. Track top-10 of each round: total mastered occurrences across 10 rounds must be ≤ 20 (i.e. ≤ 2/round on average) instead of the current ~30+.
  - Confirm no single "stable card" (e.g. equivalent of やたら / くじける in user data) appears > once per 3 consecutive rounds.
  - Confirm new-card admission rate is unchanged from Phase 1 baseline (Phase 3 will improve it; Phase 2 must not regress).
- **Rollback plan**
  - Revert Phase 2 commit. Mastered words flood the pool again but data is intact.
  - The `nextReviewAt = 0` migration is one-way at the data level; rolling back the code does not re-zero the field. This is intentional — `nextReviewAt = now` is a valid value under any version.

### Phase 3 — newFollowUp + cooldown (BUG-5, BUG-6)

Source-of-truth: report §3.5, §3.6, §4.5, §4.6; plan §"Phase 3".

- **Files to edit**
  - `src/shared/rotatingScheduler.ts` (primary)
  - `src/shared/types.ts` (add `maxNewPerRound: number` to `Settings`, default 3)
  - `src/shared/storage.ts` (extend `sanitizeSettings` to clamp `maxNewPerRound` to `[base, 5]`)
- **Exact functions to inspect**
  - `buildRoundScheduleFromPersistentPool` (`:453`) — main entry; needs cooldown logic.
  - `rotateActivePool` (`:403`) — already references `lastRoundWordIds` for replacement targeting (`:410`, `:416`). Cooldown must layer on top, **not** weaken weak-card priority.
  - `buildPriorityCandidates` (`:340`) — add follow-up boost: words with `autoLearnType === 'new'` and `consecutiveCorrect < LEARNING_GRADUATION_STREAK` get sticky priority for the configured follow-up window.
  - `LEARNING_GRADUATION_STREAK` (`:16`) — leave value, just reference.
  - `getAutoQuizQuota` (`:912`) — the auto-quiz path has its own quotas; do not break parity with the manual round.
  - Existing field `autoLearnStartedAt` (`Word['stats']`, see `src/shared/types.ts:81`) is the live equivalent of the report's `firstSeenAt`; use it.
- **Intended behavior change**
  - Stable/mastered/review cards that appeared in the previous round are deprioritised (not banned) for `ROUND_COOLDOWN` rounds. Weak/relearn/near-review cards bypass cooldown.
  - A word admitted as "new" (`autoLearnType === 'new'`) re-appears in at least 3 of the next 5 rounds until it reaches `consecutiveCorrect ≥ LEARNING_GRADUATION_STREAK` or until the 5-round follow-up window expires.
  - `nt()` analogue becomes adaptive: when `weakBacklog < 3` and `recentNewAdmissions < 5`, allow up to `settings.maxNewPerRound` new words instead of just `minNewPerRound`.
- **Tests to run**
  - All 4 safe checks.
  - Add scheduler unit tests covering: cooldown skipping stable cards, follow-up keeping new cards in subsequent rounds, adaptive `nt()` returning max when backlog is empty.
- **Manual verification**
  - Track one newly admitted word from the test deck: it must appear in at least 3 of the next 5 rounds.
  - Track a stable card (post-Phase-2): it must not appear in two consecutive rounds.
  - Confirm no round becomes "all new" when backlog is empty (cap is still 3 per round by default).
- **Rollback plan**
  - Revert Phase 3 commit. New cards starve again, stable cards may re-appear consecutively. No data loss.
  - The `maxNewPerRound` setting in `types.ts` is additive; if Phase 3 is rolled back but the setting was already written by `sanitizeSettings`, it remains a harmless extra field.

### Phase 4 — autoLearn / MỚI badge parity (BUG-3, BUG-7)

Source-of-truth: report §3.3, §3.7, §4.3; plan §"Phase 4".

- **Files to edit**
  - `src/quiz/QuizCard.tsx` (extend `applyReviewOutcome`)
  - Possibly `src/shared/rotatingScheduler.ts` (only if the parity logic is better placed alongside `applyAutoQuizAnswer`; prefer to keep the change inside QuizCard to minimise scheduler churn)
- **Exact functions to inspect**
  - `applyReviewOutcome` (`src/quiz/QuizCard.tsx:252`) — currently leaves `autoLearnType` / `autoLearnProgress` untouched.
  - `applyAutoQuizAnswer` (`src/shared/rotatingScheduler.ts:1064`) — reference implementation of the autoLearn progression rules (new: 0→5, relearn: 0→3).
  - `getAutoQuizLearningLabel` (`src/shared/rotatingScheduler.ts:937`) — reads `autoLearnType` + `autoLearnProgress` to render the MỚI / đã học / vừa học / học lại badge.
  - `isAutoLearningWord` (`src/shared/rotatingScheduler.ts:949` area) — used by `buildAutoQuizSession`; ensure clearing `autoLearnType` does not orphan a word from the auto-quiz pipeline mid-graduation.
- **Intended behavior change**
  - After every manual review answer (not just auto-quiz), `applyReviewOutcome` advances or clears `autoLearnType` / `autoLearnProgress` using the same rules `applyAutoQuizAnswer` already implements:
    - wrong → `autoLearnType = 'relearn'`, `autoLearnProgress = 0`
    - correct + currently `'new'` → progress++, clear at 5
    - correct + currently `'relearn'` → progress++, clear at 3
  - Optional one-shot data healer in `migrateWordsForScheduler` (`src/shared/rotatingScheduler.ts:261`): if `autoLearnType === 'new' && correctCount + wrongCount >= 10`, clear the type. Gated on a strict precondition to avoid clobbering legitimate state.
- **Tests to run**
  - All 4 safe checks.
  - Existing `tools/test-auto-quiz.mjs` must still pass (parity test).
  - Add a new test (`tools/test-quizcard-autolearn-parity.mjs`) that drives `applyReviewOutcome` through new-card graduation and confirms the badge clears.
- **Manual verification**
  - Admit a new card via auto-quiz, then answer it correctly 5 times through manual review (not auto-quiz). MỚI badge must disappear.
  - Answer a stable card incorrectly via manual review. Badge becomes "học lại"; after 3 correct, badge disappears.
- **Rollback plan**
  - Revert Phase 4 commit. Badge sticks on already-graduated words; scheduler unaffected. No data corruption.

### Phase 5 — V2 production decision

Source-of-truth: report §4.7; plan §"Phase 5".

This phase is a **go / no-go evaluation gate**, not an implementation phase. It runs only after Phases 1–4 are merged and verified for at least one user-driven verification window (≥ 20 quiz sessions on real data, no regression reports).

- **Files to inspect** (no edits until the gate decision is recorded)
  - `src/core/quiz/controllers/hiddenInternalV2Mode.ts` — current `dryRunOnly: true`, `allowProductionWrites: false` defaults
  - `src/core/quiz/controllers/v2QuizController.ts` — production write executors are currently `throw` stubs in hidden mode (see `validateHiddenInternalV2Mode` in `QuizCard.tsx`)
  - `src/quiz/QuizCard.tsx:840–1019` — the integration point where V2 batches are validated but UI stays V1-rendered
- **Exact functions to inspect**
  - `validateHiddenInternalV2Mode`
  - `createV2QuizController`
  - `resolveHiddenInternalV2QuizConfig`
- **Decision criteria** (must answer yes to all before option A)
  1. V1 has been stable for ≥ 7 days post-Phase-4 with no persistence regressions reported.
  2. V2 dry-run diagnostics from `appendIntegrityLog` show V2 selection overlap ≥ 80 % with V1 across 50+ recorded rounds.
  3. V2 core test count is still 47/47 and additional integration tests for the production write executors have been added.
  4. A user-facing kill switch in `Settings` exists so V2 can be turned off without a rebuild.
- **Options**
  - **Option A — enable V2**: implement real executors (`saveProgressPatch` → `saveWordProgressPatches`, `queueProgressSync` → background message, `recordDailyAttempt` → `recordDailyAttempt`, `recordDailyQuizSession` → `recordDailyQuizSession`), flip default to `enabled: true, dryRunOnly: false, allowProductionWrites: true`, gated behind the new settings kill switch.
  - **Option B — keep V2 hidden indefinitely**: leave defaults intact, optionally tree-shake V2 from the production bundle to reduce size. No behavioral change for users.
- **Tests to run**
  - All 4 safe checks plus newly added V2-production tests.
- **Manual verification**
  - Run 10 rounds with V2 enabled on a throwaway profile, compare progression to a V1 profile started from the same snapshot.
- **Rollback plan**
  - For option A: a single settings toggle disables V2 instantly. The code commit can be reverted; words written under V2 use the same `Word['stats']` schema, so V1 will continue from where V2 left off.
  - For option B: no rollback needed because nothing changed for production users.

## 5. Cross-phase test matrix

| Phase | `tsc` | `test:auto-quiz` | `test:sync-merge` | `test-v2-quiz-core` | new phase-specific test |
|---|---|---|---|---|---|
| 0 | required | required | required | required | n/a |
| 1 | required | required | required | required | new persistence harness |
| 2 | required | required | required | required | mastered-cap + `nextReviewAt=0` migration |
| 3 | required | required | required | required | cooldown + follow-up + adaptive `nt` |
| 4 | required | required | required | required | autoLearn parity |
| 5 | required | required | required | required | V2 production executors (only if Option A) |

`test:quiz-outcome` remains a known-stale harness throughout. Do not auto-update it; if Phase 1 or Phase 4 happens to break/fix its regex assumptions, document the change in the phase commit.

## 6. Branching and commit hygiene

- Base branch is `main` at commit `9a434b3` (`checkpoint-before-scheduler-fixes`).
- Suggested working branch name: `fix/scheduler-persistence-and-mastered-cap` (per plan §"Branch nháp đề nghị"). Subsequent phases can rebase on top of the previous phase's commit, or each phase can be its own branch and PR.
- One phase = one commit (or one small commit cluster + one test commit). Squash-merging is acceptable as long as the phase boundary is preserved in history.
- Phase commit message convention: `phase-N: <one-line summary>` to make `git bisect` trivial if a regression appears later.

## 7. Phase 0 readiness check

Required pre-conditions for Phase 0:

- [x] Source repo identified and writable: `vocabtap-1.7.0-src-extracted/`
- [x] Git rollback checkpoint exists: commit `9a434b3` on `main`
- [x] `.gitignore` safe: `node_modules/`, `dist*/`, `dist-v2-dev/`, `functions/lib/`, `release/`, `*.zip` ignored
- [x] Plan + report files committed alongside source: `vocabtap_v2_scheduler_report.md`, `vocabtap_fix_plan.md`
- [x] Workflow document committed: `VocabTap_Scheduler_Fix_Workflow.md` (this file)
- [x] Baseline safe checks pass: `tsc --noEmit`, `test:auto-quiz`, `test:sync-merge`, `test-v2-quiz-core.mjs`
- [x] Production path confirmed V1; V2 confirmed dry-run/shadow only
- [x] Known stale test `test:quiz-outcome` documented and explicitly excluded from Phase 0 fixes

**Verdict: Phase 0 can begin** as soon as the user gives explicit go-ahead. Phase 0 itself is observation-only and does not modify scheduler, persistence, sync, or QuizCard logic — it only exposes existing telemetry and adds at most one debug breadcrumb.

## Appendix A — Phase 0 manual verification (10-question test deck)

Use this procedure on a DEV build (`npm run build:v2-dev` → load `dist-v2-dev/` as unpacked) so the "Export V2 log" action and the verbose breadcrumb are visible. Production users never see either.

### A.1. Prepare a clean test deck

1. Open the extension Options page.
2. Create a new deck named e.g. `phase-0-test` (or `test-scheduler`).
3. Add 30–40 fresh words. Do NOT reuse a production deck — Phase 1/2 changes will perturb stats, and Phase 0 needs a baseline that can be compared cleanly.
4. Switch the active deck to `phase-0-test` from the deck selector.
5. In Settings, set `questionsPerSession = 10`.

### A.2. Take a single 10-question quiz

1. Open DevTools on the extension's quiz popup (right-click → Inspect, or use the standalone window). Set the console log level to include "Verbose" so `console.debug` lines surface.
2. Trigger one quiz (either manual review or auto-quiz; for Phase 0 the manual path is more interesting because BUG-1 lives there).
3. Answer all 10 questions. Note roughly how long the whole session took.
4. Observe the console. Expected breadcrumb shape:
   ```
   [VocabTap:storage] flushWordProgressPatchesToWords {patchedCount: N, wordIds: [...], truncated: false}
   ```
   Pre-Phase-1 behaviour: this breadcrumb fires **after** the 45 s debounce window, or on session-done, or on `beforeunload`. It is NOT expected to fire per-answer.

### A.3. Export and inspect the integrity log

1. Switch to the Options page → `Stats` tab.
2. Click the **"Export V2 log"** button in the sticky top bar (visible only on DEV builds).
3. A JSON file `vocabtap-integrity-log-YYYYMMDD-HHMMSS.json` downloads. Open it.
4. Confirm the file contains:
   - One entry per answered question (10 entries for a single 10-question session, more if previous sessions are still in the rolling 200-entry buffer).
   - Each entry has `wordId`, `batchId`, `sessionId`, `beforeV1Stats`, `afterV1Stats`, `simulatedV2Progress`, `recordedAt`, `warnings`.
   - The `summary` block reports `totalAttempts`, `suspiciousWordIds`, `integrityWarnings`.

### A.4. Reproduce BUG-1 (mid-session close)

1. Start a new 10-question quiz.
2. Answer questions 1–5.
3. Close the popup immediately (do **not** wait 45 s).
4. Reopen the Options page → `Stats` → `Today`.
5. **Expected (pre-Phase-1)**: some of those 5 words may show `0/0/0/X.Xs` in the Daily table, matching the report's BUG-1 evidence.
6. Wait a few seconds (the `flushPendingWordProgressSync` from background may catch up).
7. Re-export the integrity log. Confirm the log *does* contain all 5 answers even though the Daily UI does not.

This is the baseline. Phase 1 success criterion: after Phase 1 lands, repeating steps A.4.1–A.4.4 must show all 5 words with non-zero counts in the Daily UI.

### A.5. Optional — DevTools storage inspection

In DevTools, run in the extension's console:

```js
chrome.storage.local.get(['words', 'wordProgressPatches', '__vocabtapInternalV2IntegrityLog'], (r) => console.log(r))
```

Cross-check:

- `words[wordId].stats.correctCount + wrongCount` ↔ what the Daily table shows.
- `wordProgressPatches[wordId]` ↔ pending patch not yet merged into `words`.
- `__vocabtapInternalV2IntegrityLog.entries[*].wordId` ↔ what QuizCard logged for the answer.

Mismatch between integrity log and `words` (without a matching unmerged `wordProgressPatches` entry) is exactly the BUG-1 fingerprint.

### A.6. What Phase 0 must NOT do

- Do not change the order of `applySingleWordUpdate` → `saveWordProgressPatches` → `recordDailyAttempt` (that's Phase 1).
- Do not enable V2 production writes (that's Phase 5 and gated).
- Do not "fix" mastered pool flooding (that's Phase 2).
- Do not silence `test:quiz-outcome` even if its regex stops matching after later refactors.
