const { createHash } = require('node:crypto')
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database({ throwOnNotFound: false })

const currentId = 'arena-current-match'
const legacyGraceMs = 60_000
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/
const writes = new Set(['register', 'drawQuestions', 'submitAnswer', 'submitPaper'])

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return fail(401, '请从微信小程序登录后重试')
  const { type, matchId, roundId } = event || {}
  if (!writes.has(type) && type !== 'getMyStatus' && type !== 'getWaiting') return fail(400, '未知操作类型')
  const pinned = matchId !== undefined || roundId !== undefined
  if ((pinned || writes.has(type)) && (!validId(matchId) || !validId(roundId))) {
    return fail(409, '赛事已切换，请重新进入', 'stale-round')
  }

  const historicalRead = (type === 'getMyStatus' && pinned) || type === 'submitPaper'
  const match = historicalRead ? await readRound(roundId) : await currentRound()
  if (!match) {
    return pinned ? fail(409, '赛事已切换，请重新进入', 'stale-round')
      : { code: 0, match: null, serverTime: Date.now(), registered: false, paperExists: false, receipt: null }
  }
  const scope = matchScope(match)
  if (pinned && (matchId !== scope.matchId || roundId !== scope.roundId)) {
    return fail(409, '赛事已切换，请重新进入', 'stale-round')
  }
  const key = { _openid: OPENID, matchId: scope.matchId, roundId: match.roundId ?? null }
  const rosterKey = { ...key, roundId: scope.rosterId }

  switch (type) {
    case 'getMyStatus': {
      const now = Date.now()
      const status = { code: 0, match: publicMatch(match, now), serverTime: now }
      if (event.lightweight) return status
      const [user, paper, score] = await Promise.all([
        readParticipant('users', rosterKey), readParticipant('papers', key), readParticipant('scores', key)
      ])
      return { ...status, registered: !!user, paperExists: !!paper, receipt: receiptOf(paper, score) }
    }

    case 'getWaiting': {
      const roundFilter = filterFor({ matchId: scope.matchId, roundId: scope.rosterId })
      const [user, count] = await Promise.all([
        readParticipant('users', rosterKey),
        event.includeUserCount === false ? null : db.collection('users').where(roundFilter).count()
      ])
      const now = Date.now()
      const result = { code: 0, match: publicMatch(match, now), registered: !!user, serverTime: now }
      if (count) result.userCount = count.total
      return result
    }

    case 'register': {
      if (await readParticipant('users', rosterKey)) return { code: 0, msg: '登记成功' }
      if (!registrationOpen(match, Date.now())) return fail(410, '本场赛事已停止登记', 'registration-closed')
      const nickname = typeof event.nickname === 'string' ? event.nickname.trim() : ''
      if (!nickname || nickname.length > 30) {
        return fail(400, '昵称长度须为 1 至 30 个字符')
      }
      await addOnce('users', rosterKey, { nickname, registeredAt: db.serverDate() })
      return { code: 0, msg: '登记成功' }
    }

    case 'drawQuestions': {
      if (!await readParticipant('users', rosterKey)) return fail(409, '请先登记', 'registration-required')
      const savedPaper = await readParticipant('papers', key)
      if (savedPaper) return { code: 0, paper: publicPaper(savedPaper, await savedAnswers(savedPaper, key)) }
      if (phaseAt(match, Date.now()) !== 'ongoing') return fail(410, '赛事未开始或作答时间已结束', 'answer-closed')
      const questions = await drawQuestions(match)
      if (!questions.length) return fail(409, '题库为空，请联系主持人')
      const fresh = await currentRound()
      if (!fresh || fresh._id !== roundId) return fail(409, '赛事已切换，请重新进入', 'stale-round')
      if (phaseAt(fresh, Date.now()) !== 'ongoing') return fail(410, '本场作答时间已结束', 'answer-closed')
      const paper = await addOnce('papers', key, {
        questionIds: questions.map(question => question._id),
        questions, answers: [], drawnAt: db.serverDate()
      })
      return { code: 0, paper: publicPaper(paper, await savedAnswers(paper, key)) }
    }

    case 'submitAnswer': {
      if (typeof event.answer !== 'string' || !/^[ABCD]$/.test(event.answer)) return fail(400, '请选择有效答案')
      const paper = await readParticipant('papers', key)
      if (!paper) return fail(409, '没有找到该试卷', 'paper-missing')
      const [prior, legacyScore] = await Promise.all([
        savedAnswers(paper, key), key.roundId === null ? readParticipant('scores', key) : null
      ])
      return db.runTransaction(async transaction => {
        const paperRef = transaction.collection('papers').doc(paper._id)
        const { data: current } = await paperRef.get()
        if (!current) return fail(409, '没有找到该试卷', 'paper-missing')
        const answers = current.answers || prior
        const old = answers.find(answer => answer.questionId === event.questionId)
        if (old) return { code: 0, answer: old.answer }
        if (current.receipt || legacyScore) return fail(410, '试卷已提交', 'paper-submitted')
        const latest = await readRound(roundId, transaction)
        if (!latest || phaseAt(latest, Date.now()) !== 'ongoing') {
          return fail(410, '本场作答时间已结束', 'answer-closed')
        }
        const question = current.questions.find(item => item._id === event.questionId)
        if (!question) return fail(400, '题目不属于该试卷')
        const saved = {
          questionId: question._id,
          answer: event.answer,
          correct: question.answer === event.answer,
          submittedAt: Date.now()
        }
        await paperRef.update({ data: { answers: [...answers, saved] } })
        await transaction.collection('answers').doc(idFor('answers', key, question._id))
          .set({ data: { ...documentKey(key), ...saved } })
        return { code: 0, answer: saved.answer }
      })
    }

    case 'submitPaper': {
      const [paper, score, active] = await Promise.all([
        readParticipant('papers', key), readParticipant('scores', key), currentRound()
      ])
      const existing = receiptOf(paper, score)
      if (existing) return { code: 0, ...existing }
      if (!active || active._id !== roundId) return fail(409, '赛事已切换，请重新进入', 'stale-round')
      if (!paper) return fail(409, '没有找到该试卷', 'paper-missing')
      const prior = await savedAnswers(paper, key)
      return db.runTransaction(async transaction => {
        const paperRef = transaction.collection('papers').doc(paper._id)
        const { data: current } = await paperRef.get()
        if (!current) return fail(409, '没有找到该试卷', 'paper-missing')
        if (current.receipt) return { code: 0, ...current.receipt }
        const latest = await readRound(roundId, transaction)
        const now = Date.now()
        const phase = latest && phaseAt(latest, now)
        const answers = current.answers || prior
        if (!['ongoing', 'submitted'].includes(phase) || now >= receiveUntil(latest)) {
          if (phase === 'submitted' && answers.length) {
            return fail(409, '已保存的答案正等待结算，公布后可查看成绩', 'awaiting-settlement')
          }
          return fail(410, '本场已停止收卷', 'submission-closed')
        }
        const receipt = {
          score: answers.filter(answer => answer.correct).length,
          total: current.questions.length,
          usedTime: Math.max(0, Math.min(now, latest.deadline) - latest.startTime),
          submitTime: now
        }
        await paperRef.update({ data: { answers, receipt } })
        await transaction.collection('scores').doc(idFor('scores', key)).set({ data: { ...documentKey(key), ...receipt } })
        return { code: 0, ...receipt }
      })
    }
  }
}

