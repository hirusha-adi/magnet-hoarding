import { StrictMode, useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ArrowRight, ChevronDown, CircleHelp, LibraryBig, LockKeyhole, LogOut, ShieldCheck, Tags, UserRound } from 'lucide-react'
import { toast, Toaster } from 'sonner'
import { api, errorText, useFormError, useQuery, type User } from './api'
import { Brand, Busy, KeyField, Message, Modal, Retry } from './ui'
import { Library } from './Library'
import { Admin } from './Admin'
import { TagsPage } from './Tags'
import '@fontsource-variable/geist'
import './styles.css'

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [key, setKey] = useState('')
  const [help, setHelp] = useState(false)
  const { error, retryIn, report, clear } = useFormError()
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || retryIn) return
    setBusy(true)
    clear()
    try {
      const result = await api<{ user: User }>('/login', 'POST', { key })
      onLogin(result.user)
    } catch (err) {
      report(err)
      setBusy(false)
    }
  }

  return (
    <div className="signin">
      <header className="signin-head">
        <Brand />
      </header>
      <main className="signin-main">
        <div className="artwork"><img src="/magnet.webp" alt="" fetchPriority="high" /></div>
        <div className="signin-card">
          <div className="lock"><LockKeyhole size={23} /></div>
          <h1>Welcome back</h1>
          <p className="muted">Enter your key to access the magnet library.</p>
          <form onSubmit={submit}>
            <KeyField value={key} change={value => { setKey(value); clear() }} />
            <Message>{error}</Message>
            <button className="primary unlock" disabled={busy || !!retryIn}>
              {retryIn ? 'Retry in ' + retryIn + 's' : busy ? <Busy /> : <>Unlock library <ArrowRight size={18} /></>}
            </button>
          </form>
          <div className="help-line">
            <button className="ghost" onClick={() => setHelp(true)}><CircleHelp size={16} />How do I get a key?</button>
          </div>
        </div>
      </main>
      {help && <Modal title="Getting an access key" className="compact" close={() => setHelp(false)}>
        <p className="muted">Ask the person who manages this library for a key. They can create one in the admin panel.</p>
        <p className="muted">Paste the key exactly as shared, including spaces. You can then browse magnets and leave comments.</p>
        <div className="actions"><button className="primary" onClick={() => setHelp(false)}>Got it</button></div>
      </Modal>}
    </div>
  )
}

function Workspace({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [route, setRoute] = useState(location.hash)
  useEffect(() => {
    const update = () => setRoute(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const admin = user.role === 'admin'
  const panel = admin && route === '#admin'
  const tags = route === '#tags'
  async function logOut() {
    try {
      await api('/logout', 'POST')
      history.replaceState(null, '', location.pathname)
      onLogout()
    } catch (error) {
      toast.error(errorText(error))
    }
  }
  return <>
    <header className="bar">
      <div className="shell bar-content">
        <a href="#library" className="home"><Brand /></a>
        <nav>
          <a href="#library" aria-current={!panel && !tags ? 'page' : undefined}><LibraryBig />Library</a>
          <a href="#tags" aria-current={tags ? 'page' : undefined}><Tags />Tags</a>
          {admin && <a href="#admin" aria-current={panel ? 'page' : undefined}><ShieldCheck />Admin panel</a>}
        </nav>
        <Menu.Root>
          <Menu.Trigger className="ghost account" aria-label={'Account menu for ' + user.name}>
            <span className="avatar" aria-hidden="true"><UserRound size={16} /></span>
            <span className="truncate">{user.name}</span><ChevronDown size={15} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="menu" align="end" sideOffset={8}>
              <Menu.Label className="profile wrap">{user.name}<small>{admin ? 'Administrator' : 'Member'}</small></Menu.Label>
              <Menu.Separator className="separator" />
              <Menu.Item onSelect={logOut}><LogOut />Sign out</Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </header>
    <main className="shell workspace">
      {panel ? <Admin /> : tags ? <TagsPage admin={admin} /> : <Library user={user} route={route} />}
    </main>
  </>
}

function App() {
  const { data, error, refresh } = useQuery<{ user: User | null }>('/session')
  const [user, setUser] = useState<User | null>()
  useEffect(() => {
    const signedOut = () => { setUser(null); toast('Session ended. Sign in again to continue.') }
    window.addEventListener('signed-out', signedOut)
    return () => window.removeEventListener('signed-out', signedOut)
  }, [])
  const current = user === undefined ? data?.user : user
  if (current === undefined) return <Retry error={error} retry={refresh} />
  return current ? <Workspace user={current} onLogout={() => setUser(null)} /> : <Login onLogin={setUser} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><App /><Toaster theme="dark" position="bottom-right" duration={2200} /></StrictMode>,
)
