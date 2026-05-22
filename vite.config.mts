import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { crx } from '@crxjs/vite-plugin'
import manifest from './manifest.json'
import { frontmanPlugin } from '@frontman-ai/vite';

export default defineConfig({
  plugins: [
    frontmanPlugin({ host: 'api.frontman.sh' }),
    react(),
    crx({ manifest }),
  ],
  build: {
    rollupOptions: {
      input: {
        quiz: 'src/quiz/index.html',
        offscreen: 'src/offscreen/index.html',
      },
    },
  },
})
