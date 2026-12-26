import { app, net } from 'electron'

/** Small read-only requests: the offer page and the latest release. Both fail silently. */

const OFFER_BASE = (!app.isPackaged && process.env.A2U_OFFER_URL) || 'https://onboard.relackout.com/artnet2usb'
/** The page carries this marker while the offer runs; removing it there switches the offer off everywhere. */
const OFFER_MARKER = 'data-offer="artnet2usb"'
const LATEST_RELEASE = 'https://api.github.com/repos/remanatech/artnet2usb/releases/latest'

export function offerUrl(locale: string): string {
  return `${OFFER_BASE}?embed=1&lang=${encodeURIComponent(locale)}`
}

/** Offline, slow or no running offer → false, and the offer waits for another day. */
export async function isOfferAvailable(): Promise<boolean> {
  if (!net.isOnline()) return false
  try {
    const res = await fetch(offerUrl('en'), { signal: AbortSignal.timeout(1500) })
    return res.ok && (await res.text()).includes(OFFER_MARKER)
  } catch {
    return false
  }
}

export async function fetchLatestVersion(): Promise<string | null> {
  try {
    const res = await fetch(LATEST_RELEASE, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'artnet2usb' } })
    if (!res.ok) return null
    const tag = ((await res.json()) as { tag_name?: unknown }).tag_name
    return typeof tag === 'string' ? tag.replace(/^v/, '') : null
  } catch {
    return null
  }
}
