import { useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, Eye, EyeOff, KeyRound, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'
import { errorText } from './api'

export function Brand() {
  return <span className="brand"><img src="/mark.svg" alt="" width="32" height="32" />Magnet Hoard</span>
}

export function Busy() {
  return <LoaderCircle className="spin" role="status" aria-label="Loading" size={18} />
}

export function Message({ children }: { children?: ReactNode }) {
  if (!children) return null
  return <p className="error" role="alert">{children}</p>
}

type ModalProps = {
  title: ReactNode
  subtitle?: string
  children: ReactNode
  close: () => void
  className?: string
  busy?: boolean
}

export function Modal({ title, subtitle, children, close, className = '', busy }: ModalProps) {
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay">
          <Dialog.Content className={'dialog ' + className} {...(!subtitle && { 'aria-describedby': undefined })}>
            <div className="dialog-head">
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Close className="ghost icon" aria-label="Close" disabled={busy}><X /></Dialog.Close>
            </div>
            {subtitle && <Dialog.Description>{subtitle}</Dialog.Description>}
            {children}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Confirm({ title, children, action, onConfirm, close }: {
  title: string; children: ReactNode; action: string
  onConfirm: () => void | Promise<void>; close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    setBusy(true)
    try {
      await onConfirm()
      close()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }
  return (
    <Modal title={title} close={close} busy={busy} className="compact">
      <div className="muted wrap">{children}</div>
      <Message>{error}</Message>
      <div className="actions">
        <button disabled={busy} onClick={close}>Cancel</button>
        <button disabled={busy} className="primary" onClick={confirm}>{busy && <Busy />}{action}</button>
      </div>
    </Modal>
  )
}

export function Retry({ error, retry }: { error?: string; retry: () => void }) {
  return <div className="center-state">{error ? <>
    <Message>{error}</Message><button onClick={retry}>Try again</button>
  </> : <Busy />}</div>
}

export function KeyField({ value, change, creating = false }: {
  value: string; change: (value: string) => void; creating?: boolean
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="field">
      <label htmlFor="access-key">Access key</label>
      <div className="input-box">
        <KeyRound size={18} />
        <input id="access-key" autoComplete={creating ? 'new-password' : 'current-password'}
          type={show ? 'text' : 'password'} placeholder={creating ? 'Choose a key' : 'Enter your access key'}
          spellCheck={false} required value={value} onChange={e => change(e.target.value)} />
        <button type="button" className="ghost icon" aria-label={show ? 'Hide key' : 'Show key'}
          onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</button>
      </div>
    </div>
  )
}

export function CopyButton({ value, label, iconOnly }: { value: string; label: string; iconOnly?: boolean }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      toast.success('Copied to clipboard')
      setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('Clipboard unavailable. Select the text and copy it manually.')
    }
  }
  return <button className={iconOnly ? 'icon ghost' : 'primary'} type="button" onClick={copy}
    title={label} aria-label={iconOnly ? label : undefined}>
    {copied ? <Check /> : <Copy />}{!iconOnly && (copied ? 'Copied' : label)}
  </button>
}

export function DateLabel({ date, time }: { date: string; time?: boolean }) {
  const stamp = new Date(date)
  return <time dateTime={date} title={stamp.toLocaleString()}>
    {stamp.toLocaleDateString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric',
      ...(time && { hour: 'numeric', minute: '2-digit' }),
    })}
  </time>
}
