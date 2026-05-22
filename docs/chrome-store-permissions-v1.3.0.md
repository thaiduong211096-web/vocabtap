# Chrome Web Store — Permission justifications (v1.3.0)

> Paste each justification into the corresponding field on the Chrome Web Store dashboard
> ("Lý do yêu cầu quyền" — Permission Justification page).

## storage *
```
The storage permission is used to save user settings, saved vocabulary, quiz state, popup state,
and learning progress locally in the browser.
```

## alarms *
```
The alarms permission is used to schedule automatic quiz checks, background sync timing, and
lightweight study-related tasks that need to run periodically.
```

## contextMenus *
```
The contextMenus permission is used to add a "Add to VocabTap" item to the browser right-click
menu. Users can quickly save selected text on any web page as a new vocabulary entry without
opening the popup.
```

## unlimitedStorage *
```
The unlimitedStorage permission is required because users can download offline dictionary packs
(Japanese-English, Japanese-Vietnamese, Chinese-English, etc.). Each pack can exceed the default
5MB chrome.storage quota; combined library data plus dictionary packs may grow into hundreds of
megabytes for power users. Without unlimitedStorage, dictionary download/import would fail.
```

## identity *
```
The identity permission is used to obtain a Google OAuth access token for users who choose to
sign in with Google. The token is used only to sync user vocabulary, learning progress, and
settings to the user's own Firebase/Firestore document. Sign-in is fully optional; the extension
works without it. No identity data is shared with any third party.
```

## tabs *
```
The tabs permission is needed for two purposes:
(1) Find the existing VocabTap quiz window via chrome.tabs.query({url: ...}) so we don't open
    duplicate quiz popups when the user triggers Quiz again.
(2) Detect tab-switch events (chrome.tabs.onActivated) so the optional "tab-switch quiz trigger"
    feature can offer a short review when the user opens a new tab. URL/title metadata is never
    sent anywhere — it stays inside the extension's local logic.
```

## system.display *
```
The system.display permission is used to read primary display work-area dimensions
(chrome.system.display.getInfo) so the quiz popup window can be positioned correctly on
multi-monitor setups and validated to stay within the visible screen area when restoring
saved window position.
```

## Host permissions

### https://cdn.jsdelivr.net/*
```
Used to fetch optional offline dictionary packs distributed via jsDelivr CDN.
```

### https://*.firebaseio.com/* + https://firestore.googleapis.com/* + https://identitytoolkit.googleapis.com/*
```
Used by Firebase SDK for user authentication (Google sign-in) and per-user vocabulary/settings
sync to Firestore. Only triggered when the user explicitly signs in.
```

### https://firebasestorage.googleapis.com/* + https://storage.googleapis.com/*
```
Used to download dictionary pack files hosted on Firebase Storage / Google Cloud Storage.
```

### https://*.cloudfunctions.net/* + https://*.run.app/*
```
Used to call our Firebase Cloud Functions / Cloud Run endpoints for backup/restore and
delete-account flows tied to the signed-in user.
```

## Single purpose

> Required by Chrome Web Store. Single sentence.

```
VocabTap helps language learners save, review, and master vocabulary they encounter while
browsing the web through capture, highlight, and adaptive quiz sessions.
```

## Remote code use

> Chrome Web Store asks whether the extension uses remotely-hosted code.

**Answer: No.** All JavaScript is bundled into the extension package. The extension only fetches
**data** files (dictionary JSON packs, user vocabulary from Firestore) over HTTPS — no remote
scripts are loaded or executed.

## Data usage disclosure

| Data type | Collected? | Purpose |
|---|---|---|
| Personal identifiable information (email, profile) | Yes (optional) | Google sign-in for cloud sync only |
| User activity (vocabulary, quiz progress) | Yes (optional) | Cloud sync only when signed in |
| Web history / page content | **No** | Selection text stays local; never uploaded |
| Authentication info | Yes (optional) | OAuth token stored locally; not transmitted |

Do not sell user data. Do not use user data for ads. Do not use user data outside the
single purpose stated above.
