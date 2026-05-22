# VocabTap V2 Scheduler – Phương án sửa lỗi

Tài liệu này biến 7 bug đã xác định trong báo cáo phân tích thành kế hoạch sửa theo 5 phase. Mỗi phase độc lập merge được, có thể rollback nếu phát hiện regression. Trong mỗi phase liệt kê:

- **Target**: file + line ở build hiện tại (sẽ phải map về source thật khi implement)
- **Thay đổi cốt lõi**: diff ngắn gọn
- **Phụ thuộc**: phase nào phải xong trước
- **Rủi ro & cách giảm thiểu**
- **Cách verify** sau khi user chạy 10–20 quiz mới

Lưu ý quan trọng: hiện chỉ có **build đã minified** (`dist-v2-dev.zip`). Để sửa thật, cần access **source repo** (TypeScript gốc). Phần dưới giả định map được:

- `storage-CT1mnd2L.js` ↔ source: `src/storage/scheduler.ts` (hoặc tương đương)
- `QuizCard-CWwbSQYO.js` ↔ source: `src/quiz/QuizCard.tsx`
- `sync.js` (gốc `sync-DY3-87iY.js`) ↔ source: `src/sync/index.ts`
- `dailyStats-CZVTiF9V.js` ↔ source: `src/storage/dailyStats.ts`
- `index.ts-B72FbhqJ.js` ↔ source: `src/background/index.ts`
- `index.html.js` (gốc `index.html-CwLTbB3M.js`) ↔ source: `src/popup/StatsPanel.tsx` (Hôm nay)

Branch nháp đề nghị: `fix/scheduler-persistence-and-mastered-cap` (Phase 1+2 gộp vì cùng touch storage scheduler). Mỗi phase sau là một commit riêng để bisect dễ.

---

## Phase 0 – Chuẩn bị (không phải fix, là infrastructure để verify fix)

Trước khi đụng scheduler, làm 3 việc:

1. **Bật telemetry trong build dev** để mọi answer log ra console với đủ 3 trường: `wordId`, `correctnessBefore→After`, `schedulerPoolBefore→After`. Đã có `Rt` (review audit) ở `QuizCard-CWwbSQYO.js:1512` ghi vào `chrome.storage.local["__vocabtapInternalV2IntegrityLog"]` — chỉ cần expose thành button "Export integrity log" trong UI dev.

2. **Thêm assertion debug** ở `te()` (`storage-CT1mnd2L.js:1265`): khi merge patches vào words, log số word có patch và word ID. Hiện không có log nào để biết flush có chạy không.

3. **Reset progress test deck**: tạo 1 deck riêng (vd `test-scheduler`) với 30–40 từ mới hoàn toàn, dùng để verify mỗi phase. Không đụng deck production của user. (User sẽ phải làm step này thủ công).

Rủi ro phase 0: gần như không. Có thể skip nếu user muốn nhanh, nhưng verify sẽ khó hơn.

---

## Phase 1 – Atomic persistence (BUG-1)

**Mục tiêu**: không bao giờ còn dòng `0/0/0/X.Xs` ở bảng Hôm nay. Lifetime stats luôn = daily stats (vì cả hai cập nhật trong cùng transaction).

### 1.1. Thay đổi trong QuizCard

**File**: `src/quiz/QuizCard.tsx` (map từ `QuizCard-CWwbSQYO.js:1485–1530`).

**Hiện tại**:
```ts
const De = useCallback((o, a = true) => {
  const d = J.current;
  const m = et.current.get(o.id);
  if (m === undefined) return d;
  const w = a || !We.current ? d.slice() : d;
  w[m] = o;
  J.current = w;
  We.current = !a;
  Te.current.set(o.id, o);
  a && c(w);                    // ← setState CHỈ KHI a=true
  Ct(w);                        // ← debounced 350 ms
  return w;
}, [Ct]);
```

**Sửa thành**:
```ts
const De = useCallback(async (o, _legacy = true) => {
  const d = J.current;
  const m = et.current.get(o.id);
  if (m === undefined) return d;
  const w = d.slice();
  w[m] = o;
  J.current = w;
  Te.current.set(o.id, o);

  c(w);                                  // luôn setState
  await xt([o]);                         // ghi wordProgressPatches ngay (await!)
  await Et();                            // merge vào words ngay
  return w;
}, []);
```

