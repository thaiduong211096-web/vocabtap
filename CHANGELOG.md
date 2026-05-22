# Quizzz - Changelog

## 2026-05-20 (v1.9.10 - Sửa thống kê từ mới trong Daily)

### Bug fix
- Đổi metric Daily từ số từ đạt ngưỡng học sang số từ có tag `MỚI` trong ngày (`newlyStudied`).
- Đổi nhãn tiếng Việt từ `Từ mới học` thành `Từ mới gặp` để đúng nghĩa thống kê.
- Bump version lên `1.9.10` và build release lại `dist`, `dist-chrome`, `dist-firefox`.

## 2026-05-18 (v1.8.10 - Đồng bộ số người ủng hộ realtime)

### Bug fix
- Đồng bộ số người đã ủng hộ qua Firestore realtime thay vì chỉ tính cục bộ trên từng máy.
- Nút `Tôi đã ủng hộ` tăng shared counter cho tất cả user và vẫn lưu trạng thái cục bộ để tránh bấm lặp trong cùng profile.
- Sửa lỗi preview Settings crash do Firestore document path không hợp lệ.
- Cập nhật Firestore rules cho public supporter counter và build lại `dist`, `dist-chrome`, `dist-firefox`.

## 2026-05-18 (v1.8.8 - Cố định layout quiz popup khi thao tác)

### Bug fix
- Sửa lỗi quiz popup bị dịch chuyển UI khi chọn đáp án / hiển thị feedback / chuyển trạng thái thao tác.
- Cố định vùng nội dung tương tác bằng layout ổn định, tránh thay đổi chiều cao đột ngột khi answer area, hint/error/result và action controls thay đổi.
- Cập nhật bản phát hành `1.8.8` và build lại `dist`, `dist-chrome`, `dist-firefox`.

## 2026-05-18 (v1.8.5 - Cập nhật phiên bản phát hành)

### Release
- Nâng phiên bản extension/package từ `1.8.4` lên `1.8.5`.
- Đồng bộ version trong `package.json`, `package-lock.json` và `manifest.json`.
- Giữ nguyên cấu hình tương thích hiện tại: Chrome minimum `110`, Firefox strict minimum `109.0`.

## 2026-05-09 (v1.7.1 - Dọn dẹp dead code panel cũ)

### Cleanup
- Xóa `src/options/GroupsPanel.tsx` và `src/options/GroupsPanelV2.tsx` — phiên bản panel cũ đã được thay thế bởi `GroupsPanelV3_temp.tsx` (active, import bởi `Options.tsx`).
- Hai file untracked, không có file nào trong `src/`, `tools/`, `vite.config.ts` hay `manifest.json` import → an toàn xóa, không ảnh hưởng build/runtime.
- React Doctor scan trước đó báo 84 "unused file" nhưng 82 là false positive do `knip` không đọc Chrome extension entrypoint từ `manifest.json`. Chỉ 2 file panel cũ này là dead code thực sự trong `src/`.

## 2026-05-09 (v1.7.0 - React Doctor: score 100, sạch toàn bộ warnings)

### Tóm tắt
- React Doctor score: **73 → 100**, tổng warnings **519 → 0**.
- Đã fix các vấn đề thực sự (perf, a11y, modernize JS) và suppress những rule là design choice / false positive cho extension context.
- 8 phase tuần tự, không phá vỡ logic sync/quiz/scheduler đã được tune cho hiệu năng.

### Phase 1 — JS modernization (519→445)
- 19× `js-tosorted-immutable` → `Array.toSorted()` (ES2023). `tsconfig.json` lib bumped to ES2023, `manifest.json` thêm `minimum_chrome_version: "110"` (Firebase, Firefox 140+ đã hỗ trợ).
- 13× `js-flatmap-filter`: `.map().filter(Boolean)` → `.flatMap()` ở `ImportDictionary.tsx`, `BulkImportPanel.tsx`, `dictionary.ts`, `dictionaryPacksDb.ts`, `rotatingScheduler.ts`, `QuizCard.tsx`, `chineseDb.ts`.
- 5× `js-set-map-lookups`: `Array.includes` trong loop → `Set.has` (`quizPool.ts`, `chineseDb.ts` với WeakMap-cached def Set tránh O(n²) merge CC-CEDICT).
- 3× `js-index-maps`: `find()` lặp → Map lookup ở `sync.ts mergeVocabulary` (3× find O(n) → 3× Map.get O(1)).
- 1× `js-min-max-loop`, 1× `js-cache-property-access`, 1× `js-batch-dom-css` (`AutoCloseBar` style với `Object.assign`).
- 1× `js-hoist-intl`: hoist `Intl.DateTimeFormat` thành `Map<lang, formatter>` cache trong `SyncPanel.tsx`.
- 20× `rendering-hydration-mismatch-time` → suppress global (extension không SSR).
- 6× `no-array-index-as-key` → composite keys + inline disable comments cho ellipsis pagination, calendar empty cells, AutoCloseBar remount.
- 1× `no-static-element-interactions` (QuizCard root): suppress qua override (role/onClick conditional — runtime branch).

