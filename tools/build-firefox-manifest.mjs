import fs from 'node:fs'
import path from 'node:path'

const manifestPath = path.resolve('dist', 'manifest.json')
const manifestRaw = fs.readFileSync(manifestPath, 'utf8')
const manifest = JSON.parse(manifestRaw)

// Firefox does not use the Chromium extension key.
delete manifest.key
// Firefox warns for Chromium-only oauth2 manifest key.
delete manifest.oauth2

if (!manifest.browser_specific_settings) {
  manifest.browser_specific_settings = {}
}
if (!manifest.browser_specific_settings.gecko) {
  manifest.browser_specific_settings.gecko = {}
}

// Required by AMO for new Firefox extensions since Nov 2025.
manifest.browser_specific_settings.gecko.data_collection_permissions = {
  required: ['none'],
}

// Avoid validator warnings for MV3 keys (options_page, storage.session, etc.)
// by setting minimum versions that support the full manifest/features.
manifest.browser_specific_settings.gecko.strict_min_version = '140.0'
manifest.browser_specific_settings.gecko_android = {
  strict_min_version: '142.0',
}

// Firefox may disable MV3 service workers in some channels/profiles.
// Convert SW loader into a background script wrapper for Firefox-only build.
if (manifest.background?.service_worker) {
  const swLoaderRel = manifest.background.service_worker
  const swLoaderPath = path.resolve('dist', swLoaderRel)
  const swLoaderSource = fs.readFileSync(swLoaderPath, 'utf8')
  const importMatch = swLoaderSource.match(/import\s+['"](.+?)['"]\s*;?/)
  const entryModuleRel = importMatch?.[1]

  if (!entryModuleRel) {
    throw new Error(`Cannot detect service worker entry import from: ${swLoaderRel}`)
  }

  const entryFromRoot = path.posix.normalize(
    path.posix.join(path.posix.dirname(swLoaderRel).replace(/\\/g, '/'), entryModuleRel.replace(/\\/g, '/')),
  )

  const firefoxBgScriptRel = 'firefox-background.js'
  const firefoxBgScriptPath = path.resolve('dist', firefoxBgScriptRel)
  const firefoxBgScript = [
    '// Auto-generated for Firefox temporary add-on compatibility.',
    '(async () => {',
    '  try {',
    `    await import(chrome.runtime.getURL('${entryFromRoot}'));`,
    '  } catch (err) {',
    "    console.error('[VocabTap] Firefox background bootstrap failed', err);",
    '  }',
    '})();',
    '',
  ].join('\n')
  fs.writeFileSync(firefoxBgScriptPath, firefoxBgScript)

  manifest.background = {
    scripts: [firefoxBgScriptRel],
  }
}

// Firefox warns for Chromium-only use_dynamic_url in WAR.
if (Array.isArray(manifest.web_accessible_resources)) {
  for (const item of manifest.web_accessible_resources) {
    if (item && typeof item === 'object' && 'use_dynamic_url' in item) {
      delete item.use_dynamic_url
    }
  }
}

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
console.log('Firefox manifest prepared: removed key/oauth2 + converted background + cleaned WAR')
