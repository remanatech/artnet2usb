import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { CloseRequest } from '../shared/types'
import { runChecks, type Check, type DiagnosticsData } from '../shared/diagnostics'
import type { Locale, TKey, Translate } from './locales'

const invoke = (channel: string, ...args: unknown[]) => window.artnet2usb.invoke(channel, ...args)

function Dialog({
  title,
  onClose,
  children,
  footer,
  width = 'max-w-lg'
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer: ReactNode
  width?: string
}) {
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const root = box.current
    ;(root?.querySelector<HTMLElement>('[data-autofocus]') ?? root)?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current()
      if (e.key !== 'Tab' || !root) return
      const items = [...root.querySelectorAll<HTMLElement>('button:not([disabled]),input,textarea,iframe')]
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      before?.focus?.()
    }
  }, [])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        className={`flex max-h-full w-full ${width} flex-col rounded-xl border border-border-dark bg-surface-dark shadow-2xl outline-none`}
      >
        <h2 id={id} className="px-5 pt-4 font-display text-lg font-bold text-slate-100">{title}</h2>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3 text-[13px] leading-relaxed text-slate-300">{children}</div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-border-dark px-5 py-3">{footer}</div>
      </div>
    </div>
  )
}

/** Shown when closing with live output, and once with the Relackout offer. */
export function CloseDialog({ t, request, onStay }: { t: Translate; request: CloseRequest; onStay: () => void }) {
  const live = request.liveRoutes > 0
  return (
    <Dialog
      title={t('closeTitle')}
      onClose={onStay}
      width={request.offerUrl ? 'max-w-xl' : 'max-w-md'}
      footer={
        <>
          <button className="btn px-3.5 py-2" onClick={onStay} {...(live ? { 'data-autofocus': true } : {})}>{t('closeStay')}</button>
          <button className="btn-primary px-3.5 py-2" onClick={() => void invoke('close:answer', true)} {...(live ? {} : { 'data-autofocus': true })}>
            {t('closeQuit')}
          </button>
        </>
      }
    >
      <p className={live ? 'text-amber-200' : ''}>{live ? t('closeLive', { n: request.liveRoutes }) : t('closeIdle')}</p>
      {request.offerUrl && (
        <iframe
          src={request.offerUrl}
          title={t('offerFrame')}
          // No same-origin access and no navigation of this window; links open in the browser.
          sandbox="allow-scripts allow-popups"
          allow="clipboard-write"
          className="mt-3 h-[340px] w-full rounded-lg border border-border-dark bg-background-dark"
        />
      )}
    </Dialog>
  )
}

export function PrivacyDialog({ t, onClose }: { t: Translate; onClose: () => void }) {
  return (
    <Dialog
      title={t('privacyTitle')}
      onClose={onClose}
      footer={<button className="btn-primary px-3.5 py-2" data-autofocus onClick={onClose}>{t('close')}</button>}
    >
      <div className="space-y-3">
        <p>{t('privacySent')}</p>
        <p>{t('privacyNotSent')}</p>
        <p>{t('privacyOff')}</p>
      </div>
    </Dialog>
  )
}

const MARK: Record<Check['status'], { sign: string; className: string }> = {
  ok: { sign: '✓', className: 'bg-emerald-500/15 text-emerald-300' },
  warn: { sign: '!', className: 'bg-amber-500/15 text-amber-300' },
  fail: { sign: '✕', className: 'bg-red-500/15 text-red-300' }
}

interface DiagnosticsReply {
  data: DiagnosticsData
  report: string
}