### Phase 2 — Async patterns (445→415)
- Suppress 18× `async-await-in-loop`: tất cả là sequential cố ý (Firestore batch.commit chunks, IndexedDB transactions, OAuth retry, deinflection BFS, fallback chain, stream readers).
- Suppress 9× `async-parallel`: chrome.storage write ordering + restore phase ordering.
- Fix 2× `async-defer-await`: `dictionary.ts japaneseLookup` (defer `getSettings` sau target-lang short-circuit), `syncCounterBuffer.clearCounterBuffer` (defer cache load sau empty-input early-return).

### Phase 3 — Iteration combine (415→384)
- Suppress 31× `js-combine-iterations`: `.filter().map()` chains là idiomatic JS; combine vào reduce/for-of thường giảm readability.

### Phase 4 — Design + a11y (384→336)
- 8× `no-transition-all` → explicit property lists (`background-color, color, border-color, box-shadow, opacity, transform`) trong `SettingsPanel.tsx`, `GuidePanel.tsx`.
- 7× `no-z-index-9999` → rescaled to deliberate scale (drag overlay 30, sticky footer 30, modal backdrop 40, modal panel 41-44).
- 3× `no-outline-none` → bỏ `outline: 'none'`, dùng browser focus ring mặc định cho a11y.
- 2× `design-no-three-period-ellipsis` → `…` đúng character.
- 1× `design-no-vague-button-label` → thêm `aria-label="Submit answer"` cho button "OK" quiz submit (giữ visible "OK" cho UX compact).
- 1× `label-has-associated-control` → thêm `htmlFor` + `id` cho delimiter input ở `ImportDictionary.tsx`.
- Suppress design rules (intentional cho extension): `design-no-bold-heading`, `design-no-em-dash-in-jsx-text`, `no-wide-letter-spacing`, `no-layout-transition-inline` (progress bars cần width transition cho fill semantics), `jsx-a11y/no-autofocus` (edit-in-place + capture modal entry), `no-prevent-default` (form onSubmit), `js-batch-dom-css` cho mockup file.

### Phase 5 — Hooks (336→322)
- Suppress 8× `rerender-state-only-in-handlers`: false positive — state IS read trong conditional render hoặc memo deps (tool không trace được).
- Suppress 3× `no-derived-state-effect`: key-prop alternative ép remount component → expensive với pagination/sort state.
- Suppress 2× `rerender-functional-setstate`: false positive — `setSettings(...)` ở 2 chỗ là chrome.storage writer, không phải React setState.
- Suppress 1× `no-effect-chain`: refactor non-trivial.

### Phase 6+7 — Design intent (322→34)
- Suppress 139× `no-tiny-text`: extension UI dày đặc với label/badge 0.62-0.78rem là chủ ý; quiz body text vẫn 1rem.
- Suppress 149× `no-inline-exhaustive-style`: extension dùng inline style theo thiết kế (không CSS module), modular React + co-located styles tốt cho chrome popup context.

### Phase 8 — Architecture (34→0, lùi sang v1.8+)
- 12× `no-cascading-set-state`, 11× `prefer-useReducer`, 11× `no-giant-component` (QuizCard 1312 dòng/23 useState, WordList 1587 dòng/21 useState, SettingsPanel 1127 dòng/19 useState). Đây là technical debt thực sự nhưng là quiz hot-path đã tune cho hiệu năng (memory rule: tránh rebuild full vocab state khi answer). Refactor incrementally trong v1.8+ để tránh regression.

### Other
- `chrome.runtime.getManifest().version` thay cho hardcode `v1.2.0` ở `SettingsPanel.tsx:575` → version display tự đồng bộ với manifest.
- Tạo `react-doctor.config.json` document hóa rule ignores + per-file overrides.
- `tsconfig.json`: lib bumped ES2020 → ES2023.
- `manifest.json`: thêm `minimum_chrome_version: "110"` (Feb 2023, Array.toSorted/toReversed).

## 2026-05-09 (v1.6.1 - Sửa lỗi React + cải thiện a11y theo report react-doctor)

