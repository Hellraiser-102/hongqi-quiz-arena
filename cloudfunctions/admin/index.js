const { createHash, randomInt, randomUUID } = require('node:crypto')
const cloud = require('wx-server-sdk')
const { createAuth, getPrincipal } = require('./auth')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database({ throwOnNotFound: false })
const auth = createAuth(db)

const currentId = 'arena-current-match'
const graceMs = 60_000
// CloudBase expires document transactions after 10 seconds. Give an in-flight submission time to settle.
const transactionDrainMs = 10_000
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/
const bankIdPattern = /^[a-zA-Z0-9_-]{1,48}$/
const questionBytesMax = 512 * 1024

exports.main = async (event = {}, context) => {
  const { type, password, token, matchId, roundId } = event || {}
  const principal = getPrincipal(context)
  if (type === 'login' || type === 'screenLogin') {
    return auth.login(type === 'login' ? 'admin' : 'screen', password, principal)
  }
  if (type === 'logout' || type === 'screenLogout') {
    return auth.logout(type === 'logout' ? 'admin' : 'screen', token, principal)
  }

  const role = type === 'getScreenState' ? 'screen' : 'admin'
  let signedIn
  try {
    signedIn = await auth.hasSession(role, token, principal)
  } catch {
    return fail('认证服务暂时不可用，请稍后重试', 503)
  }
  if (!signedIn) return fail('请重新登录', 401)

  switch (type) {
    case 'getScreenState':
    case 'getDashboard':
      return dashboard(await currentRound(), role, event.includeDetails !== false)

    case 'getQuestionCount': {
      const { filter } = await activeBank('default')
      const count = filter ? (await db.collection('questions').where(filter).count()).total : 0
      return { code: 0, count }
    }

    case 'importQuestions':
      return importQuestions(event.bankId ?? 'default', event.questions)

    case 'clearQuestions': {
      if (await bankIsInUse('default')) return fail('请先结束当前赛事')
      const { filter } = await activeBank('default')
      const cleared = filter ? (await db.collection('questions').where(filter).count()).total : 0
      await setActiveBank('default', null)
      return { code: 0, cleared }
    }

    case 'createMatch':
      return createMatch(event)
  }

  if (!validId(matchId) || !validId(roundId)) return fail('赛事已切换，请刷新后重试', 409)
  if (type === 'getStats' || type === 'exportScores') {
    const match = await readRound(roundId)
    if (!isExpectedRound(match, matchId, roundId)) return fail('未找到赛事', 404)
    if (type === 'getStats') return dashboard(match, role, event.includeDetails !== false)
    const { ranking } = await contestDetails(match, true)
    return { code: 0, rows: ranking.map(row => ({
      rank: row.rank, participantNo: row.participantNo, nickname: row.nickname, score: row.score,
      usedTime: row.usedTime == null ? '' : (row.usedTime / 1000).toFixed(2),
      submitTime: Number.isFinite(+new Date(row.submitTime)) ? new Date(row.submitTime).toISOString() : ''
    })) }
  }

  if (type === 'getLottery') return getLottery(matchId, roundId, event.count)
  if (type === 'revealRanking') return revealRanking(matchId, roundId)
  return changeCurrent(matchId, roundId, async (transaction, match) => {
    const now = Date.now()
    const phase = phaseAt(match, now)
    const ref = transaction.collection('matches').doc(match._id)
    switch (type) {
      case 'startMatch': {
        if (phase !== 'waiting') return fail('赛事已开始或已结束', 409)
        const startTime = now + 5000
        const deadline = startTime + match.duration * 1000
        await ref.update({ data: {
          phase: 'countdown', countdownStartTime: now, countdownEndTime: startTime,
          startTime, deadline, closeAt: deadline + graceMs
        } })
        return { code: 0, phase: 'countdown', countdownStartTime: now, countdownEndTime: startTime }
      }

      case 'confirmStart':
        return phase === 'ongoing'
          ? { code: 0, phase, startTime: match.startTime, deadline: match.deadline }
          : fail('当前赛事未在答题中', 409)

      case 'endMatch': {
        if (phase === 'submitted') return { code: 0, closeAt: closeAt(match) }
        if (!['countdown', 'ongoing'].includes(phase)) return fail('赛事未在答题中', 409)
        const deadline = Math.min(match.deadline, now)
        const submitUntil = deadline + graceMs
        await ref.update({ data: { phase: 'submitted', deadline, closeAt: submitUntil } })
        return { code: 0, closeAt: submitUntil }
      }

      case 'resetMatch': {
        if (!['waiting', 'ended', 'lottery'].includes(phase)) {
          return fail('请先结束收卷并公布排名', 409)
        }
        await ref.update({ data: {
          supersededAt: now, ...(phase === 'waiting' ? { phase: 'ended' } : {})
        } })
        return addRound(transaction, { ...match, matchId: actualMatchId(match), rosterId: match.rosterId ?? null })
      }

      default:
        return fail('未知操作类型', 400)
    }
  })
}