Đồng thời call site ở `~line 1655` và `~line 1855`:

```ts
// trước:
De(W, d >= l.length);
st({ type: "UPDATE_WORD_PROGRESS", wordId: W.id, stats: W.stats });
er({ … }).catch(() => {});

// sau:
await De(W);                             // lifetime đã ghi xong trước khi đi tiếp
await er({ … });                         // daily ghi SAU
st({ type: "UPDATE_WORD_PROGRESS", wordId: W.id, stats: W.stats });  // cloud sync (background)
```

Loại bỏ hoàn toàn 2 timer trong `Ct`:
```ts
// Xóa toàn bộ Ct() ở line 1505–1511 và mọi nơi gọi nó.
// Xóa luôn _ ref (45 s flush timer) và biến St → chỉ giữ nếu vẫn cần ở pagehide.
```

`beforeunload/pagehide` handler ở line 1774–1786 không còn nghĩa vì mọi answer đã được flush sync. Giữ lại nhưng nội dung thu gọn:
```ts
const onUnload = () => {
  st({ type: "FLUSH_WORD_PROGRESS_SYNC" });   // chỉ ép background sync, không còn local pending
};
```

### 1.2. Thay đổi trong sync

**File**: `src/sync/index.ts` (map từ `sync.js:17575–17604`).

**Hiện tại**:
```ts
async function bl(n, t) {
  const e = await CT(n);
  const r = { ...e, ...t };
  if (IT({ oldStats: e, newStats: r })) {
    fw(n);
    if (!J.currentUser) return;       // ← bỏ qua local write
    ve.set(n, { ...ve.get(n), ...t });
    Wt && clearTimeout(Wt);
    Wt = setTimeout(() => { Wt = null; lf(); }, 5000);
    return;
  }
  await VT(n, t);
}
```

**Sửa thành**:
```ts
async function bl(n, t) {
  const e = await CT(n);
  const r = { ...e, ...t };

  // 1) LUÔN ghi snapshot vào syncCounterBuffer (idempotent, nhỏ)
  await VT(n, t);

  // 2) Quyết định cloud sync
  if (!IT({ oldStats: e, newStats: r })) return;
  fw(n);
  if (!J.currentUser) return;
  ve.set(n, { ...ve.get(n), ...t });
  if (Wt) clearTimeout(Wt);
  Wt = setTimeout(() => { Wt = null; lf(); }, 5000);
}
```

Tức là `UPDATE_WORD_PROGRESS` qua sendMessage giờ **luôn** ghi local (vào syncCounterBuffer), không phụ thuộc trạng thái login. Phase 1.1 (xt+Et) là đường ghi chính. Đường sendMessage là backup + cloud trigger.

### 1.3. Phụ thuộc

Không phụ thuộc phase nào khác. Phải làm ĐẦU TIÊN.

### 1.4. Rủi ro

- **Async De** thay đổi semantics — call site có thể gọi De() rồi setState ngay sau, không await. Cần grep `De(` toàn bộ và đảm bảo await đúng chỗ.
- **Await trong hot path** (mỗi câu trả lời) thêm ~5–20 ms vì 2 lần `chrome.storage.local.set`. Có thể gộp thành 1 transaction nếu cần (gọi `te()` 1 lần lấy snapshot, modify, set lại). Optimization sau.
- `beforeunload` không await được — nếu user đóng popup giữa lúc await xt chưa xong, mất câu cuối. Mitigation: snapshot `Te.current` thành sessionStorage trước khi await, xoá sau khi flush thành công.

### 1.5. Verify

User chạy 1 quiz 10 câu mới trên test deck. Mở Hôm nay:

- Pass: cả 10 từ đều có ĐÚNG/SAI/LƯỢT ≥ 1, không có dòng `0/0/0/X.Xs`.
- Fail: vẫn còn dòng 0/0/0 → kiểm tra integrity log để xem lệnh xt/Et có chạy không.

User cũng kiểm tra: tắt popup ngay sau câu thứ 5, mở lại popup → 5 câu đầu vẫn được ghi đầy đủ vào words.

### 1.6. Rollback

Revert commit Phase 1. Behavior quay về trạng thái có 0/0/0 nhưng không gây mất dữ liệu khác.

---

## Phase 2 – Mastered pool cap + j() defensive (BUG-2, BUG-4)

