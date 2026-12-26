import { describe, it, expect } from 'vitest'
import { formatReport, isNewerVersion, runChecks, type Check, type DiagnosticsData } from './diagnostics'
import { scrub } from './scrub'
import { dictionaries } from '../src/locales'

const healthy = (): DiagnosticsData => ({
  app: { version: '0.4.0', platform: 'darwin', arch: 'arm64', osVersion: '26.0', electron: '33', uptimeSec: 600 },
  interfaces: [{ name: 'en0', address: '10.0.0.5', netmask: '255.0.0.0' }],
  listener: { bound: true, error: null, dmxPackets: 900, lastDmxAt: 1 },
  universes: [{ universe: 3, sourceIp: '10.0.0.9', fps: 40, lastAt: 1, channels: 512 }],
  nodes: [{ ip: '10.0.0.9', shortName: 'Secret Venue', longName: 'Secret Venue Node' }],
  devices: [{ uid: '0403:6001:SN123', path: '/dev/tty.usbserial-SN123', vendorId: '0403', productId: '6001', serialNumber: 'SN123', name: 'Front truss', manufacturer: 'FTDI', connected: true, accessible: true }],
  routes: [{ id: 'r', universe: 3, deviceUid: '0403:6001:SN123', protocol: 'open-dmx', hz: 40, enabled: true, active: true, error: null, framesSent: 10, frozen: false }],
  settings: { onSignalLoss: 'hold', signalLossMs: 3000 },
  log: []
})
const find = (d: DiagnosticsData, id: Check['id']) => runChecks(d).find((c) => c.id === id)

describe('runChecks', () => {
  it('all green on a healthy setup', () => {
    expect(runChecks(healthy()).every((c) => c.status === 'ok')).toBe(true)
  })
  it('names the actual problem', () => {
    const d = healthy()
    d.listener = { bound: false, error: 'EADDRINUSE', dmxPackets: 0, lastDmxAt: null }
    expect(find(d, 'port')?.reason).toBe('busy')
    d.universes = []
    expect(find(d, 'signal')?.reason).toBe('none')
    d.listener.dmxPackets = 5
    expect(find(d, 'signal')?.reason).toBe('lost')
    expect(find(d, 'route')).toMatchObject({ status: 'warn', reason: 'silent', vars: { u: 3 } })
    d.devices[0]!.accessible = false
    expect(find(d, 'permission')?.status).toBe('fail')
    d.devices[0]!.connected = false
    d.devices.push({ uid: 'x', path: '/dev/tty.Bluetooth-Incoming-Port', connected: true, accessible: true })
    expect(find(d, 'device')?.reason).toBe('none')
    expect(find(d, 'permission')).toBeUndefined()
    d.routes[0] = { ...d.routes[0]!, active: false, error: 'port_closed' }
    expect(find(d, 'route')?.reason).toBe('error')
  })
  it('every reason has a sentence in every language', () => {
    const src = ['port_ok', 'port_busy', 'port_error', 'network_ok', 'network_none', 'signal_ok', 'signal_none', 'signal_lost', 'signal_slow', 'device_ok', 'device_none', 'permission_ok', 'permission_blocked', 'route_ok', 'route_none', 'route_stopped', 'route_error', 'route_silent']
    for (const dict of Object.values(dictionaries)) for (const k of src) expect((dict as Record<string, string>)[`diag_${k}`]).toBeTruthy()
  })
})

describe('formatReport', () => {
  it('leaves out addresses, names and serial numbers', () => {
    const d = healthy()
    d.log.push({ at: 0, message: 'main: open /dev/tty.usbserial-SN123 failed' })
    const text = scrub(formatReport(d))
    expect(text).toContain('0403:6001')
    expect(text).toContain('universe 3')
    expect(text).not.toMatch(/SN123|10\.0\.0|Secret|truss/)
  })
})

describe('scrub', () => {
  it('removes home folders, users, addresses, e-mails and serial ports', () => {
    const out = scrub('C:\\Users\\Ada\\app.js /home/ada/x ada a@b.co 192.168.1.4 aa:bb:cc:dd:ee:ff /dev/cu.usbserial-X1 COM3', { username: 'ada' })
    expect(out).toBe('~\\app.js ~/x [user] [email] [ip] [mac] /dev/cu.[port] COM3')
  })
})

describe('isNewerVersion', () => {
  it('compares numerically', () => {
    expect(isNewerVersion('0.10.0', '0.9.1')).toBe(true)
    expect(isNewerVersion('v0.4.0', '0.4.0')).toBe(false)
    expect(isNewerVersion('0.3.9', '0.4.0')).toBe(false)
    expect(isNewerVersion('nightly', '0.4.0')).toBe(false)
  })
})
