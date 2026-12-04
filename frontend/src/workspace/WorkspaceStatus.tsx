import { LoaderCircle } from 'lucide-react'
import { Brand } from '../shared/Brand'
import { appOrigin } from './app-location'
import '../auth/sign-in.css'

export function WorkspaceStatus() {
  return <div className="login">
    <header className="login-masthead"><a className="brand-link" href={appOrigin}><Brand /></a></header>
    <main className="login-area">
      <section className="login-card" aria-labelledby="workspace-status-title">
        <h1 id="workspace-status-title">Opening your workspace</h1>
        <p className="login-description" role="status"><LoaderCircle className="login-loading spin" size={17} aria-hidden="true" /> Checking your session…</p>
      </section>
    </main>
  </div>
}
