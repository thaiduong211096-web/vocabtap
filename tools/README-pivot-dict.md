# English-pivot dictionary builder

Build a target-language dictionary by aligning two dictionaries through English.
It can also merge a direct `Language -> Vietnamese` dictionary first, then use English pivot only for missing entries.

Example use case:

```txt
Chinese -> English (CC-CEDICT)
Vietnamese -> English or English -> Vietnamese
=> Chinese -> Vietnamese
```

## Basic usage

```powershell
node tools/build-pivot-dict.mjs `
  --source C:\Users\Admin\Downloads\cedict_ts.u8 `
  --sourceType cedict `
  --direct data\zh-vi.tsv `
  --directType direct-tsv `
  --pivot data\en-vi.tsv `
  --pivotType en-vi-tsv `
  --out data\zh-vi-auto.json
```

The tool also creates a review CSV:

```txt
data\zh-vi-auto-review.csv
```

## Supported source formats

### CC-CEDICT

```txt
學習 学习 [xue2 xi2] /to learn/to study/
龜速 龟速 [gui1 su4] /as slow as a tortoise/
```

Use:

```txt
--sourceType cedict
```

### App JSON

```json
{
  "words": [
    {
      "word": "学习",
      "reading": "xué xí",
      "definitions": ["to learn", "to study"]
    }
  ]
}
```

Use:

```txt
--sourceType app-json
```

## Supported pivot formats

### English -> Vietnamese TSV

```tsv
learn	học
study	học tập
hello	xin chào
slow tortoise	chậm như rùa
```

Use:

```txt
--pivotType en-vi-tsv
```

### Vietnamese -> English TSV

```tsv
học	learn; study
xin chào	hello; hi
chậm như rùa	slow tortoise
```

Use:

```txt
--pivotType vi-en-tsv
```

### JSON

English -> Vietnamese:

```json
[
  { "en": "learn", "vi": ["học", "học tập"] },
  { "english": "hello", "vietnamese": "xin chào" }
]
```

Vietnamese -> English:

```json
[
  { "vi": "học", "en": ["learn", "study"] },
  { "vietnamese": "xin chào", "english": "hello" }
]
```

Use:

```txt
--pivotType en-vi-json
--pivotType vi-en-json
```

## Direct Language -> Vietnamese dictionary

If you already have a direct dictionary, for example Chinese -> Vietnamese, pass it with `--direct`.
Direct matches are preferred over pivot matches.

### Direct TSV

```tsv
你好	xin chào
学习	xué xí	học; học tập
龟速	chậm như rùa
```

Use:

```txt
--directType direct-tsv
```

### Direct JSON

```json
[
  { "word": "你好", "definitions": ["xin chào"] },
  { "word": "学习", "reading": "xué xí", "vi": ["học", "học tập"] }
]
```

Use:

```txt
--directType direct-json
```

### Direct + pivot fallback

```powershell
node tools/build-pivot-dict.mjs `
  --source C:\Users\Admin\Downloads\cedict_ts.u8 `
  --sourceType cedict `
  --direct data\zh-vi.tsv `
  --directType direct-tsv `
  --pivot data\en-vi.tsv `
  --pivotType en-vi-tsv `
  --out data\zh-vi-auto.json
```

Behavior:

```txt
1. If a word exists in zh-vi.tsv, use that Vietnamese definition.
2. If not found, use CC-CEDICT Chinese -> English + en-vi.tsv to infer Vietnamese.
3. Low-confidence or missing entries go to zh-vi-auto-review.csv.
```

## Output format

```json
{
  "meta": {
    "sourceLang": "zh",
    "targetLang": "vi",
    "pivotLang": "en"
  },
  "words": [
    {
      "word": "学习",
      "traditional": "學習",
      "reading": "xué xí",
      "definition": "học; học tập",
      "definitions": ["học", "học tập"],
      "definitionEn": "to learn; to study",
      "translationSource": "direct",
      "confidence": 1,
      "candidates": []
    }
  ]
}
```

## Tuning

```powershell
node tools/build-pivot-dict.mjs `
  --source C:\Users\Admin\Downloads\cedict_ts.u8 `
  --pivot data\vi-en.json `
  --pivotType vi-en-json `
  --out data\zh-vi-auto.json `
  --minConfidence 0.72 `
  --maxCandidates 5
```

Lower `--minConfidence` gives more Vietnamese matches but more noise. Higher values are safer but leave more entries for review.
