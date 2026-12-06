const assert = require('node:assert/strict')
const test = require('node:test')
const { harness } = require('../test-support/game.cjs')

function questions(quantity) {
  return Array.from({ length: quantity }, (_, index) => ({
    question: '测试题 ' + (index + 1), A: '甲', B: '乙', C: '丙', D: '丁', answer: 'B'
  }))
}

function ids({ matchId, roundId }) {
  return { matchId, roundId }
}

test('rollover and reset use a new round without mixing prior receipts or rosters', async t => {
  const game = harness(t)
  assert.equal((await game.admin('importQuestions', { questions: questions(1) })).code, 0)
  game.failNext('matches')
  await assert.rejects(game.admin('createMatch', { duration: 10 }), /fixture write failed/)
  assert.equal((await game.admin('getDashboard')).match, null)
  const result = await Promise.all([
    game.admin('createMatch', { duration: 10 }),
    game.admin('createMatch', { duration: 10 })
  ])
  assert.deepEqual(result.map(item => item.code).sort(), [0, 409])
  const first = ids(result.find(item => item.code === 0))
  assert.equal((await game.quiz('p1', 'register', { ...first, nickname: '甲' })).code, 0)
  const reset = await game.admin('resetMatch', first)
  assert.equal(reset.matchId, first.matchId)
  assert.notEqual(reset.roundId, first.roundId)
  assert.equal((await game.quiz('p1', 'drawQuestions', first)).reason, 'stale-round')
  assert.equal((await game.quiz('p1', 'getWaiting', ids(reset))).registered, true)
  assert.equal((await game.admin('startMatch', first)).code, 409)
  assert.equal((await game.admin('startMatch', ids(reset))).code, 0)
  game.advance(5000)
  const { paper } = await game.quiz('p1', 'drawQuestions', ids(reset))
  await game.quiz('p1', 'submitAnswer', { ...ids(reset), questionId: paper.questions[0]._id, answer: 'B' })
  assert.equal((await game.quiz('p1', 'submitPaper', ids(reset))).score, 1)
  const { closeAt, revealAt } = (await game.admin('getDashboard')).match
  assert(revealAt > closeAt)
  game.at(revealAt)
  assert.equal((await game.admin('revealRanking', ids(reset))).code, 0)
  const next = await game.admin('createMatch', ids(reset))
  assert.equal(next.code, 0)
  assert.notEqual(next.matchId, first.matchId)
  assert.equal((await game.quiz('p1', 'getMyStatus')).registered, false)
  assert.equal((await game.quiz('p1', 'getMyStatus', ids(reset))).receipt.score, 1)
  assert.equal((await game.quiz('p1', 'submitPaper', ids(reset))).score, 1)
})

test('retries return the saved option and score; a failed score write rolls back the paper seal', async t => {
  const game = harness(t)
  await game.admin('importQuestions', { questions: questions(2) })
  const match = ids(await game.admin('createMatch', { duration: 10 }))
  await game.quiz('participant', 'register', { ...match, nickname: '复测' })
  await game.admin('startMatch', match)
  game.advance(5000)
  const { paper } = await game.quiz('participant', 'drawQuestions', match)
  assert(paper.questions.every(question => !Object.hasOwn(question, 'answer')))
  const answer = { ...match, questionId: paper.questions[0]._id, answer: 'B' }
  assert.equal((await game.quiz('participant', 'submitAnswer', answer)).answer, 'B')
  assert.equal((await game.quiz('participant', 'submitAnswer', { ...answer, answer: 'A' })).answer, 'B')
  game.failNext('scores')
  await assert.rejects(game.quiz('participant', 'submitPaper', match), /fixture write failed/)
  assert.equal((await game.quiz('participant', 'getMyStatus', match)).receipt, null)
  const [saved, retry] = await Promise.all([
    game.quiz('participant', 'submitPaper', match), game.quiz('participant', 'submitPaper', match)
  ])
  assert.deepEqual(saved, retry)
  assert.equal(saved.score, 1)
  assert.equal(saved.total, 2)
  assert.equal((await game.quiz('participant', 'getMyStatus', match)).receipt.score, 1)
  const option = { ...match, questionId: paper.questions[1]._id, answer: 'B' }
  assert.equal((await game.quiz('participant', 'submitAnswer', option)).reason, 'paper-submitted')

  await game.admin('endMatch', match)
  const { revealAt } = (await game.admin('getDashboard')).match
  game.at(revealAt)
  await game.admin('revealRanking', match)
  const retryRound = ids(await game.admin('resetMatch', match))
  await game.admin('startMatch', retryRound)
  game.advance(5000)
  const { paper: retryPaper } = await game.quiz('participant', 'drawQuestions', retryRound)
  const finalOption = { ...retryRound, questionId: retryPaper.questions[0]._id, answer: 'B' }
  const [last, final] = await Promise.all([
    game.quiz('participant', 'submitAnswer', finalOption), game.quiz('participant', 'submitPaper', retryRound)
  ])
  assert.equal(final.code, 0)
  assert.equal(final.score, last.code === 0 ? 1 : 0)
})