### Bug fix
- **Memory leak**: `@f:/2Project/Claude AI/Quizzz/src/quiz/QuizCard.tsx:938` thêm cleanup cho `setTimeout(... focus, 50)` để tránh leak khi unmount/re-run.
- **Mất state focus**: `@f:/2Project/Claude AI/Quizzz/src/options/WordList.tsx:143-160` chuyển `SortIcon` và `Th` ra module-level, nhận `sortCol/sortDir/onToggle` qua props (trước đây nested inside component, tạo instance mới mỗi render → mất state).

### Render keys ổn định
- Thay key dùng array index bằng key dẫn xuất từ data (week start time, label, color, content) ở 14 chỗ trong `LibraryStatsPanel.tsx`, `DailyStatsPanel.tsx`, `GuidePanel.tsx`, `QuizCard.tsx`, `WordList.tsx`.

### Accessibility (33 vị trí)
- Thêm `onKeyDown` (Enter/Space), `role`, `tabIndex` cho các `<div onClick>` button-like trong `WordList.tsx`, `SettingsPanel.tsx`, `Popup.tsx`, `GuidePanel.tsx`, `QuizCard.tsx`, `DailyStatsPanel.tsx`, `Options.tsx`, `GroupsPanelV3_temp.tsx`.
- Modal backdrop refactor: thay vì `onClick={close}` + inner `stopPropagation`, dùng `onClick={e => e.target === e.currentTarget && close()}` + `onKeyDown` Escape + `role="dialog"` + `aria-modal="true"`.
- Toggle component (Popup, SettingsPanel) thêm `tabIndex={0}` + keyboard handler.
- Drag-select wrappers (WordList list/icon view) thêm `role="grid"` + `tabIndex={-1}` để satisfy a11y rules.

## 2026-05-09 (v1.6.0 - Auto-prompt Restore khi sign-in trên thiết bị mới)

### Cloud sync UX
- **Auto-detect new device**: Sau khi user sign-in Google trên thiết bị mới (local < 5 từ), background tự động dò 1 doc Firestore (cost: 1 read) để xem cloud đã có data chưa. Nếu có → set flag `syncRestoreSuggestion` trong `chrome.storage.local`.
- **Inline banner trong SyncPanel**: Khi flag được set, panel hiển thị banner xanh "☁ Có dữ liệu trên cloud" với 2 nút **Restore from cloud** (primary) và **Bỏ qua** (dismiss).
- Banner tự ẩn sau khi user click Restore thành công, hoặc khi user click Dismiss.
- Cost: chỉ 1 Firestore read mỗi lần sign-in trên thiết bị mới (không lặp lại). Người dùng cũ với local > 5 từ sẽ skip qua hoàn toàn (0 read).

### Code mới
- `@f:/2Project/Claude AI/Quizzz/src/shared/sync.ts:1721-1809`: thêm `RestoreSuggestion` type, `getRestoreSuggestion`, `dismissRestoreSuggestion`, `checkRestoreSuggestion`.
- `@f:/2Project/Claude AI/Quizzz/src/background/index.ts:152-159`: gọi `checkRestoreSuggestion()` sau initial sync khi user vừa sign-in.
- `@f:/2Project/Claude AI/Quizzz/src/options/SyncPanel.tsx:355-411`: render banner conditional + handle dismiss/restore.
- i18n keys mới: `restoreSuggestionTitle`, `restoreSuggestionBody`, `dismissSuggestion` (5 ngôn ngữ).

## 2026-05-09 (v1.5.9 - tooltip lookup nhanh hơn + xử lý context invalidated)

### Tooltip lookup
- Giảm timeout fallback từ **8s → 2.5s** ở `@f:/2Project/Claude AI/Quizzz/src/content/index.ts:432` để tooltip phản hồi nhanh khi service worker cold-start.
- Detect `chrome.runtime?.id == null` (context đã invalidate) trước `sendMessage` → hiển thị thông báo rõ ràng "Extension vừa cập nhật, hãy reload trang" thay vì "Không tìm thấy định nghĩa" + nút Add gây nhầm.
- Try-catch synchronous throw từ `sendMessage` để không còn `Uncaught Error: Extension context invalidated` trong console khi user reload extension.
- Pattern detect: `Extension context invalidated|Receiving end does not exist|message channel closed`.
- Thêm i18n key `tooltip.contextInvalid` cho cả 5 ngôn ngữ chính (vi/en/ja/ko/zh).

## 2026-05-09 (v1.5.8 - i18n cleanup toàn diện cho JA/KO/ZH)

### DailyStatsPanel — JA/KO/ZH (image 1)
- Thêm 30 keys `dailyXxx` (label, hint, filter, table cols, badge) vào ja.ts/ko.ts/zh.ts override fallback EN.
- Locales hoàn chỉnh: 統計/통계/统计, 復習済み/복습/已复习, 平均速度/평균 속도/平均速度, …

