# VocabTap V2 Scheduler – Phân tích kiến trúc, bug và đề xuất sửa

Báo cáo này tổng hợp 2 nguồn dữ liệu:

- 21 ảnh thống kê tích lũy (`r01.png` … `r21.png`) – mỗi ảnh là snapshot sau khi hoàn thành 1 lượt quiz 10 câu. Hàng được sắp xếp theo `lastSeenAt` desc → 10 dòng đầu = 10 từ vừa xuất hiện trong lượt đó.
- Source build `dist-v2-dev.zip`. Các tham chiếu code dưới đây dùng đường dẫn đã beautify trong `/home/ubuntu/work/beautified/…` (cùng nội dung với file gốc trong `dist/assets/`, chỉ khác về format).

Mục lục:

1. Kiến trúc scheduler đang hoạt động
2. Quan sát từ 21 lượt quiz (delta + pattern top-10)
3. Đối chiếu code ↔ behavior: 7 bug / design flaw
4. Đề xuất sửa cụ thể + pseudo-code

---

## 1. Kiến trúc scheduler

### 1.1. Hai đường đi (V1 legacy + V2 hidden) đang chạy song song

Build hiện tại có **2 pipeline cùng tồn tại**:

- **V1 legacy** (đang ghi DB thật):
  - Build round: `Yt()` – `storage-CT1mnd2L.js:486–653` (export `I`, alias `Gn` trong QuizCard).
  - Auto-quiz round (cho popup notification): `$t()` – cùng file (export `H`, alias `Un`).
  - Cập nhật stats khi user trả lời: `Gr()` – `QuizCard-CWwbSQYO.js:998–1024`, gọi `Rt()` (`storage-CT1mnd2L.js:655–846`, alias `Jn`).
  - Auto-quiz xử lý câu trả lời: `Xt()` – cùng file (alias `$n`), chỉ chạy khi `autoQuizItem && quizEnabled`.

- **V2 hidden / dry-run** (đang TẮT ghi):
  - `QuizCard-CWwbSQYO.js:725–784` – tạo controller V2 với `dryRun.enabled = true, allowProductionWrites = false`.
  - Các executor `saveProgressPatch / queueProgressSync / recordDailyAttempt / recordDailyQuizSession` đều `throw new Error("hidden V2 attempted …")` – tức V2 mới chỉ chạy để **so sánh** chứ chưa được dùng để cập nhật.

Hệ quả: toàn bộ behavior thực tế trong 21 ảnh là **V1 path**, V2 chỉ là shadow. Mọi tinh chỉnh "đẹp" của V2 (batchSizeBands, weakBacklogThreshold trong `QuizCard-CWwbSQYO.js:48–117`) **không có hiệu lực gì** với scheduler đang chạy. Đây là điểm gây nhầm lẫn lớn: đọc V2 config nghĩ rằng `maxNewWords/maxStableWords` đang giới hạn pool, thực ra V1 đang vận hành theo logic khác.

### 1.2. Pool và quota của V1 (Yt)

Constants chính (`storage-CT1mnd2L.js:221–232`):

| Tên | Giá trị | Ý nghĩa |
|---|---|---|
| `X` | 3 | Số correct liên tiếp để graduate khỏi learning/relearn |
| `k` | 86 400 000 ms | 1 ngày |
| `se` | 21 600 000 ms | 6 giờ (cooldown sau nearReview) |
| `ie` | 2 | Interval mặc định (ngày) cho recentReviewPool |
| `tt` | 14 | Interval mastered sau khi rời flagged |
| `be` | 10 | Tuổi tối thiểu (ngày) để rotate mastered "stale" |
| `ce` | 45 | Sàn memoryScore khi graduate |
| `Se` | 3000 ms | Ngưỡng "fast" |
| `U`  | 6000 ms | Ngưỡng "medium" |
| `de` | 3000 ms | Latency baseline |
| `ue` | 2 | Số `nearReviewChecksRemaining` sau graduate |

Pool transitions trong `Rt()` (`storage-CT1mnd2L.js:655–846`):

```
WRONG (line 717):
  pool ∈ {recentReview, mastered} → relearnPool, score -= 20, reset history
  pool == newQueue                → learningPool
  consecutiveCorrect = 0, nextReviewAt = now + 1d

CORRECT (line 729):
  pool == newQueue                → learningPool, consecutiveCorrect += 1
  pool ∈ {learning, relearn}      :
     if consecutiveCorrect >= 3   → recentReviewPool, needsNearReview=true,
                                    nearReviewChecksRemaining=2, score=max(score,45),
                                    nextReviewAt = NOW (immediately due)
     else                         → nextReviewAt = now + 1d
  pool == recentReviewPool && needsNearReview:
     nearReviewChecksRemaining -= 1
     if = 0 → score += 6, nextReviewAt = now + 6h
     else   → nextReviewAt = NOW (still in near-review)
  pool == recentReviewPool (graduated near-review):
     score += {10,8,6} theo {fast, medium, slow}
     if score >= 78 OR stage=="mastered" → masteredPool, nextReviewAt += 10–30d
     else                                 → nextReviewAt += clamp(D*T,1,8) ngày,
                                            với D=at(score) ∈ {2,4,6},
                                                T=ut(rtHistory) ∈ {0.7..1.35}
```

