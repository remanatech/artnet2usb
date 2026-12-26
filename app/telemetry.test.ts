import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HEARTBEAT_MS, Telemetry } from './telemetry'

function setup(on = true) {
  const calls: { url: string; body: any }[] = []
  let enabled = on
  const t = new Telemetry({
    apiBase: 'https://api.test',
    installId: () => 'id-1',
    enabled: () => enabled,
    context: () => ({ app_version: '1.0.0' }),
    snapshot: async () => ({ routes: 2 }),
    home: '/Users/ada',
    username: 'ada',
    fetchFn: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return new Response('{}', { status: 202 })
    }) as unknown as typeof fetch
  })
  const flush = () => vi.advanceTimersByTimeAsync(0)
  return { t, calls, flush, setEnabled: (v: boolean) => (enabled = v) }
}

describe('Telemetry', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('sends nothing before start, and nothing at all when switched off', async () => {
    const a = setup()
    a.t.event('route_started')
    a.t.error('main', new Error('x'))
    await a.t.close()
    const b = setup(false)
    b.t.start()
    b.t.event('route_started')
    await b.t.close()
    await a.flush()
    expect(a.calls).toEqual([])
    expect(b.calls).toEqual([])
  })

  it('sends open, a heartbeat every five minutes and close, with the current counts', async () => {
    const { t, calls } = setup()
    t.start()
    t.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2 + 10)
    await t.close()
    expect(calls.map((c) => c.body.events[0].name)).toEqual(['open', 'heartbeat', 'heartbeat', 'close'])
    expect(calls[0]!.url).toBe('https://api.test/v1/tools/artnet2usb/events')
    expect(calls[0]!.body).toMatchObject({ install_id: 'id-1', app_version: '1.0.0', state: { routes: 2 } })
    expect(t.running).toBe(false)
  })

  it('reports the same error once and strips personal data', async () => {
    const { t, calls, flush } = setup()
    t.start()
    for (let i = 0; i < 3; i++) t.error('main', new Error('EACCES /Users/ada/x from 192.168.1.20'))
    await flush()
    const errors = calls.filter((c) => c.body.events[0].name === 'error')
    expect(errors).toHaveLength(1)
    expect(JSON.stringify(errors)).not.toMatch(/ada|192\.168/)
  })

  it('opt-out stops the session and asks for deletion', async () => {
    const { t, calls, flush, setEnabled } = setup()
    t.start()
    await flush()
    setEnabled(false)
    await t.optOut()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3)
    expect(calls.at(-1)).toEqual({ url: 'https://api.test/v1/tools/artnet2usb/forget', body: { install_id: 'id-1' } })
    expect(calls).toHaveLength(2)
  })

  it('a failing network never throws', async () => {
    const t = new Telemetry({
      apiBase: 'x', installId: () => 'i', enabled: () => true, context: () => ({}),
      snapshot: async () => { throw new Error('no') },
      fetchFn: (async () => { throw new Error('offline') }) as unknown as typeof fetch
    })
    t.start()
    await expect(t.close()).resolves.toBeUndefined()
  })
})