**Mục tiêu**: mastered card chỉ chiếm tối đa 10–15% slot mỗi round, đúng theo `nextReviewAt`.

### 2.1. Sửa `ae()` (eligibility)

**File**: `src/storage/scheduler.ts` (map từ `storage-CT1mnd2L.js:477–480`).

```ts
export function ae(e: WordWithStats, t: number): boolean {
  const pool = e.stats.schedulerPool ?? "newQueue";
  switch (pool) {
    case "learningPool":
    case "relearnPool":
    case "flaggedPool":
    case "newQueue":
      return true;
    case "recentReviewPool":
      return !!e.stats.needsNearReview || j(e, t);
    case "masteredPool":
      return j(e, t) || isStaleMastered(e, t);   // ← KHÔNG còn always-true
    default:
      return false;
  }
}

function isStaleMastered(e: WordWithStats, t: number): boolean {
  const last = e.stats.lastReviewedAt ?? 0;
  return last > 0 && t - last >= be * k;
}
```

### 2.2. Sửa `j()` (defensive)

```ts
export function j(e: WordWithStats, t: number): boolean {
  const o = e.stats.nextReviewAt ?? 0;
  return o > 0 && o <= t;          // bỏ "o <= 0 → true"
}
```

Đồng thời thêm migration: bất kỳ word nào có `schedulerPool = recentReviewPool/masteredPool` mà `nextReviewAt <= 0` phải được set lại = now ngay khi load (chỉnh `te()` để self-heal).

### 2.3. Sửa `Le()` (priority list)

**File**: cùng file, line 486–514.

```ts
function Le(words: WordWithStats[], mode: string, now: number): WordWithStats[] {
  const n = mt(words);
  const out: WordWithStats[] = [];
  const seen = new Set<string>();

  const i = _(n.relearnPool, now);
  const c = _(n.learningPool, now);
  const f = _(n.flaggedPool, now);
  const g = _(n.recentReviewPool.filter(S => !!S.stats.needsNearReview), now);
  const r = Q(n.recentReviewPool.filter(S => j(S, now)));
  const p = Q(n.masteredPool.filter(S => j(S, now)));
  const h = Q(n.masteredPool.filter(S => !j(S, now) && isStaleMastered(S, now)));
  // ❌ XÓA: const l = Q(n.masteredPool);
  // ❌ XÓA: x(l, y, s, a);

  const y = words.length;
  // … existing caps cho i, c, f, g, r, p, h
  x(i, y, seen, out);
  x(c, y, seen, out);
  x(f, y, seen, out);
  x(g, Math.min(y, out.length + J), seen, out);
  x(r, Math.min(y, out.length + d), seen, out);
  x(p, Math.min(y, out.length + R), seen, out);
  x(h, Math.min(y, out.length + P), seen, out);
  x(fe(n.newQueue), y, seen, out);
  return out;
}
```

### 2.4. Thêm hard cap mastered trong `Yt()`

Sau khi build xong `P` ở line ~641, thêm:

```ts
const masteredCap = Math.max(1, Math.floor(i * 0.15));  // 15% của batch
const masteredInRound = P.filter(u => (u.stats.schedulerPool ?? "newQueue") === "masteredPool");
if (masteredInRound.length > masteredCap) {
  const toRemove = masteredInRound
    .toSorted((a, b) => (b.stats.lastReviewedAt ?? 0) - (a.stats.lastReviewedAt ?? 0))  // bỏ thẻ vừa review nhất
    .slice(0, masteredInRound.length - masteredCap);
  const removeIds = new Set(toRemove.map(w => w.id));
  let P2 = P.filter(w => !removeIds.has(w.id));
  // top up từ T → R → newQueue
  const refill = [...T, ...R, ...fe(n.newQueue)].filter(w => !P2.some(x => x.id === w.id));
  for (const w of refill) {
    if (P2.length >= i) break;
    P2.push(w);
  }
  P = P2;
}
```

### 2.5. Phụ thuộc

Phase 1 phải xong (vì cần observe behavior chính xác sau khi fix).

### 2.6. Rủi ro

