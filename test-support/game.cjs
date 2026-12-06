const assert = require('node:assert/strict')
const Module = require('node:module')
const { randomBytes } = require('node:crypto')

const adminPath = require.resolve('../cloudfunctions/admin')
const quizPath = require.resolve('../cloudfunctions/quiz')

const command = {
  exists: value => ({ type: 'exists', value }),
  gt: value => ({ type: 'gt', value })
}

function harness(t, { genuineAuth = false } = {}) {
  let stores = new Map()
  let queue = Promise.resolve()
  let nextId = 0
  let now = 1_800_000_000_000
  let openid
  let failure
  const listReads = []
  const realTime = Date.now
  Date.now = () => now
  t.after(() => { Date.now = realTime })

  function verifyWrite(name) {
    if (failure?.name !== name) return
    if (failure.remaining-- === 0) {
      failure = undefined
      throw new Error('fixture write failed')
    }
  }

  function database(getStores) {
    return {
      command,
      serverDate: () => new Date(now),
      collection(name) {
        if (!getStores().has(name)) getStores().set(name, new Map())
        const rows = getStores().get(name)
        const eligible = filter => [...rows.values()].filter(row => Object.entries(filter).every(([field, value]) => {
          if (value?.type === 'exists') return Object.hasOwn(row, field) === value.value
          if (value?.type === 'gt') return row[field] > value.value
          return row[field] === value
        }))
        function query(filter = {}) {
          let projection, sortBy, direction, maximum
          function project(row) {
            return structuredClone(projection
              ? Object.fromEntries(Object.entries(row).filter(([key]) => projection[key]))
              : row)
          }
          return {
            field(value) { projection = value; return this },
            orderBy(field, order) { sortBy = field; direction = order === 'asc' ? 1 : -1; return this },
            limit(value) { maximum = value; return this },
            async get() {
              listReads.push(name)
              const data = eligible(filter)
              if (sortBy) data.sort((a, b) => direction * (a[sortBy] > b[sortBy] ? 1 : Number(a[sortBy] < b[sortBy]) * -1))
              return { data: data.slice(0, maximum).map(project) }
            },
            async count() { return { total: eligible(filter).length } },
            async remove() { for (const row of eligible(filter)) rows.delete(row._id) }
          }
        }
        return {
          where: query,
          doc(_id) {
            return {
              async get() { return { data: structuredClone(rows.get(_id) || null) } },
              async set({ data }) {
                verifyWrite(name)
                rows.set(_id, { _id, ...structuredClone(data) })
              },
              async update({ data }) {
                verifyWrite(name)
                assert(rows.has(_id))
                Object.assign(rows.get(_id), structuredClone(data))
              }
            }
          },
          async add({ data }) {
            verifyWrite(name)
            const items = Array.isArray(data) ? data : [data]
            const ids = []
            for (const item of items) {
              const _id = item._id || 'fixture-' + ++nextId
              if (rows.has(_id)) throw new Error('duplicate fixture document')
              rows.set(_id, { _id, ...structuredClone(item) })
              ids.push(_id)
            }
            return Array.isArray(data) ? { _ids: ids } : { _id: ids[0] }
          },
          aggregate() {
            let filter, maximum, fields
            return {
              match(value) { filter = value; return this },
              sample({ size }) { maximum = size; return this },
              project(value) { fields = value; return this },
              async end() { return { list: (await query(filter).field(fields).limit(maximum).get()).data } }
            }
          }
        }
      }
    }
  }
  const db = database(() => stores)
  db.runTransaction = callback => {
    const result = queue.then(async () => {
      const snapshot = structuredClone(stores)
      const response = await callback(database(() => snapshot))
      stores = snapshot
      return response
    })
    queue = result.catch(() => {})
    return result
  }

  const initialLoader = Module._load
  const passwords = genuineAuth ? {
    admin: randomBytes(24).toString('hex'),
    screen: randomBytes(24).toString('hex')
  } : null
  let auth = { createAuth: () => ({ hasSession: async (role, token) => role === token }), getPrincipal: () => 'fixture' }
  if (genuineAuth) {
    const actual = require('../cloudfunctions/admin/auth')
    const env = {
      ADMIN_PASSWORD: passwords.admin,
      SCREEN_PASSWORD: passwords.screen,
      AUTH_SIGNING_SECRET: randomBytes(32).toString('hex')
    }
    auth = { getPrincipal: actual.getPrincipal, createAuth: db => actual.createAuth(db, { env, now: () => now }) }
  }
  Module._load = function (request, parent, ...rest) {
    if (request === 'wx-server-sdk') return {
      DYNAMIC_CURRENT_ENV: 'fixture', init() {}, database: () => db, getWXContext: () => ({ OPENID: openid })
    }
    if (request === './auth' && parent.filename === adminPath) return auth
    return initialLoader.call(this, request, parent, ...rest)
  }
  let quiz, administer
  try {
    delete require.cache[adminPath]
    delete require.cache[quizPath]
    administer = require(adminPath).main
    quiz = require(quizPath).main
  } finally {
    Module._load = initialLoader
  }
  return {
    db, passwords,
    web: (principal, data) => administer(data, { environment: JSON.stringify({ TCB_UUID: principal }) }),
    admin: (type, details = {}) => administer({ type, token: 'admin', ...details }),
    screen: () => administer({ type: 'getScreenState', token: 'screen' }),
    quiz: (participant, type, details = {}) => {
      openid = participant
      return quiz({ type, ...details })
    },
    advance: milliseconds => { now += milliseconds },
    at: moment => { now = moment },
    listReads,
    failNext: (name, remaining = 0) => { failure = { name, remaining } }
  }
}

module.exports = { harness }
