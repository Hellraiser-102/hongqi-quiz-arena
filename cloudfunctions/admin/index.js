const { randomInt, randomUUID } = require('node:crypto')
const cloud = require('wx-server-sdk')
const { login, hasSession } = require('./auth')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const activePhases = ['waiting', 'countdown', 'ongoing']
const bankIdPattern = /^[a-zA-Z0-9_-]{1,48}$/

exports.main = async (event = {}) => {
  const { type, password, token, matchId } = event
  if (type === 'login') return login('admin', password)
  if (type === 'screenLogin') return login('screen', password)

  const role = type === 'getScreenState' ? 'screen' : 'admin'
  if (!hasSession(role, token)) {
    return { code: 401, msg: '请重新登录' }
  }

  switch (type) {
    case 'getScreenState':
    case 'getDashboard':
      return getDashboard()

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

    case 'createMatch': {
      const bankId = event.bankId ?? 'default'
      const duration = event.duration ?? 120
      if (typeof bankId !== 'string' || !bankIdPattern.test(bankId)) return fail('题库标识不合法')
      if (!Number.isInteger(duration) || duration < 10 || duration > 3600) {
        return fail('答题时间须为 10 至 3600 秒')
      }
      const { filter, importId: questionImportId } = await activeBank(bankId)
      if (!filter || !(await db.collection('questions').where(filter).limit(1).get()).data.length) {
        return fail('请先导入该题库')
      }
      await db.collection('matches').where({ phase: db.command.in(['waiting', 'countdown', 'ongoing', 'submitted', 'lottery']) })
        .update({ data: { phase: 'ended' } })
      const result = await db.collection('matches').add({
        data: {
          bankId, questionImportId, duration, phase: 'waiting',
          startTime: null, deadline: null,
          countdownStartTime: null, countdownEndTime: null,
          lotteryCount: 10, lotteryResult: [], createdAt: db.serverDate()
        }
      })
      return { code: 0, matchId: result._id }
    }
  }

  const match = await findMatch(matchId)
  if (!match) return fail('未找到赛事')

  switch (type) {
    case 'startMatch': {
      if (match.phase !== 'waiting') return fail('赛事已开始或已结束')
      const countdownStartTime = Date.now()
      const countdownEndTime = countdownStartTime + 5000
      const startTime = countdownEndTime
      const deadline = startTime + match.duration * 1000
      const result = await db.collection('matches').where({ _id: matchId, phase: 'waiting' })
        .update({ data: { phase: 'countdown', countdownStartTime, countdownEndTime, startTime, deadline } })
      return result.stats.updated
        ? { code: 0, phase: 'countdown', countdownStartTime, countdownEndTime }
        : fail('赛事状态已改变')
    }

    case 'confirmStart': {
      if (match.phase === 'ongoing') {
        return { code: 0, phase: 'ongoing', startTime: match.startTime, deadline: match.deadline }
      }
      if (match.phase !== 'countdown' || Date.now() < match.countdownEndTime) {
        return fail('倒计时尚未完成')
      }
      const startTime = match.startTime || match.countdownEndTime
      const deadline = match.deadline || startTime + match.duration * 1000
      const result = await db.collection('matches').where({ _id: matchId, phase: 'countdown' })
        .update({ data: { phase: 'ongoing', startTime, deadline } })
      return result.stats.updated ? { code: 0, phase: 'ongoing', startTime, deadline } : fail('赛事状态已改变')
    }

    case 'endMatch':
      return updateMatch(matchId, { phase: 'submitted', deadline: Math.min(match.deadline || Date.now(), Date.now()) }, ['countdown', 'ongoing'])

    case 'revealRanking':
      return updateMatch(matchId, { phase: 'ended' }, ['submitted'])

    case 'resetMatch': {
      if (['countdown', 'ongoing'].includes(match.phase) && Date.now() < match.deadline) {
        return fail('请先结束正在进行的赛事')
      }
      await Promise.all(['papers', 'answers', 'scores'].map(name => db.collection(name).where({ matchId }).remove()))
      await updateMatch(matchId, {
        phase: 'waiting', startTime: null, deadline: null,
        countdownStartTime: null, countdownEndTime: null, lotteryResult: []
      })
      return { code: 0 }
    }

    case 'getStats':
      return getDashboard(match)

    case 'getLottery':
      return getLottery(match)

    case 'setLotteryCount': {
      if (!Number.isInteger(event.count) || event.count < 1 || event.count > 100) {
        return fail('抽奖人数须为 1 至 100')
      }
      return updateMatch(matchId, { lotteryCount: event.count })
    }

    case 'exportScores': {
      const { ranking } = await getDashboard(match)
      const rows = ranking.map(row => ({
        rank: row.rank,
        nickname: row.nickname,
        score: row.score,
        usedTime: row.usedTime == null ? '' : (row.usedTime / 1000).toFixed(2),
        submitTime: Number.isFinite(+new Date(row.submitTime)) ? new Date(row.submitTime).toISOString() : ''
      }))
      return { code: 0, rows }
    }

    default:
      return fail('未知操作类型')
  }
}

