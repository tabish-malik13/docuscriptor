import { useEffect, useState } from 'react'
import './workspace.css'
import { SignInPage } from '../auth/SignInPage'
import { authConfigured, signOut, watchIdentity, type Identity } from '../auth/supabase-auth'
import { appOrigin, workspaceUrl } from './app-location'
import { AccountProvider } from './AccountContext'
import { Workspace } from './Workspace'
import { WorkspaceStatus } from './WorkspaceStatus'

export function WorkspaceApp({ confirmation }: { confirmation: boolean }) {
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [loading, setLoading] = useState(authConfigured)
  const [error, setError] = useState('')

  useEffect(() => {
    let pendingConfirmation = confirmation
    return watchIdentity(user => {
      if (pendingConfirmation) {
        pendingConfirmation = false
        history.replaceState(null, '', workspaceUrl)
        setError(user ? '' : 'Your verification link could not sign you in. If you already verified your email, sign in below.')
      } else if (user) setError('')
      setIdentity(user)
      setLoading(false)
    }, cause => {
      setError(cause instanceof Error ? cause.message : 'Your session could not be verified. Try again.')
      setLoading(false)
    }, () => { setIdentity(null); setLoading(true) })
  }, [confirmation])

  async function endSession() {
    const notice = await signOut()
    if (notice) setError(notice)
  }

  if (identity) return <AccountProvider key={identity.id} userId={identity.id}>
    <Workspace identity={identity} onSignOut={endSession} />
  </AccountProvider>
  if (loading) return <WorkspaceStatus />
  return <SignInPage homeUrl={appOrigin} sessionError={error} onAttempt={() => setError('')} />
}
