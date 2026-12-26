import { contextBridge, ipcRenderer } from 'electron'

/** Renderer bridge — no auth, narrow surface. */
contextBridge.exposeInMainWorld('artnet2usb', {
  invoke: (channel: string, ...args: unknown[]) => {
    const allowed = [
      'state:get',
      'devices:rename',
      'routes:upsert',
      'routes:remove',
      'routes:start',
      'routes:stop',
      'routes:freeze',
      'settings:set',
      'preview:set',
      'app:openExternal',
      'serial:diagnose',
      'serial:fixPermissions',
      'app:setLocale',
      'telemetry:set',
      'telemetry:rendererError',
      'privacy:ack',
      'diagnostics:get',
      'feedback:send',
      'close:answer'
    ]
    if (!allowed.includes(channel)) throw new Error(`Unauthorized channel: ${channel}`)
    return ipcRenderer.invoke(channel, ...args)
  },
  onCloseRequest: (cb: (request: unknown) => void) => {
    const h = (_e: unknown, request: unknown) => {
      // Tells the main process the dialog is up; without it the window just closes.
      ipcRenderer.send('close:ack')
      cb(request)
    }
    ipcRenderer.on('close:request', h)
    return () => ipcRenderer.removeListener('close:request', h)
  },
  onPreviewFrame: (cb: (universe: number, data: number[]) => void) => {
    const h = (_e: unknown, universe: number, data: number[]) => cb(universe, data)
    ipcRenderer.on('preview:frame', h)
    return () => ipcRenderer.removeListener('preview:frame', h)
  }
})
