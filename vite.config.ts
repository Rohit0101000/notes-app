import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: './',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'icon-192.png'],
      manifest: {
        name: 'Notes',
        short_name: 'Notes',
        description: 'Your private notes, on your phone.',
        start_url: './',
        scope: './',
        display: 'standalone',
        background_color: '#0e0e10',
        theme_color: '#0e0e10',
        shortcuts: [
          { name: 'New note', short_name: 'New note', url: './?new=1', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
          { name: 'Voice note', short_name: 'Voice', url: './?voice=1', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
          { name: 'Drawing', short_name: 'Draw', url: './?draw=1', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
        ],
        share_target: { action: './', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } },
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: { skipWaiting: true, clientsClaim: true, cleanupOutdatedCaches: true, importScripts: ['sw-extra.js'], globPatterns: ['**/*.{js,css,html,svg,png,woff2}'], navigateFallback: 'index.html', ignoreURLParametersMatching: [/.*/] },
    }),
  ],
})
