# VocabTap v1.3.0 — Release notes

## Highlights

**13 ngôn ngữ giao diện** — Tiếng Việt, English, 日本語, 한국어, 中文, Français, Deutsch, Español, Italiano, Português, Русский, ภาษาไทย, العربية.

## What's new

### Multi-language UI (full coverage)
- Toàn bộ giao diện được dịch sang 13 ngôn ngữ
- Auto-detect ngôn ngữ trình duyệt khi cài đặt lần đầu
- Onboarding wizard chọn ngôn ngữ mẹ đẻ + ngôn ngữ học

### Quiz popup đa ngôn ngữ
- Mode label (Term→Meaning), pool badge (Relearning), FLAG button, FAST/MEDIUM/SLOW tốc độ
- Pool labels (New/Learning/Relearning/Recent/Mastered/Flagged) đúng ngôn ngữ
- Date format dùng locale tự nhiên (`Intl.DateTimeFormat`)

### Content script (highlight/lookup tooltip)
- Tooltip tra cứu, "Add to library" button, "Looking up...", error messages — tất cả đa ngôn ngữ
- Selection toolbar (Check/Highlight) cũng đa ngôn ngữ
- Cannot-highlight error message

### Settings & Library
- Mastery threshold, Dictionary settings, JLPT levels
- Library/Capture/Sync/Stats panels — full multi-language
- Stats text "X words reviewed across Y days" + "Last N weeks · M questions answered"

### Bug fixes
- Bucket cards trong Groups tab giờ hiển thị emoji đúng (🔥/📚/🌱) thay vì "??"
- Quiz popup không còn cứng EN khi chọn ngôn ngữ khác vi/en
- Settings Mastery + Dictionary section hiển thị đúng ngôn ngữ
- Tất cả strings inline `vi/en` ternary đã được refactor thành locale lookup

## Cập nhật trên Chrome Web Store / Firefox Add-ons

### Description (English, 132 chars)
```
Learn vocabulary on the web with multi-language UI, decks, smart quiz, offline dictionary and cloud sync.
```

### What's new (Vietnamese)
```
v1.3.0:
• Hỗ trợ 13 ngôn ngữ giao diện (Việt, Anh, Nhật, Hàn, Trung, Pháp, Đức, Tây Ban Nha, Ý, Bồ Đào Nha, Nga, Thái, Ả Rập)
• Quiz popup, tooltip tra từ, settings — tất cả đa ngôn ngữ
• Sửa lỗi hiển thị emoji "??" trong nhóm từ vựng
• Cải thiện định dạng ngày theo locale
```

### What's new (English)
```
v1.3.0:
• 13 languages UI support (Vietnamese, English, Japanese, Korean, Chinese, French, German, Spanish, Italian, Portuguese, Russian, Thai, Arabic)
• Multi-language quiz popup, lookup tooltip, settings
• Fixed broken emoji "??" in groups view
• Locale-aware date formatting
```

## Files released

- `release/VocabTap-v1.3.0-chrome-store.zip` — Upload to Chrome Web Store (no `key` field, ready for new ID assignment)
- `release/VocabTap-v1.3.0-firefox.zip` — Upload to Firefox Add-ons (AMO), background converted to script wrapper

## Test checklist

1. Reload extension
2. Test 5 langs core (vi/en/ja/ko/zh):
   - Settings → Interface language → switch
   - Tabs/Popup/Library/Capture/Quiz/Stats/Guide/Sync — verify native
   - Highlight tooltip on web page (Check/Highlight buttons)
   - Quiz popup mode/pool/FAST/FLAG
3. Test 8 langs phụ (fr/de/es/it/pt/ru/th/ar):
   - Tabs + Popup + Settings → native
   - Guide sidebar/titles → native
   - Quiz/library content → EN fallback (acceptable)