function fail(msg, code = 409) {
  return { code, msg }
}

function validId(value) {
  return typeof value === 'string' && idPattern.test(value) && value !== currentId
}

function phaseAt(match, now) {
  if (['countdown', 'ongoing'].includes(match.phase) && match.deadline && now >= match.deadline) return 'submitted'
  if (match.phase === 'countdown' && now >= match.startTime) return 'ongoing'
  return match.phase
}

function actualMatchId(match) {
  return match.matchId || match._id
}

function closeAt(match) {
  return match.closeAt ?? (match.deadline ? match.deadline + graceMs : null)
}

function revealAt(match) {
  const until = closeAt(match)
  return until === null ? null : until + transactionDrainMs
}

function isExpectedRound(match, matchId, roundId) {
  return !!match && actualMatchId(match) === matchId && match._id === roundId
}

async function readRound(id, database = db) {
  if (!validId(id)) return null
  return (await database.collection('matches').doc(id).get()).data || null
}

async function currentRound() {
  const { data: pointer } = await db.collection('matches').doc(currentId).get()
  if (pointer) return readRound(pointer.roundId)
  const { data } = await db.collection('matches').where({ createdAt: db.command.exists(true) })
    .orderBy('createdAt', 'desc').limit(1).get()
  return data[0] || null
}

async function transactionalCurrent(transaction, prior) {
  const { data: pointer } = await transaction.collection('matches').doc(currentId).get()
  return readRound(pointer?.roundId ?? prior?._id, transaction)
}

async function changeCurrent(matchId, roundId, change) {
  const prior = await currentRound()
  return db.runTransaction(async transaction => {
    const match = await transactionalCurrent(transaction, prior)
    if (!isExpectedRound(match, matchId, roundId)) return fail('赛事已切换，请刷新后重试', 409)
    return change(transaction, match)
  })
}

async function createMatch(event) {
  const { matchId, roundId, bankId = 'default', duration = 120 } = event
  if (typeof bankId !== 'string' || !bankIdPattern.test(bankId)) return fail('题库标识不合法', 400)
  if (!Number.isInteger(duration) || duration < 10 || duration > 3600) return fail('答题时间须为 10 至 3600 秒', 400)
  const bank = await activeBank(bankId)
  if (!bank.filter || !(await db.collection('questions').where(bank.filter).limit(1).get()).data.length) {
    return fail('请先导入该题库')
  }
  const prior = await currentRound()
  const newMatchId = randomUUID()
  return db.runTransaction(async transaction => {
    const match = await transactionalCurrent(transaction, prior)
    if (match && (!isExpectedRound(match, matchId, roundId) || !['ended', 'lottery'].includes(phaseAt(match, Date.now())))) {
      return fail('请先结束当前赛事，或刷新后重试')
    }
    if (!match && (matchId !== undefined || roundId !== undefined)) return fail('赛事已切换，请刷新后重试')
    const { data: marker } = await transaction.collection('questions').doc(bankMarkerId(bankId)).get()
    if (bank.marker !== !!marker || (marker && marker.importId !== bank.importId)) return fail('题库已切换，请重新创建赛事')
    if (match) await transaction.collection('matches').doc(match._id).update({ data: { supersededAt: Date.now() } })
    return addRound(transaction, { bankId, questionImportId: bank.importId, duration, matchId: newMatchId })
  })
}