- User đã quen "luôn thấy 5–6 stable cards" → sau fix sẽ thấy nhiều new + learning hơn → có thể cảm thấy quiz "khó" hơn. Cần message user trước.
- Sự kiện rare: nếu pool toàn mastered và không có new/learning, masteredCap = 1 nhưng `P` cần 10 items → còn lại 9 slot lấy từ đâu? Fix: nếu sau khi cap mà `P.length < i` và không có new/relearn/learn, **fall back về include all-mastered** (giữ behavior cũ làm safety net), nhưng đánh dấu trong telemetry.
- `nextReviewAt` migration ở `te()` có thể trigger 1 lần write lớn → throttle khi cần.

### 2.7. Verify

Sau 10 quiz mới:

- Top 10 của round mới: tối đa 1–2 mastered, ít nhất 3–4 learning/relearn, có ít nhất 1 new.
- 5 stable cards thường xuyên nhất (やたら, くじける, …) xuất hiện không quá 1/3 trên 10 round liền nhau.
- Test edge case: nếu pool < 10 thẻ tổng → vẫn fill đủ batch (fallback hoạt động).

### 2.8. Rollback

Revert 4 sửa đổi trong file scheduler. Behavior quay về stable spam nhưng không corrupt data.

---

## Phase 3 – Cooldown across rounds + adaptive new follow-up (BUG-5, BUG-6)

**Mục tiêu**: từ mới sau khi admit phải được follow-up ít nhất 3–5 lượt liên tiếp đến khi `consecutiveCorrect >= 3`. Stable cards không lặp quá 1 lần trong 2 round liên tiếp.

### 3.1. Thêm round cooldown

**File**: `src/storage/scheduler.ts`, hàm `Yt()` (line 486–653).

Sau khi tính `l` và trước khi build `D/T/R` ở line 575–585:

```ts
const ROUND_COOLDOWN = 1;          // settings.scheduler.roundCooldown ?? 1
const recentIds = new Set(n?.lastRoundWordIds ?? []);
const notRecent = (card: WordWithStats) => {
  if (V(card) || O(card)) return true;     // weak/nearReview bypass cooldown
  if ((card.stats.schedulerPool ?? "") === "masteredPool") return !recentIds.has(card.id);
  return !recentIds.has(card.id);
};

// Apply cooldown TRƯỚC khi tách D/T/R
const lFiltered = l.filter(notRecent);
// Khi tính T, R thay l → lFiltered. Khi tính D, vẫn dùng l (vì repeatSoon là user-intended priority).
const T = v(lFiltered.filter(u => !w.includes(u.id)));
const R = Q(lFiltered.filter(u => !V(u) && !w.includes(u.id))).sort(...);
```

Settings entry mới: `scheduler.roundCooldownRounds = 1` (số round phải bỏ qua, 0 = no cooldown, 2 = bỏ 2 round, …). Nếu = N thì cần state mới `recentNRoundWordIds: string[][]`.

### 3.2. Adaptive new admission

Sửa `nt()` (line 263–266):

```ts
export function nt(settings: Settings, context?: { weakBacklog: number; recentNewAdmissions: number }): number {
  const base = ee(Math.floor(settings?.minNewPerRound ?? 1), 0, 5);
  const max  = ee(Math.floor(settings?.maxNewPerRound ?? 3), base, 5);
  if (!context) return base;
  // Tăng new khi:
  //  - weakBacklog (relearn+learning chưa graduate) < 3 (chỗ trống còn)
  //  - và recentNewAdmissions trong 5 round gần nhất < 5 (chưa quá tải)
  if (context.weakBacklog < 3 && context.recentNewAdmissions < 5) return max;
  return base;
}
```

Tại call site trong `Yt()` (line 609), tính:

```ts
const weakBacklog = words.filter(w => V(w)).length;
const recentNewAdmissions = (n?.newAdmissionsLastNRounds ?? []).reduce((a, b) => a + b, 0);
const Ae = nt(a, { weakBacklog, recentNewAdmissions });
```

### 3.3. Follow-up pool

Thêm sau cooldown filter, trước force-admission:

```ts
// Follow-up pool: thẻ vừa admit trong 7 ngày, pool = learning, chưa graduate
const NEW_FOLLOWUP_WINDOW_MS = 7 * k;
const followUp = lFiltered.filter(w => {
  if ((w.stats.schedulerPool ?? "") !== "learningPool") return false;
  if ((w.stats.consecutiveCorrect ?? 0) >= X) return false;
  const first = w.stats.firstSeenAt ?? 0;
  return first > 0 && s - first <= NEW_FOLLOWUP_WINDOW_MS;
});

// Force vào round nếu có chỗ
const followUpQuota = Math.max(1, Math.floor(i * 0.2));   // 20% = 2/10
S(_(followUp, s), followUpQuota);                          // S = function append-to-P sẵn có
```

