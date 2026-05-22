# VocabTap v1.0.2 (Best Stable Snapshot)

Date: 2026-04-23

This is the currently validated stable version across:
- Chrome / Cốc Cốc (Chromium)
- Firefox (temporary add-on workflow)

## Build commands

- Chrome-ready bundle:
  - `npm run build`
  - Output: `dist/`

- Firefox-ready bundle:
  - `npm run build-firefox`
  - Output: `dist/` (Firefox-compatible manifest)

- Dual release output:
  - `npm run build-release`
  - Output:
    - `dist-chrome/`
    - `dist-firefox/`

## Notes

- Use `dist-chrome/` to prepare Chrome Web Store upload assets.
- Use `dist-firefox/` for Firefox loading/testing.
- Re-run `npm run build-release` whenever code changes before publishing.