Card selection (`storage-CT1mnd2L.js:486–514`, hàm `Le`):

```
p = []
push tất cả relearnPool   (cap=y=total words)
push tất cả learningPool  (cap=y)
push tất cả flaggedPool   (cap=y)
push recentReview-needsNearReview (cap nhỏ)
push recentReview-due     (cap nhỏ)
push masteredPool-due     (cap nhỏ)
push masteredPool-stale (>= be ngày)  (cap rất nhỏ)
push masteredPool TOÀN BỘ (Q-shuffled, cap=y)   ←  ⚠️ điểm quan trọng
push fe(newQueue)         (cap=y, cuối danh sách)
```

Sau đó `Yt()` (line 486–653):

- `c = clamp(ceil(batch*1.5), 5, 15) = 15` (active pool size).
- Giữ lại tối đa 65% activeWordIds cũ; swap-in tối đa 35% từ `p` (function `At`, line 527–544).
- Tách thành 3 nhóm: `D` = repeat-soon weak; `T` = weak còn lại; `R` = non-weak còn lại (đã shuffle).
- Quota: `S(D, ceil(batch*0.25))` → `S(T, minWeak - …)` → near-review `W`/`d` → `R` → fill còn lại.
- Cuối cùng force-inject `nt(settings)` từ `newQueue` (default = 1, max = 3 – line 263–266) bằng cách replace 1 slot non-weak non-O.

### 1.3. Latency scoring

`Rt()` line 777–781:

```js
const w = a ?? lastResponseTimeMs ?? avgResponseTimeMs ?? 6000
const y = w <= 3000 ? 10 : w <= 6000 ? 8 : 6     // điểm cộng
memoryScore = clamp(score + y, 0, 100)
recentReviewRtHistory = [...history, it(w, lang)].slice(-8)   // giữ 8 entry
T = ut(history)  // 1.35 nếu trimmed mean <= 2200; … ; 0.7 nếu > 4600
W = clamp(round(at(score) * T), 1, 8)            // nextReviewAt = now + W ngày
```

`it(w, lang)` (`storage-CT1mnd2L.js:330`) normalize theo mode (`jp-vn=3000`, `vn-jp=3600`, `free-writing=5200`) rồi nhân 3000.

`ut(history)` (`storage-CT1mnd2L.js:343–352`) là **trimmed mean** (cắt 20% đầu/cuối) của 8 entry gần nhất. Với 8 entry, cắt 20% = 1 mỗi đầu → trimmed mean trên 6 entry giữa.

### 1.4. Persistence (đường ghi stats)

Đây là khu vực "hot": nhiều layer, nhiều buffer.

```
QuizCard answer → Gr(word, correct, rt, …)
                       │
                       ├── word.stats.correctCount/wrongCount/correctStreak += …  (memory)
                       │   Object.assign(stats, Rt(…))                            (pool transition)
                       │
                       ▼
                 De(W, a = isLastQuestion)
                       │ Te.current.set(W.id, W)            (pending map)
                       │ if a → c(words)                    (React setState)
                       │ Ct(words)                          (debounced 350 ms)
                       ▼
   ┌── 350 ms timeout ── se()  ──►  Ln(o) = xt(o)  ─►  chrome.storage.local["wordProgressPatches"]
   │                                                                            │
   └── 45 s  timeout ── St()  ──►  await se(); await Vn() = Et() ───┐           │
                                                                    ▼           │
                                              merge patches → chrome.storage.local["words"]
                                                                                │
                  Đồng thời, mỗi câu trả lời:                                    │
                                                                                │
QuizCard answer ── er({wordId, correct, responseTimeMs, …}) ──► dailyStats.r()  │
                                                                                ▼
                                                       chrome.storage.local["dailyStats"]
                                                       (ghi NGAY, không qua patch)

QuizCard answer ── st({type:"UPDATE_WORD_PROGRESS"}) ──► chrome.runtime.sendMessage
                                                              │
                                                              ▼
                            background (`index.ts-B72FbhqJ.js:298`)
                                          │
                                          ▼
                          qw(id, stats)  →  bl(id, stats)   (`sync.js:17575, 17584`)
                                          │
                                          ▼
                       if IT(old, new) "important"          (`sync.js:16633`)
                          ├── fw(id) mark dirty
                          ├── if !currentUser → RETURN (không ghi local)
                          └── else: ve.set(…) + 5 s debounce → cloud Firestore
                       else
                          └── VT(id, t) ghi vào "syncCounterBuffer" (KHÔNG ghi vào "words")
```

Điểm cốt yếu (sẽ phân tích kỹ ở mục 3):

