import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { api as baseApi } from './api'
import { download } from '../shared/download'

type AccountApi = {
  api: (path: string, options?: RequestInit) => Promise<Response>
  downloadSaved: (path: string, name: string) => Promise<void>
}
const Context = createContext<AccountApi | null>(null)

export function AccountProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const scope = useRef(new AbortController())
  useLayoutEffect(() => {
    scope.current = new AbortController()
    return () => scope.current.abort()
  }, [])
  const value = useMemo(() => {
    const api = (path: string, options: RequestInit = {}) => {
      const accountSignal = scope.current.signal
      const signal = options.signal ? AbortSignal.any([accountSignal, options.signal]) : accountSignal
      return baseApi(path, { ...options, signal }, userId)
    }
    return { api, downloadSaved: async (path: string, name: string) => download(await (await api(path)).blob(), name) }
  }, [userId])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useAccountApi() {
  const context = useContext(Context)
  if (!context) throw new Error('Sign in to open your workspace.')
  return context
}