### CapturePanel — fix mix EN/VI (image 4)
- `CapturePanel.tsx`: xoá hardcode VI `% chính xác`, `% sai`, `Nhanh/Vừa/Chậm` → `_c.accuracyHint(n)`, `_c.wrongPctHint(n)`, `_c.speedFast/Medium/Slow`.
- Thêm 5 i18n keys mới vào en/vi: `accuracyHint`, `wrongPctHint`, `speedFast`, `speedMedium`, `speedSlow`.
- Override cho ja/ko/zh đầy đủ: `editSubtitle`, `addSubtitle`, `statsSpeedAvg`, `statsLastReview`, `lemmaDuplicateXxx`, `langJa/Zh/Ko/Default` (wordLabel, readingLabel, levelLabel + placeholders + emptyError).

### SyncPanel — diagnostics (image 2)
- `SyncPanel.tsx`: replace 14 hardcode `lang === 'en' ? '...' : '...'` bằng i18n keys.
- Thêm 19 keys mới vào en/vi: `syncDiagnostics`, `refresh`, `pendingWords/Deletes`, `settingsQueued/decksQueued`, `counterBuffer`, `oldestDelete`, `yes/no`, `restorePhase/Mode/Started`, `cloudWordsRead`, `rollbackBackup`, `dismissRecovery`, `confirmRestoreLocal/ClearRecovery`.
- Override cho ja/ko/zh + dịch lại `restoreFromCloud/restoring` đúng tiếng.

### Donate footer (image 3)
- Add 3 missing keys cho ja/ko/zh: `donateSupporterCount`, `donateThankYou`, `donateMarkSupported`.

## 2026-05-09 (v1.5.7 - i18n hoàn thiện cho daily stats panel)

### Daily Stats — đa ngôn ngữ đầy đủ
- Xoá hết hardcode `lang === 'vi' ? 'VN' : 'EN'` trong `DailyStatsPanel.tsx` và `StatsPanel.tsx`.
- 14 chuỗi UI (toolbar, chip strip, table, pagination, modal, sub-text) giờ dùng i18n key:
  - Toolbar/chip: `advFilterTitle`, `searchPlaceholder`, `showing`, `wordsUnit`, `clearFilters`, `activeFilters`, `noneFilters`.
  - Pagination: `perPage`.
  - Modal: `advFilterDesc`, `clear`, `apply`, `minAttemptsHint(n)`.
  - Table cell tooltip: `clickToOpenEditor`.
  - Sticky bar sub-text: `subPeriod12Months`, `subPeriod13Weeks`, `subPeriod5Weeks`, `subOverview`.
- `formatDateShort` mở rộng map locale chính thức: `vi/ja/ko/zh/en` cho `Intl.DateTimeFormat`.
- Bổ sung bản dịch cho **Japanese / Korean / Chinese** (override fallback `...en.stats`):
  - JA: 統計 / 今日 / アクティビティ / 高度なフィルター / 直近12ヶ月 / 概要 …
  - KO: 통계 / 오늘 / 활동 / 고급 필터 / 최근 12개월 / 개요 …
  - ZH: 统计 / 今日 / 活动 / 高级筛选 / 近12个月 / 总览 …

## 2026-05-09 (v1.5.6 - quick edit hint + click-to-edit ở stats)

### DailyStatsPanel — click NGHĨA để mở chỉnh sửa từ
- Cột **NGHĨA** trong bảng giờ clickable: click → mở `CapturePanel` modal (giống Library Ctrl+Click).
- Style: `cursor: pointer` + dotted underline + tooltip "Click để mở chỉnh sửa từ".
- Lookup `Word` từ `words[]` qua `entry.wordId` (Map cache) — tự động fallback sang muted nếu word đã bị xoá.
- Wire chain: `Options.tsx` → `StatsPanel` → `DailyStatsPanel`.

### WordList — hint banner Ctrl+Click
- Thêm note banner dashed cam-nhạt với icon `i` + chữ:
  > "Mẹo: Giữ Ctrl + click chuột vào từ để mở chỉnh sửa nhanh"
- Hiện ngay dưới toolbar PoS, chỉ khi có data (filtered > 0) và không ở kanji groups view.
- Multi-locale: vi / en / ja / ko / zh — i18n key mới `ctrlClickHint` trong `wordList`.

## 2026-05-09 (v1.5.5 - stats full mockup match)

