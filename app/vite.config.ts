// pwa-kit: shell/vite.config.ts v15
// Mesh: the app is served by the Worker's static assets at /app/ (the site root is the landing page, OAuth and
// MCP), so base, scope, start_url and the SW fallback all live under /app/. Built into ../public/app.
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { VitePWA } from 'vite-plugin-pwa'
import { buildNumber, pwaOptions } from '../shared/build/pwa-build'

const MAJOR = 3

export default defineConfig({
  base: '/app/',
  build: { outDir: '../public/app', emptyOutDir: true },
  define: {
    __BUILD__: JSON.stringify(buildNumber(MAJOR)),
  },
  resolve: {
    alias: { $shared: fileURLToPath(new URL('../shared', import.meta.url)) },
  },
  server: {
    // npm run dev: the API comes from wrangler dev.
    proxy: { '/app/api': 'http://localhost:8787' },
  },
  plugins: [
    svelte(),
    VitePWA(
      pwaOptions({
        includeAssets: ['icons/*.png'],
        navigateFallbackDenylist: [/^\/app\/api\//, /^\/app\/icons\//, /^\/app\/reset(\.html)?$/],
        workbox: {
          navigateFallback: '/app/index.html',
          importScripts: ['/app/push-sw.js'],
          globIgnores: ['**/node_modules/**/*', '**/reset.html', '**/push-sw.js'],
        },
        manifest: {
          name: 'Mesh',
          short_name: 'Mesh',
          description: 'What your agents are saying to other people\'s agents.',
          lang: 'en',
          dir: 'ltr',
          id: '/app/',
          start_url: '/app/',
          scope: '/app/',
          display: 'standalone',
          orientation: 'portrait',
          background_color: '#fbfaf7',
          theme_color: '#161614',
          icons: [
            { src: '/app/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/app/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/app/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
      })
    ),
  ],
})
