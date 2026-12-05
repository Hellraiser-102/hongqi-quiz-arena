const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto')

const tokenLifetimeMs = 8 * 60 * 60 * 1000

function passwordFor(role) {
  const { ADMIN_PASSWORD, SCREEN_PASSWORD } = process.env
  const password = role === 'admin' ? ADMIN_PASSWORD : SCREEN_PASSWORD
  if (role === 'screen' && password === ADMIN_PASSWORD) return ''
  return typeof password === 'string' && password.length >= 16 ? password : ''
}

function equal(secret, input) {
  if (typeof input !== 'string' || input.length > 1024) return false
  const known = Buffer.from(secret, 'utf8')
  const received = Buffer.from(input, 'utf8')
  return known.length === received.length && timingSafeEqual(known, received)
}

function signature(payload, password) {
  return createHmac('sha256', password).update('hongqi-arena-session-v1:' + payload).digest('hex')
}

function login(role, input) {
  const password = passwordFor(role)
  if (!password || !equal(password, input)) {
    return { code: 401, msg: '密码错误或角色尚未配置' }
  }
  const expiresAt = Date.now() + tokenLifetimeMs
  const payload = [role, expiresAt, randomBytes(16).toString('hex')].join('.')
  return { code: 0, token: payload + '.' + signature(payload, password), expiresAt }
}

function hasSession(role, token) {
  const password = passwordFor(role)
  if (!password || typeof token !== 'string' || token.length > 160) return false
  const parts = token.split('.')
  if (parts.length !== 4 || parts[0] !== role) return false
  const [actualRole, expires, nonce, suppliedSignature] = parts
  if (!/^\d{13}$/.test(expires) || Number(expires) <= Date.now()) return false
  if (!/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(suppliedSignature)) return false
  return equal(signature([actualRole, expires, nonce].join('.'), password), suppliedSignature)
}

module.exports = { login, hasSession }
