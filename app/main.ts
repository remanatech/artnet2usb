import { app, BrowserWindow, ipcMain, powerMonitor, session, shell } from 'electron'
import os from 'node:os'
import path from 'node:path'
import { ArtNetListener } from './artnet'
import { DmxOutputEngine } from './dmxOutput'
import { Store } from './store'
import {
  checkSerialAccess,
  describeSerialProblem,
  planPermissionFix,
  FALLBACK_SERIAL_GROUP,
  RELOGIN_NOTICE
} from '../shared/serialPermissions'
import { spawn } from 'node:child_process'
import { userInfo } from 'node:os'
import { formatReport, isNewerVersion, type DiagnosticsData, type LogEntry } from '../shared/diagnostics'
import { scrub } from '../shared/scrub'
import { fetchLatestVersion, isOfferAvailable, offerUrl } from './online'
import { Telemetry, postJson } from './telemetry'
import type { AppState, CloseRequest, RouteConfig, RouteStatus, UpdateInfo, UsbDevice } from '../shared/types'

/** os.userInfo() throws when the uid has no passwd entry (some containers). */
function currentUsername(): string {
  try {
    return userInfo().username
  } catch {
    return process.env.USER ?? process.env.LOGNAME ?? 'your-user'
  }
}

let win: BrowserWindow | null = null
const listener = new ArtNetListener()
let store: Store
let engine: DmxOutputEngine
let telemetry: Telemetry
let locale = 'en'
let update: UpdateInfo | null = null

/** Development builds can point at a local API. */
const API_BASE = (!app.isPackaged && process.env.A2U_API_URL) || 'https://api.relackout.com'
/** Long enough to read the first-run note; until then nothing is sent. */
const NOTICE_GRACE_MS = 2 * 60_000
const UPDATE_CHECK_MS = 24 * 60 * 60_000

/** Last errors, shown on the diagnostics screen. Memory only. */
const log: LogEntry[] = []
function logError(source: 'main' | 'renderer' | 'route', err: unknown): void {
  const message = `${source}: ${err instanceof Error ? err.message : String(err)}`
  console.error(`[${source}]`, err)
  if (log[log.length - 1]?.message !== message) log.push({ at: Date.now(), message })
  if (log.length > 30) log.shift()
  telemetry?.error(source, err)
}

// A stray socket or serial error must not take a running show down with it.
process.on('uncaughtException', (err) => logError('main', err))
process.on('unhandledRejection', (err) => logError('main', err))

/** Preview subscription: frames stream to the renderer for whichever universe it's watching (throttled). */
let previewUniverse: number | null = null
let lastPreviewPush = 0

function createWindow(): void {
  win = new BrowserWindow({
    width: 980,
    height: 680,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#101d22',
    title: 'Relackout ArtNet 2 USB',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.setMenuBarVisibility(false)
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) {
      if (closing) telemetry.event('offer_clicked')
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return
    logError('renderer', new Error(`render-process-gone: ${details.reason}`))
    // Output runs in the main process and keeps going; only the window needs to come back.
    if (!quitting && win && !win.isDestroyed()) win.reload()
  })
  win.on('close', onWindowClose)
  win.on('closed', () => {
    win = null
  })
}

/** A close dialog is open in the renderer. */
let closing = false
/** The user confirmed, or the system is shutting down: let windows close. */
let quitting = false

/**
 * Asks before closing when output is live, and the first time to show the
 * one-time offer. Any doubt (renderer not answering, no connection) means the
 * window simply closes.
 */
function onWindowClose(e: Electron.Event): void {
  if (quitting) return
  e.preventDefault()
  if (closing) return
  closing = true
  void askBeforeClose()
}

