import { useState, type FormEvent } from 'react'
import { Bot, KeyRound, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, useFormError, useQuery, type AccessKey } from './api'
import { Busy, Confirm, CopyButton, DateLabel, KeyField, Message, Modal, Retry } from './ui'
import './agent-tokens.css'

function CreateKey({ agent, close, refresh }: { agent: boolean; close: () => void; refresh: () => void }) {
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [created, setCreated] = useState<AccessKey>()
  const [busy, setBusy] = useState(false)
  const { error, retryIn, report, clear } = useFormError()
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || retryIn) return
    setBusy(true)
    clear()
    try {
      if (agent) {
        const result = await api<{ token: string; agent: AccessKey }>('/agent-tokens', 'POST', { name: name.trim() })
        setKey(result.token)
        setCreated(result.agent)
      } else {
        const result = await api<{ key: AccessKey }>('/keys', 'POST', { key, name })
        setCreated(result.key)
      }
      refresh()
    } catch (err) {
      report(err)
    } finally {
      setBusy(false)
    }
  }
  if (created) return <Modal title={agent ? 'Token created' : 'Key created'} className="compact" close={close}>
    <p className="muted wrap">Copy the {agent ? 'token' : 'key'} for <strong>{created.name}</strong> before closing. You won’t be able to view it again.</p>
    <input readOnly value={key} aria-label={agent ? 'New agent token' : 'New access key'} onFocus={e => e.target.select()} />
    {agent && <p className="muted wrap">Set <code>MAGNET_AGENT_TOKEN</code> to this token and <code>MAGNET_BASE_URL</code> to <code>{location.origin}</code> in your agent’s environment.</p>}
    <div className="actions"><button onClick={close}>Done</button><CopyButton value={key} label={agent ? 'Copy token' : 'Copy key'} /></div>
  </Modal>

  return <Modal title={agent ? 'Create agent token' : 'Create access key'}
    subtitle={agent ? 'This token can only add magnets through the API.' : 'This key grants access to read the library and leave comments.'}
    className="compact" close={close} busy={busy}>
    <form className="stack" onSubmit={submit}>
      <div className="field">
        <label htmlFor="key-name">{agent ? 'Token name' : <>Display name <span>(optional)</span></>}</label>
        <input id="key-name" required={agent} maxLength={80} placeholder={agent ? 'e.g. Desktop agent' : 'Name shown on comments'}
          value={name} onChange={e => setName(e.target.value)} autoComplete="off" />
      </div>
      {!agent && <KeyField creating value={key} change={setKey} />}
      <Message>{error}</Message>
      <div className="actions">
        <button type="button" onClick={close} disabled={busy}>Cancel</button>
        <button className="primary" disabled={busy || retryIn > 0 || (agent && !name.trim())}>
          {busy && <Busy />}{retryIn ? `Retry in ${retryIn}s` : agent ? 'Create token' : 'Create key'}
        </button>
      </div>
    </form>
  </Modal>
}

export function Admin() {
  const [agent, setAgent] = useState(false)
  const path = agent ? '/agent-tokens' : '/keys'
  const { data, error, refresh } = useQuery<{ keys: AccessKey[] } | { tokens: AccessKey[] }>(path)
  const keys = data && ('tokens' in data ? data.tokens : data.keys)
  const [showCreate, setShowCreate] = useState(false)
  const [revoke, setRevoke] = useState<AccessKey>()
  const Icon = agent ? Bot : KeyRound
  const lastUse = agent ? 'Last used' : 'Last sign-in'
  const endpoint = '/api/agent/magnets'
  return <>
    <div className="heading">
      <h1>Access keys</h1>
      <button className="primary" onClick={() => setShowCreate(true)}><Plus />{agent ? 'Create token' : 'Create key'}</button>
    </div>
    <div className="views key-switch" role="group" aria-label="Access type">
      <button className="icon" aria-pressed={!agent} onClick={() => setAgent(false)}><KeyRound />Member keys</button>
      <button className="icon" aria-pressed={agent} onClick={() => setAgent(true)}><Bot />Agent tokens</button>
    </div>
    {agent ? <div className="muted key-hint">
      <p>Agent tokens can only add magnets. They can’t sign in, browse, edit or delete magnets.</p>
      <div className="agent-endpoint">
        <code className="wrap">POST <span>{location.origin}</span>{endpoint}</code>
        <CopyButton value={location.origin + endpoint} label="Copy API URL" iconOnly />
      </div>
    </div> : <p className="muted key-hint">Members can browse the library and leave comments. Only admins can manage magnets and keys.</p>}
    {!keys ? <Retry error={error} retry={refresh} /> : keys.length === 0 ?
      <div className="empty">
        <div className="lock"><Icon size={23} /></div>
        <h2>{agent ? 'No agent tokens yet' : 'No member keys yet'}</h2>
        <p className="muted">{agent ? 'Create a token to let an agent add magnets.' : 'Create a key to share this library with someone.'}</p>
      </div> :
      <div className="keys">
        <div className="key-row key-head"><span>{agent ? 'Token name' : 'Display name'}</span><span>Created</span><span>{lastUse}</span></div>
        {keys.map(key => <div className="key-row" key={key.id}>
          <strong className="wrap"><Icon />{key.name}</strong>
          <div><span>Created </span><DateLabel date={key.createdAt} /></div>
          <div><span>{lastUse} </span>{key.lastUsedAt ? <DateLabel date={key.lastUsedAt} time /> : 'Never'}</div>
          <button className="ghost" onClick={() => setRevoke(key)}><Trash2 />Revoke</button>
        </div>)}
      </div>
    }
    {showCreate && <CreateKey agent={agent} close={() => setShowCreate(false)} refresh={refresh} />}
    {revoke && <Confirm title={agent ? 'Revoke agent token?' : 'Revoke access key?'}
      action={agent ? 'Revoke token' : 'Revoke key'} close={() => setRevoke(undefined)}
      onConfirm={async () => {
        await api(path + '/' + revoke.id, 'DELETE')
        refresh()
        toast.success(agent ? 'Token revoked' : 'Key revoked')
      }}>
      <strong>{revoke.name}</strong> {agent ? 'will lose API access immediately. Magnets already added will remain.' :
        'will be signed out on every device. Existing comments will remain.'}
    </Confirm>}
  </>
}
