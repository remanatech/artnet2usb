import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import '@fontsource/space-grotesk/500.css'
import '@fontsource/space-grotesk/700.css'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)

// Errors in the interface reach the same log (and, when allowed, the same report) as the main process.
window.addEventListener('error', (e) => {
  void window.artnet2usb.invoke('telemetry:rendererError', e.message, e.error instanceof Error ? e.error.stack : undefined)
})
window.addEventListener('unhandledrejection', (e) => {
  const err = e.reason
  void window.artnet2usb.invoke('telemetry:rendererError', err instanceof Error ? err.message : String(err), err instanceof Error ? err.stack : undefined)
})