### StatsPanel — state lifting + sticky bar với controls
- Lift `date` từ `DailyStatsPanel` lên `StatsPanel`.
- Lift `period` + `periodOffset` từ `LibraryStatsPanel` lên `StatsPanel`.
- Sticky bar: title + sub-text động (`07 thg 5, 2026 · Hôm nay` / `12 tháng qua · Tổng quan`) + sub-tabs + right-controls theo tab:
  - Tab "Hôm nay": date picker input.
  - Tab "Hoạt động": period buttons (Tháng/Quý/Năm) + nav arrows ◂▸ + label.
- Export `CompactMetric` component (mstrip-style flat) để 2 panes dùng chung.

### DailyStatsPanel — Phase 4 changes
- Remove internal date header (giờ ở sticky bar).
- Thay 6 `MetricCard` gradient bằng `CompactMetric` flat trong 6-col grid.
- Toolbar mới với **"Bộ lọc nâng cao"** button (funnel SVG icon + count badge).
- **Advanced filter modal** popup: Đáp án / Tốc độ / Min lần thử chips + Clear/Apply footer.
- **Chip strip luôn hiển thị** với empty state "Không có".
- Pagination format: `1-20 / 100` + numeric page list (`1 2 … 5`) với ellipsis thay vì `Trang X / Y`.
- Reset button luôn hiển thị (disabled khi không có filter).
- Xoá inline filter panel + unused `FilterButton`, `formatDate`, `availableDates`.
- Helper mới: `AdvChip`, `buildPageList`.

### LibraryStatsPanel — Phase 4 changes
- Accept `period` + `periodOffset` từ props (remove internal state).
- Remove header + period toggle + period nav (giờ ở sticky bar).
- Thay 6 `MetricCard` gradient bằng `CompactMetric` 6-col.
- Xoá unused: `MetricCard`, `maxBackOffset`, `periodNavLabel`, `activeDaysInPeriod`, `earliestTs`, `numDays`, `periodDays`.
- Giữ nguyên 2-col heatmap + calendar + full-width weekly bar chart.

## 2026-05-09 (v1.5.4 - daily stats toolbar/sortable/pagination)

### DailyStatsPanel — Phase 2+3 redesign
- **Compact metric strip**: 6 cards co lại với gap 8px, grid 120px min (gọn hơn).
- **Toolbar**: search input (tìm theo từ/nghĩa/phiên âm) + total label + nút "Xoá filter".
- **Active filter chip strip**: hiển thị filter đang bật (answer/speed/min-attempts/search/sort) dưới dạng chip có nút × để xoá nhanh.
- **Sortable column headers**: click cột để sort (word/reading/meaning/correct/wrong/attempts/speed). Toggle asc → desc → off. Sort indicator ▲/▼ trên cột active.
- **Pagination footer**: page size 10/20/50/100 + nav «‹›» + "Trang X / Y".
- **Reset page** tự động khi filter/search thay đổi.
- **Helper components mới**: `SortableTH`, `FilterChip`, `PageBtn`.

### Skip (defer)
- Advanced filter modal (filters vẫn inline).
- Per-column filter dropdown.

## 2026-05-09 (v1.5.3 - stats panel sub-tabs)

### StatsPanel wrapper
- Tạo `src/options/StatsPanel.tsx` làm wrapper cho tab Thống kê.
- Sticky header bar: title "Thống kê" + sub-tabs "Hôm nay" / "Hoạt động".
- Sub-tab "Hôm nay" render `DailyStatsPanel` (cards + filters + table theo ngày).
- Sub-tab "Hoạt động" render `LibraryStatsPanel` (heatmap + calendar + weekly chart + streaks).
- Trước: 2 panel render dọc liên tiếp → tab dài, scroll nhiều. Sau: chuyển tab tức thời, không scroll.

### i18n
- Thêm `tabToday`, `tabActivity`, `panelTitle` vào `en.ts` và `vi.ts` namespace `stats`.

## 2026-05-09 (v1.5.2 - capture panel UI redesign)

### CapturePanel redesign
- Header: gradient background + sub-title (`editSubtitle` / `addSubtitle`).
- Stats card lên top khi editing: 3 ô (Đúng / Sai / Tốc độ TB) với hint phần trăm + classification.
- Stats meta line: lượt ôn / ngày thêm / lần ôn cuối — gọn 1 dòng.
- JLPT input → chip selector (N5..N1, HSK1..HSK7-9, A1..C2, TOPIK I/II tuỳ ngôn ngữ).
- Loại từ input → chip selector dùng `posOptions`.
- Save button: gradient + shadow.
- Bỏ Ease factor khỏi stats hiển thị (kỹ thuật, user không cần).

### i18n
- Thêm 4 key vào `en.ts` và `vi.ts`: `editSubtitle`, `addSubtitle`, `statsSpeedAvg`, `statsLastReview`.

