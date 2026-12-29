import React from 'react'
import ReactDOM from 'react-dom/client'
import { scan } from 'react-scan'

import App from '@/App'
import { installDeploymentTransport } from '@/shared/api'
import { registerAppServiceWorker } from '@/shared/utils'
import '@/index.css'
import 'katex/dist/katex.min.css'

// Initialize i18n
import '@/modules/i18n'

installDeploymentTransport(import.meta.env.BASE_URL)

// React Scan is a render-diagnostics overlay, and an expensive one: measured on
// this app it roughly halves the dev frame rate, adds ~14 MB of heap and injects
// a few thousand DOM nodes of its own. It is worth all of that while hunting a
// render bug and worth none of it the rest of the time, so it is opt-in —
// `localStorage.setItem('react-scan', 'on')` and reload.
scan({ enabled: import.meta.env.DEV && localStorage.getItem('react-scan') === 'on' })

// Register service worker for PWA + Web Push support
if ('serviceWorker' in navigator) {
  registerAppServiceWorker().catch(err => {
    console.warn('Service worker registration failed:', err);
  });
}

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Unable to mount the app: #root is missing from the document')
}

// Keep the same surface across auth, route suspense and the initial project fetch.
// Stop observing on the first usable screen (including login and error screens).
const launch = document.getElementById('cloudcli-launch')
if (launch) {
  const observer = new MutationObserver(() => {
    if (!rootElement.firstElementChild || rootElement.querySelector('[data-launch-pending]')) return
    observer.disconnect()
    launch.inert = true
    launch.dataset.ready = ''
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) launch.remove()
    else window.setTimeout(() => launch.remove(), 170)
  })
  observer.observe(rootElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-launch-pending'] })
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