Quan trọng: chèn `S(followUp, …)` **trước** `S(D, ze)` để follow-up có quyền ưu tiên cao.

### 3.4. Phụ thuộc

Phase 1 + 2 phải xong (cần persistence đúng + mastered đã được cap).

### 3.5. Rủi ro

- ROUND_COOLDOWN có thể tạo edge case "pool quá ít, không đủ filter" → fallback: nếu sau cooldown filter mà `P.length < i`, relax cooldown.
- Adaptive `nt()` có thể spam new khi user vừa import deck mới (weakBacklog=0). Mitigation: thêm cap "tối đa 3 new/round" và yêu cầu recentNewAdmissions < 5 trong 5 round.
- Follow-up pool có thể chồng lấp với D/T (weak normal) → S() đã có dedup qua `J.has(L.id)`.

### 3.6. Verify

- Track 1 new card từ lúc admit: phải xuất hiện trong 3 round kế tiếp liên tiếp đến khi đúng 3 lần liên tiếp.
- Track やたら / くじける: không xuất hiện 2 round liên tiếp (sau khi correct trong round t, không xuất hiện ở round t+1).

### 3.7. Rollback

Revert. Behavior quay về starvation new card nhưng không corrupt data.

---

## Phase 4 – `Gr()` autoLearn parity (BUG-3, BUG-7)

**Mục tiêu**: badge `MỚI` clear đúng lúc; autoLearnProgress đồng nhất giữa Yt+Gr và $t+Xt.

### 4.1. Sửa `Gr()`

**File**: `src/quiz/QuizCard.tsx` (map từ `QuizCard-CWwbSQYO.js:998–1024`).

```ts
function Gr(word, correct, rtMs, mode, settings, isWrongDemotion = false) {
  const now = Date.now();
  const f = { ...O(word) };
  const g = Math.max(1, settings.masteryStreakRequired || 3);
  const y = f.correctStreak ?? 0;

  if (correct) {
    f.repetitions += 1;
    f.correctCount += 1;
    const p = y + 1;
    f.correctStreak = p;
    if (y < g && p >= g) f.learnedCycles = (f.learnedCycles ?? 0) + 1;
  } else {
    f.repetitions = 0;
    f.wrongCount += 1;
    f.correctStreak = 0;
  }

  f.lastResponseTimeMs = rtMs;
  f.avgResponseTimeMs = f.avgResponseTimeMs > 0
    ? Math.round(f.avgResponseTimeMs * 0.7 + rtMs * 0.3)
    : rtMs;
  f.lastReviewedAt = now;
  f.recentHistory = [...f.recentHistory, correct].slice(-settings.masteryRecentCount);

  Object.assign(f, Rt({ ...word, stats: f }, correct, settings, now, rtMs, mode));

  // === MỚI: autoLearn parity ===
  if (!correct) {
    f.autoLearnType = "relearn";
    f.autoLearnProgress = 0;
  } else if (f.autoLearnType === "new") {
    f.autoLearnProgress = Math.min(5, (f.autoLearnProgress ?? 0) + 1);
    if (f.autoLearnProgress >= 5) {
      delete f.autoLearnType;
      delete f.autoLearnProgress;
    }
  } else if (f.autoLearnType === "relearn") {
    f.autoLearnProgress = Math.min(3, (f.autoLearnProgress ?? 0) + 1);
    if (f.autoLearnProgress >= 3) {
      delete f.autoLearnType;
      delete f.autoLearnProgress;
    }
  }

  if (!correct && isWrongDemotion) {
    Object.assign(f, {
      schedulerPool: "relearnPool",
      consecutiveCorrect: 0,
      recentReviewStreak: 0,
      needsNearReview: false,
      nearReviewChecksRemaining: 0,
      recentReviewRtHistory: [],
      lastPoolTransitionAt: now,
      nextReviewAt: now + 24 * 60 * 60 * 1000
    });
  }

  return { ...word, stats: f };
}
```

### 4.2. Phụ thuộc

Phase 1 (persistence) phải xong. Không phụ thuộc 2, 3.

### 4.3. Rủi ro

