import type { ArtNetNode, AppSettings, RouteStatus, SeenUniverse, UsbDevice } from './types'

/** Everything the diagnostics screen shows. Collected in the main process, evaluated here (pure). */
export interface DiagnosticsData {
  app: { version: string; platform: string; arch: string; osVersion: string; electron: string; uptimeSec: number }
  interfaces: { name: string; address: string; netmask: string }[]
  listener: ListenerStats
  universes: SeenUniverse[]
  nodes: ArtNetNode[]
  devices: UsbDevice[]
  routes: RouteStatus[]
  settings: AppSettings
  log: LogEntry[]
}

export interface ListenerStats {
  bound: boolean
  /** Error code of the UDP socket, e.g. EADDRINUSE */
  error: string | null
  dmxPackets: number
  lastDmxAt: number | null
}

export interface LogEntry {
  at: number
  message: string
}

export type CheckId = 'port' | 'network' | 'signal' | 'device' | 'permission' | 'route'
export type CheckStatus = 'ok' | 'warn' | 'fail'

export interface Check {
  id: CheckId
  status: CheckStatus
  /** Which sentence to show; the renderer translates `diag_<id>_<reason>`. */
  reason: string
  vars?: Record<string, string | number>
}

/** Below this rate most fixtures visibly step. */
const LOW_FPS = 15

/** Checks in signal order, so the first problem from the top is the one to fix first. (Pure — unit tested.) */
export function runChecks(d: DiagnosticsData): Check[] {
  const out: Check[] = []

  if (d.listener.bound) out.push({ id: 'port', status: 'ok', reason: 'ok' })
  else if (d.listener.error === 'EADDRINUSE') out.push({ id: 'port', status: 'fail', reason: 'busy' })
  else out.push({ id: 'port', status: 'fail', reason: 'error', vars: { code: d.listener.error ?? '—' } })

  out.push(
    d.interfaces.length > 0
      ? { id: 'network', status: 'ok', reason: 'ok', vars: { list: d.interfaces.map((i) => i.address).join(', ') } }
      : { id: 'network', status: 'warn', reason: 'none' }
  )

  const slow = d.universes.filter((u) => u.fps > 0 && u.fps < LOW_FPS)
  if (d.universes.length === 0) {
    out.push({ id: 'signal', status: 'fail', reason: d.listener.dmxPackets > 0 ? 'lost' : 'none' })
  } else if (slow.length > 0) {
    out.push({ id: 'signal', status: 'warn', reason: 'slow', vars: { u: slow[0]!.universe, fps: slow[0]!.fps } })
  } else {
    out.push({ id: 'signal', status: 'ok', reason: 'ok', vars: { n: d.universes.length } })
  }

  // Built-in ports (Bluetooth on macOS, motherboard COM/ttyS ports) have no USB vendor id.
  const connected = d.devices.filter((x) => x.connected && x.vendorId)
  out.push(
    connected.length > 0
      ? { id: 'device', status: 'ok', reason: 'ok', vars: { n: connected.length } }
      : { id: 'device', status: 'fail', reason: 'none' }
  )

  if (connected.length > 0) {
    const blocked = connected.find((x) => x.accessible === false)
    out.push(
      blocked
        ? { id: 'permission', status: 'fail', reason: 'blocked', vars: { path: blocked.path } }
        : { id: 'permission', status: 'ok', reason: 'ok' }
    )
  }

  const live = d.routes.filter((r) => r.active)
  const failed = d.routes.find((r) => !r.active && r.error)
  const silent = live.find((r) => !r.frozen && !d.universes.some((u) => u.universe === r.universe))
  if (d.routes.length === 0) out.push({ id: 'route', status: 'warn', reason: 'none' })
  else if (failed) out.push({ id: 'route', status: 'fail', reason: 'error', vars: { u: failed.universe } })
  else if (silent) out.push({ id: 'route', status: 'warn', reason: 'silent', vars: { u: silent.universe } })
  else if (live.length === 0) out.push({ id: 'route', status: 'warn', reason: 'stopped' })
  else out.push({ id: 'route', status: 'ok', reason: 'ok', vars: { n: live.length } })

  return out
}

const usbId = (d: UsbDevice): string => `${(d.vendorId ?? '?').toLowerCase()}:${(d.productId ?? '?').toLowerCase()}`

/**
 * Plain-text report for copying or attaching to a problem report. Always in
 * English so support can read it. Leaves out device serial numbers, user-given
 * names and network node names. (Pure — unit tested.)
 */
export function formatReport(d: DiagnosticsData): string {
  const L: string[] = []
  L.push(`Relackout ArtNet 2 USB ${d.app.version} · ${d.app.platform} ${d.app.arch} · ${d.app.osVersion}`)
  L.push(`Running for ${Math.round(d.app.uptimeSec / 60)} min · signal loss: ${d.settings.onSignalLoss} after ${d.settings.signalLossMs} ms`)
  L.push('', 'Checks')
  for (const c of runChecks(d)) {
    const vars = c.vars && c.id !== 'network' && c.id !== 'permission' ? ` ${JSON.stringify(c.vars)}` : ''
    L.push(`  [${c.status.toUpperCase()}] ${c.id}: ${c.reason}${vars}`)
  }
  L.push('', `Art-Net: ${d.listener.dmxPackets} packets, ${d.interfaces.length} network interface(s), ${d.nodes.length} node(s)`)
  for (const u of d.universes) L.push(`  universe ${u.universe}: ${u.fps} fps`)
  L.push('', 'USB devices')
  for (const x of d.devices.filter((y) => y.connected && y.vendorId)) {
    L.push(`  ${usbId(x)} ${x.manufacturer ?? ''}${x.accessible === false ? ' (no access)' : ''}`.trimEnd())
  }
  L.push('', 'Routes')
  for (const r of d.routes) {
    const state = r.active ? (r.frozen ? 'frozen' : 'live') : 'stopped'
    L.push(`  universe ${r.universe} → ${r.protocol} @ ${r.hz} Hz: ${state}, ${r.framesSent} frames${r.error ? `, error: ${r.error}` : ''}`)
  }
  if (d.log.length > 0) {
    L.push('', 'Recent errors')
    for (const e of d.log) L.push(`  ${new Date(e.at).toISOString()} ${e.message}`)
  }
  return L.join('\n')
}

/** "0.10.0" > "0.9.1"; anything that is not x.y.z compares as not newer. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim())?.slice(1).map(Number)
  const a = parse(candidate)
  const b = parse(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!
  return false
}
