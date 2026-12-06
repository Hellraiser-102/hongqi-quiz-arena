const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto')
const { getCloudbaseContext } = require('@cloudbase/node-sdk')

const authCollection = 'admin_auth'
const sessionLifetime = 90 * 60 * 1000
const rateWindow = 60 * 1000
const callsPerPrincipal = 6
const callsPerRole = 120

function getPrincipal(context) {
  try {
    // The platform supplies the second cloud-function argument. Never read identity from event.
    const runtimeContext = context?.environment || context?.environ ? context : undefined
    const { TCB_UUID } = getCloudbaseContext(runtimeContext)
    return typeof TCB_UUID === 'string' && TCB_UUID.length <= 128 ? TCB_UUID : ''
  } catch {
    return ''
  }
}

function roleConfig(env, role) {
  if (role !== 'admin' && role !== 'screen') return null
  const { ADMIN_PASSWORD, SCREEN_PASSWORD, AUTH_SIGNING_SECRET } = env
  const password = role === 'admin' ? ADMIN_PASSWORD : SCREEN_PASSWORD
  if (typeof password !== 'string' || password.length < 16 || password.length > 1024
    || ADMIN_PASSWORD === SCREEN_PASSWORD || !/^[a-f0-9]{64}$/i.test(AUTH_SIGNING_SECRET || '')) return null
  // Using a separate root secret prevents tokens from acting as verifiers of the password.
  // Including the password in the derivation also invalidates that role's sessions after rotation.
  const signingKey = createHmac('sha256', Buffer.from(AUTH_SIGNING_SECRET, 'hex'))
    .update('hongqi-role\0').update(role).update('\0').update(password).digest()
  return { password, signingKey }
}

function equal(expected, received) {
  if (typeof received !== 'string' || received.length > 1024) return false
  const a = createHash('sha256').update(expected).digest()
  const b = createHash('sha256').update(received).digest()
  return timingSafeEqual(a, b)
}

function signature(payload, key) {
  return createHmac('sha256', key).update('hongqi-session-v2\0').update(payload).digest('hex')
}

function documentId(role, principal) {
  return createHash('sha256').update(JSON.stringify([role, principal])).digest('hex').slice(0, 32)
}

function readToken(role, token, config, time) {
  if (!config || typeof token !== 'string' || token.length > 160) return null
  const parts = token.split('.')
  if (parts.length !== 4) return null
  const [actualRole, expires, sessionId, suppliedSignature] = parts
  if (actualRole !== role || !/^\d{13}$/.test(expires) || Number(expires) <= time
    || !/^[a-f0-9]{32}$/.test(sessionId) || !/^[a-f0-9]{64}$/.test(suppliedSignature)) return null
  const payload = [role, expires, sessionId].join('.')
  if (!equal(signature(payload, config.signingKey), suppliedSignature)) return null
  return { sessionId, sessionExpiresAt: Number(expires) }
}

function rateState(previous, time) {
  if (previous?.windowEndsAt > time) {
    return { attempts: previous.attempts, windowEndsAt: previous.windowEndsAt }
  }
  return { attempts: 0, windowEndsAt: time + rateWindow }
}

function matchesSession(record, claims) {
  return record?.sessionId === claims.sessionId && record?.sessionExpiresAt === claims.sessionExpiresAt
}

function unauthorized() {
  return { code: 401, msg: '登录凭据无效或会话已结束' }
}

function unavailable() {
  return { code: 503, msg: '认证服务暂时不可用，请稍后重试' }
}

function createAuth(db, { env = process.env, now = Date.now } = {}) {
  async function login(role, input, principal) {
    const config = roleConfig(env, role)
    if (!config) return unavailable()
    if (!principal) return unauthorized()
    if (typeof input !== 'string' || !input.length || input.length > 1024) return unauthorized()

    try {
      return await db.runTransaction(async transaction => {
        const time = now()
        const collection = transaction.collection(authCollection)
        const roleRef = collection.doc(documentId(role, null))
        const principalRef = collection.doc(documentId(role, principal))
        const { data: roleRecord } = await roleRef.get()
        const roleRate = rateState(roleRecord, time)
        if (roleRate.attempts >= callsPerRole) return limited(roleRate, time)

        const { data: principalRecord } = await principalRef.get()
        const principalRate = rateState(principalRecord, time)
        if (principalRate.attempts >= callsPerPrincipal) return limited(principalRate, time)
        const valid = equal(config.password, input)
        const session = valid
          ? { sessionId: randomBytes(16).toString('hex'), sessionExpiresAt: time + sessionLifetime }
          : retainedSession(principalRecord, time)

        await roleRef.set({
          data: { kind: 'rate', role, ...roleRate, attempts: roleRate.attempts + 1 }
        })
        await principalRef.set({
          data: {
            kind: 'principal', role, ...principalRate, attempts: principalRate.attempts + 1, ...session,
            expiresAt: new Date(Math.max(principalRate.windowEndsAt, session.sessionExpiresAt))
          }
        })

        if (!valid) return unauthorized()
        const payload = [role, session.sessionExpiresAt, session.sessionId].join('.')
        return { code: 0, token: payload + '.' + signature(payload, config.signingKey), expiresAt: session.sessionExpiresAt }
      })
    } catch {
      return unavailable()
    }
  }

  async function hasSession(role, token, principal) {
    const claims = readToken(role, token, roleConfig(env, role), now())
    if (!principal || !claims) return false
    const { data } = await db.collection(authCollection).doc(documentId(role, principal)).get()
    return matchesSession(data, claims) && now() < claims.sessionExpiresAt
  }

  async function logout(role, token, principal) {
    const claims = readToken(role, token, roleConfig(env, role), now())
    if (!principal || !claims) return unauthorized()
    try {
      return await db.runTransaction(async transaction => {
        const ref = transaction.collection(authCollection).doc(documentId(role, principal))
        const { data } = await ref.get()
        if (matchesSession(data, claims)) {
          await ref.update({
            data: { sessionId: null, sessionExpiresAt: 0, expiresAt: new Date(data.windowEndsAt) }
          })
        }
        return { code: 0 }
      })
    } catch {
      return unavailable()
    }
  }

  return { login, hasSession, logout }
}

function limited(rate, now) {
  return { code: 429, msg: '登录尝试过于频繁，请稍后重试', retryAfter: Math.ceil((rate.windowEndsAt - now) / 1000) }
}

function retainedSession(record, now) {
  if (record?.sessionExpiresAt > now) {
    return { sessionId: record.sessionId, sessionExpiresAt: record.sessionExpiresAt }
  }
  return { sessionId: null, sessionExpiresAt: 0 }
}

module.exports = { createAuth, getPrincipal }