async function askBeforeClose(): Promise<void> {
  const liveRoutes = store.routes.filter((r) => engine.isActive(r.id)).length
  const offer = !store.meta.offerShown && (await isOfferAvailable())
  if (!win || win.isDestroyed() || (!offer && liveRoutes === 0)) return finishQuit()

  const answered = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 1500)
    ipcMain.once('close:ack', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
  const request: CloseRequest = { liveRoutes, offerUrl: offer ? offerUrl(locale) : null }
  if (win.isMinimized()) win.restore()
  win.webContents.send('close:request', request)
  if (!(await answered)) {
    ipcMain.removeAllListeners('close:ack')
    return finishQuit()
  }
  if (offer) {
    store.setMeta({ offerShown: true })
    telemetry.event('offer_shown')
  }
}

function finishQuit(): void {
  closing = false
  quitting = true
  app.quit()
}

async function collectDiagnostics(): Promise<DiagnosticsData> {
  const state = await buildState()
  const interfaces = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, address: i.address, netmask: i.netmask }))
  )
  return {
    app: {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      osVersion: osVersion(),
      electron: process.versions.electron ?? '',
      uptimeSec: Math.round(process.uptime())
    },
    interfaces,
    listener: listener.stats(),
    universes: state.universes,
    nodes: state.nodes,
    devices: state.devices,
    routes: state.routes,
    settings: state.settings,
    log
  }
}

const osVersion = (): string => process.getSystemVersion?.() ?? os.release()

const appContext = () => ({
  app_version: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  os_version: osVersion(),
  locale
})

/** Counts and chip ids only: no names, serial numbers or addresses. */
async function usageSnapshot(): Promise<Record<string, unknown>> {
  const devices = await engine.listDevices().catch(() => [])
  const live = store.routes.filter((r) => engine.isActive(r.id))
  return {
    routes: store.routes.length,
    live_routes: live.length,
    universes: listener.list().length,
    devices: devices.filter((d) => d.vendorId).slice(0, 8).map((d) => `${d.vendorId}:${d.productId ?? '?'}`.toLowerCase()),
    protocols: [...new Set(live.map((r) => r.protocol))]
  }
}

async function checkForUpdate(): Promise<void> {
  const latest = await fetchLatestVersion()
  update = latest && isNewerVersion(latest, app.getVersion()) ? { version: latest } : null
}

async function buildState(): Promise<AppState> {
  const names = store.deviceNames
  const connected = await engine.listDevices()
  // Real USB interfaces first; PCs also list built-in ports (/dev/ttyS*, COM1, Bluetooth).
  connected.sort((a, b) => Number(!a.vendorId) - Number(!b.vendorId))
  const devices: UsbDevice[] = connected.map((d) => ({ ...d, name: names[d.uid] }))
  // Devices remembered but not currently connected are also listed (with their names)
  for (const [uid, name] of Object.entries(names)) {
    if (!devices.some((d) => d.uid === uid)) {
      devices.push({ uid, path: '—', name, connected: false })
    }
  }
  const routes: RouteStatus[] = store.routes.map((r) => ({ ...r, ...engine.statusOf(r) }))
  return {
    universes: listener.list(),
    nodes: listener.listNodes(),
    devices,
    routes,
    settings: store.settings,
    version: app.getVersion(),
    telemetry: !store.meta.telemetryOff,
    showPrivacyNotice: !store.meta.privacyNoticeSeen,
    update
  }
}

