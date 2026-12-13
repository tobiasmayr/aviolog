import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    preact(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon-192.png', 'icon-512.png'],
      manifest: {
        name: 'Aviolog',
        short_name: 'Aviolog',
        description: 'PPL flight log',
        start_url: '/',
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
        globPatterns: ['**/*.{js,css,html,png,svg}'],
        navigateFallback: '/index.html',
        runtimeCaching: [
          {
            // Flight index: cache-first with background refresh so the log
            // book is browsable offline and fresh when online.
            urlPattern: /\/api\/flights$/,
            handler: 'StaleWhileRevalidate',
            method: 'GET',
            options: {
              cacheName: 'aviolog-flights',
              expiration: { maxEntries: 4, maxAgeSeconds: 7 * 24 * 3600 }
            }
          },
          {
            urlPattern: /\/api\/flights\/[^/]+$/,
            handler: 'StaleWhileRevalidate',
            method: 'GET',
            options: {
              cacheName: 'aviolog-flight',
              expiration: { maxEntries: 200, maxAgeSeconds: 7 * 24 * 3600 }
            }
          }
        ]
      }
    })
  ],
  server: {
    proxy: {
      '/api': 'http://localhost:8080'
    }
  }
})