function validId(value) {
  return typeof value === 'string' && idPattern.test(value)
}

function fail(code, msg, reason) {
  return reason ? { code, msg, reason } : { code, msg }
}

async function readRound(id, database = db) {
  if (!validId(id) || id === currentId) return null
  return (await database.collection('matches').doc(id).get()).data || null
}

async function currentRound() {
  const { data: pointer } = await db.collection('matches').doc(currentId).get()
  if (pointer) return readRound(pointer.roundId)
  const { data } = await db.collection('matches').where({ createdAt: db.command.exists(true) })
    .orderBy('createdAt', 'desc').limit(1).get()
  return data[0] || null
}

function matchScope(match) {
  return {
    matchId: match.matchId || match._id,
    roundId: match._id,
    rosterId: match.rosterId === undefined ? null : match.rosterId
  }
}

function phaseAt(match, now) {
  if (['countdown', 'ongoing'].includes(match.phase) && match.deadline && now >= match.deadline) return 'submitted'
  if (match.phase === 'countdown' && now >= match.startTime) return 'ongoing'
  return match.phase
}

function registrationOpen(match, now) {
  return ['waiting', 'countdown'].includes(phaseAt(match, now))
}

function receiveUntil(match) {
  return match.closeAt ?? (match.deadline ? match.deadline + legacyGraceMs : null)
}

