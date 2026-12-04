import { useState, type FormEvent } from 'react'
import { ArrowRight, ArrowUpRight, FilePenLine } from 'lucide-react'
import { Brand } from '../shared/Brand'
import { authConfigured, signIn, register } from './supabase-auth'
import './sign-in.css'

export function SignInPage({ homeUrl, sessionError, onAttempt }: {
  homeUrl: string
  sessionError?: string
  onAttempt: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState('')
  const [awaitingSession, setAwaitingSession] = useState(false)
  const submitting = busy || (awaitingSession && !sessionError)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    onAttempt()
    setAwaitingSession(false)
    setError(''); setNotice('')
    setBusy(true)
    try {
      const email = String(form.get('email')).trim(), password = String(form.get('password'))
      if (creating) {
        if (await register(email, password)) setAwaitingSession(true)
        else {
          const passwordField = formElement.elements.namedItem('password') as HTMLInputElement
          passwordField.value = ''
          setNotice('Check your email to verify your account. The link will take you to your workspace.')
          setCreating(false)
        }
      } else {
        await signIn(email, password)
        setAwaitingSession(true)
      }
    } catch {
      setError(creating ? 'Account creation failed. Check your details or contact your administrator.' : 'Sign-in failed. Verify your email and check your credentials.')
    } finally {
      setBusy(false)
    }
  }

  const title = !authConfigured ? 'Workspace sign-in is unavailable' : creating ? 'Create an account' : 'Sign in'
  return <div className="login">
    <header className="login-masthead">
      <a className="brand-link" href={homeUrl}><Brand /></a>
      <nav className="login-links" aria-label="Resources">
        {authConfigured && <a className="login-tool-link" href="/editor.html">Local DOCX editor <ArrowUpRight size={15} aria-hidden="true" /></a>}
        <a className="login-tool-link" href={new URL('/help/', homeUrl).href}>Help</a>
      </nav>
    </header>
    <main className="login-area" aria-labelledby="login-title">
      <div className="login-card">
        <h1 id="login-title">{title}</h1>
        <p className="login-description">{!authConfigured ? 'You can still open and edit Word documents on this device.'
          : creating ? 'Verify your email to open your personal workspace.'
          : 'Use your verified account to open your workspace.'}</p>
        {sessionError && !error && !notice && <div className="error-box" role="alert">{sessionError}</div>}
        {notice && <p role="status" className="success-box">{notice}</p>}
        {error && <p className="error-box" role="alert">{error}</p>}
        {authConfigured ? <>
            <form onSubmit={submit}>
              <fieldset disabled={submitting}>
                <label className="field">Email address<input type="email" name="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required /></label>
                <label className="field">Password<input type="password" name="password" autoComplete={creating ? 'new-password' : 'current-password'}
                  minLength={creating ? 8 : 1} aria-describedby={creating ? 'password-help' : undefined} required /></label>
                {creating && <p id="password-help" className="login-help">Use at least 8 characters.</p>}
                <button className="button primary login-submit" type="submit">
                  {submitting ? 'Please wait…' : creating ? 'Create account' : 'Sign in'}<ArrowRight size={16} aria-hidden="true" />
                </button>
              </fieldset>
            </form>
            <p className="login-switch">{creating ? 'Already have an account?' : 'New to DocuScripter?'}{' '}
              <button type="button" disabled={submitting} onClick={() => { setCreating(!creating); setError(''); setNotice(''); setAwaitingSession(false); onAttempt() }}>
                {creating ? 'Sign in' : 'Create an account'}
              </button>
            </p>
          </> : <>
            <a className="button primary login-submit" href="/editor.html"><FilePenLine size={16} aria-hidden="true" /> Open local DOCX editor</a>
            <details className="login-setup"><summary>Administrator setup</summary><p>Set the Supabase project URL and publishable key in the deployment configuration to enable workspace sign-in.</p></details>
          </>}
      </div>
    </main>
  </div>
}
