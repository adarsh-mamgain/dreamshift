// Gateway OAuth refresh (lib/gateway.mjs accessToken) racing a new sign-in: when the person signs in again while a
// renewal is waiting on the token endpoint, the renewal's answer (or its failure) must not replace the new login.
// Temp HOME / TASKDESK_KIT_HOME, file key store, fake fetch (no network).
// Run: node --test test/gateway-refresh-relogin.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gwrelogin-')))
const KIT = path.join(root, '.config', 'taskdesk')
fs.mkdirSync(KIT, { recursive: true })
process.env.HOME = root
process.env.TASKDESK_KIT_HOME = KIT
process.env.TASKDESK_KIT_SECRETS = 'file'
fs.writeFileSync(path.join(KIT, 'secrets.json'), JSON.stringify({ taskdesk: { TASKDESK_KIT_GATEWAY_TOKEN: 'gw-test-token-0123456789' } }), { mode: 0o600 })
fs.writeFileSync(path.join(KIT, 'connectors.json'), JSON.stringify({ connectors: { svc: { type: 'http', url: 'https://mcp.svc.example.com/mcp' } } }))
const gw = await import('../lib/gateway.mjs')
const store = gw.storeAt(KIT, 'alice')
const c = store.connectors().svc

const oldLogin = () => ({
  serverUrl: c.url, clientId: 'cid', tokenEndpoint: 'https://auth.svc.example.com/token', resource: c.url,
  accessToken: 'old-at', refreshToken: 'old-rt', expiresAt: Date.now() - 1000,
})
const newLogin = { ...oldLogin(), accessToken: 'new-at', refreshToken: 'new-rt', expiresAt: Date.now() + 3600_000, at: Date.now() }

/** A token endpoint that, while it answers the renewal, sees the person finish a new sign-in. */
const endpoint = answer => async (url, init = {}) => {
  assert.equal(init.method, 'POST')
  store.saveLogin('svc', newLogin)
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })
}

test('a renewal that finishes after a new sign-in keeps the new login', async () => {
  store.saveLogin('svc', oldLogin())
  const got = await gw.accessToken(store, 'svc', c, { f: endpoint({ status: 200, body: { access_token: 'renewed-at', refresh_token: 'renewed-rt', expires_in: 3600 } }) })
  const saved = store.logins().svc
  assert.equal(saved.accessToken, 'new-at')
  assert.equal(saved.refreshToken, 'new-rt')
  assert.equal(got, 'new-at')
})

test('a renewal that fails after a new sign-in does not mark the new login broken', async () => {
  store.saveLogin('svc', oldLogin())
  const got = await gw.accessToken(store, 'svc', c, { f: endpoint({ status: 400, body: { error: 'invalid_grant' } }) })
  const saved = store.logins().svc
  assert.equal(saved.accessToken, 'new-at')
  assert.equal(saved.error, undefined)
  assert.equal(got, 'new-at')
})

test('a renewal with no sign-in in between still saves and returns the renewed token', async () => {
  store.saveLogin('svc', oldLogin())
  const f = async () => new Response(JSON.stringify({ access_token: 'renewed-at', refresh_token: 'renewed-rt', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } })
  assert.equal(await gw.accessToken(store, 'svc', c, { f }), 'renewed-at')
  assert.equal(store.logins().svc.refreshToken, 'renewed-rt')
})