- "Lifetime" stats hiển thị trong bảng Hôm nay phụ thuộc vào việc `wordProgressPatches` đã được merge vào `words` hay chưa. Nếu nguồn đọc bypass `te()` (`storage-CT1mnd2L.js:1265`) thì sẽ thấy số cũ.
- `UPDATE_WORD_PROGRESS` qua sendMessage **không cập nhật `words`** ở chrome.storage.local cho user chưa login cloud (chỉ set "dirty flag" trong `syncDirtyWordIds`).
- `recordDailyAttempt` ghi ngay vào `dailyStats`, không cần đợi flush → tạo ra **mismatch** giữa daily counters và lifetime counters.

---

## 2. Quan sát từ 21 lượt quiz

### 2.1. Khung dữ liệu

Cột đọc được trong bảng:

| Cột | Nguồn | Loại |
|---|---|---|
| ĐÚNG | `Se.get(wordId).stats.correctCount` (`index.html.js:10241–10249`) | **Lifetime** từ `words` |
| SAI | `Se.get(wordId).stats.wrongCount` | **Lifetime** |
| LƯỢT | ĐÚNG + SAI | **Lifetime** |
| TỐC ĐỘ TB | `dailyEntry.totalResponseTimeMs / (dailyEntry.correctCount + dailyEntry.wrongCount)` (`index.html.js:10619–10622, 10703`) | **Daily** |

Vì vậy một dòng kiểu `0/0/0/10.9s` (xuất hiện liên tục cho 高名, 打撃, 名称, 過半数, 凝り固まる, ろく, 急遽, 佳作, 引き締まる, 採択, 烦雑, ピント, 丹念, 収容, ありふれる, …) nghĩa là **daily đã ghi nhận lượt + thời gian, nhưng lifetime stats vẫn = 0**. Đây không phải "card mới chưa được hỏi", mà là **persistence mismatch** thật sự (xem mục 3.1).

User đã chú thích trực tiếp trong `r07.png`: *"trong lượt từ này trả lời đúng nhưng cũng không được ghi lại"* – chỉ vào dòng `名称 0/0/0/6.3s`.

### 2.2. Tăng trưởng tổng quan

| Round | Quiz done | Câu đúng tích lũy | Câu sai tích lũy | Tỷ lệ | Từ MỚI gặp | Tổng từ đã chạm |
|---|---|---|---|---|---|---|
| r01 | 1 | 9 | 1 | 90.0% | 1 | 10 |
| r03 | 4 | 29 | 1 | 96.7% | 3 | 16 |
| r05 | 6 | 47 | 3 | 94.0% | 5 | 21 |
| r07 | 8 | 65 | 5 | 92.9% | 7 | 26 |
| r10 | 11 | 95 | 5 | 95.0% | 10 | 29 |
| r12 | 13 | 115 | 5 | 95.8% | 12 | 31 |
| r15 | 16 | 145 | 5 | 96.7% | 15 | 34 |
| r21 | 22 | 204 | 6 | 97.1% | 21 | 40 |

Trung bình **~1 từ mới được "gặp" mỗi lượt** – đúng với `nt(settings) = minNewPerRound = 1` (`storage-CT1mnd2L.js:263–266`). Nhưng phần lớn "từ mới" này sau đó **không được follow-up**: tỉ lệ ở 0/0/0 lớn ở mỗi snapshot.

### 2.3. Top-10 trong từng lượt (mẫu)

#### Lượt 11 (r10 → r11)

Top10 mới (lastSeenAt desc):

```
1. 採択      MỚI  1/0/1  17.5s   ← from 0/0/0 → 1/0/1
2. 称える          10/2/12 11.6s ← from 9/2/11
3. 対称           10/1/11  8.0s ← from 9/1/10
4. くじける        13/2/15  9.4s ← from 12/2/14
5. 閉口           10/2/12  5.0s ← from 9/2/11
6. 澄む           11/3/14 14.0s ← from 10/3/13
7. 目まぐるしい    12/3/15  8.3s ← from 11/3/14
8. 過言           11/1/12 10.8s ← from 10/1/11
9. 有望            9/1/10 10.1s ← from 8/1/9
10. 引き取る        9/2/11 10.3s ← from 8/2/10
```

10 câu = 1 NEW + 9 stable. **9/10 slot dành cho mastered/stable, đúng 1 slot cho new.**

#### Lượt 16 (r14 → r15)

```
1. コンサルティング  MỚI  1/0/1  10.0s
2. 過言             13/1/14  9.8s
3. 有望             11/1/12 10.3s
4. 引き取る         11/2/13  9.1s
5. 称える           12/2/14  9.8s
6. 対称             12/1/13  7.9s
7. くじける         15/2/17  7.7s
8. 装飾             14/1/15  4.4s
9. 急かす           14/1/15  6.3s
10. 立ち去る         9/3/12 11.4s
```

Vẫn 1 NEW + 9 stable. やたら (mastered từ rất sớm) lên 18/1/19 = bị hỏi 19/16 lượt = **~119% (xuất hiện > 1 lần/quiz trung bình)**.

#### Lượt 22 (r20 → r21)

```
1. 収容       MỚI  0/0/0   5.5s   ← admit nhưng không ghi
2. 対称           16/1/17  7.9s
3. くじける       19/2/21 10.8s
4. 装飾           18/1/19  4.2s
5. 目まぐるしい    18/3/21  7.9s
6. やたら          22/1/23  5.5s
7. 称える          15/2/17  8.1s
8. 過言            17/1/18  7.9s
9. 有望            15/1/16  8.5s
10. 引き取る       15/2/17  7.6s
```

