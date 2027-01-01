import { useState, type FormEvent } from 'react'
import { KeyRound, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorText, useQuery, type AccessKey } from './api'
import { Busy, Confirm, CopyButton, DateLabel, KeyField, Message, Modal, Retry } from './ui'

function CreateKey({ close, refresh }: { close: () => void; refresh: () => void }) {
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [created, setCreated] = useState<AccessKey>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await api<{ key: AccessKey }>('/keys', 'POST', { key, name })
      setCreated(result.key)
      refresh()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  if (created) return <Modal title="Key created" className="compact" close={close}>
    <p className="muted wrap">Copy the key for <strong>{created.name}</strong> before closing. You won’t be able to view it again.</p>
    <input readOnly value={key} aria-label="New access key" onFocus={e => e.target.select()} />
    <div className="actions"><button onClick={close}>Done</button><CopyButton value={key} label="Copy key" /></div>
  </Modal>

  return <Modal title="Create access key" subtitle="This key grants access to read the library and leave comments."
    className="compact" close={close} busy={busy}>
    <form className="stack" onSubmit={submit}>
      <div className="field">
        <label htmlFor="key-name">Display name <span>(optional)</span></label>
        <input id="key-name" maxLength={80} placeholder="Name shown on comments"
          value={name} onChange={e => setName(e.target.value)} autoComplete="off" />
      </div>
      <KeyField creating value={key} change={setKey} />
      <Message>{error}</Message>
      <div className="actions">
        <button type="button" onClick={close} disabled={busy}>Cancel</button>
        <button className="primary" disabled={busy}>{busy && <Busy />}Create key</button>
      </div>
    </form>
  </Modal>
}

export function Admin() {
  const { data, error, refresh } = useQuery<{ keys: AccessKey[] }>('/keys')
  const [showCreate, setShowCreate] = useState(false)
  const [revoke, setRevoke] = useState<AccessKey>()
  return <>
    <div className="heading">
      <h1>Access keys</h1>
      <button className="primary" onClick={() => setShowCreate(true)}><Plus />Create key</button>
    </div>
    <p className="muted key-hint">Members can browse the library and leave comments. Only admins can manage magnets and keys.</p>
    {!data ? <Retry error={error} retry={refresh} /> : data.keys.length === 0 ?
      <div className="empty">
        <div className="lock"><KeyRound size={23} /></div>
        <h2>No member keys yet</h2>
        <p className="muted">Create a key to share this library with someone.</p>
      </div> :
      <div className="keys">
        <div className="key-row key-head"><span>Display name</span><span>Created</span><span>Last sign-in</span></div>
        {data.keys.map(key => <div className="key-row" key={key.id}>
          <strong className="wrap"><KeyRound />{key.name}</strong>
          <div><span>Created </span><DateLabel date={key.createdAt} /></div>
          <div><span>Last sign-in </span>{key.lastUsedAt ? <DateLabel date={key.lastUsedAt} time /> : 'Never'}</div>
          <button className="ghost" onClick={() => setRevoke(key)}><Trash2 />Revoke</button>
        </div>)}
      </div>
    }
    {showCreate && <CreateKey close={() => setShowCreate(false)} refresh={refresh} />}
    {revoke && <Confirm title="Revoke access key?" action="Revoke key" close={() => setRevoke(undefined)}
      onConfirm={async () => {
        await api('/keys/' + revoke.id, 'DELETE')
        refresh()
        toast.success('Key revoked')
      }}>
      <strong>{revoke.name}</strong> will be signed out on every device. Existing comments will remain.
    </Confirm>}
  </>
}
