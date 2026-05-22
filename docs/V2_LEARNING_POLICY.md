# VocabTap V2 Learning Policy

V2 quiz learning is the new source of truth. V1 remains a legacy fallback and a diagnostic comparison reference only. V2 does not try to perfectly clone V1 scheduler behavior.

## Safety boundaries

- V2 stays disabled for normal users until hidden/internal mode is introduced.
- V2 diagnostics and preview tools remain dry-run/read-only.
- Production storage and sync writes are not replaced in this phase.
- A batch must never contain duplicate `wordId`.
- A word answered wrong can return soon, but only in a future batch.
- Current-batch `lockedWordIds` always prevent same-batch repeat.

## Batch composition source of truth

| Batch size | Max new words | Max stable words | Max mastered words | Weak-backlog new cap |
| --- | ---: | ---: | ---: | ---: |
| 1-4 | 1 | 0 | 0 | 0 |
| 5-9 | 2 | 1 | 0 | 1 |
| 10-14 | 2 | 1 | 0 | 1 |
| 15+ | 3 | 2 | 1 | 1 |

Weak backlog means at least 3 available priority candidates from flagged, relearning, learning, or due review pools.

## Priority order

1. Flagged words.
2. Relearning/weak words.
3. Learning words.
4. Due review words.
5. New words within quota.
6. Stable rotation within low-frequency cap.
7. Mastered rotation within rare cap.

Stable/mastered words must not crowd out weak, relearning, learning, or due review words.

## New word injection

- New words are admitted gradually by batch-size band.
- Weak backlog reduces new admissions to the weak-backlog cap.
- Healthy queues allow the normal new-word cap.
- New-word-heavy decks still do not flood a batch.

## Stable/mastered rotation

- Stable words rotate only after the stable rotation minimum age.
- Mastered words rotate only after the mastered rotation minimum age.
- Mastered words are excluded for batch sizes under 15 and remain rare for large batches.

## Cooldown and timing

- Wrong answers return after 5 minutes minimum and before the 30-minute wrong-return window policy.
- Correct answers are pushed beyond the wrong-return window.
- Stable words use a 7-day base interval.
- Mastered words use a 30-day base interval.
- Every transition uses at least a 1 ms future eligibility delay.

## Expected scenario behavior

### Batch size 1-4

- Prefer weak/relearning/learning/due work.
- Admit at most 1 new word only when there is no meaningful weak backlog.
- Do not sample stable/mastered words.

### Batch size 5-9

- Prefer weak/relearning/learning/due work.
- Admit up to 2 new words in a healthy queue.
- Reduce new words to 1 under weak backlog.
- Allow at most 1 stable rotation and no mastered rotation.

### Batch size 10-14

- Prefer weak/relearning/learning/due work.
- Admit up to 2 new words in a healthy queue.
- Reduce new words to 1 under weak backlog.
- Allow at most 1 stable rotation and no mastered rotation.

### Batch size 15+

- Prefer weak/relearning/learning/due work.
- Admit up to 3 new words in a healthy queue.
- Reduce new words to 1 under weak backlog.
- Allow at most 2 stable words and at most 1 mastered word.

### 3000-word library

- Scale by priority, not by random full-library parity.
- Large libraries should still produce bounded new/stable/mastered counts.
- Weak/relearning queues remain visible and dominant when present.

### 1000 stable/mastered words

- Stable/mastered words rotate at low frequency.
- They must not crowd out weak/relearning/learning/due work.
- Mastered words should appear rarely and only in large batches.

### Weak backlog

- Weak/relearning candidates dominate selection.
- New injection is reduced.
- Stable/mastered rotation is allowed only after priority work is satisfied and within caps.

### New-word-heavy deck

- New words appear gradually.
- Batch composition stays bounded by the batch-size cap.
- Learning/relearning/due words remain preferred when available.

## Intentional V1/V2 differences

### Explicit selected words

V1 treats explicit selected IDs as a strong session pool filter. V2 treats explicit selections as a learning scope, but V2 policy can still prioritize learning health inside that scope. Differences here are intentional unless V2 ignores the scope completely.

### Group/kanji filters

V1 may use auto-quiz behavior with new admissions and review mix. V2 treats group/kanji filters as scoped learning queues and still prioritizes weak/relearning work first.

### Weak prioritization

V2 intentionally prioritizes weak/relearning more strongly than V1. This is a feature, not a parity failure.

### New word admission

V2 intentionally admits fewer new words during weak backlog and uses batch-size caps instead of cloning V1 auto-quiz quotas.

### Stable/mastered sampling

V2 intentionally samples stable/mastered words less frequently than V1 when there is active learning or weak work.
