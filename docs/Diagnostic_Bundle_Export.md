# Diagnostic Bundle Export

Use this when real-world scheduler testing needs one JSON file instead of screenshots plus per-session logs.

## Export flow

1. Install and use the DEV build normally for a few quiz sessions or a few days.
2. Open the Options page.
3. Open `Stats`.
4. Click `Export Diagnostic Bundle` near the existing `Export V2 log` button.
5. Keep the downloaded `vocabtap-diagnostic-bundle-YYYYMMDD-HHMMSS.json` file for analysis.

The button is dev-only and uses the same DEV-build visibility check as `Export V2 log`.

## Analyze locally

Run:

```powershell
node tools/analyze-diagnostic-bundle.mjs path/to/vocabtap-diagnostic-bundle-YYYYMMDD-HHMMSS.json
```

The analyzer prints:

- `schemaVersion`
- `exportedAt`
- total integrity warnings
- ghost reviews
- V1/V2 divergence
- dry-run patches not applied
- scheduler pool counts
- `MỚI` badge count vs daily `Từ mới gặp` count
- suspicious repeated words from the rolling log
- PASS/FAIL summary

## What the bundle contains

The JSON includes:

- export metadata from the extension manifest and browser runtime
- settings snapshot, with custom sound data omitted
- rolling integrity log summary and entries
- daily stats map plus today's and selected-date snapshots
- word progress analysis fields only
- computed diagnostics for warning counts, pool counts, repeated words, `MỚI` parity, and attempt invariants

## Sharing for review

Send either:

- the downloaded bundle JSON, or
- the analyzer output plus the bundle if a deeper review is needed

Screenshots are only needed for visual/layout issues. For scheduler, counter, badge, and integrity investigations, the diagnostic bundle should be the primary artifact.