function registerIpc(): void {
  ipcMain.handle('app:setLocale', (_e, l: string) => {
    if (/^[a-z]{2}$/.test(l)) locale = l
  })

  ipcMain.handle('telemetry:set', (_e, on: boolean) => {
    const changed = on === !!store.meta.telemetryOff
    store.setMeta({ telemetryOff: !on, privacyNoticeSeen: true })
    if (on) telemetry.start()
    else if (changed) {
      // Reads the id before it is cleared; the request itself may take its time.
      if (store.meta.installId) void telemetry.optOut()
      else telemetry.stop()
      // A later opt-in starts as a new, unlinkable install.
      store.setMeta({ installId: undefined })
    }
    return buildState()
  })

  ipcMain.handle('privacy:ack', () => {
    store.setMeta({ privacyNoticeSeen: true })
    telemetry.start()
    return buildState()
  })

  ipcMain.handle('telemetry:rendererError', (_e, message: string, stack?: string) => {
    const err = new Error(String(message).slice(0, 1000))
    err.stack = stack ? String(stack).slice(0, 8000) : undefined
    logError('renderer', err)
  })

  ipcMain.handle('diagnostics:get', async (_e, opened: boolean) => {
    if (opened) telemetry.event('diagnostics_opened')
    const data = await collectDiagnostics()
    return { data, report: scrub(formatReport(data), { home: os.homedir(), username: currentUsername() }) }
  })

  // Works with usage data switched off too: the user writes and sends this on purpose.
  ipcMain.handle('feedback:send', (_e, f: { message: string; email?: string; diagnostics?: string }) =>
    postJson(
      `${API_BASE}/v1/tools/artnet2usb/feedback`,
      { ...appContext(), message: f.message, email: f.email || null, diagnostics: f.diagnostics || null },
      10_000
    )
  )

  ipcMain.handle('close:answer', (_e, quit: boolean) => {
    if (quit) finishQuit()
    else closing = false
  })

  ipcMain.handle('state:get', () => buildState())

  ipcMain.handle('devices:rename', (_e, uid: string, name: string) => {
    store.setDeviceName(uid, name)
    return buildState()
  })

  ipcMain.handle('routes:upsert', async (_e, route: RouteConfig) => {
    store.upsertRoute(route)
    // If active, restart it with the new settings
    if (engine.isActive(route.id)) {
      await engine.stop(route.id)
      if (route.enabled) await engine.start(route).catch(() => {})
    }
    return buildState()
  })

  ipcMain.handle('routes:remove', async (_e, id: string) => {
    await engine.stop(id)
    store.removeRoute(id)
    return buildState()
  })

  ipcMain.handle('routes:start', async (_e, id: string) => {
    const route = store.routes.find((r) => r.id === id)
    if (!route) throw new Error('route_not_found')
    try {
      await engine.start(route)
      store.upsertRoute({ ...route, enabled: true })
      telemetry.event('route_started', { protocol: route.protocol, hz: route.hz })
    } catch (err) {
      logError('route', err)
      throw new Error(err instanceof Error ? err.message : String(err))
    }
    return buildState()
  })

  ipcMain.handle('routes:freeze', (_e, id: string) => {
    const route = store.routes.find((r) => r.id === id)
    if (!route) throw new Error('route_not_found')
    engine.toggleFreeze(route)
    return buildState()
  })

  ipcMain.handle('routes:stop', async (_e, id: string) => {
    await engine.stop(id)
    const route = store.routes.find((r) => r.id === id)
    if (route) store.upsertRoute({ ...route, enabled: false })
    return buildState()
  })

  ipcMain.handle('settings:set', (_e, s: AppState['settings']) => {
    store.setSettings(s)
    return buildState()
  })

  ipcMain.handle('preview:set', (_e, universe: number | null) => {
    previewUniverse = universe
    // Send a frame immediately (if available) — don't make the user wait
    if (universe != null) {
      const fr = listener.frameOf(universe)
      if (fr) win?.webContents.send('preview:frame', universe, [...fr.data])
    }
    return true
  })

  ipcMain.handle('app:openExternal', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
  })

  /**
   * Serial permission flow. Uses the SAME shared/serialPermissions utility as
   * the CLI — there is deliberately no second implementation here.
   */
  ipcMain.handle('serial:diagnose', async () => {
    const devices = await engine.listDevices()
    // Built-in ports are root-owned on nearly every Linux PC: only a USB interface,
    // or a port the user actually routes to, is worth a warning.
    const blocked = devices.find(
      (d) => d.accessible === false && (d.vendorId || store.routes.some((r) => r.deviceUid === d.uid))
    )
    if (!blocked) return { needsFix: false as const }
    const access = checkSerialAccess(blocked.path)
    const described = describeSerialProblem(
      blocked.accessProblem ?? { kind: 'permission', path: blocked.path, group: access.group },
      { platform: process.platform, username: currentUsername() }
    )
    return {
      needsFix: true as const,
      path: blocked.path,
      group: access.group ?? FALLBACK_SERIAL_GROUP,
      // Only Linux group membership has an in-app fix; elsewhere we can only explain.
      canFix: process.platform === 'linux',
      title: described.title,
      lines: described.lines,
      fixCommand: described.fixCommand
    }
  })

  ipcMain.handle('serial:fixPermissions', async () => {
    const devices = await engine.listDevices()
    const blocked = devices.find((d) => d.accessible === false)
    const access = blocked ? checkSerialAccess(blocked.path) : null
    const plan = planPermissionFix({
      platform: process.platform,
      username: currentUsername(),
      group: access?.group,
      inGroup: access?.inGroup,
      // pkexec elevates ONLY usermod — the app itself keeps running unprivileged.
      elevator: 'pkexec'
    })
    if (!plan.needed) return { ok: true as const, changed: false, message: plan.reason }
    if (!plan.argv) return { ok: false as const, message: `Run this manually:\n${plan.display}` }

    const code = await new Promise<number>((resolve) => {
      const child = spawn(plan.argv![0]!, plan.argv!.slice(1), { stdio: 'ignore' })
      child.on('error', () => resolve(127))
      child.on('close', (c) => resolve(c ?? 1))
    })
    if (code === 0) return { ok: true as const, changed: true, message: RELOGIN_NOTICE }
    // 126/127 = polkit dialog dismissed or pkexec missing.
    return {
      ok: false as const,
      message:
        code === 126 || code === 127
          ? `Authorization was cancelled or pkexec is unavailable. Run this in a terminal:\n${plan.display}`
          : `Could not update permissions (exit ${code}). Run this in a terminal:\n${plan.display}`
    }
  })
}