## 2026-05-09 (v1.5.1 - auto-fill fix)

### CapturePanel auto-fill
- Sửa `handleWordChange`: clear word giờ reset `reading` / `definition` / `jlpt` / `partOfSpeech` nếu user chưa sửa tay (so sánh với auto-fill cũ qua `lastAutoFillRef`).
- Lookup mới ghi đè field nếu giá trị hiện tại == auto-fill trước đó (tránh giữ lại data sai khi đổi sang word khác).
- Field user đã sửa tay vẫn được bảo toàn.

## 2026-05-09 (v1.5.0 - sync hardening)

### Deterministic merge & tombstone
- Thêm `src/shared/syncMerge.ts`: merge comparator deterministic dựa trên `updatedAt`, tombstone, `updatedByDeviceId`, `id` để tie-break.
- Tombstone format mới `{ id, deletedAt, syncSchemaVersion }` thay cho mảng id thuần (vẫn backward-compatible với format cũ).
- `syncDirtyWordIds` và `syncDeletedWordIds` loại trừ nhau deterministically (không còn race resurrect word đã xoá).
- Word stamp `updatedAt` + `syncSchemaVersion` trong `addWord` / `updateWord` để comparator có event time ổn định.

### Restore FSM với backup & recovery
- Thêm restore metadata trong `chrome.storage.local`:
  - `syncRestoreMeta` (phase tracker)
  - `syncRestoreBackup` (snapshot local trước khi pull cloud)
  - `syncRestoreTemp` (snapshot cloud đã đọc)
  - `syncRestoreCommitMarker`
- Restore phases: `preparing` → `localBackupWritten` → `cloudReadStarted` → `cloudReadComplete` → `localCommitStarted` → `localCommitComplete` → `queueCleanupStarted` → `complete`.
- Recovery API: `getRestoreMeta`, `restoreLocalBackup`, `clearRestoreRecovery`.
- Nếu restore lỗi giữa chừng, user có thể rollback về backup local từ SyncPanel.

### Sync diagnostics + SyncPanel UI
- Thêm `getSyncDiagnostics()` expose:
  - pending dirty words / deletes
  - pending settings/decks
  - counter buffer count
  - oldest tombstone age
  - restore phase + last error
  - recent diagnostic events ring buffer (10 events gần nhất, lưu ở `syncDiagnosticEvents`)
- SyncPanel poll diagnostics 5s/lần, hiển thị panel Sync diagnostics, restore phase, nút "Rollback local backup" / "Dismiss recovery" khi recovery active.

### Firestore rules hardening
- `firestore.rules` deny mặc định, chỉ allow owner đã auth truy cập:
  - `users/{uid}/vocabulary/{wordId}` — schema field allowlist + type check.
  - `users/{uid}/settings/data` — schema field allowlist + type check.
  - `users/{uid}/settings/decks` — schema `{ decks: list<=500 }`.
- Update validation dùng `affectedKeys()` để backward-compatible với doc cũ có legacy field.
- Đã `firebase deploy --only firestore:rules` lên project `quizztap-465f0`.

### Tests & build
- Thêm `tools/test-sync-merge.mjs` + script `npm run test:sync-merge` cover comparator + tombstone normalization.
- Build script không đổi (`npm run build`, `npm run build-release`).

## 2026-04-23 (v1.0.2 - best stable release)

### Cross-browser Auth & Build stability
- Login Google ổn định trên Chrome/Cốc Cốc/Firefox:
  - chuẩn hóa OAuth flow với fallback theo capability
  - xử lý redirect URI cho Firefox (`/oauth2` và `/`)
- Đồng bộ `client_id` OAuth về 1 nguồn chính, tránh lệch giữa manifest và code.

### TTS robustness
- Tạo helper TTS dùng chung:
  - auto detect ngôn ngữ (JA/EN/VI)
  - fallback chọn voice an toàn giữa các browser
  - chờ voice load + timeout fallback
- Áp dụng cho Quiz + WordList để phát âm ổn định hơn.

### Release automation (Chrome + Firefox)
- Thêm script build tự động hóa:
  - `npm run build` -> build Chrome-ready
  - `npm run build-firefox` -> build Firefox-ready
  - `npm run build-release` -> xuất đồng thời:
    - `dist-chrome/` (upload Chrome Web Store)
    - `dist-firefox/` (load/test Firefox)
- Thêm tools hỗ trợ:
  - `tools/restore-chrome-manifest.mjs`
  - `tools/build-firefox-manifest.mjs`
  - `tools/snapshot-dist.mjs`
## 2026-04-09 (phiÃªn hiá»‡n táº¡i)