Lần này 0 từ mới được commit (収容 ở 0/0/0 chính là biểu hiện bug persistence) + 9 stable đã trùng phần lớn với round trước.

### 2.4. Tần suất xuất hiện của stable cards

Đo bằng (lượt cuối – lượt đầu) / số quiz đã chạy giữa hai mốc:

| Card | r01 → r21 | Δ lượt | Quiz | Tần suất |
|---|---|---|---|---|
| やたら | 9/1/10 → 22/1/23 | +13 | 21 | 0.62 lần/quiz |
| くじける | … → 19/2/21 | ~+13 | 21 | 0.62 |
| 装飾 | … → 18/1/19 | +12 | ~21 | 0.57 |
| 既習 | … → 17/0/17 | +11 | ~21 | 0.52 |
| 目まぐるしい | … → 18/3/21 | +12 | ~21 | 0.57 |

Tức là 5 từ ổn định nhất chiếm trung bình **~3/10 slot mỗi lượt** dù tỉ lệ đúng đã rất cao (>95%).

### 2.5. New cards "biến mất"

Các từ admit rồi không follow-up (vẫn 0/0/0 đến r21):

| Từ | Round admit (lần đầu xuất hiện) | Round cuối thấy |
|---|---|---|
| 高名 | r01 | r21 (vẫn 0/0/0) |
| 打撃 | r02 | r03 (sau đó biến mất khỏi top, vẫn 0/0/0) |
| 名称 | r07 (user-noted) | r11 (vẫn 0/0/0) |
| 過半数 | r10 | r11 (vẫn 0/0/0) |
| 凝り固まる | r10 | r12 (0/0/0) |
| ろく | r10 | r12 (0/0/0) |
| 急遽 | r13 | r15 (0/0/0) |
| 佳作 | r13 | r15 (0/0/0) |
| 引き締まる | r14 | r15 (0/0/0) |
| 採択 | r11 | r15 (vẫn 1/0/1) |
| 互角 | r10 | r12 (vẫn 1/0/1) |
| 烦雑 | r20 | r21 (0/0/0) |
| ピント | r20 | r21 (0/0/0) |
| 丹念 | r20 | r21 (0/0/0) |
| 収容 | r21 | r21 (0/0/0) |
| ありふれる | r20 | r21 (0/0/0) |

Trong 21 từ "Từ MỚI gặp" được đếm, **≥ 12 không bao giờ tích lũy thêm correct trong toàn bộ dataset**.

### 2.6. Quan sát về MỚI badge dính chặt

`立ち去る` xuất hiện với badge `MỚI` từ r03 (3/2/5) tới r12 (7/3/10) và r15 (vẫn 9/3/12 nhưng đã ẩn badge). 10+ attempts, 7 correct, có 1 lượt graduate (đã có 3 correct liên tiếp ở r05) mà vẫn còn MỚI – tức `autoLearnType="new"` không được clear khi user trả lời qua đường legacy.

---

## 3. Bug / design flaw đã xác định

### 3.1. BUG-1 (nghiêm trọng) – Persistence mismatch: lifetime stats không cập nhật khi user đã ghi

**Bằng chứng behavior**: dòng `0/0/0/10.9s`, user-noted `名称 0/0/0/6.3s "đúng nhưng không được ghi"`, ≥ 12 từ "biến mất" mãi mãi.

**Code path**:

1. `QuizCard-CWwbSQYO.js:1655` và `1855` – sau khi `Gr()` tính ra `W.stats` mới (đã có `correctCount += 1`), code làm:

   ```js
   De(W, d >= l.length);
   st({ type: "UPDATE_WORD_PROGRESS", wordId: W.id, stats: W.stats });
   ```

2. `De(o, a)` (`QuizCard-CWwbSQYO.js:1524–1530`):

   ```js
   const w = a || !We.current ? d.slice() : d;
   w[m] = o;
   J.current = w;                  // ref update
   We.current = !a;
   Te.current.set(o.id, o);        // pending write
   a && c(w);                      // React setState CHỈ KHI a = true
   Ct(w);                          // debounced disk save
   ```

   `a = (d >= l.length)` ⇒ **chỉ câu cuối** của batch (câu thứ 10) mới `c(w)` setState. 9 câu trước chỉ ở ref + Te.

3. `Ct(w, 350)` (`QuizCard-CWwbSQYO.js:1505–1511`) đặt 2 timer:
   - 350 ms: `se()` → `Ln(o) = xt(o)` ghi `wordProgressPatches`.
   - 45 s: `St()` → `Et()` merge patches vào `words`.

4. Bảng "Hôm nay" `la({ words: r })` (`index.html.js:10167–10173`) đọc `r` từ props (parent layer), không gọi `te()` để merge patches. Khi parent đọc trực tiếp `chrome.storage.local.get("words")` (xem `Popup.js:227`, `index.ts-CkKKmvYC.js:425`) sẽ ra dữ liệu **chưa merge**.