export function DiagnosticsDialog({ t, locale, onClose, onReport }: { t: Translate; locale: Locale; onClose: () => void; onReport: () => void }) {
  const [reply, setReply] = useState<DiagnosticsReply | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let first = true
    const load = () => {
      void (invoke('diagnostics:get', first) as Promise<DiagnosticsReply>).then(setReply).catch(() => {})
      first = false
    }
    load()
    const id = setInterval(load, 2000)
    return () => clearInterval(id)
  }, [])
  const log = reply?.data.log ?? []
  return (
    <Dialog
      title={t('diagTitle')}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <button className="btn mr-auto px-3.5 py-2" onClick={onReport}>{t('diagReport')}</button>
          <button
            className="btn px-3.5 py-2"
            disabled={!reply}
            onClick={() => {
              void navigator.clipboard.writeText(reply!.report).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 2000)
              })
            }}
          >
            {copied ? t('diagCopied') : t('diagCopy')}
          </button>
          <button className="btn-primary px-3.5 py-2" data-autofocus onClick={onClose}>{t('close')}</button>
        </>
      }
    >
      <p className="text-slate-400">{t('diagIntro')}</p>
      <ul className="mt-3 space-y-1.5">
        {reply &&
          runChecks(reply.data).map((c) => (
            <li key={c.id} data-check={c.id} data-status={c.status} className="flex gap-3 rounded-lg border border-border-dark bg-background-dark/50 px-3 py-2">
              <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${MARK[c.status].className}`} aria-hidden>
                {MARK[c.status].sign}
              </span>
              <span className={c.status === 'ok' ? 'text-slate-400' : 'text-slate-100'}>{t(`diag_${c.id}_${c.reason}` as TKey, c.vars)}</span>
            </li>
          ))}
      </ul>
      {log.length > 0 && (
        <>
          <p className="mb-1.5 mt-4 font-bold text-slate-200">{t('diagErrors')}</p>
          <ul className="space-y-1 font-mono text-[11px] text-slate-400">
            {[...log].reverse().slice(0, 8).map((e) => (
              <li key={`${e.at}-${e.message}`} className="break-words">
                {new Date(e.at).toLocaleTimeString(locale)} {e.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </Dialog>
  )
}

export function FeedbackDialog({ t, onClose }: { t: Translate; onClose: () => void }) {
  const [message, setMessage] = useState('')
  const [email, setEmail] = useState('')
  const [include, setInclude] = useState(true)
  const [show, setShow] = useState(false)
  const [report, setReport] = useState('')
  const [phase, setPhase] = useState<'edit' | 'sending' | 'sent' | 'failed'>('edit')
  useEffect(() => {
    void (invoke('diagnostics:get', false) as Promise<DiagnosticsReply>).then((r) => setReport(r.report)).catch(() => {})
  }, [])
  const send = useCallback(async () => {
    setPhase('sending')
    const ok = await invoke('feedback:send', {
      message: message.trim(),
      email: email.trim(),
      diagnostics: include ? report : undefined
    }).catch(() => false)
    setPhase(ok ? 'sent' : 'failed')
  }, [message, email, include, report])

  if (phase === 'sent') {
    return (
      <Dialog title={t('fbTitle')} onClose={onClose} footer={<button className="btn-primary px-3.5 py-2" data-autofocus onClick={onClose}>{t('close')}</button>}>
        <p role="status">{t('fbSent')}</p>
      </Dialog>
    )
  }
  const emailOk = !email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  const field = 'mt-1 w-full rounded-lg border border-border-dark bg-background-dark px-3 py-2 text-[13px] text-slate-200 outline-none focus:border-primary/60'
  return (
    <Dialog
      title={t('fbTitle')}
      onClose={onClose}
      footer={
        <>
          <button className="btn px-3.5 py-2" onClick={onClose}>{t('cancel')}</button>
          <button className="btn-primary px-3.5 py-2" disabled={message.trim().length < 5 || !emailOk || phase === 'sending'} onClick={() => void send()}>
            {phase === 'sending' ? t('fbSending') : t('fbSend')}
          </button>
        </>
      }
    >
      <label className="block font-medium text-slate-200">
        {t('fbMessage')}
        <textarea data-autofocus rows={5} maxLength={4000} value={message} placeholder={t('fbMessageHint')} onChange={(e) => setMessage(e.target.value)} className={`${field} resize-none font-normal`} />
      </label>
      <label className="mt-3 block font-medium text-slate-200">
        {t('fbEmail')}
        <input type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} className={`${field} font-normal`} aria-invalid={!emailOk} />
      </label>
      <div className="mt-3 flex items-center justify-between gap-3">
        <label className="flex items-center gap-2">
          <input type="checkbox" className="h-4 w-4 accent-primary" checked={include} onChange={(e) => setInclude(e.target.checked)} />
          {t('fbInclude')}
        </label>
        <button className="btn" onClick={() => setShow((v) => !v)}>{show ? t('fbHide') : t('fbShow')}</button>
      </div>
      {show && <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-border-dark bg-background-dark p-3 font-mono text-[11px] text-slate-400">{report}</pre>}
      {phase === 'failed' && <p role="alert" className="mt-3 text-red-300">{t('fbFailed')}</p>}
    </Dialog>
  )
}

export type DialogName = 'diagnostics' | 'feedback' | 'privacy'

export function AppMenu({
  t,
  version,
  telemetry,
  onOpen,
  onTelemetry
}: {
  t: Translate
  version: string
  telemetry: boolean
  onOpen: (d: DialogName) => void
  onTelemetry: (on: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  const item = 'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-slate-200 hover:bg-primary/10 focus-visible:bg-primary/10 outline-none'
  const pick = (d: DialogName) => {
    setOpen(false)
    onOpen(d)
  }
  return (
    <div ref={root} className="relative">
      <button className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{t('menu')}</button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-1.5 w-72 rounded-xl border border-border-dark bg-surface-dark p-1.5 shadow-2xl">
          <button role="menuitem" className={item} onClick={() => pick('diagnostics')}>{t('menuDiagnostics')}</button>
          <button role="menuitem" className={item} onClick={() => pick('feedback')}>{t('menuReport')}</button>
          <div className="my-1 border-t border-border-dark" />
          <button role="menuitemcheckbox" aria-checked={telemetry} className={item} onClick={() => onTelemetry(!telemetry)}>
            <span className="flex-1">{t('menuTelemetry')}</span>
            <span className={`flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${telemetry ? 'justify-end bg-primary' : 'bg-slate-600'}`} aria-hidden>
              <span className="h-3 w-3 rounded-full bg-background-dark" />
            </span>
          </button>
          <button role="menuitem" className={item} onClick={() => pick('privacy')}>{t('menuPrivacy')}</button>
          <p className="px-3 pb-1 pt-1.5 text-[11px] text-slate-500">ArtNet 2 USB {version}</p>
        </div>
      )}
    </div>
  )
}