async function addRound(transaction, { bankId, questionImportId = null, duration, matchId, rosterId, lotteryCount = 10 }) {
  const roundId = randomUUID()
  await transaction.collection('matches').doc(roundId).set({ data: {
    matchId, roundId, rosterId: rosterId === undefined ? roundId : rosterId,
    bankId, questionImportId, duration, phase: 'waiting',
    startTime: null, deadline: null, closeAt: null, countdownStartTime: null, countdownEndTime: null,
    lotteryCount, lotteryResult: [], createdAt: db.serverDate()
  } })
  await transaction.collection('matches').doc(currentId).set({ data: { roundId } })
  return { code: 0, matchId, roundId }
}

async function bankIsInUse(bankId) {
  const match = await currentRound()
  return match?.bankId === bankId && ['waiting', 'countdown', 'ongoing'].includes(phaseAt(match, Date.now()))
}

function bankMarkerId(bankId) {
  return `hongqi-bank-${bankId}`
}

async function activeBank(bankId) {
  const { data: marker } = await db.collection('questions').doc(bankMarkerId(bankId)).get()
  if (!marker) return { marker: false, importId: null, filter: { bankId, kind: db.command.exists(false) } }
  const { importId } = marker
  return { marker: true, importId, filter: importId ? { bankId, importId, kind: 'question' } : null }
}

async function setActiveBank(bankId, importId) {
  await db.collection('questions').doc(bankMarkerId(bankId)).set({
    data: { bankId, importId, kind: 'question-bank', updatedAt: db.serverDate() }
  })
}

async function importQuestions(bankId, questions) {
  if (typeof bankId !== 'string' || !bankIdPattern.test(bankId)) return fail('题库标识不合法', 400)
  if (!Array.isArray(questions) || !questions.length || questions.length > 500) {
    return fail('每次可导入 1 至 500 道题', 400)
  }
  const columns = ['question', 'A', 'B', 'C', 'D']
  const data = []
  for (const [index, row] of questions.entries()) {
    if (!row || !columns.every(key => typeof row[key] === 'string' && row[key].trim().length > 0 && row[key].length <= 2000)
      || typeof row.answer !== 'string' || !/^[ABCD]$/i.test(row.answer.trim())) {
      return fail(`第 ${index + 1} 道题内容不完整，答案应为 A/B/C/D`, 400)
    }
    data.push({
      bankId, createdAt: db.serverDate(),
      ...Object.fromEntries(columns.map(key => [key, row[key].trim()])),
      answer: row.answer.trim().toUpperCase()
    })
  }
  const payload = data.map(({ bankId, createdAt, ...question }) => question)
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > questionBytesMax) {
    return fail('题目内容超过 512 KiB，请缩减题目数量或文字长度后重新导入', 400)
  }
  if (await bankIsInUse(bankId)) return fail('请先结束正在使用该题库的赛事')

  const questionsCollection = db.collection('questions')
  const importId = randomUUID()
  try {
    for (let offset = 0; offset < data.length; offset += 25) {
      await questionsCollection.add({
        data: data.slice(offset, offset + 25).map(row => ({ ...row, importId, kind: 'question' }))
      })
    }
  } catch {
    await questionsCollection.where({ bankId, importId }).remove()
    return fail('题库写入失败，已保留上次题库', 503)
  }
  await setActiveBank(bankId, importId)
  return { code: 0, imported: data.length }
}

function filters(match) {
  const matchId = actualMatchId(match)
  return {
    users: { matchId, roundId: match.rosterId ?? db.command.exists(false) },
    scores: { matchId, roundId: match.roundId ?? db.command.exists(false) }
  }
}

async function listAll(name, filter, fields) {
  const pageSize = 100
  const rows = []
  let cursor
  for (;;) {
    let query = db.collection(name).where(cursor ? { ...filter, _id: db.command.gt(cursor) } : filter)
    if (fields) query = query.field(fields)
    const page = await query.orderBy('_id', 'asc').limit(pageSize).get()
    rows.push(...page.data)
    if (page.data.length < pageSize) return rows
    cursor = page.data[page.data.length - 1]._id
  }
}

