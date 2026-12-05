const { createHash, randomInt } = require('node:crypto')
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

exports.main = async (event = {}) => {
  const { type } = event
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return fail(401, '请从微信小程序登录后重试')

  const match = await getCurrentMatch()
  if (type === 'getMyStatus') {
    return { code: 0, match: publicMatch(match), serverTime: Date.now() }
  }
  if (!match) return fail(1, '请等待主持人创建赛事')

  const matchId = match._id
  const userFilter = { _openid: OPENID, matchId }

  switch (type) {
    case 'register': {
      if (!['waiting', 'countdown'].includes(match.phase) || (match.startTime && Date.now() >= match.startTime)) {
        return fail(1, '本场赛事已停止登记')
      }
      const { nickname } = event
      if (typeof nickname !== 'string' || !nickname.trim() || nickname.trim().length > 30) {
        return fail(2, '昵称长度须为 1 至 30 个字符')
      }
      await addOnce('users', userFilter, {
        nickname: nickname.trim(), registeredAt: db.serverDate()
      })
      return { code: 0, msg: '登记成功' }
    }

    case 'getWaiting': {
      const [count, user] = await Promise.all([
        db.collection('users').where({ matchId }).count(),
        getOne('users', userFilter)
      ])
      return { code: 0, match: publicMatch(match), userCount: count.total, registered: !!user, serverTime: Date.now() }
    }

    case 'drawQuestions': {
      if (!withinQuiz(match)) return fail(3, '赛事未开始或作答时间已结束')
      if (!await getOne('users', userFilter)) return fail(1, '请先登记')
      const [savedPaper, answers] = await Promise.all([
        getOne('papers', userFilter),
        db.collection('answers').where(userFilter).limit(100).get()
      ])
      const answered = answers.data.map(answer => answer.questionId)
      if (savedPaper) return { code: 0, paper: publicPaper(savedPaper, answered) }

      const questions = await drawQuestions(match)
      if (!questions.length) return fail(1, '题库为空，请联系主持人')
      const paper = await addOnce('papers', userFilter, {
        questionIds: questions.map(question => question._id),
        questions,
        drawnAt: db.serverDate()
      })
      return { code: 0, paper: publicPaper(paper, answered) }
    }

    case 'submitAnswer': {
      if (event.matchId !== matchId || !withinQuiz(match, 1500)) return fail(3, '本场作答时间已结束')
      if (typeof event.answer !== 'string' || !/^[ABCD]$/.test(event.answer)) return fail(2, '请选择有效答案')

      const [paper, score] = await Promise.all([getOne('papers', userFilter), getOne('scores', userFilter)])
      if (score) return fail(3, '试卷已提交')
      const index = paper?.questions.findIndex(question => question._id === event.questionId) ?? -1
      if (index < 0) return fail(2, '题目不属于该试卷')
      const question = paper.questions[index]
      await addOnce('answers', { ...userFilter, questionId: question._id }, {
        answer: event.answer,
        correct: question.answer === event.answer,
        index,
        submittedAt: db.serverDate()
      })
      return { code: 0 }
    }

    case 'submitPaper': {
      if (event.matchId !== matchId) return fail(1, '赛事已切换')
      const saved = await getOne('scores', userFilter)
      if (saved) return { code: 0, score: saved.score, usedTime: saved.usedTime }
      const now = Date.now()
      if (!match.startTime || now < match.startTime || now > match.deadline + 60000
        || !['countdown', 'ongoing', 'submitted'].includes(match.phase)) {
        return fail(3, '本场已停止收卷')
      }
      const [paper, answers] = await Promise.all([
        getOne('papers', userFilter),
        db.collection('answers').where(userFilter).limit(100).get()
      ])
      if (!paper) return fail(1, '没有找到该试卷')

      const allowed = new Set(paper.questionIds)
      const correct = new Set(answers.data.filter(answer => answer.correct && allowed.has(answer.questionId))
        .map(answer => answer.questionId))
      const result = await addOnce('scores', userFilter, {
        score: correct.size,
        usedTime: Math.max(0, Math.min(now, match.deadline) - match.startTime),
        submitTime: now,
        answeredAt: db.serverDate()
      })
      return { code: 0, score: result.score, usedTime: result.usedTime }
    }

    default:
      return fail(1, '未知操作类型')
  }
}

function fail(code, msg) {
  return { code, msg }
}

async function getCurrentMatch() {
  const { data } = await db.collection('matches').orderBy('createdAt', 'desc').limit(1).get()
  return data[0] || null
}

async function getOne(name, filter) {
  const { data } = await db.collection(name).where(filter).limit(1).get()
  return data[0] || null
}

async function addOnce(name, key, fields) {
  const existing = await getOne(name, key)
  if (existing) return existing
  const id = createHash('sha256').update(JSON.stringify([name, key])).digest('hex').slice(0, 32)
  const data = { _id: id, ...key, ...fields }
  try {
    await db.collection(name).add({ data })
    return data
  } catch (error) {
    const duplicate = await getOne(name, { _id: id })
    if (duplicate) return duplicate
    throw error
  }
}

function publicMatch(match) {
  if (!match) return null
  const { _id, startTime, deadline, countdownEndTime } = match
  let phase = match.phase
  if (phase === 'countdown' && startTime && Date.now() >= startTime) phase = 'ongoing'
  if (phase === 'ongoing' && deadline && Date.now() > deadline) phase = 'submitted'
  return { _id, phase, startTime, deadline, countdownEndTime }
}

function withinQuiz(match, graceMs = 0) {
  const now = Date.now()
  return ['countdown', 'ongoing'].includes(match.phase) && !!match.startTime && now >= match.startTime
    && !!match.deadline && now <= match.deadline + graceMs
}

function publicPaper(paper, answered) {
  const questions = paper.questions.map(({ _id, question, A, B, C, D }) => ({ _id, question, A, B, C, D }))
  return { _id: paper._id, questions, answered }
}

async function drawQuestions({ bankId, questionImportId }) {
  const pageSize = 100
  const questions = []
  const filter = questionImportId
    ? { bankId, importId: questionImportId, kind: 'question' }
    : { bankId, kind: db.command.exists(false) }
  for (let offset = 0; ; offset += pageSize) {
    const { data } = await db.collection('questions').where(filter).orderBy('_id', 'asc').skip(offset).limit(pageSize).get()
    questions.push(...data)
    if (data.length < pageSize) break
  }
  for (let index = questions.length - 1; index > 0; index--) {
    const next = randomInt(index + 1)
    ;[questions[index], questions[next]] = [questions[next], questions[index]]
  }
  return questions.slice(0, 10)
}
