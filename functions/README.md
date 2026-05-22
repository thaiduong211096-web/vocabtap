# VocabTap Translation Proxy

Firebase Cloud Function for Google Translate fallback with anonymous usage tracking.

## What it does

- Verifies Firebase Auth ID token from the extension.
- Limits text to 50 characters per request.
- Applies hidden soft limit of 30 Google calls per user per day.
- Caches translations by `sha256(sourceLang|targetLang|normalizedText)`.
- Tracks usage without storing original text.

## Firestore collections

- `translationUsageByUser/{uid}_{yyyy-mm-dd}`
- `translationUsageDaily/{yyyy-mm-dd}`
- `translationUsageByLang/{yyyy-mm-dd}_{sourceLang}_{targetLang}`
- `translationCache/{sourceLang}_{targetLang}_{hash}`

## Deploy

```powershell
npm install
npm run build
npm run deploy
```

Run these commands from the `functions` directory.

## Extension config

After deploy, copy the HTTPS function URL into:

```ts
src/shared/translation.ts
```

Set:

```ts
export const TRANSLATION_PROXY_URL = 'https://.../translateFallback'
```

Leave it empty to disable Google fallback while keeping local dictionary lookup active.
