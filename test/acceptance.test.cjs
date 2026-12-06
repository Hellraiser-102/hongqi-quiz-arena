const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')
const test = require('node:test')
const { harness } = require('../test-support/game.cjs')

const idleTimers = { setTimeout: () => 1, clearTimeout() {}, setInterval: () => 2, clearInterval() {} }
const settle = () => new Promise(resolve => setImmediate(resolve))
const clone = value => JSON.parse(JSON.stringify(value))

function offlineMini(source, game, participant) {
  let connected = true
  let loseResponse
  const destinations = []
  const wx = {
    cloud: {
      async callFunction({ name, data }) {
        assert.equal(name, 'quiz')
        if (!connected) throw new Error('test network unavailable')
        const { type, ...details } = data
        const result = await game.quiz(participant, type, details)
        if (loseResponse === type) {
          loseResponse = null
          throw new Error('test response dropped after commit')
        }
        return { result }
      }
    },
    showToast({ title }) { throw new Error(title) }, showLoading() {}, hideLoading() {},
    enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}
  }
  const nav = ({ url, success }) => { destinations.push(new URL(url, 'https://example.invalid')); success() }
  wx.navigateTo = wx.redirectTo = wx.reLaunch = nav
  const env = { wx, Date, getApp: () => ({ globalData: { cloudReady: true } }), ...idleTimers }
  function load(file) {
    const module = { exports: {} }
    vm.runInNewContext(source(file), { ...env, module })
    return module.exports
  }
  const api = load('miniprogram/quiz-api.js')
  const helpers = load('miniprogram/contest.js')
  function page(name) {
    let item
    vm.runInNewContext(source(`miniprogram/pages/${name}/index.js`), {
      ...env, require: id => id === '../../contest' ? helpers : api, Page: definition => { item = definition; }
    })
    item.setData = fields => Object.assign(item.data, fields)
    return item
  }
  return {
    api, page, destinations, setOnline: value => { connected = value }, drop: type => { loseResponse = type },
    async enter(expectedPage, identity) {
      await page('index').enterContest()
      const next = destinations.at(-1)
      assert.equal(next.pathname, `/pages/${expectedPage}/index`)
      assert.deepEqual(Object.fromEntries(next.searchParams), identity)
    },
    async openQuiz(identity) {
      const quiz = page('quiz')
      quiz.onLoad(identity)
      quiz.onShow()
      await settle()
      assert.equal(quiz.data.error, '')
      return quiz
    },
    async receipt(identity) {
      const result = page('result')
      result.onLoad(identity)
      await settle()
      assert.equal(result.data.error, '')
      return clone(result.data.receipt)
    }
  }
}

function element() {
  const listeners = new Map()
  const button = { disabled: false }
  return {
    value: '', textContent: '', children: [], dataset: {}, style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener: (name, callback) => listeners.set(name, callback),
    emit(name, event) { return listeners.get(name)?.(event) },
    replaceChildren(...children) { this.children = children },
    append(...children) { this.children.push(...children) },
    insertCell() { const cell = element(); this.append(cell); return cell },
    querySelector: () => button, focus() {}
  }
}

function offlineBrowser(source, game, role) {
  const ids = new Map()
  function get(id) {
    if (!ids.has(id)) ids.set(id, element())
    return ids.get(id)
  }
  let signedIn = false
  let client
  const wire = {
    auth: () => ({ hasLoginState: async () => signedIn, signInAnonymously: async () => { signedIn = true; } }),
    async callFunction({ name, data }) {
      assert.equal(name, 'admin')
      return { result: await game.web('acceptance-' + role, data) }
    }
  }
  const window = {
    isSecureContext: true, HONGQI_CONFIG: { cloudEnv: 'fixture-only' },
    cloudbase: { init(option) { assert.equal(option.env, 'fixture-only'); return wire; } }
  }
  const context = vm.createContext({
    Date, window, TextEncoder, confirm: () => true, ...idleTimers,
    document: { hidden: false, getElementById: get, createElement: element, querySelectorAll: () => [], addEventListener() {} }
  })
  vm.runInContext(source('web/client.js'), context)
  Object.assign(context, {
    createArenaClient: login => (client = window.createArenaClient(login)), arenaTimestamp: window.arenaTimestamp,
    arenaClock: window.arenaClock, arenaParticipantLabel: window.arenaParticipantLabel
  })
  vm.runInContext(source('web/' + role + '/index.js'), context)
  return {
    window, context, get,
    request: (...args) => client.request(...args),
    async signIn(password) {
      const signInForm = get(role === 'admin' ? 'login-form' : 'screen-form')
      get(role === 'admin' ? 'pwd-input' : 'screen-password').value = password
      await signInForm.emit('submit', { currentTarget: signInForm, preventDefault() {} })
      await settle()
      assert.equal(vm.runInContext('signedIn', context), true)
    },
    async poll() {
      if (role === 'admin') return context.fetchDashboard(true)
      vm.runInContext('lastDetailsAt = 0', context)
      return context.poll(vm.runInContext('session', context))
    }
  }
}

