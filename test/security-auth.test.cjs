const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const { createAuth, getPrincipal } = require('../cloudfunctions/admin/auth')

function database() {
  let store = new Map()
  let queue = Promise.resolve()
  function collection(records, name) {
    assert.equal(name, 'admin_auth')
    return {
      doc(id) {
        return {
          async get() { return { data: records.get(id) ?? null } },
          async set({ data }) { records.set(id, data) },
          async update({ data }) {
            assert.ok(records.has(id))
            records.set(id, { ...records.get(id), ...data })
          }
        }
      }
    }
  }

  return {
    collection: name => collection(store, name),
    runTransaction(callback) {
      const result = queue.then(async () => {
        const snapshot = new Map(store)
        const value = await callback({ collection: name => collection(snapshot, name) })
        store = snapshot
        return value
      })
      queue = result.catch(() => {})
      return result
    }
  }
}

function fixture() {
  let time = 1_800_000_000_000
  const env = {
    ADMIN_PASSWORD: randomBytes(24).toString('hex'),
    SCREEN_PASSWORD: randomBytes(24).toString('hex'),
    AUTH_SIGNING_SECRET: randomBytes(32).toString('hex')
  }
  return {
    auth: createAuth(database(), { env, now: () => time }),
    env,
    advance: milliseconds => { time += milliseconds }
  }
}

test('reads the anonymous UID from the CloudBase function runtime context', () => {
  const context = { environment: JSON.stringify({ TCB_UUID: 'offline-web-user' }) }
  assert.equal(getPrincipal(context), 'offline-web-user')
  assert.equal(getPrincipal({ environment: '{' }), '')
})

test('stores separate short sessions for the assigned role and signed-in platform user', async () => {
  const { auth, env, advance } = fixture()
  const principal = 'offline-host'
  const admin = await auth.login('admin', env.ADMIN_PASSWORD, principal)
  const screen = await auth.login('screen', env.SCREEN_PASSWORD, principal)

  assert.equal(admin.code, 0)
  assert.equal(screen.code, 0)
  assert.equal(admin.expiresAt, 1_800_005_400_000)
  assert.equal(await auth.hasSession('admin', admin.token, principal), true)
  assert.equal(await auth.hasSession('screen', screen.token, principal), true)
  assert.equal(await auth.hasSession('admin', admin.token, 'offline-other-user'), false)
  assert.equal(await auth.hasSession('admin', screen.token, principal), false)

  advance(90 * 60 * 1000)
  assert.equal(await auth.hasSession('admin', admin.token, principal), false)
  assert.equal(await auth.hasSession('screen', screen.token, principal), false)
})

test('handles role logout without revoking a newer login or another role', async () => {
  const { auth, env } = fixture()
  const principal = 'offline-host'
  const first = await auth.login('admin', env.ADMIN_PASSWORD, principal)
  const second = await auth.login('admin', env.ADMIN_PASSWORD, principal)
  const screen = await auth.login('screen', env.SCREEN_PASSWORD, principal)

  assert.equal((await auth.logout('admin', first.token, principal)).code, 0)
  assert.equal(await auth.hasSession('admin', second.token, principal), true)
  assert.equal((await auth.logout('admin', second.token, principal)).code, 0)
  assert.equal((await auth.logout('admin', second.token, principal)).code, 0)
  assert.equal(await auth.hasSession('admin', second.token, principal), false)
  assert.equal(await auth.hasSession('screen', screen.token, principal), true)
})

test('enforces a shared per-principal attempt window and permits login after the window', async () => {
  const { auth, env, advance } = fixture()
  const principal = 'offline-host'
  const attempts = await Promise.all(Array.from({ length: 7 }, () =>
    auth.login('admin', env.SCREEN_PASSWORD, principal)
  ))
  assert.equal(attempts.filter(result => result.code === 401).length, 6)
  assert.equal(attempts.filter(result => result.code === 429).length, 1)
  assert.equal(attempts.find(result => result.code === 429).retryAfter, 60)
  assert.equal((await auth.login('screen', env.SCREEN_PASSWORD, principal)).code, 0)

  advance(60 * 1000)
  assert.equal((await auth.login('admin', env.ADMIN_PASSWORD, principal)).code, 0)
})

test('applies the role-wide login limit across sessions independently of the other role', async () => {
  const { auth, env } = fixture()
  const logins = await Promise.all(Array.from({ length: 121 }, (_, index) =>
    auth.login('admin', env.ADMIN_PASSWORD, `offline-host-${index}`)
  ))
  assert.equal(logins.filter(result => result.code === 0).length, 120)
  assert.equal(logins.filter(result => result.code === 429).length, 1)
  assert.equal((await auth.login('screen', env.SCREEN_PASSWORD, 'offline-screen')).code, 0)
})

test('refuses missing configuration, and password rotation ends current role sessions', async () => {
  const { auth, env } = fixture()
  const principal = 'offline-host'
  assert.equal((await auth.login('admin', env.ADMIN_PASSWORD, '')).code, 401)
  const admin = await auth.login('admin', env.ADMIN_PASSWORD, principal)
  const screen = await auth.login('screen', env.SCREEN_PASSWORD, principal)

  env.ADMIN_PASSWORD = randomBytes(24).toString('hex')
  assert.equal(await auth.hasSession('admin', admin.token, principal), false)
  assert.equal(await auth.hasSession('screen', screen.token, principal), true)

  delete env.AUTH_SIGNING_SECRET
  assert.equal((await auth.login('admin', env.ADMIN_PASSWORD, principal)).code, 503)
  assert.equal(await auth.hasSession('screen', screen.token, principal), false)
})