void app.whenReady().then(async () => {
  store = new Store()
  engine = new DmxOutputEngine(
    (u) => listener.frameOf(u),
    () => store.settings
  )
  listener.start((universe, data) => {
    // Preview: stream frames of the watched universe to the renderer at ~20fps
    if (universe === previewUniverse && win && Date.now() - lastPreviewPush > 50) {
      lastPreviewPush = Date.now()
      win.webContents.send('preview:frame', universe, [...data])
    }
  })
  telemetry = new Telemetry({
    apiBase: API_BASE,
    installId: () => store.installId(),
    enabled: () => !store.meta.telemetryOff,
    context: appContext,
    snapshot: usageSnapshot,
    home: os.homedir(),
    username: currentUsername()
  })
  registerIpc()
  // The offer page may use the clipboard for its coupon; nothing else is granted.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => {
    done(permission === 'clipboard-sanitized-write')
  })
  createWindow()
  setTimeout(() => telemetry.start(), store.meta.privacyNoticeSeen ? 3000 : NOTICE_GRACE_MS)
  void checkForUpdate()
  setInterval(() => void checkForUpdate(), UPDATE_CHECK_MS)
  // Never hold up a system shutdown with a dialog (Windows skips 'close' there by itself).
  powerMonitor.on('shutdown', () => {
    quitting = true
  })
  // Automatically start saved routes that are enabled (if the device is connected)
  for (const r of store.routes) {
    if (r.enabled) await engine.start(r).catch(() => {})
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => app.quit())

/** Runs on every way out (window closed, Cmd+Q, menu), exactly once. */
let cleaned = false
app.on('will-quit', (e) => {
  if (cleaned) return
  cleaned = true
  e.preventDefault()
  void (async () => {
    // Ports first: the DMX line must be released even if the network is slow.
    await engine?.stopAll().catch(() => {})
    listener.stop()
    await telemetry?.close()
    app.exit(0)
  })()
})