test('closing preserves a grace window, settles offline answers, and keeps podium and lottery consistent', async t => {
  const game = harness(t)
  await game.admin('importQuestions', { questions: questions(2) })
  const match = ids(await game.admin('createMatch', { duration: 60 }))
  const players = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
  for (const player of players) {
    assert.equal((await game.quiz(player, 'register', { ...match, nickname: '同名' })).code, 0)
  }
  await game.admin('startMatch', match)
  game.advance(5000)
  for (const player of players.slice(0, 5)) {
    const { paper } = await game.quiz(player, 'drawQuestions', match)
    await game.quiz(player, 'submitAnswer', { ...match, questionId: paper.questions[0]._id, answer: 'B' })
  }
  for (const player of players.slice(0, 3)) {
    game.advance(5)
    assert.equal((await game.quiz(player, 'submitPaper', match)).score, 1)
  }
  assert.deepEqual((await game.screen()).ranking, [])
  assert.equal((await game.admin('endMatch', match)).code, 0)
  const { closeAt, revealAt } = (await game.screen()).match
  assert.equal((await game.screen()).match.phase, 'submitted')
  assert.equal((await game.admin('revealRanking', match)).code, 409)
  game.at(closeAt - 1)
  assert.equal((await game.quiz('p4', 'submitPaper', match)).score, 1)
  game.at(revealAt)
  assert.equal((await game.quiz('p5', 'submitPaper', match)).reason, 'awaiting-settlement')
  game.failNext('scores')
  await assert.rejects(game.admin('revealRanking', match), /fixture write failed/)
  assert.equal((await game.screen()).match.phase, 'submitted')
  assert.equal((await game.admin('revealRanking', match)).code, 0)
  const status = await game.quiz('p5', 'getMyStatus', match)
  assert.equal(status.receipt.score, 1)
  assert.equal(status.receipt.autoSubmitted, true)
  assert.equal((await game.quiz('p6', 'getMyStatus', match)).receipt, null)
  const screen = await game.screen()
  assert.equal(screen.ranking.length, 3)
  assert.deepEqual(screen.participants, [])
  assert(screen.ranking.every(row => !Object.hasOwn(row, 'submitTime')))
  const ranking = (await game.admin('getDashboard')).ranking
  assert.equal(ranking.length, 5)
  assert.equal(new Set(ranking.map(row => row.participantNo)).size, 5)
  const [draw, duplicate] = await Promise.all([
    game.admin('getLottery', { ...match, count: 2 }),
    game.admin('getLottery', { ...match, count: 2 })
  ])
  assert.deepEqual(draw, duplicate)
  assert.deepEqual(draw.winners.map(row => row.participantNo).sort(), ranking.slice(3).map(row => row.participantNo).sort())
})