function publicMatch(match, now) {
  const { matchId, roundId } = matchScope(match)
  return {
    _id: matchId, roundId, phase: phaseAt(match, now),
    startTime: match.startTime, deadline: match.deadline, closeAt: receiveUntil(match),
    countdownEndTime: match.countdownEndTime
  }
}

function filterFor(key) {
  return key.roundId === null ? { ...key, roundId: db.command.exists(false) } : key
}

function documentKey(key) {
  if (key.roundId !== null) return key
  const { roundId, ...legacy } = key
  return legacy
}

function idFor(name, key, questionId) {
  const scope = [name, key._openid, key.matchId, key.roundId]
  if (questionId !== undefined) scope.push(questionId)
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0, 32)
}

async function readParticipant(name, key) {
  const { data: doc } = await db.collection(name).doc(idFor(name, key)).get()
  if (doc) return doc
  if (key.roundId !== null && key.roundId !== key.matchId) return null
  const { data } = await db.collection(name).where(filterFor({ ...key, roundId: null })).limit(1).get()
  return data[0] || null
}

async function addOnce(name, key, fields) {
  const id = idFor(name, key)
  const existing = await readParticipant(name, key)
  if (existing) return existing
  const data = { _id: id, ...documentKey(key), ...fields }
  try {
    await db.collection(name).add({ data })
    return data
  } catch (error) {
    const { data: saved } = await db.collection(name).doc(id).get()
    if (saved) return saved
    throw error
  }
}

async function savedAnswers(paper, key) {
  if (paper.answers) return paper.answers
  const { data } = await db.collection('answers').where(filterFor({ ...key, roundId: null })).limit(100).get()
  const questionsById = new Map(paper.questions.map(question => [question._id, question]))
  const answers = new Map()
  for (const { questionId, answer, submittedAt } of data) {
    const question = questionsById.get(questionId)
    if (question && !answers.has(questionId)) {
      answers.set(questionId, { questionId, answer, correct: question.answer === answer, submittedAt })
    }
  }
  return [...answers.values()]
}

function receiptOf(paper, score) {
  if (paper?.receipt) return paper.receipt
  if (!score) return null
  return {
    score: score.score, total: score.total ?? paper?.questions.length ?? 0,
    usedTime: score.usedTime, submitTime: score.submitTime, ...(score.autoSubmitted ? { autoSubmitted: true } : {})
  }
}

function publicPaper(paper, answers) {
  const questions = paper.questions.map(({ _id, question, A, B, C, D }) => ({ _id, question, A, B, C, D }))
  return {
    _id: paper._id, questions, answered: answers.map(answer => answer.questionId),
    savedAnswers: answers.map(({ questionId, answer }) => ({ questionId, answer }))
  }
}

async function drawQuestions({ bankId, questionImportId }) {
  const filter = questionImportId
    ? { bankId, importId: questionImportId, kind: 'question' }
    : { bankId, kind: db.command.exists(false) }
  const { list } = await db.collection('questions').aggregate().match(filter).sample({ size: 10 })
    .project({ _id: 1, question: 1, A: 1, B: 1, C: 1, D: 1, answer: 1 }).end()
  return list
}
