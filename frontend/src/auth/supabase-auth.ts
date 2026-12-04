import { createClient, type Session } from '@supabase/supabase-js'
import { workspaceUrl } from '../workspace/app-location'

export type Identity = { id: string; name: string; email: string }
export type WorkspaceIdentity = Identity & { canProcess: boolean }

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const auth = url && key ? createClient(url, key, { auth: { detectSessionInUrl: true, flowType: 'pkce' } }).auth : null
export const authConfigured = auth !== null

const sessionEvent = 'docuscripter-check-session'
export function recheckBrowserSession() { window.dispatchEvent(new Event(sessionEvent)) }

async function verifySession(session: Session, signal: AbortSignal): Promise<Identity | null> {
  const result = await fetch('/api/auth/session', { headers: { Authorization: 'Bearer ' + session.access_token },
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
  if (result.status === 401 || result.status === 403) return null
  if (!result.ok) throw new Error('Your session could not be verified. Try again.')
  const identity: Identity = await result.json()
  if (identity.id !== session.user.id) throw new Error('Your signed-in account has changed.')
  return identity
}

// Recheck restored pages and visible tabs against the gateway.
export function watchIdentity(change: (identity: Identity | null) => void,
  failed: (cause: unknown) => void, accountChanging?: () => void) {
  if (!auth) { change(null); return () => {} }
  const client = auth
  let closed = false, user: string | null = null, observedToken: string | null = null
  let timer: number | undefined, pending: AbortController | undefined
  function publish(identity: Identity | null) {
    user = identity?.id ?? null
    change(identity)
  }
  function cancel() { clearTimeout(timer); pending?.abort(); pending = undefined }
  function check() {
    if (closed || pending) return
    const controller = new AbortController()
    pending = controller
    // Run outside the Supabase auth-state callback to avoid re-entering its session lock.
    timer = window.setTimeout(async () => {
      try {
        const { data, error } = await client.getSession()
        if (controller.signal.aborted) return
        if (error) throw error
        const identity = data.session ? await verifySession(data.session, controller.signal) : null
        if (controller.signal.aborted) return
        publish(identity)
        if (!identity && data.session) {
          failed(new Error('Your session could not be verified. Sign in again.'))
          const current = (await client.getSession()).data.session
          if (current?.access_token === data.session.access_token && !controller.signal.aborted) {
            void client.signOut({ scope: 'local' }).catch(() => {})
          }
        }
      } catch (cause) { if (!controller.signal.aborted) failed(cause) }
      finally { if (pending === controller) pending = undefined }
    }, 0)
  }
  const subscription = client.onAuthStateChange((event, session) => {
    if (closed) return
    if (!session || event === 'SIGNED_OUT') { cancel(); observedToken = null; publish(null); return }
    if (user && user !== session.user.id) { cancel(); user = null; accountChanging?.() }
    if (session.access_token === observedToken && event === 'SIGNED_IN' && (user || pending)) return
    if (session.access_token !== observedToken) cancel()
    observedToken = session.access_token
    check()
  }).data.subscription
  const visible = () => { if (document.visibilityState === 'visible') check() }
  const restored = (e: PageTransitionEvent) => { if (e.persisted) check() }
  window.addEventListener('focus', visible)
  window.addEventListener('pageshow', restored)
  const denied = () => { cancel(); check() }
  window.addEventListener(sessionEvent, denied)
  document.addEventListener('visibilitychange', visible)
  const interval = window.setInterval(() => { if (user || observedToken) visible() }, 30_000)
  return () => {
    closed = true; cancel(); subscription.unsubscribe(); clearInterval(interval)
    window.removeEventListener('focus', visible); window.removeEventListener('pageshow', restored)
    window.removeEventListener(sessionEvent, denied); document.removeEventListener('visibilitychange', visible)
  }
}

export async function accessToken(expectedUserId?: string) {
  const result = await auth?.getSession()
  if (!result?.data.session || result.error) throw new Error('Sign in to process documents.')
  if (expectedUserId && result.data.session.user.id !== expectedUserId) throw new Error('Your signed-in account has changed.')
  return result.data.session.access_token
}

export function watchSessionUser(onChange: (userId: string | null) => void) {
  let verified = false
  return watchIdentity(identity => { verified = !!identity; onChange(identity?.id ?? null) }, () => {
    // Losing connectivity while editing must preserve the open document. API
    // requests still verify the session, and a definite sign-out clears the library.
    if (!verified) onChange(null)
  }, () => { verified = false; onChange(null) })
}

export async function signIn(email: string, password: string) {
  if (!auth) throw new Error('Supabase Auth is not configured.')
  const { error } = await auth.signInWithPassword({ email, password })
  if (error) throw error
}

function sessionKey(session: Session) {
  try {
    const payload = session.access_token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')
    const { session_id } = JSON.parse(atob(payload))
    if (typeof session_id === 'string') return session.user.id + '/' + session_id
  } catch { /* Compare older session tokens directly. */ }
  return session.access_token
}

export async function signOut() {
  if (!auth) return ''
  const { data: { session }, error } = await auth.getSession()
  let revoked = !session && !error
  if (session) {
    try {
      const response = await fetch('/api/auth/sign-out', { method: 'POST',
        headers: { Authorization: 'Bearer ' + session.access_token }, signal: AbortSignal.timeout(8000) })
      revoked = response.ok
    } catch { /* The SDK can still sign out this browser when the gateway is unavailable. */ }
    const current = (await auth.getSession()).data.session
    if (current && sessionKey(current) !== sessionKey(session)) return ''
  }
  const result = await auth.signOut({ scope: 'local' })
  return revoked || !result.error ? '' : 'Signed out of this browser. The server could not confirm that the session ended.'
}

export async function register(email: string, password: string) {
  if (!auth) throw new Error('Supabase Auth is not configured.')
  const { data, error } = await auth.signUp({ email, password, options: { emailRedirectTo: workspaceUrl } })
  if (error) throw error
  return !!data.session
}
