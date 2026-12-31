import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { triggerSafeChunkReload } from './utils/lazyWithRetry.ts'
import { initAppVersionGuard } from './utils/appVersionGuard.ts'

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  triggerSafeChunkReload()
})

if (import.meta.env.PROD) {
  window.addEventListener('load', () => {
    initAppVersionGuard()
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Ignore SW registration failure in restricted webviews
      })
    }
    // Pre-decode official Strava SVG badges on idle so tab switches paint with zero flash
    const warmBrandSvgs = () => {
      for (const src of [
        '/brand/strava/btn_strava_connect_with_orange.svg',
        '/brand/strava/api_logo_pwrdBy_strava_horiz_orange.svg',
      ]) {
        const img = new Image()
        img.src = src
      }
    }
    if ('requestIdleCallback' in window) {
      ;(window as any).requestIdleCallback(warmBrandSvgs, { timeout: 1500 })
    } else {
      setTimeout(warmBrandSvgs, 800)
    }
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