const source = path => readFileSync(join(__dirname, '..', path), 'utf8')

test('accepts two complete offline contests through the real miniature app, web panels and functions', async t => {
  const game = harness(t, { genuineAuth: true })
  const host = offlineBrowser(source, game, 'admin')
  const screen = offlineBrowser(source, game, 'screen')
  await host.signIn(game.passwords.admin)
  await screen.signIn(game.passwords.screen)

  const minis = Array.from({ length: 6 }, (_, index) => offlineMini(source, game, 'synthetic-entrant-' + (index + 1)))
  const [primary, fast, slow, partial, offline, absent] = minis
  const names = ['模拟甲', '模拟乙', '模拟丙', '模拟同名', '模拟同名', '模拟己']
  const options = ['甲', '乙', '丙', '丁']

  async function answer(participant, identity, answers) {
    const { paper } = await participant.api('drawQuestions', identity)
    assert(paper.questions.every(question => !Object.hasOwn(question, 'answer')))
    for (const [index, value] of answers.entries()) {
      assert.equal((await participant.api('submitAnswer', { ...identity, questionId: paper.questions[index]._id, answer: value })).answer, value)
    }
  }

  let previous
  for (const [natural, count] of [[true, 4], [false, 3]]) {
    const generation = natural ? '模拟首场' : '模拟次场'
    const bank = Array.from({ length: count }, (_, index) => ({
      question: `${generation}测试题${index + 1}`, A: options[0], B: options[1], C: options[2], D: options[3], answer: 'B'
    }))
    assert.equal((await host.request('importQuestions', { questions: bank })).imported, count)
    host.get('duration-input').value = '12'
    const { matchId, roundId } = await host.context.createMatch()
    const identity = { matchId, roundId }
    if (previous) {
      assert.notEqual(matchId, previous.matchId)
      assert.equal((await primary.api('getMyStatus')).registered, false)
      assert.equal((await primary.receipt(previous)).score, 4)
    }
    for (const [index, participant] of minis.entries()) {
      await participant.enter('register', identity)
      const register = participant.page('register')
      register.onLoad(identity)
      register.onNicknameInput({ detail: { value: names[index] } })
      await register.onSubmit()
      assert.equal(participant.destinations.at(-1).pathname, '/pages/waiting/index')
    }
    await screen.poll()
    assert.equal(screen.get('bubble-stage').children.length, 6)
    const status = await host.context.startMatch()
    assert.equal(status.phase, 'countdown')
    await screen.poll()
    assert.equal(vm.runInContext('currentScene', screen.context), 'countdown')
    game.at(status.countdownEndTime)
    await primary.enter('quiz', identity)
    let quiz = await primary.openQuiz(identity)
    assert.equal(quiz.data.questions.length, count)
    assert(quiz.data.questions.every(question => question.question.startsWith(generation)))
    const select = value => quiz.onSelectAnswer({ currentTarget: { dataset: { answer: value } } })
    if (natural) primary.drop('submitAnswer')
    select('B')
    await quiz.onNext()
    if (natural) {
      assert.equal(quiz.data.pendingSave, true)
      await quiz.onNext()
    }
    assert.equal(quiz.data.currentIndex, 1)
    quiz.onHide()
    await primary.enter('quiz', identity)
    quiz = await primary.openQuiz(identity)
    assert.equal(quiz.data.currentIndex, 1)
    if (natural) primary.drop('submitPaper')
    for (let index = 1; index < count; index += 1) {
      select('B')
      await quiz.onNext()
    }
    if (natural) await quiz.pollStatus(quiz.epoch)
    assert.equal(primary.destinations.at(-1).pathname, '/pages/result/index')
    const saved = await primary.receipt(identity)
    assert.equal(saved.score, count)
    assert.deepEqual(await primary.api('submitPaper', identity), { code: 0, ...saved })

    for (const participant of [fast, slow]) {
      await answer(participant, identity, Array(count - 1).fill('B'))
      game.advance(200)
      assert.equal((await participant.api('submitPaper', identity)).score, count - 1)
    }
    await answer(partial, identity, ['B', 'B'])
    const partialPage = await partial.openQuiz(identity)
    await answer(offline, identity, ['B'])
    offline.setOnline(false)
    const unrevealed = await screen.request('getScreenState')
    assert.deepEqual(unrevealed.ranking, [])
    assert(unrevealed.participants.every(row => !Object.hasOwn(row, 'score') && !Object.hasOwn(row, '_openid')))
    if (natural) game.at(unrevealed.match.deadline)
    else {
      game.advance(700)
      const ended = await host.context.endMatch()
      assert(ended.closeAt < unrevealed.match.closeAt)
    }
    await host.poll()
    await screen.poll()
    assert.equal(vm.runInContext('currentScene', screen.context), 'submitted')
    assert.equal(host.get('btn-reveal').disabled, true)
    await partialPage.pollStatus(partialPage.epoch)
    assert.equal((await partial.receipt(identity)).score, 2)
    const closing = (await screen.request('getScreenState')).match
    game.at(closing.revealAt)
    await host.poll()
    assert.equal(host.get('btn-reveal').disabled, false)
    offline.setOnline(true)
    await offline.enter('quiz', identity)
    const pending = await offline.openQuiz(identity)
    assert.equal(pending.data.awaitingSettlement, true)
    assert.equal((await host.context.revealRanking()).code, 0)
    await pending.pollStatus(pending.epoch)
    assert.equal((await offline.receipt(identity)).autoSubmitted, true)
    assert.equal((await absent.api('getMyStatus', identity)).receipt, null)
    const publicState = await screen.request('getScreenState')
    await screen.poll()
    assert.equal(screen.get('podium-stage').children.length, 3)
    assert(publicState.ranking.every(row => !Object.hasOwn(row, 'submitTime') && !Object.hasOwn(row, '_openid')))
    const { rows } = await host.request('exportScores', identity)
    assert.deepEqual(rows.map(row => row.score), [count, count - 1, count - 1, 2, 1])
    assert.deepEqual(rows.map(row => row.nickname), names.slice(0, 5))
    assert.equal(new Set(rows.map(row => row.participantNo)).size, 5)
    host.get('lottery-count').value = '2'
    await host.context.runLottery()
    await screen.poll()
    assert.equal(screen.get('lot-winners').children.length, 2)
    const draw = await host.request('getLottery', { ...identity, count: 2 })
    assert.deepEqual(draw.winners.map(row => row.participantNo).sort(), rows.slice(3).map(row => row.participantNo).sort())
    assert.deepEqual(await host.request('getLottery', { ...identity, count: 2 }), draw)
    previous = identity
  }

  const reset = await host.context.resetMatch()
  assert.equal(reset.matchId, previous.matchId)
  assert.notEqual(reset.roundId, previous.roundId)
  await screen.poll()
  const fresh = await screen.request('getScreenState')
  assert.equal(fresh.match.phase, 'waiting')
  assert.equal(fresh.totalUsers, 6)
  assert.equal(fresh.submittedCount, 0)
  assert.deepEqual(fresh.match.lotteryResult, [])
  assert.equal((await primary.receipt(previous)).score, 3)
  screen.context.signOut()
  await settle()
  assert.equal(screen.get('screen-gate').hidden, false)
  const { data } = await game.db.collection('admin_auth').where({ role: 'screen', kind: 'principal' }).get()
  assert.equal(data[0].sessionId, null)
  assert.equal((await host.request('getDashboard')).match.roundId, reset.roundId)
})