function participantNo(id) {
  return id ? createHash('sha256').update(id).digest('hex').slice(0, 12).toUpperCase() : ''
}

function publicProfile(user = {}) {
  return {
    nickname: user.nickname || '', avatarUrl: '',
    participantNo: user.participantNo || participantNo(user._id || user.participantId)
  }
}

function compareScores(a, b) {
  return b.score - a.score || a.usedTime - b.usedTime || +new Date(a.submitTime) - +new Date(b.submitTime)
    || (a._id < b._id ? -1 : Number(a._id > b._id))
}

async function contestDetails(match, showRanking) {
  const filter = filters(match)
  const [users, scores] = await Promise.all([
    listAll('users', filter.users, { _id: true, _openid: true, nickname: true }),
    listAll('scores', filter.scores, showRanking ? undefined : { _id: true, _openid: true })
  ])
  if (showRanking) scores.sort(compareScores)
  const usersByOpenId = new Map()
  for (const user of users) {
    if (!usersByOpenId.has(user._openid)) usersByOpenId.set(user._openid, user)
  }
  const submitted = new Set()
  const bestScores = scores.filter(score => {
    if (submitted.has(score._openid) || !usersByOpenId.has(score._openid)) return false
    submitted.add(score._openid)
    return true
  })
  const participants = [...usersByOpenId.values()].map(user => ({
    ...publicProfile(user), submitted: submitted.has(user._openid)
  }))
  const ranking = showRanking ? bestScores.map((score, index) => ({
    ...publicProfile(usersByOpenId.get(score._openid)),
    rank: index + 1, score: score.score, usedTime: score.usedTime, submitTime: score.submitTime
  })) : []
  return { participants, ranking, bestScores, usersByOpenId, totalUsers: usersByOpenId.size, submittedCount: submitted.size }
}

function podiumOf(ranking) {
  return ranking.slice(0, 3).map(({ nickname, participantNo, rank, score, usedTime }) => ({
    nickname, participantNo, rank, score, usedTime
  }))
}

async function dashboard(match, role, includeDetails) {
  const serverTime = Date.now()
  if (!match) return { code: 0, serverTime, match: null, totalUsers: 0, submittedCount: 0, participants: [], ranking: [] }
  const phase = phaseAt(match, serverTime)
  const { bankId, duration, startTime, deadline, countdownStartTime, countdownEndTime, lotteryCount } = match
  const visibleMatch = {
    _id: actualMatchId(match), roundId: match._id, phase, bankId, duration, startTime, deadline,
    countdownStartTime, countdownEndTime, closeAt: closeAt(match), revealAt: revealAt(match), lotteryCount,
    lotteryResult: phase === 'lottery' && Array.isArray(match.lotteryResult) ? match.lotteryResult.map(publicProfile) : []
  }
  const response = { code: 0, serverTime, match: visibleMatch }
  const screenFinal = role === 'screen' && ['ended', 'lottery'].includes(phase)
  if (screenFinal && match.resultsSummary) {
    const { totalUsers, submittedCount, podium } = match.resultsSummary
    return {
      ...response, totalUsers, submittedCount,
      ...(includeDetails ? { participants: [], ranking: phase === 'ended' ? podium : [] } : {})
    }
  }
  if (!includeDetails) {
    const filter = filters(match)
    const [users, scores] = await Promise.all([
      db.collection('users').where(filter.users).count(), db.collection('scores').where(filter.scores).count()
    ])
    return { ...response, totalUsers: users.total, submittedCount: scores.total }
  }
  const { totalUsers, submittedCount, participants, ranking } = await contestDetails(
    match, role === 'admin' || phase === 'ended'
  )
  return screenFinal
    ? { ...response, totalUsers, submittedCount, participants: [], ranking: podiumOf(ranking) }
    : { ...response, totalUsers, submittedCount, participants, ranking }
}

