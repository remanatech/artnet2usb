import { randomUUID } from 'node:crypto'
import { scrub } from '../shared/scrub'

/**
 * Anonymous usage data. On by default, disclosed on first run, switched off from
 * the app menu. What is sent: a random install id, app version, OS, UI language,
 * USB chip ids, counts and errors. Never sent: IP addresses in the payload,
 * device serial numbers or names, network names, DMX data.
 */
export type EventName =
  | 'open' | 'heartbeat' | 'close'
  | 'route_started' | 'route_error' | 'error'
  | 'offer_shown' | 'offer_clicked' | 'diagnostics_opened'

export interface TelemetryEvent {
  name: EventName
  props?: Record<string, string | number | boolean>
}

export interface TelemetryDeps {
  apiBase: string
  installId: () => string
  enabled: () => boolean
  context: () => Record<string, unknown>
  /** Current counts; sent with every request so "live now" shows what people run. */
  snapshot: () => Promise<Record<string, unknown>>
  home?: string
  username?: string
  fetchFn?: typeof fetch
}

export const HEARTBEAT_MS = 5 * 60_000
const MAX_ERRORS_PER_SESSION = 20

export class Telemetry {
  private readonly sessionId = randomUUID()
  private timer: NodeJS.Timeout | null = null
  private seenErrors = new Set<string>()

  constructor(private deps: TelemetryDeps) {}

  get running(): boolean {
    return this.timer !== null
  }

  /** Begins a session. No-op when switched off or already running. */
  start(): void {
    if (this.timer || !this.deps.enabled()) return
    this.timer = setInterval(() => void this.send([{ name: 'heartbeat' }]), HEARTBEAT_MS)
    this.timer.unref?.()
    void this.send([{ name: 'open' }])
  }

  event(name: EventName, props?: TelemetryEvent['props']): void {
    if (this.timer) void this.send([{ name, props }])
  }

  error(source: 'main' | 'renderer' | 'route', err: unknown): void {
    if (!this.timer) return
    const clean = (s: string) => scrub(s, { home: this.deps.home, username: this.deps.username })
    const message = clean(err instanceof Error ? err.message : String(err)).slice(0, 500)
    const key = `${source}:${message}`
    if (this.seenErrors.has(key) || this.seenErrors.size >= MAX_ERRORS_PER_SESSION) return
    this.seenErrors.add(key)
    const stack = err instanceof Error && err.stack ? clean(err.stack).slice(0, 4000) : ''
    this.event(source === 'route' ? 'route_error' : 'error', { source, message, ...(stack && source !== 'route' ? { stack } : {}) })
  }

  /** Ends the session; never delays quitting by more than a second. */
  async close(): Promise<void> {
    if (!this.timer) return
    this.stop()
    await this.send([{ name: 'close' }], 1000)
  }

  /** Switched off: stop immediately and ask the server to delete this install's records. */
  async optOut(): Promise<void> {
    this.stop()
    await this.post('forget', { install_id: this.deps.installId() }, 5000)
  }

  /** Stops without telling the server. */
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async send(events: TelemetryEvent[], timeoutMs = 5000): Promise<void> {
    if (!this.deps.enabled()) return
    const state = await this.deps.snapshot().catch(() => ({}))
    await this.post('events', { install_id: this.deps.installId(), session_id: this.sessionId, ...this.deps.context(), state, events }, timeoutMs)
  }

  /** Fire and forget: offline is normal at a venue, so failures are dropped without retries. */
  private async post(path: string, body: unknown, timeoutMs: number): Promise<boolean> {
    return postJson(`${this.deps.apiBase}/v1/tools/artnet2usb/${path}`, body, timeoutMs, this.deps.fetchFn)
  }
}

export async function postJson(url: string, body: unknown, timeoutMs: number, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
    return res.ok
  } catch {
    return false
  }
}
