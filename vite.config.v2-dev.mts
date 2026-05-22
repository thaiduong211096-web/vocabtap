import { defineConfig, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import { crx, type ManifestV3Export } from '@crxjs/vite-plugin'
import manifest from './manifest.json'
import { frontmanPlugin } from '@frontman-ai/vite'

const devManifest = {
  ...manifest,
  name: 'VocabTap DEV — Internal V2',
  short_name: 'VocabTap DEV',
  description: 'DEV build for internal V2 hidden-mode testing. Production sync permissions are removed.',
  oauth2: undefined,
  permissions: manifest.permissions.filter((permission) => permission !== 'identity'),
  host_permissions: manifest.host_permissions.filter((permission) => ![
    'https://*.firebaseio.com/*',
    'https://firestore.googleapis.com/*',
    'https://firebasestorage.googleapis.com/*',
    'https://storage.googleapis.com/*',
    'https://identitytoolkit.googleapis.com/*',
    'https://*.cloudfunctions.net/*',
    'https://*.run.app/*',
  ].includes(permission)),
}

export default defineConfig({
  plugins: [
    frontmanPlugin({ host: 'api.frontman.sh' }) as PluginOption,
    react(),
    crx({ manifest: devManifest as unknown as ManifestV3Export }),
  ],
  build: {
    outDir: 'dist-v2-dev',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        quiz: 'src/quiz/index.html',
        offscreen: 'src/offscreen/index.html',
      },
    },
  },
})
