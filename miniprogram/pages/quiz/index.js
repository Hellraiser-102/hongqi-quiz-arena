const quizApi = require('../../quiz-api')
const { contestKey, navigate } = require('../../contest')

Page({
  data: {
    loading: true,
    error: '',
    warning: '',
    questions: [],
    currentIndex: 0,
    selectedAnswer: '',
    timeLeft: 0,
    finishing: false,
    submitPending: false,
    awaitingSettlement: false,
    resultReady: false,
    savingAnswer: false,
    pendingSave: false,
    stars: []
  },

  timer: null,
  pollTimer: null,
  clockOffset: 0,
  epoch: 0,
  visible: false,

  onLoad(options) {
    this.contest = contestKey(options)
    this.generateStars()
  },

  onShow() {
    this.visible = true
    const epoch = ++this.epoch
    if (this.data.resultReady) return
    if (!this.loaded || this.data.error) {
      this.initQuiz()
      return
    }
    this.startCountdown()
    this.pollStatus(epoch)
  },

  onHide() {
    this.visible = false
    this.epoch += 1
    this.stopTracking()
  },

  onUnload() {
    this.onHide()
    wx.disableAlertBeforeUnload()
  },

  generateStars() {
    const R = (a, b) => +(Math.random() * (b - a) + a).toFixed(1)
    const stars = []
    for (let i = 0; i < 15; i++) {
      stars.push({ x: R(2,96), y: R(2,94), sz: R(0.8,1.8), dur: R(2.5,5), del: R(0,5), glow: false })
    }
    for (let i = 0; i < 8; i++) {
      stars.push({ x: R(2,96), y: R(2,94), sz: R(1.2,2.4), dur: R(2,4), del: R(0,5), glow: true })
    }
    this.setData({ stars })
  },

  async initQuiz() {
    const epoch = this.epoch
    if (!this.visible || this.initializingEpoch === epoch) return
    this.initializingEpoch = epoch
    this.setData({ loading: true, error: '', warning: '' })
    try {
      const { match, serverTime, receipt } = await quizApi('getMyStatus', this.contest)
      if (epoch !== this.epoch) return
      if (!match) throw new Error('未找到赛事，请从首页重新进入')
      this.updateMatch(match, serverTime)
      if (receipt) {
        await this.showReceipt()
        return
      }
      if (match.phase === 'submitted') {
        this.loaded = true
        this.setData({ submitPending: true })
        await this.submitPaper()
        return
      }
      if (match.phase !== 'ongoing') throw new Error('当前没有可作答的赛事')
      const { paper } = await quizApi('drawQuestions', this.contest)
      if (epoch !== this.epoch) return
      const answered = new Set(paper.answered)
      const currentIndex = paper.questions.findIndex(question => !answered.has(question._id))
      this.answered = answered
      this.setData({
        questions: paper.questions,
        currentIndex: Math.max(0, currentIndex),
        selectedAnswer: '',
        pendingSave: false,
        submitPending: currentIndex < 0
      })
      this.pendingAnswer = null
      this.loaded = true
      wx.enableAlertBeforeUnload({ message: '答题正在进行中，离开后计时仍会继续。' })
      if (currentIndex < 0) {
        await this.submitPaper()
      } else {
        this.startCountdown()
        this.schedulePoll(epoch, 2000)
      }
    } catch (error) {
      if (epoch !== this.epoch) return
      if (error.reason === 'answer-closed' || error.reason === 'paper-submitted') {
        this.loaded = true
        this.setData({ submitPending: true })
        await this.submitPaper()
      } else {
        this.setData({ error: error.message })
      }
    } finally {
      if (epoch === this.epoch) {
        this.initializingEpoch = null
        this.setData({ loading: false })
      }
    }
  },

  updateMatch(match, serverTime) {
    this.contest = contestKey(match)
    this.match = match
    if (Number.isFinite(serverTime)) this.clockOffset = serverTime - Date.now()
  },

  schedulePoll(epoch, delay) {
    clearTimeout(this.pollTimer)
    if (this.visible && this.epoch === epoch && !this.data.resultReady) {
      this.pollTimer = setTimeout(() => this.pollStatus(epoch), delay)
    }
  },

  async pollStatus(epoch) {
    if (!this.visible || this.epoch !== epoch || this.pollingEpoch === epoch) return
    this.pollingEpoch = epoch
    let delay = 2500 + Math.floor(Math.random() * 500)
    try {
      const { match, serverTime } = await quizApi('getMyStatus', { ...this.contest, lightweight: true })
      if (this.epoch !== epoch) return
      if (!match) throw Object.assign(new Error('本场赛事已切换，请返回首页'), { reason: 'stale-round' })
      this.failedPolls = 0
      this.updateMatch(match, serverTime)
      if (!this.data.submitPending && !this.data.pendingSave) this.setData({ warning: '' })
      if (this.data.submitPending || ['submitted', 'ended', 'lottery'].includes(match.phase)) {
        await this.submitPaper()
      }
    } catch (error) {
      if (this.epoch !== epoch) return
      if (error.reason === 'stale-round') {
        this.setData({ error: error.message })
        this.stopTracking()
        return
      }
      this.failedPolls = (this.failedPolls || 0) + 1
      delay = Math.min(12000, delay * 2 ** Math.min(this.failedPolls, 3))
      this.setData({ warning: '连接暂时中断，正在重试同步赛事。' })
    } finally {
      if (this.epoch === epoch) {
        this.pollingEpoch = null
        if (!this.data.error) this.schedulePoll(epoch, this.data.awaitingSettlement ? Math.max(delay, 8000) : delay)
      }
    }
  },

  startCountdown() {
    clearInterval(this.timer)
    const update = () => {
      const left = Math.max(0, Math.ceil((this.match.deadline - (Date.now() + this.clockOffset)) / 1000))
      this.setData({ timeLeft: left })
    }
    this.timer = setInterval(update, 250)
    update()
  },

  stopTracking() {
    clearInterval(this.timer)
    clearTimeout(this.pollTimer)
  },

  onSelectAnswer(e) {
    if (!this.data.finishing && !this.data.savingAnswer && !this.pendingAnswer) {
      this.setData({ selectedAnswer: e.currentTarget.dataset.answer })
    }
  },

  async onNext() {
    const { currentIndex, selectedAnswer, questions, finishing, savingAnswer } = this.data
    if (finishing || savingAnswer || !selectedAnswer) return
    const questionId = questions[currentIndex]._id
    if (!this.pendingAnswer) this.pendingAnswer = { questionId, answer: selectedAnswer }
    this.setData({ savingAnswer: true, pendingSave: false, warning: '' })
    let shouldSubmit = false
    try {
      await quizApi('submitAnswer', { ...this.contest, ...this.pendingAnswer })
      this.pendingAnswer = null
      this.answered.add(questionId)
      const nextIndex = questions.findIndex(question => !this.answered.has(question._id))
      shouldSubmit = nextIndex < 0 || this.match.phase === 'submitted'
      if (!shouldSubmit) this.setData({ currentIndex: nextIndex, selectedAnswer: '' })
    } catch (error) {
      if (['answer-closed', 'paper-submitted'].includes(error.reason)) {
        this.pendingAnswer = null
        shouldSubmit = true
      } else if (error.reason === 'stale-round') {
        this.pendingAnswer = null
        this.setData({ error: error.message })
        this.stopTracking()
      } else if (error.retryable) {
        this.setData({ pendingSave: true, warning: '未收到保存确认，请重试同一个答案。' })
      } else {
        this.pendingAnswer = null
        wx.showToast({ title: error.message, icon: 'none' })
      }
    } finally {
      this.setData({ savingAnswer: false })
    }
    if (shouldSubmit && this.visible) await this.submitPaper()
  },

  async submitPaper() {
    if (this.data.finishing || this.data.savingAnswer || this.data.resultReady || !this.visible) return
    clearInterval(this.timer)
    this.setData({ finishing: true, submitPending: true, pendingSave: false })
    wx.showLoading({ title: '交卷中...' })
    try {
      await quizApi('submitPaper', this.contest)
      await this.showReceipt()
    } catch (error) {
      if (['submission-closed', 'paper-missing', 'stale-round'].includes(error.reason)) {
        this.stopTracking()
        this.setData({ error: error.message, submitPending: false })
      } else {
        const awaitingSettlement = error.reason === 'awaiting-settlement'
        this.setData({ warning: error.message, awaitingSettlement })
        // Retry a lost receipt with the same contest and round identity.
        if (!this.pollingEpoch) this.schedulePoll(this.epoch, awaitingSettlement ? 8000 : 3000)
      }
    } finally {
      this.setData({ finishing: false })
      wx.hideLoading()
    }
  },

  async showReceipt() {
    this.stopTracking()
    wx.disableAlertBeforeUnload()
    this.setData({ resultReady: true, warning: '' })
    if (!this.visible) return
    try {
      await navigate('result', this.contest, 'redirectTo')
    } catch (error) {
      this.setData({ warning: '成绩已保存。' + error.message })
    }
  },

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' })
  }
})