function fail(msg) {
  return { code: 1, msg }
}

async function findMatch(matchId) {
  if (typeof matchId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(matchId)) return null
  const result = await db.collection('matches').where({ _id: matchId }).limit(1).get()
  return result.data[0] || null
}

async function updateMatch(matchId, data, phases) {
  if (phases) {
    const result = await db.collection('matches').where({ _id: matchId, phase: db.command.in(phases) }).update({ data })
    return result.stats.updated ? { code: 0 } : fail('赛事状态不允许执行此操作')
  }
  await db.collection('matches').doc(matchId).update({ data })
  return { code: 0 }
}

async function bankIsInUse(bankId) {
  const filter = { bankId, phase: db.command.in(activePhases) }
  const { data } = await db.collection('matches').where(filter).limit(1).get()
  return data.length > 0
}

function bankMarkerId(bankId) {
  return `hongqi-bank-${bankId}`
}

async function activeBank(bankId) {
  const { data } = await db.collection('questions').where({ _id: bankMarkerId(bankId) }).limit(1).get()
  const marker = data[0]
  if (!marker) {
    return { importId: null, filter: { bankId, kind: db.command.exists(false) } }
  }
  if (!marker.importId) return { importId: null, filter: null }
  return { importId: marker.importId, filter: { bankId, importId: marker.importId, kind: 'question' } }
}

async function setActiveBank(bankId, importId) {
  await db.collection('questions').doc(bankMarkerId(bankId)).set({
    data: { bankId, importId, kind: 'question-bank', updatedAt: db.serverDate() }
  })
}

async function importQuestions(bankId, questions) {
  if (typeof bankId !== 'string' || !bankIdPattern.test(bankId)) return fail('题库标识不合法')
  if (!Array.isArray(questions) || !questions.length || questions.length > 1000) {
    return fail('每次可导入 1 至 1000 道题')
  }
  const columns = ['question', 'A', 'B', 'C', 'D']
  const data = []
  for (const [index, row] of questions.entries()) {
    if (!row || !columns.every(key => typeof row[key] === 'string' && row[key].trim().length > 0 && row[key].length <= 2000)
      || typeof row.answer !== 'string' || !/^[ABCD]$/i.test(row.answer.trim())) {
      return fail(`第 ${index + 1} 道题内容不完整，答案应为 A/B/C/D`)
    }
    data.push({
      bankId, createdAt: db.serverDate(),
      ...Object.fromEntries(columns.map(key => [key, row[key].trim()])),
      answer: row.answer.trim().toUpperCase()
    })
  }
  if (await bankIsInUse(bankId)) return fail('请先结束正在使用该题库的赛事')

  const questionsCollection = db.collection('questions')
  const importId = randomUUID()
  try {
    for (let offset = 0; offset < data.length; offset += 25) {
      const results = await Promise.allSettled(data.slice(offset, offset + 25).map(row =>
        questionsCollection.add({ data: { ...row, importId, kind: 'question' } })
      ))
      if (results.some(result => result.status === 'rejected')) throw new Error('写入题目失败')
    }
  } catch {
    await questionsCollection.where({ bankId, importId }).remove()
    return fail('题库写入失败，已尝试保留上次题库')
  }
  // 完整写入后只切换索引文档。当前和历史赛事继续引用各自的题库批次。
  await setActiveBank(bankId, importId)
  return { code: 0, imported: data.length }
}

