import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings, RouteConfig } from './types'

/**
 * Simple JSON persistence — base class independent of Electron. The Electron
 * GUI (app/store.ts) and the CLI (cli/index.ts) read/write the SAME
 * config.json; the only difference is where the config directory comes from
 * (Electron: app.getPath('userData'), CLI: cli/configDir.ts — both compute
 * the same OS-standard path).
 *  - deviceNames: device memory — uid → user-given name (persists even if the port changes)
 *  - routes: routing table
 *  - settings: signal-loss behavior
 */

export interface PersistedState {
  deviceNames: Record<string, string>
  routes: RouteConfig[]
  settings: AppSettings
  meta: AppMeta
}

/** Desktop app bookkeeping; the CLI keeps it untouched. */
export interface AppMeta {
  /** Random id, not derived from the machine. Created on first use. */
  installId?: string
  privacyNoticeSeen?: boolean
  /** Set when the user switches usage data off. */
  telemetryOff?: boolean
  /** The one-time offer on quit was shown. */
  offerShown?: boolean
}

const DEFAULTS: PersistedState = {
  deviceNames: {},
  routes: [],
  settings: { onSignalLoss: 'hold', signalLossMs: 3000 },
  meta: {}
}

export class Store {
  private file: string
  private state: PersistedState

  constructor(configDir: string) {
    this.file = path.join(configDir, 'config.json')
    this.state = this.load()
  }

  private load(): PersistedState {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<PersistedState>
      return {
        deviceNames: raw.deviceNames ?? {},
        routes: Array.isArray(raw.routes) ? raw.routes : [],
        settings: { ...DEFAULTS.settings, ...(raw.settings ?? {}) },
        meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {}
      }
    } catch {
      return structuredClone(DEFAULTS)
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2))
    } catch (err) {
      console.error('[store] failed to save', err)
    }
  }

  get deviceNames(): Record<string, string> {
    return this.state.deviceNames
  }

  setDeviceName(uid: string, name: string): void {
    if (name.trim()) this.state.deviceNames[uid] = name.trim().slice(0, 60)
    else delete this.state.deviceNames[uid]
    this.save()
  }

  get routes(): RouteConfig[] {
    return this.state.routes
  }

  upsertRoute(route: RouteConfig): void {
    const i = this.state.routes.findIndex((r) => r.id === route.id)
    if (i >= 0) this.state.routes[i] = route
    else this.state.routes.push(route)
    this.save()
  }

  removeRoute(id: string): void {
    this.state.routes = this.state.routes.filter((r) => r.id !== id)
    this.save()
  }

  get settings(): AppSettings {
    return this.state.settings
  }

  setSettings(s: AppSettings): void {
    this.state.settings = s
    this.save()
  }

  get meta(): AppMeta {
    return this.state.meta
  }

  setMeta(patch: Partial<AppMeta>): void {
    this.state.meta = { ...this.state.meta, ...patch }
    this.save()
  }

  /** Stable across restarts; replaced after an opt-out so old records can never be linked. */
  installId(): string {
    if (!this.state.meta.installId) this.setMeta({ installId: randomUUID() })
    return this.state.meta.installId!
  }
}
