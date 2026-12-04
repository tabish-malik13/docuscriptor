import { lazy, Suspense, useEffect, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '../shared/base.css'
import { LandingPage } from './LandingPage'
import { appOrigin } from './app-location'
import { WorkspaceStatus } from './WorkspaceStatus'

const WorkspaceApp = lazy(() => import('./WorkspaceApp').then(({ WorkspaceApp }) => ({ default: WorkspaceApp })))
const initialTitle = document.title

function readEntry() {
  const { pathname, search, hash } = window.location
  const query = new URLSearchParams(search)
  const fragment = new URLSearchParams(hash.slice(1))
  const confirmation = ['code', 'error'].some(key => query.has(key)) || ['access_token', 'error'].some(key => fragment.has(key))
  return { confirmation, workspace: confirmation || query.get('view') === 'workspace' || !['/', '/index.html'].includes(pathname) }
}

function App() {
  const [entry, setEntry] = useState(readEntry)
  useEffect(() => {
    const update = () => setEntry(readEntry())
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])
  useEffect(() => {
    document.title = entry.workspace ? 'DocuScripter — Document workspace' : initialTitle
  }, [entry.workspace])

  function openWorkspace(event: MouseEvent<HTMLAnchorElement>) {
    const target = new URL(event.currentTarget.href)
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || target.origin !== location.origin) return
    event.preventDefault()
    history.pushState(null, '', target)
    setEntry(readEntry())
    window.scrollTo(0, 0)
  }

  return entry.workspace
    ? <Suspense fallback={<WorkspaceStatus />}><WorkspaceApp confirmation={entry.confirmation} /></Suspense>
    : <LandingPage onOpenWorkspace={openWorkspace} />
}

const { pathname, search, hash, origin } = window.location
const legacy = new URLSearchParams(search).has('workspace') ||
  new URLSearchParams(hash.slice(1)).has('workspace-code') || /^\/org(?:\/|$)/.test(pathname)
const legacyDestination = ['#batches', '#billing', '#templates'].includes(hash) ? hash : ''
if (legacy && origin === appOrigin) history.replaceState(null, '', '/?view=workspace' + legacyDestination)
if ((legacy || readEntry().workspace) && origin !== appOrigin) {
  const target = new URL(appOrigin)
  if (legacy) {
    target.search = '?view=workspace'
    target.hash = legacyDestination
  } else {
    target.pathname = pathname
    target.search = search
    target.hash = hash
  }
  window.location.replace(target)
} else createRoot(document.getElementById('root')!).render(<App />)
