const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { existsSync, readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')

const root = join(__dirname, '..')
const json = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'))

test('CloudBase examples default to closed access and distinguish Web and WeChat roles', () => {
  assert.deepEqual(json('deploy/collection-permissions.json'), { read: false, write: false })
  const functions = json('deploy/function-permissions.json')
  assert.equal(functions['*'].invoke, false)
  assert.equal(functions.admin.invoke, 'auth != null')
  assert.match(functions.quiz.invoke, /auth\.loginType != 'ANONYMOUS'/)
  assert.match(functions.quiz.invoke, /auth != null/)
  assert.deepEqual(Object.keys(functions).sort(), ['*', 'admin', 'quiz'])
})

test('deployment lists document indexes for match, roster, question generation and session cleanup', () => {
  const indexes = json('deploy/database-indexes.json')
  assert.deepEqual(Object.keys(indexes).sort(), ['admin_auth', 'answers', 'matches', 'papers', 'questions', 'scores', 'users'])
  for (const name of ['users', 'papers', 'scores']) assert.deepEqual(Object.keys(indexes[name][0].keys), ['matchId', 'roundId', '_id'])
  assert.deepEqual(Object.keys(indexes.questions[0].keys), ['bankId', 'importId', 'kind'])
  assert.deepEqual(indexes.admin_auth[0].keys, { kind: 1, expiresAt: 1 })
})

test('cloud function installs are locked and entry files match the deployment guide', () => {
  for (const fn of ['admin', 'quiz']) {
    const directory = 'cloudfunctions/' + fn
    const manifest = json(directory + '/package.json')
    const lock = json(directory + '/package-lock.json')
    assert.equal(manifest.main, 'index.js')
    assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies)
    assert.equal(lock.packages['node_modules/wx-server-sdk'].version, manifest.dependencies['wx-server-sdk'])
    assert.deepEqual(json(directory + '/config.json').permissions.openapi, [])
  }
})

test('page entries and JavaScript sources pass static checks', () => {
  const app = json('miniprogram/app.json')
  for (const page of app.pages) {
    for (const ext of ['js', 'json', 'wxml', 'wxss']) assert.ok(existsSync(join(root, 'miniprogram', page + '.' + ext)), page + '.' + ext)
    json('miniprogram/' + page + '.json')
  }
  function check(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory() && !['node_modules', 'vendor'].includes(entry.name)) check(path)
      if (entry.isFile() && entry.name.endsWith('.js') && entry.name !== 'config.js') {
        const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' })
        assert.equal(result.status, 0, result.stderr || path)
      }
    }
  }
  for (const directory of ['miniprogram', 'cloudfunctions', 'web']) check(join(root, directory))
})
