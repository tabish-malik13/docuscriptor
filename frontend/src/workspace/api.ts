import { accessToken, recheckBrowserSession } from '../auth/supabase-auth'

export class WorkspaceRequestError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

export async function api(path: string, options: RequestInit = {}, expectedUserId?: string) {
  const headers = new Headers(options.headers)
  headers.set('Authorization', 'Bearer ' + await accessToken(expectedUserId))
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const processing = options.method === 'POST' && ['/api/docx/generate','/api/pdf/convert','/api/templates'].includes(path)
  const deadline = AbortSignal.timeout(processing ? 150_000 : 40_000)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  const response = await fetch(path, { ...options, headers, signal })
  if (!response.ok) {
    if (response.status === 401) recheckBrowserSession()
    const body = await response.json().catch(() => ({}))
    throw new WorkspaceRequestError(body.message || 'The workspace request failed. Try again.', response.status)
  }
  return response
}

export function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1])
    reader.onerror = () => reject(new Error('The file could not be read.'))
    reader.readAsDataURL(file)
  })
}