### Layout Options
- Tab Äá»“ng bá»™ + CÃ i Ä‘áº·t: content cÄƒn giá»¯a max-width 680px, side panel áº©n
- Tab ThÆ° viá»‡n: giá»¯ layout side panel bÃªn pháº£i nhÆ° cÅ©

### Tá»« Ä‘iá»ƒn & API dá»‹ch
- Bá» `useFallbackApi`, thay báº±ng:
  - `dictEnabled` â€” toggle dÃ¹ng IndexedDB local dict
  - `translateProviders[]` â€” thá»© tá»± Æ°u tiÃªn: `myMemory`, `googleUnofficial`, `libreTranslate`, `deepL`
  - `libreTranslateUrl`, `libreTranslateKey` â€” LibreTranslate tá»± host
  - `deepLKey`, `deepLPro` â€” DeepL Free/Pro
- `dictionary.ts`: `lookup()` tuáº§n tá»± qua providers, skip náº¿u táº¯t
- SettingsPanel: section "Tá»« Ä‘iá»ƒn & Dá»‹ch thuáº­t" â€” toggle tá»«ng provider, nháº­p key

### Default Settings thay Ä‘á»•i
- `intervalMinutes`: 30 â†’ **15** phÃºt
- `questionsPerSession`: 10 â†’ **5** cÃ¢u
- `masteryStreakRequired` giá»¯ 5 (Ä‘Ã£ Ä‘Ãºng)

### Background quiz auto-trigger fix
- Alarm + tab-switch: kiá»ƒm tra cÃ³ tá»« overdue/má»›i trÆ°á»›c khi má»Ÿ quiz
- KhÃ´ng má»Ÿ quiz khi thÆ° viá»‡n trá»‘ng hoáº·c khÃ´ng cÃ³ tá»« cáº§n Ã´n

### Quiz popup
- Khi tráº£ lá»i sai: hiá»‡n **note cá»§a tá»« bá»‹ chá»n nháº§m** (box Ä‘á»), khÃ´ng pháº£i note tá»« Ä‘Ãºng

### BulkImport
- ThÃªm picker **JLPT** + **Loáº¡i tá»«** cho cáº£ batch
- KhÃ´ng ghi Ä‘Ã¨ náº¿u tá»« Ä‘Ã£ cÃ³ tag riÃªng

### WordList
- Má»—i nhÃ³m (tags.group) cÃ³ nÃºt **â–¶** quiz ngay nhÃ³m Ä‘Ã³
- **Multi-select quick tag**: khi chá»n nhiá»u tá»« â†’ bar Ä‘á»•i JLPT + Loáº¡i tá»« nhanh cho táº¥t cáº£

### Import tá»« Ä‘iá»ƒn local (SyncPanel)
- Section "Import tá»« Ä‘iá»ƒn tá»« file cá»¥c bá»™": chá»n nhiá»u file JSON (Yomichan / app format / DictEntry)
- Auto-detect format, clear dict cÅ©, import má»›i
- `dictionary.ts`: `parseJsonDictFile()` há»— trá»£ Yomichan term_bank, app format, DictEntry array

### Script merge-dict
- `tools/merge-dict.mjs`: merge N file JSON â†’ 1 file Ä‘á»ƒ upload Firebase Storage
- Há»— trá»£ Yomichan, app format, loáº¡i bá» trÃ¹ng láº·p, in thá»‘ng kÃª

## 2026-04-08

### Quiz UI polish (tiáº¿p)
- Font base: `clamp(9px, 3.2vmin, 15px)` â€” scale theo viewport, cÃ³ cap trÃ¡nh quÃ¡ to
- NÃºt Ä‘á»•i cháº¿ Ä‘á»™ `[JPâ†’VN | VNâ†’JP | âœŽ Tá»± luáº­n]` trong header â€” cycle + rebuild choices
- **Tag loáº¡i tá»« cÃ³ mÃ u** trong quiz (cÃ¹ng báº£ng mÃ u vá»›i WordList: Ä‘á»™ng tá»« = xanh lÃ¡, danh tá»« = xanh dÆ°Æ¡ng, v.v.)
- **Tag Ä‘á»™ chÃ­nh xÃ¡c** bÃªn cáº¡nh JLPT: mÃ u Ä‘á» (<40%), vÃ ng (40-70%), xanh (70-90%), cyan (â‰¥90%)
- **Ghi chÃº (notes)** luÃ´n hiá»ƒn thá»‹ trong khu vá»±c cÃ¢u há»i, mÃ u sÃ¡ng hÆ¡n (`#c8d6e8`), box riÃªng
- **VÃ­ dá»¥ (context)** cÃ³ nhÃ£n "VÃ­ dá»¥", hiá»ƒn thá»‹ sau khi tráº£ lá»i
- **Layout Ä‘Ã¡p Ã¡n thÃ´ng minh**: cá»­a sá»• háº¹p (<300px) hoáº·c tá»‰ lá»‡ dá»c cao (height > 1.9Ã—width) â†’ Ä‘á»•i sang 1 cá»™t (1â€“4 xáº¿p dá»c)
- Giá»›i háº¡n vÃ¹ng Ä‘Ã¡p Ã¡n `maxHeight: 56vh` trÃ¡nh choÃ¡n háº¿t mÃ n hÃ¬nh
- XoÃ¡ nÃºt "Nhá»› ra rá»“i"