5. Đường `st({type:"UPDATE_WORD_PROGRESS"})` qua background (`index.ts-B72FbhqJ.js:298`) gọi `qw(wordId, stats)` (`sync.js:17575`) → `bl()` (`sync.js:17584`). Trong `bl()`:

   ```js
   if (IT({oldStats:e, newStats:r})) {     // "important change"
     fw(n);                                  // chỉ mark dirty cho sync
     if (!J.currentUser) return;             // ← KHÔNG ghi local nếu chưa login
     ve.set(n, …); Wt = setTimeout(lf, 5000);
     return;
   }
   await VT(n, t);                           // chỉ ghi vào syncCounterBuffer, KHÔNG ghi vào "words"
   ```

   Bất luận user có login cloud hay không, **đường sendMessage này không bao giờ chạm vào chrome.storage.local["words"]**. Toàn bộ trách nhiệm cập nhật `words` đặt lên cặp 350 ms (`xt` → wordProgressPatches) + 45 s (`Et` flush).

**Hệ quả khả dĩ tạo ra 0/0/0**:

- Đóng popup trong vòng < 45 s ⇒ flush chưa chạy, patches còn ở `wordProgressPatches`. Reader nào không gọi `te()` sẽ thấy số cũ.
- Có race nhỏ ở chỗ De(W, false) đè `Te.current` cùng `wordId` qua nhiều câu (Map theo wordId nên thật ra không mất – đè bằng bản mới nhất). Nhưng nếu user đóng popup giữa lúc Ct đang debounce, chưa hết 350 ms, thì `se()` không kịp chạy. `pagehide` / `beforeunload` (`QuizCard-CWwbSQYO.js:1774–1786`) có call `ze()` (sync flush) nhưng:
  - `ze() → se()` chỉ gọi `Ln(o)` (lưu patches), **không** gọi `Vn()` (flush vào `words`).
  - Sau đó mới `st({type:"FLUSH_WORD_PROGRESS_SYNC"})` qua sendMessage, nhưng `chrome.runtime.sendMessage` không await được trong `beforeunload` handler một cách đảm bảo.
- Nếu service worker hibernate giữa lúc background đang xử lý FLUSH, các message phía sau bị nuốt.
- `wordProgressPatches` được merge khi gọi `te()` (`storage-CT1mnd2L.js:1265–1280`). Nhưng nếu đường đọc của popup Thống kê là cached `J.current` từ index page (không qua te()), patches không xuất hiện.

Đề xuất fix: gom toàn bộ "lifetime stats" về **một** điểm ghi atomic (xem 4.1).

### 3.2. BUG-2 – Mastered pool tràn vào mỗi round (root cause của stable-card spam)

**Bằng chứng behavior**: やたら 9 → 22 attempts trong 22 quiz, くじける/装飾/既習 tương tự; mỗi quiz có **9/10 slot là stable cards**.

**Code**: `Le()` line `storage-CT1mnd2L.js:486–514`. Bốn dòng cuối:

```js
…
x(p, …)    // mastered DUE     (cap ~1)
x(h, …)    // mastered STALE   (cap 0)
x(l, y, s, a)            // ← TOÀN BỘ masteredPool, cap = y = số từ
x(fe(n.newQueue), y, s, a) // newQueue, cap = y, ở cuối
```

`l = Q(n.masteredPool)` = shuffle nhưng **giữ toàn bộ**, không filter `j()` (due) hay `lastReviewedAt`. Sau khi pool mastered có ≥ 10 thẻ, mỗi round priority list (`p`) chứa **hết** thẻ mastered. `At()` (line 527–544) sau đó swap 35% slot active – những slot rỗng được lấp từ `p` theo thứ tự; mastered ra **trước** newQueue → newQueue gần như không bao giờ được swap-in trừ khi force-inject 1 slot bằng `nt(settings)`.

Tệ hơn, `ae()` (line 477–480) cho `masteredPool` luôn trả `true` không kiểm tra `nextReviewAt`:

```js
o === "masteredPool"   // → true, regardless of nextReviewAt
```

Trong khi `recentReviewPool` đòi `needsNearReview || j(e,t)`. Tức là một thẻ mastered đã set `nextReviewAt = now + 30d` (`ke(score) = 30`) vẫn **eligible mỗi round**. Khái niệm "spaced repetition" với mastered card đang **không có hiệu lực**.

Hậu quả: scheduler không phải "stable rotation" mà thực ra là "stable saturation": **mọi thẻ mastered đều luôn ở pool active**.

### 3.3. BUG-3 – `Gr()` legacy không update `autoLearnType / autoLearnProgress`, làm new-card graduation kẹt cứng

**Bằng chứng behavior**: 立ち去る 7/3/10 vẫn `MỚI`; 採択 1/0/1 vẫn `MỚI` sau 5 round.

**Code**: `Gr()` (`QuizCard-CWwbSQYO.js:998–1024`):

