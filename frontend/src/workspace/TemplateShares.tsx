import { useEffect, useState, type FormEvent } from 'react'
import { Mail } from 'lucide-react'
import { useAccountApi } from './AccountContext'
import { workspaceUrl } from './app-location'

const inbox = '/api/template-invitations'
type Invitation = { id: string; email: string; expires: number }
type Incoming = { id: string; name: string; senderEmail: string }

export function TemplateShares({ id, name }: { id: string; name: string }) {
  const { api } = useAccountApi()
  const endpoint = '/api/templates/' + id + '/shares'
  const [items, setItems] = useState<Invitation[]>([])
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    void api(endpoint, { signal: controller.signal }).then(response => response.json()).then(({ items }) => setItems(items)).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message || 'Pending invitations could not be loaded.')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [api, endpoint])

  async function change(work: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError('')
    try { await work() } catch (cause) { setError(cause instanceof Error ? cause.message : 'The invitation could not be updated.') }
    finally { setBusy(false) }
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void change(async () => {
      const response = await api(endpoint, { method: 'POST', body: JSON.stringify({ email: email.trim() }) })
      const invitation: Invitation = await response.json()
      setItems(current => [...current.filter(item => item.id !== invitation.id), invitation])
      setEmail('')
    })
  }

  return <div className="template-sharing">
    <p>Invite someone by email to save a copy. The invitation expires in 7 days.</p>
    <form onSubmit={invite}>
      <label className="field">Recipient email<input type="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>
      <button className="button primary" disabled={busy || loading}>Create invitation</button>
    </form>
    {error && <p className="error-box" role="alert">{error}</p>}
    {loading && <p role="status">Loading invitations…</p>}
    {items.length > 0 && <ul className="template-share-list" aria-label="Pending invitations">{items.map(item => {
      const message = `I shared a copy of “${name}” with you on DocuScripter. Sign in with this email address and open Templates to accept it.\n\n${workspaceUrl}#templates`
      const mail = 'mailto:' + encodeURIComponent(item.email).replace('%40', '@') + '?subject=' + encodeURIComponent('DocuScripter template invitation') + '&body=' + encodeURIComponent(message)
      return <li key={item.id}><div><strong>{item.email}</strong><small>Expires {new Date(item.expires).toLocaleDateString()}</small></div>
        <a className="button secondary" href={mail}><Mail size={16} />Email invitation</a>
        <button className="button secondary" disabled={busy} onClick={() => { void change(async () => {
          await api(endpoint + '/' + item.id, { method: 'DELETE' })
          setItems(current => current.filter(invitation => invitation.id !== item.id))
        }) }}>Revoke</button>
      </li>
    })}</ul>}
  </div>
}

export function TemplateInvitations({ onAccept }: { onAccept: (name: string) => void }) {
  const { api } = useAccountApi()
  const [items, setItems] = useState<Incoming[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void api(inbox, { signal: controller.signal }).then(response => response.json()).then(({ items }) => setItems(items)).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message || 'Your template invitations could not be loaded.')
    })
    return () => controller.abort()
  }, [api, attempt])

  async function accept(invitation: Incoming) {
    if (busy) return
    setBusy(invitation.id); setError('')
    try {
      const response = await api(inbox + '/' + invitation.id + '/accept', { method: 'POST' })
      const { name } = await response.json()
      setItems(current => current.filter(item => item.id !== invitation.id))
      onAccept(name)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The invitation could not be accepted.') }
    finally { setBusy(null) }
  }

  if (!items.length && !error) return null
  return <section aria-labelledby="template-invitations-title">
    <h2 className="library-section-title" id="template-invitations-title">Template invitations</h2>
    {error && <p className="error-box" role="alert">{error} <button className="button secondary" onClick={() => { setError(''); setAttempt(value => value + 1) }}>Refresh invitations</button></p>}
    {items.length > 0 && <ul className="panel template-share-list">{items.map(item => <li key={item.id}>
      <div><strong>{item.name}</strong><small>From {item.senderEmail}</small></div>
      <button className="button secondary" disabled={!!busy} onClick={() => { void accept(item) }}>{busy === item.id ? 'Saving…' : 'Save a copy'}</button>
    </li>)}</ul>}
  </section>
}