test('legacy in-progress rounds keep per-player answers and distinct public aliases', async t => {
  const game = harness(t)
  const match = { matchId: 'legacy-event', roundId: 'legacy-event' }
  const startTime = Date.now() - 2000
  await game.db.collection('matches').doc(match.matchId).set({ data: {
    bankId: 'default', duration: 10, phase: 'ongoing',
    startTime, deadline: startTime + 10_000, createdAt: new Date(startTime)
  } })
  const people = ['legacy-player-one', 'legacy-player-two']
  const [question] = questions(1)
  for (const [index, _openid] of people.entries()) {
    await game.db.collection('users').doc('legacy-prefix-' + index).set({
      data: { _openid, matchId: match.matchId, nickname: '同名' }
    })
    await game.db.collection('papers').doc('legacy-paper-' + index).set({
      data: {
        _openid, matchId: match.matchId, questionIds: ['legacy-question'],
        questions: [{ ...question, _id: 'legacy-question' }]
      }
    })
    await game.db.collection('answers').doc('legacy-answer-' + index).set({
      data: { _openid, matchId: match.matchId, questionId: 'legacy-question', correct: true, answer: 'B' }
    })
  }
  assert.equal((await game.quiz(people[0], 'getMyStatus')).match.roundId, match.roundId)
  assert.equal((await game.quiz(people[0], 'drawQuestions', match)).paper.answered[0], 'legacy-question')
  assert.equal((await game.quiz(people[0], 'submitPaper', match)).score, 1)
  const { revealAt } = (await game.admin('getDashboard')).match
  game.at(revealAt)
  assert.equal((await game.admin('revealRanking', match)).code, 0)
  const { ranking } = await game.screen()
  assert.equal(ranking.length, 2)
  assert.notEqual(ranking[0].participantNo, ranking[1].participantNo)
  assert.equal((await game.quiz(people[1], 'getMyStatus', match)).receipt.score, 1)
})


test('bank replacement preserves the last complete generation and keeps an earlier match pinned', async t => {
  const game = harness(t)
  await game.admin('importQuestions', { questions: questions(2) })
  const first = ids(await game.admin('createMatch', { duration: 10 }))
  await game.quiz('participant', 'register', { ...first, nickname: '测试' })
  await game.admin('startMatch', first)
  game.at((await game.admin('getDashboard')).match.revealAt)
  await game.admin('revealRanking', first)

  game.failNext('questions', 1)
  assert.equal((await game.admin('importQuestions', { questions: questions(26) })).code, 503)
  assert.equal((await game.admin('getQuestionCount')).count, 2)
  assert.equal((await game.db.collection('questions').where({ kind: 'question' }).count()).total, 2)

  assert.equal((await game.admin('importQuestions', { questions: questions(3) })).code, 0)
  assert.equal((await game.admin('getQuestionCount')).count, 3)
  const reset = ids(await game.admin('resetMatch', first))
  await game.admin('startMatch', reset)
  game.advance(5000)
  assert.equal((await game.quiz('participant', 'drawQuestions', reset)).paper.questions.length, 2)
  game.at((await game.admin('getDashboard')).match.revealAt)
  await game.admin('revealRanking', reset)
  const fresh = ids(await game.admin('createMatch', reset))
  await game.quiz('participant', 'register', { ...fresh, nickname: '测试' })
  await game.admin('startMatch', fresh)
  game.advance(5000)
  assert.equal((await game.quiz('participant', 'drawQuestions', fresh)).paper.questions.length, 3)
})

test('the lightweight dashboard requests counts without scanning participant or score lists', async t => {
  const game = harness(t)
  await game.admin('importQuestions', { questions: questions(1) })
  const match = ids(await game.admin('createMatch', { duration: 10 }))
  await game.quiz('participant', 'register', { ...match, nickname: '测试' })
  game.listReads.length = 0
  const summary = await game.admin('getDashboard', { includeDetails: false })
  assert.equal(summary.totalUsers, 1)
  assert.equal(summary.submittedCount, 0)
  assert(!Object.hasOwn(summary, 'participants'))
  assert(!Object.hasOwn(summary, 'ranking'))
  assert(!game.listReads.some(name => ['users', 'scores'].includes(name)))
  assert.equal((await game.admin('getDashboard')).participants.length, 1)
  assert(game.listReads.includes('users'))
})