```js
if (t) {                       // correct
  f.repetitions += 1; f.correctCount += 1;
  const p = y + 1; f.correctStreak = p;
  …
} else {
  f.repetitions = 0; f.wrongCount += 1; f.correctStreak = 0;
}
…
Object.assign(f, Jn({…stats:f}, t, i, l, n, r));   // Jn = Rt – chỉ sửa schedulerPool/score
```

`Gr` chưa bao giờ chạm `autoLearnType`, `autoLearnProgress`. Trong khi đó `Xt()` (auto-quiz, `storage-CT1mnd2L.js:847–…`) mới là nơi advance/clear field này. Manual quiz (không có filter) đi qua `Yt + Gr` ⇒ `autoLearnType="new"` lưu mãi.

Khi user lẫn manual và auto, sẽ có nhiều thẻ ở trạng thái:

- `autoLearnType="new"`, `autoLearnProgress=1` (set bởi Xt 1 lần trước đó)
- `correctCount=7, wrongCount=3, correctStreak=2, schedulerPool="recentReviewPool"` (Rt đã advance)

Khi `Yt + Gr` chạy tiếp, `autoLearnType` không clear → UI hiện `MỚI` mãi, dễ gây hiểu lầm scheduler đang thiên về new card.

### 3.4. BUG-4 – `j()` cho phép `nextReviewAt <= 0` được xem là "due" → recentReview-due bị "always due" cho thẻ chưa từng có nextReviewAt

**Code**: `storage-CT1mnd2L.js:451–454`:

```js
function j(e, t) {
  const o = e.stats.nextReviewAt ?? 0;
  return o <= 0 || o <= t;       // ← o <= 0 cũng trả true
}
```

Một thẻ recentReview vừa graduate qua Rt có `nextReviewAt = NOW` (line 729: `nextReviewAt: n` khi consecutiveCorrect >= X), tức ngay lập tức `j(e, t) = true`. Đến round kế tiếp, thẻ luôn nằm trong `recentReviewPool.filter(j)` ⇒ luôn được pick. Vẫn ổn nếu ý đồ là "drill ngay sau graduate", nhưng đây cũng là 1 lý do recentReview cũ không "nguội" được khi user quiz dồn.

Quan trọng hơn: nếu vì lỗi nào đó `nextReviewAt` không được set (= 0), thẻ vĩnh viễn "due". Trong dataset không có bằng chứng trực tiếp, nhưng đây là cờ cần kiểm tra (`j` nên là `o > 0 && o <= t`).

### 3.5. BUG-5 – Antirepeat / cooldown across rounds yếu

`storage-CT1mnd2L.js:568–569`:

```js
const w = (n?.repeatSoonWordIds ?? []).filter(u => h.has(u));
const y = new Set(n?.lastRoundWordIds ?? []);
```

`repeatSoonWordIds` được carry-over, `lastRoundWordIds` chỉ dùng để **tie-break** (line 574, 585) – KHÔNG dùng để loại trừ. Cooldown thực tế = "ưu tiên thấp hơn 1 chút nếu vừa xuất hiện lượt trước". Không có ngưỡng "ít nhất N round không xuất hiện lại". Mastered đã always-eligible cộng với tie-break yếu ⇒ stable card được pick 60%+ lượt.

### 3.6. BUG-6 – `nt(settings) = minNewPerRound` không có vế max → "min" nhưng cũng là "max" trong V1

`nt()` (line 263–266) trả int 0..3 từ `minNewPerRound`. Nhưng đoạn admission tại line 609–640 dùng nó làm **trần** (`L = Math.min(Ae, i, m)`), không có "fill up tới max nếu có dư slot". Hệ quả: dù `newQueue.length = 100`, mỗi round chỉ ép vào **đúng** `nt` (mặc định 1). Cả khi backlog mastered crowding biến mất, new cards cũng chỉ trickle in 1/lượt.

Compare với V2 (đang dry-run, `QuizCard-CWwbSQYO.js:54–77`): `maxNewWords` theo batchSizeBands là 1/2/2/3; `weakBacklogNewCap = 1`. V2 design hợp lý hơn (tăng new khi không có weak), nhưng vì V2 hidden nên không có hiệu lực.

### 3.7. BUG-7 – `autoLearnType="new"` không clear → tiếp tục được pick như learning, ngay cả sau khi đã ở recentReview/mastered

Tổng hợp các bug 3 + 5: thẻ `autoLearnType="new"` còn tồn tại sau khi schedulerPool đã = recentReviewPool/masteredPool. Trong build hiện tại không thấy code nào sort lại hay treat đặc biệt theo `autoLearnType` ngoài UI badge và logic Xt. Nên ảnh hưởng trực tiếp đến scheduler là gần 0. Nhưng nếu sau này có UI hoặc rule dựa trên `autoLearnType="new"` (vd "ưu tiên new"), bug này sẽ làm scheduler nhầm hàng loạt mastered là new.

### 3.8. Latency contamination – có nhưng nhẹ

`Rt` dùng `lastResponseTimeMs ?? avgResponseTimeMs` trong line 777, không phải median. `ut(history)` đã trimmed mean 8 entry gần nhất nên latency outlier 1 lần (như 高名 10.9s) không phá interval. Tuy nhiên `it()` normalize theo mode (`vn-jp=3600`) → nếu user đổi mode, baseline thay đổi nhưng history không reset → bias.