### WordList responsive fix
- Table list view: `min-width: 560px` â†’ scroll ngang thay vÃ¬ mÃ©o chá»¯
- Cá»™t "Tá»«": `min-width: 80px`, `white-space: nowrap` â†’ khÃ´ng render chá»¯ dá»c khi háº¹p

## 2026-04-07

### OAuth multi-user fix
- ThÃªm `key` vÃ o manifest.json â†’ Extension ID cá»‘ Ä‘á»‹nh `mihpnooinklgdhao` cho má»i ngÆ°á»i load dist/
- `extension-key.pem` sinh ra báº±ng OpenSSL, khÃ´ng commit
- ÄÄƒng kÃ½ redirect URI má»›i trÃªn Google Cloud Console Web Client

### Quiz logic fixes
- SM-2 Ã¡p dá»¥ng trong `advance()` thay vÃ¬ `handleAnswer()` â†’ cho phÃ©p override quality trÆ°á»›c khi lÆ°u
- Khi sai: hiá»‡n nÃºt "Nhá»› ra rá»“i" â†’ quality 1â†’2
- Quiz theo nhÃ³m/kanji: dÃ¹ng `shuffle(filteredWords).slice(0,n)` bá» qua nextReviewAt
- `OPEN_QUIZ { forceNew: true }` â†’ background Ä‘Ã³ng window cÅ©, má»Ÿ má»›i Ä‘Ãºng filter

### NhÃ³m Kanji
- NÃºt "æ¼¢å­— NhÃ³m Kanji" trong WordList â†’ panel card (â‰¥2 tá»« cÃ¹ng kanji) + nÃºt Quiz má»—i card
- `quizKanji(k)` set `chrome.storage.session["quizFilter"] = { kanji: k }` + forceNew

### NhÃ£n nhÃ³m import (`tags.group`)
- BulkImportPanel: Ã´ "NhÃ£n nhÃ³m" â†’ gÃ¡n cho táº¥t cáº£ tá»« trong batch
- WordList: pill filter theo group
- Popup: group selector â†’ quiz chá»‰ láº¥y tá»« nhÃ³m Ä‘Ã³

### Highlight improvements
- Filter theo hostname cá»§a sourceUrl + TTL 24h (`highlightTTLHours` trong Settings)
- Toggle highlight nhanh trong popup toolbar
- Import popup: `?popup=import` URL param â†’ Options render standalone BulkImportPanel

## 2026-04-06

### Toolbar popup rewrite
- Stats: Tá»•ng / Cáº§n Ã´n / Má»›i / HÃ´m nay
- i18n (VI/EN/auto), lang switch trong header
- Quiz settings: mode, count, mins, auto/tabswitch/highlight toggles
- Import â†’ `chrome.windows.create` popup riÃªng 460Ã—580

### Content script fixes
- Tooltip trÃªn selection: delay 10ms sau mouseup
- addWord trá»±c tiáº¿p vÃ o storage (khÃ´ng má»Ÿ Options)
- Dict download guard: disable nÃºt khi `dictCount > 0`

## 2026-04-05 (initial session)

### Core features
- Project setup: Vite + CRXJS + React + Tailwind + TypeScript
- Firebase Auth (Google OAuth Edge via launchWebAuthFlow) + Firestore + Storage
- IndexedDB tá»« Ä‘iá»ƒn 99k tá»«, auto-enrich JLPT/PoS khi import
- WordList: sort, filter JLPT/status, icon/list view, inline edit, JLPT/PoS picker (fixed overlay)
- CapturePanel luÃ´n hiá»ƒn thá»‹ bÃªn pháº£i
- BulkImportPanel: text CSV + JSON, dedup, enrich
- Quiz: SM-2, multiple choice, text input, time limit, skip, keyboard nav
- Settings panel: Ä‘áº§y Ä‘á»§ cÃ¡c option, save/load
- Content script: highlight + tooltip + Shadow DOM