Một số word đang ở trạng thái `autoLearnType="new", correctCount=10` (do bug cũ). Sau fix, lần correct kế sẽ advance autoLearnProgress lên 1 (từ 0 hoặc undefined). Sẽ mất 5 lượt nữa mới clear badge. Acceptable.

Migration tùy chọn: chạy 1 lần data healer trong `te()` khi load: nếu `autoLearnType="new"` AND `(correctCount + wrongCount) >= 10` → clear ngay.

### 4.4. Verify

- New card admit lần đầu → badge MỚI hiện. Sau 5 correct (kể cả qua manual quiz) → badge biến mất.
- Wrong giữa chừng → autoLearnType chuyển sang "relearn", badge có thể thay đổi (xem UI để chắc).

### 4.5. Rollback

Revert. Badge MỚI dính lại nhưng không ảnh hưởng scheduler.

---

## Phase 5 – Quyết định V2 hidden

**Mục tiêu**: hoặc V2 thật, hoặc gỡ V2 hidden khỏi production.

### 5.1. Option A – Bật V2

Implementation:

1. Đổi `dryRun.enabled = false` ở `QuizCard-CWwbSQYO.js:733`.
2. Đổi 4 executor `throw new Error(…)` ở line 742–754 thành implementation thật:
   - `saveProgressPatch: (cmd) => xt([{id: cmd.wordId, stats: cmd.patch}])`
   - `queueProgressSync: (cmd) => st({type:"UPDATE_WORD_PROGRESS", wordId: cmd.wordId, stats: cmd.patch})`
   - `recordDailyAttempt: (cmd) => er(cmd.input)`
   - `recordDailyQuizSession: (cmd) => tr(cmd.input)`
3. Đổi `enableV2QuizCore = true` và đặt **flag** trong settings để user có thể tắt nếu V2 lỗi (rollback nhanh không cần build lại).

V2 đã có batchSizeBands tốt hơn nên Phase 2 + 3 có thể giảm độ phức tạp (V2 đã handle).

### 5.2. Option B – Gỡ V2 hidden

Implementation:

1. Xóa toàn bộ code V2 dryRun trong QuizCard (line ~725–784 và mọi import liên quan).
2. Xóa các diagnostic key trong chrome.storage.local: `__vocabtapInternalV2IntegrityLog`.
3. Giảm bundle size.

### 5.3. Phụ thuộc

Phase 1–4 phải xong. V2 vẫn dùng `xt/Et/er/tr` nên cần đường ghi ổn định trước.

### 5.4. Khuyến nghị

Option A (bật V2) nếu repo có test coverage V2. Option B (gỡ) nếu chưa có. Tôi nghiêng về A vì V2 design tốt hơn, nhưng cần đảm bảo Yt() và V2 selection có cùng kết quả trên 50+ test scenario.

---

## Tổng kết timeline

| Phase | Thời lượng dự kiến | Files chính | Chạy độc lập? |
|---|---|---|---|
| 0 | 0.5h | quizcard, storage | Có (chỉ là telemetry) |
| 1 | 2–3h | QuizCard, sync, scheduler | Bắt buộc đầu tiên |
| 2 | 1.5h | scheduler | Sau 1 |
| 3 | 2h | scheduler | Sau 2 |
| 4 | 1h | QuizCard | Sau 1 (song song với 2/3) |
| 5 | 2–4h | QuizCard, scheduler | Sau 1–4 |

Tổng: ~9–13h dev work, chia thành 5 commit/PR. Mỗi phase cần user verify bằng 10–20 quiz trên test deck trước khi merge phase kế.

---

## Câu hỏi cần user trả lời trước khi implement

1. **Source repo**: Tôi cần access source TypeScript gốc (hiện chỉ có `dist-v2-dev.zip`). Cho biết repo URL / branch hoặc upload source.
2. **Cloud sync**: User có đang login Firebase không? Nếu có, Phase 1 cần test thêm scenario "logged-in but offline" (queue → reconnect → sync).
3. **Test deck**: Có thể tạo deck riêng để verify, không đụng vào dữ liệu production?
4. **Branch / PR**: Convention branch name? Có CI tự động? Có need draft PR hay merge thẳng?
5. **Implement ngay hay vẫn ở plan mode**: Tôi có start Phase 0 + 1 ngay sau khi user OK plan này, hay user muốn review thêm trước?
