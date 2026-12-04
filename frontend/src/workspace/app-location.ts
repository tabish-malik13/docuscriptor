export const appOrigin = new URL(import.meta.env.VITE_APP_ORIGIN || window.location.origin).origin
export const workspaceUrl = new URL('/?view=workspace', appOrigin).href
export const helpUrl = new URL('/help/', appOrigin).href
export const batchWorkspaceUrl = workspaceUrl + '#batches'