async function revealRanking(matchId, roundId) {
  const match = await currentRound()
  if (!isExpectedRound(match, matchId, roundId)) return fail('赛事已切换，请刷新后重试')
  if (['ended', 'lottery'].includes(match.phase)) return { code: 0 }
  if (phaseAt(match, Date.now()) !== 'submitted' || Date.now() < revealAt(match)) {
    return fail('收卷仍在进行，请稍后公布排名')
  }
  await settleOfflinePapers(match)
  const { totalUsers, submittedCount, ranking } = await contestDetails(match, true)
  const resultsSummary = { totalUsers, submittedCount, podium: podiumOf(ranking) }
  return changeCurrent(matchId, roundId, async (transaction, latest) => {
    if (['ended', 'lottery'].includes(latest.phase)) return { code: 0 }
    if (phaseAt(latest, Date.now()) !== 'submitted' || Date.now() < revealAt(latest)) {
      return fail('收卷仍在进行，请稍后公布排名')
    }
    await transaction.collection('matches').doc(roundId).update({
      data: { phase: 'ended', revealedAt: Date.now(), resultsSummary }
    })
    return { code: 0 }
  })
}

async function settleOfflinePapers(match) {
  const scope = filters(match).scores
  const [papers, existing] = await Promise.all([
    listAll('papers', { ...scope, receipt: db.command.exists(false) }, {
      _id: true, _openid: true, questionIds: true, answers: true
    }),
    match.roundId ? [] : listAll('scores', scope, { _id: true, _openid: true })
  ])
  const settled = new Set(existing.map(entry => entry._openid))
  // A transaction started before closeAt has drained by revealAt. These deterministic writes
  // can be retried after partial progress without changing a manual or automatic receipt.
  for (let offset = 0; offset < papers.length; offset += 10) {
    await Promise.all(papers.slice(offset, offset + 10).map(async paper => {
      const { _openid } = paper
      if (settled.has(_openid)) return
      settled.add(_openid)
      const answers = paper.answers || (await listAll('answers', { ...scope, _openid }))
      const questionIds = new Set(paper.questionIds)
      const accepted = answers.filter(answer => questionIds.has(answer.questionId))
      if (!accepted.length) return
      const matchId = actualMatchId(match)
      const roundId = match.roundId ?? null
      const id = createHash('sha256').update(JSON.stringify(['scores', _openid, matchId, roundId])).digest('hex').slice(0, 32)
      await db.collection('scores').doc(id).set({ data: {
        _openid, matchId, ...(roundId ? { roundId } : {}),
        score: new Set(accepted.filter(answer => answer.correct).map(answer => answer.questionId)).size,
        total: questionIds.size, usedTime: Math.max(0, match.deadline - match.startTime),
        submitTime: closeAt(match), autoSubmitted: true
      } })
    }))
  }
}

async function getLottery(matchId, roundId, count) {
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 100)) {
    return fail('抽奖人数须为 1 至 100', 400)
  }
  const match = await currentRound()
  if (!isExpectedRound(match, matchId, roundId)) return fail('赛事已切换，请刷新后重试')
  if (match.phase === 'lottery') return { code: 0, winners: (match.lotteryResult || []).map(publicProfile) }
  if (match.phase !== 'ended') return fail('请先公布排名')
  const { bestScores, usersByOpenId } = await contestDetails(match, true)
  const pool = bestScores.slice(3).map(score => usersByOpenId.get(score._openid))
  if (!pool.length) return fail('没有符合条件的参与者')
  for (let index = pool.length - 1; index > 0; index--) {
    const next = randomInt(index + 1)
    ;[pool[index], pool[next]] = [pool[next], pool[index]]
  }
  const lotteryCount = count ?? match.lotteryCount ?? 10
  const selected = pool.slice(0, lotteryCount).map(user => ({ ...publicProfile(user), participantId: user._id }))
  return changeCurrent(matchId, roundId, async (transaction, latest) => {
    if (latest.phase === 'lottery') return { code: 0, winners: (latest.lotteryResult || []).map(publicProfile) }
    if (latest.phase !== 'ended') return fail('请先公布排名')
    await transaction.collection('matches').doc(roundId).update({
      data: { phase: 'lottery', lotteryCount, lotteryResult: selected }
    })
    return { code: 0, winners: selected.map(publicProfile) }
  })
}
