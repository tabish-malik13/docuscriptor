import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHostedApi } from '../gateway/hosted-api.mjs'

function setup({ authFailure = false, unverified = false } = {}) {
  const subject = randomUUID(), scope = randomUUID(), token = randomUUID()
  let uploads = 0, signedOut = false
  const api = createHostedApi({ supabaseOrigin: 'https://identity.invalid', publishableKey: 'sb_publishable_test',
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).pathname, '/auth/v1/user')
      if (authFailure) throw new Error('offline')
      if (options.headers.Authorization !== 'Bearer ' + token) return Response.json({}, { status: 401 })
      return Response.json({ id: subject, aud: 'authenticated', email: 'isolated@test.invalid', email_confirmed_at: unverified ? null : '2026-01-01' })
    },
    store: {
      async personalWorkspace(access) {
        assert.equal(access, token)
        if (signedOut) throw Object.assign(new Error('Ended'), { statusCode: 403 })
        return scope
      },
      async endSession(access) { assert.equal(access, token); signedOut = true },
      forRequest(identity) {
        assert.equal(identity.subject, subject)
        assert.equal(identity.tenantId, scope)
        return {
          listJobs: async () => [],
          shares: async (action, data) => action === 'invite' ? data : [],
          acceptTemplate: async id => ({ id, name: 'Template copy', fields: [], saved: true }),
          uploadFile: async (name, kind, bytes) => {
            uploads++
            assert.equal(name, 'document.pdf'); assert.equal(kind, 'PDF')
            assert.ok(bytes.toString().startsWith('%PDF-'))
            return { id: randomUUID(), status: 'ready' }
          },
        }
      },
    },
  })
  const call = (path, options = {}) => api(new Request('https://app.pages.dev' + path, {
    ...options, headers: { Authorization: 'Bearer ' + token, ...options.headers },
  }))
  return { api, call, subject, get uploads() { return uploads } }
}

test('verified accounts use personal storage and caller-provided organization headers cannot select a workspace', async () => {
  const f = setup()
  for (const path of ['/api/docx/generate','/api/pdf/convert','/api/templates']) assert.equal((await f.call(path, { method: 'POST' })).status, 501)
  assert.equal((await f.call('/api/jobs', { headers: { 'X-Tenant-Id': randomUUID(), 'X-Organization-Slug': 'legacy' } })).status, 200)
  assert.equal((await f.api(new Request('https://app.pages.dev/api/files', { method: 'POST' }))).status, 401)
  assert.equal((await f.call('/api/auth/session')).status, 200)
  assert.equal((await f.call('/api/auth/sign-out', { method: 'POST' })).status, 204)
  assert.equal((await f.call('/api/jobs')).status, 401)
})

test('hosted uploads verify the account and reject oversized or invalid files', async () => {
  const f = setup()
  const options = { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'document.pdf' }, body: '%PDF-1.7\n%%EOF' }
  assert.equal((await f.call('/api/files', options)).status, 201)
  assert.equal(f.uploads, 1)
  assert.equal((await f.call('/api/files', { ...options, body: 'invalid' })).status, 422)
  assert.equal((await f.call('/api/files', { ...options, headers: { ...options.headers, 'Content-Length': String(5*1024*1024) } })).status, 413)
  assert.equal((await setup({ unverified: true }).call('/api/files', options)).status, 403)
})

test('account identity and template sharing use the verified session', async () => {
  assert.equal((await setup({ unverified: true }).call('/api/auth/session')).status, 403)
  assert.equal((await setup({ authFailure: true }).call('/api/auth/session')).status, 503)
  const f = setup(), shared = '/api/templates/' + randomUUID() + '/shares'
  assert.equal((await f.call('/api/auth/session')).status, 200)
  assert.equal((await f.call('/api/organizations')).status, 404)
  assert.equal((await f.call('/api/jobs?offset=-1')).status, 400)
  const invitation = await f.call(shared, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ' RECIPIENT@TEST.INVALID ' }) })
  assert.equal(invitation.status, 201)
  assert.equal((await invitation.json()).email, 'recipient@test.invalid')
  const claim = await f.call('/api/template-invitations/' + randomUUID() + '/accept', { method: 'POST' })
  assert.equal(claim.status, 201)
  assert.equal((await claim.json()).saved, true)
})
