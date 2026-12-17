import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import { VitePWA } from 'vite-plugin-pwa'

// Base path for the built app: '/' for self-hosted (Docker) deployments,
// '/aviolog/' for the GitHub Pages project site. Set via AVIOLOG_BASE.
const base = process.env.AVIOLOG_BASE || '/'

export default defineConfig({
  base,
  plugins: [
    preact(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon-192.png', 'icon-512.png'],
      manifest: {
        name: 'Aviolog',
        short_name: 'Aviolog',
        description: 'PPL flight log',
        // start_url intentionally unset: vite-plugin-pwa defaults it to the
        // vite base path, so it follows AVIOLOG_BASE ('/' or '/aviolog/').
        display: 'standalone',
        background_color: '#0f172a',
        theme_color: '#0f172a',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        // Hash-routed SPA: every route is served by the precached shell.
        // Flight data is not cached by the SW (the GitHub API responses are
        // authenticated); the app persists its own offline copy in
        // localStorage instead (src/lib/cache.js).
        globPatterns: ['**/*.{js,css,html,png,svg}'],
        navigateFallback: `${base}index.html`
      }
    })
  ]
})