async function listAll(name, filter) {
  const pageSize = 100
  const rows = []
  for (let offset = 0; ; offset += pageSize) {
    const page = await db.collection(name).where(filter).orderBy('_id', 'asc').skip(offset).limit(pageSize).get()
    rows.push(...page.data)
    if (page.data.length < pageSize) return rows
  }
}

function publicProfile(user = {}) {
  return { nickname: user.nickname || '', avatarUrl: '' }
}

async function getDashboard(match) {
  const serverTime = Date.now()
  if (!match) {
    const result = await db.collection('matches').orderBy('createdAt', 'desc').limit(1).get()
    match = result.data[0]
  }
  if (!match) return { code: 0, serverTime, match: null, totalUsers: 0, submittedCount: 0, participants: [], ranking: [] }

  const matchId = match._id
  const [users, scores] = await Promise.all([listAll('users', { matchId }), listAll('scores', { matchId })])
  scores.sort((a, b) => b.score - a.score || a.usedTime - b.usedTime || a.submitTime - b.submitTime)
  const submitted = new Set()
  const bestScores = scores.filter(score => {
    if (submitted.has(score._openid)) return false
    submitted.add(score._openid)
    return true
  })
  const usersByOpenId = new Map(users.map(user => [user._openid, user]))
  const { phase, bankId, duration, startTime, deadline, countdownStartTime, countdownEndTime, lotteryCount } = match
  const pendingStartConfirmation = phase === 'countdown' && countdownEndTime <= serverTime
  const displayPhase = pendingStartConfirmation ? 'ongoing' : phase
  const publicMatch = {
    _id: matchId, phase: displayPhase, bankId, duration, startTime, deadline,
    countdownStartTime, countdownEndTime, lotteryCount, pendingStartConfirmation,
    lotteryResult: Array.isArray(match.lotteryResult) ? match.lotteryResult.map(publicProfile) : []
  }
  const participants = users.map(user => ({ ...publicProfile(user), submitted: submitted.has(user._openid) }))
  const ranking = bestScores.map((score, index) => ({
    ...publicProfile(usersByOpenId.get(score._openid)),
    rank: index + 1,
    score: score.score,
    usedTime: score.usedTime,
    submitTime: score.submitTime
  }))

  return { code: 0, serverTime, match: publicMatch, totalUsers: users.length, submittedCount: bestScores.length, participants, ranking }
}

async function getLottery(match) {
  if (match.phase === 'lottery') return { code: 0, winners: match.lotteryResult.map(publicProfile) }
  if (match.phase !== 'ended') return fail('请先公布排名')
  const matchId = match._id
  const [scores, users] = await Promise.all([listAll('scores', { matchId }), listAll('users', { matchId })])
  scores.sort((a, b) => b.score - a.score || a.usedTime - b.usedTime || a.submitTime - b.submitTime)
  const participantIds = [...new Set(scores.map(score => score._openid))]
  const eligible = new Set(participantIds.slice(3))
  const pool = users.filter(user => eligible.has(user._openid))
  if (!pool.length) return fail('没有符合条件的参与者')
  for (let index = pool.length - 1; index > 0; index--) {
    const next = randomInt(index + 1)
    ;[pool[index], pool[next]] = [pool[next], pool[index]]
  }
  const winners = pool.slice(0, match.lotteryCount).map(publicProfile)
  const result = await updateMatch(matchId, { phase: 'lottery', lotteryResult: winners }, ['ended'])
  return result.code === 0 ? { code: 0, winners } : result
}
