/**
 * Removes anything personal from free text (error messages, stack traces,
 * diagnostics) before it can leave the machine: home folder and user name,
 * IP / MAC addresses, e-mails, and serial port names that embed a device
 * serial number.
 */
export function scrub(text: string, opts: { home?: string; username?: string } = {}): string {
  let s = text
  if (opts.home && opts.home.length > 1) s = s.replaceAll(opts.home, '~')
  s = s
    .replace(/([A-Za-z]:)?[\\/](Users|home)[\\/][^\\/\s:"')]+/g, '~')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '[mac]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[ip]')
    .replace(/\/dev\/(tty|cu)\.[^\s,'")]+/g, '/dev/$1.[port]')
    .replace(/\/dev\/serial\/by-id\/[^\s,'")]+/g, '/dev/serial/by-id/[port]')
  if (opts.username && opts.username.length > 2) {
    const escaped = opts.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    s = s.replace(new RegExp(`(?<![\\w])${escaped}(?![\\w])`, 'g'), '[user]')
  }
  return s
}