Không thấy contamination nghiêm trọng trong 21 ảnh. Để ý: 装飾 (4.7s → 4.2s qua 22 rounds) và やたら (6.7s → 5.5s) cho thấy latency decay đúng hướng (nhanh dần khi nhớ tốt hơn).

---

## 4. Đề xuất sửa cụ thể

### 4.1. FIX-1 – Atomic persistence cho lifetime stats

Vấn đề lõi: lifetime đi qua 4 layer (`Te.current` → `Ct` → `xt` → `Et`) trong khi daily đi thẳng. Giải pháp:

- **Bỏ** "force commit only on last question": luôn gọi `c(w)` (setState) hoặc tách `c` ra khỏi `De` để giảm flicker nhưng vẫn ghi disk sync sau mỗi câu.
- Trong `De`, ghi **đồng bộ** vào `wordProgressPatches` (await `xt`) ngay khi có câu trả lời quan trọng (correctness flip, pool transition). Không debounce 350 ms.
- Trong `H()` callback ngay sau khi gọi `er()` (recordDailyAttempt), gọi thêm `xt([W])` sync trước khi advance câu kế.
- `Et()` (flush patches into words) phải được gọi **tại cuối mỗi câu** chứ không phải mỗi 45 s.

Pseudo-code:

```js
// QuizCard answer commit (replace lines ~1852–1877)
async function commitAnswer(W /* updated word */, isLastQuestion) {
  // 1. update in-memory list and ref
  De(W, true);                              // luôn setState để UI đồng bộ

  // 2. atomic persist patch + flush ngay
  await xt([W]);                            // ghi wordProgressPatches
  await Et();                               // merge ngay vào words

  // 3. record daily AFTER lifetime đã chắc chắn ghi
  await er({ wordId: W.id, …, correct: x, responseTimeMs: v });

  // 4. (optional) cloud sync khi user đã login
  st({ type: "UPDATE_WORD_PROGRESS", wordId: W.id, stats: W.stats });
}
```

Lý do "ghi lifetime trước daily": nếu crash giữa chừng, daily không count câu chưa được lifetime ghi → dữ liệu nhất quán. Đảo lại sẽ tạo dòng `0/0/0/X s` đúng như user gặp.

Đồng thời sửa `sync.js:17590–17602` để **luôn ghi local trước** rồi mới quyết định sync cloud:

```js
async function bl(n, t) {
  const e = await CT(n);
  const r = { ...e, ...t };
  await VT(n, t);                           // luôn ghi syncCounterBuffer
  if (!IT({oldStats:e, newStats:r})) return; // không cần đụng cloud
  fw(n);
  if (!J.currentUser) return;
  ve.set(n, { ...ve.get(n), ...t });
  Wt && clearTimeout(Wt);
  Wt = setTimeout(() => { Wt = null; lf(); }, 5000);
}
```

### 4.2. FIX-2 – Cap mastered & enforce due check trong `ae()`

Cho phép mastered card "thực sự nghỉ" theo `nextReviewAt`. Thay `ae()` (`storage-CT1mnd2L.js:477–480`):

```js
function ae(e, t) {
  const pool = e.stats.schedulerPool ?? "newQueue";
  switch (pool) {
    case "learningPool":
    case "relearnPool":
    case "flaggedPool":
    case "newQueue":
      return true;
    case "recentReviewPool":
      return e.stats.needsNearReview || j(e, t);
    case "masteredPool":
      // due, hoặc stale (>= be ngày từ lastReviewedAt), KHÔNG always-true
      return j(e, t) || isStaleMastered(e, t);
    default:
      return false;
  }
}

function isStaleMastered(e, t) {
  const last = e.stats.lastReviewedAt ?? 0;
  return last > 0 && t - last >= be * k;
}
```

Và xóa dòng `x(l, y, s, a)` "all-mastered" trong `Le()` (line 513). Mastered chỉ vào danh sách qua 2 con đường: due hoặc stale (đã có sẵn `x(p,…)` và `x(h,…)`).

Thêm hard cap mastered/round trong selection:

```js
// Trong Yt(), sau khi tính P
const masteredInRound = P.filter(u => (u.stats.schedulerPool ?? "newQueue") === "masteredPool").length;
const masteredCap = Math.max(1, Math.floor(batchSize * 0.15));  // 15% = 1–2 thẻ/10 câu
if (masteredInRound > masteredCap) {
  // bỏ bớt mastered, replace bằng item từ T/R/newQueue
  …
}
```

### 4.3. FIX-3 – Đồng bộ `autoLearnType` giữa Gr và Xt

`Gr` cần được mở rộng để xử lý `autoLearnType / autoLearnProgress` theo cùng quy ước Xt:

```js
function Gr(e, t /* correct */, n /* rtMs */, r, settings, isWrongDemotion = false) {
  const f = O(e);
  …
  // existing correctCount/wrongCount/correctStreak/avgRT logic
  Object.assign(f, Rt({ ...e, stats: f }, t, settings, …));

  // === MỚI: autoLearn parity ===
  if (!t) {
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

  return { ...e, stats: f };
}
```

