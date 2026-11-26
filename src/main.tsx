import '@fontsource-variable/plus-jakarta-sans'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { isNative } from './native'

// The Android app ships its files inside the APK, so it doesn't need the offline service worker.
if (!isNative) import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true }))

createRoot(document.getElementById('root')!).render(<App />)