### 4.4. FIX-4 – Sửa `j()` để phòng nextReviewAt=0

```js
function j(e, t) {
  const o = e.stats.nextReviewAt ?? 0;
  return o > 0 && o <= t;
}
```

Khi muốn force "due ngay sau graduate", set `nextReviewAt = now` chứ không để 0. Đảm bảo invariant: 0 = "chưa được schedule" (treat tách biệt).

### 4.5. FIX-5 – Cooldown across rounds + new follow-up

Logic mới cho `Yt()` selection:

```js
// Tham số
const ROUND_COOLDOWN = 1;          // sau khi xuất hiện, tối thiểu 1 round không lặp (trừ relearn/learning weak)
const NEW_FOLLOWUP_GRACE = 5;      // 5 round liên tiếp sau admit phải có ít nhất 1 slot dành cho follow-up

// Cooldown: lọc khỏi T và R các card vừa xuất hiện < ROUND_COOLDOWN round trước
const recentRoundIds = new Set(state.lastRoundWordIds ?? []);
function notRecent(card) {
  if (V(card) || O(card)) return true;          // weak cards bỏ qua cooldown
  return !recentRoundIds.has(card.id);
}
T = T.filter(notRecent);
R = R.filter(notRecent);

// New follow-up pool: cards admitted in last NEW_FOLLOWUP_GRACE rounds với pool ∈ {learning} và progress < 3
const followUpPool = words.filter(w =>
  w.stats.schedulerPool === "learningPool" &&
  (w.stats.consecutiveCorrect ?? 0) < X &&
  (w.stats.firstSeenAt ?? 0) > now - 7 * k    // 1 tuần trở lại
);
// Force vào round nếu có chỗ trống và new admission đã đầy
if (followUpPool.length > 0) {
  const followUpQuota = Math.max(1, Math.floor(batchSize * 0.2));   // 20% = 2/10
  S(_(followUpPool, settings), followUpQuota);
}
```

### 4.6. FIX-6 – Tăng `nt()` adaptive

Thay vì hằng số 1, dùng:

```js
function nt(settings, currentBacklog) {
  const base = settings?.minNewPerRound ?? 1;
  const cap  = settings?.maxNewPerRound ?? 3;
  // nếu backlog weak (relearn+learning weak) < 3, có dư slot → tăng new
  const adaptive = currentBacklog.weak < 3 ? cap : base;
  return clamp(adaptive, 0, 5);
}
```

### 4.7. FIX-7 – Kích hoạt V2 (hoặc rút V2 hidden khỏi build)

Hai lựa chọn:

1. **Tin V2 đã sẵn sàng**: bật `enableV2QuizCore` thật, thay 4 executor `throw` bằng implementation thật (`saveProgressPatch` → `xt`, `recordDailyAttempt` → `er`, …). Khi đó các bug 3.1, 3.2, 3.5 phần lớn được V2 giải quyết bằng batchSizeBands + weakBacklogThreshold + maxStableWords/maxMasteredWords.

2. **Chưa tin V2**: gỡ V2 hidden khỏi production bundle để giảm overhead và tránh diagnostic noise.

Mọi case, nên log telemetry comparing V1 vs V2 selection từ dryRun để verify trước khi flip switch.

### 4.8. (Nhỏ) Sửa hiển thị Hôm nay đọc qua `te()`

Thay nguồn `words` trong parent của `la({words: r})` để gọi `te()` (merge wordProgressPatches), tránh tình huống user thấy 0/0/0 chỉ vì chưa flush. Đây là band-aid – fix gốc là 4.1.

---

## 5. Tóm tắt & ưu tiên

Theo thứ tự "tác động lớn nhất → nhỏ":

1. **BUG-1 (persistence)** – cấp bách. Ảnh hưởng cả dữ liệu user và scheduler (vì Yt đọc word.stats để xếp pool). Fix theo 4.1.
2. **BUG-2 (mastered tràn pool)** – cấp bách. Đây là root cause của "stable card spam". Fix 4.2.
3. **BUG-5 (cooldown yếu) + BUG-6 (nt cứng)** – ảnh hưởng trực tiếp đến follow-up new card. Fix 4.5 + 4.6.
4. **BUG-3 (Gr không update autoLearn)** – ảnh hưởng đến UI và auto/manual mixing. Fix 4.3.
5. **BUG-4 (j() với 0)** – defensive, nên fix.
6. **BUG-7 (autoLearnType dính)** – fix cùng 4.3 là đủ.
7. **V2 hidden** – quyết định bật/gỡ (4.7).

Khi fix xong 1-3, kỳ vọng new card sẽ có ít nhất 3–5 round follow-up đến khi đạt `consecutiveCorrect >= 3`, mastered sẽ chỉ xuất hiện theo schedule thật (≤ 15% slot/round), và sẽ không còn dòng "0/0/0/X.Xs" sai lệch trong bảng Hôm nay.
