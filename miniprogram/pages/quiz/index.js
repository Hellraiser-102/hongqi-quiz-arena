const quizApi = require('../../quiz-api')

Page({
  data: {
    loading: true,
    error: '',
    questions: [],
    currentIndex: 0,
    selectedAnswer: '',
    matchId: '',
    timeLeft: 0,
    finishing: false,
    submitPending: false,
    savingAnswer: false,
    stars: []
  },

  timer: null,
  clockOffset: 0,
  deadline: 0,

  async onLoad() {
    this.generateStars()
    await this.initQuiz()
  },

  onUnload() {
    clearInterval(this.timer)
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
    this.setData({ loading: true, error: '' })
    try {
      const { match, serverTime } = await quizApi('getMyStatus')
      if (match?.phase !== 'ongoing') throw new Error('当前没有可作答的赛事')
      this.clockOffset = serverTime - Date.now()
      this.deadline = match.deadline
      const { paper } = await quizApi('drawQuestions')
      const answered = new Set(paper.answered)
      const currentIndex = paper.questions.findIndex(question => !answered.has(question._id))
      this.setData({
        questions: paper.questions,
        currentIndex: Math.max(0, currentIndex),
        matchId: match._id
      })
      wx.enableAlertBeforeUnload({ message: '答题正在进行中，离开后计时仍会继续。' })
      if (currentIndex < 0) {
        await this.submitPaper()
      } else {
        this.startCountdown()
      }
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  startCountdown() {
    const update = () => {
      const left = Math.max(0, Math.ceil((this.deadline - (Date.now() + this.clockOffset)) / 1000))
      this.setData({ timeLeft: left })
      if (left === 0 && !this.data.savingAnswer) this.submitPaper()
    }
    this.timer = setInterval(update, 250)
    update()
  },

  onSelectAnswer(e) {
    if (!this.data.finishing && !this.data.savingAnswer) {
      this.setData({ selectedAnswer: e.currentTarget.dataset.answer })
    }
  },

  async onNext() {
    const { currentIndex, selectedAnswer, questions, matchId, finishing, savingAnswer } = this.data
    if (finishing || savingAnswer || !selectedAnswer) return
    this.setData({ savingAnswer: true })
    try {
      await quizApi('submitAnswer', { matchId, questionId: questions[currentIndex]._id, answer: selectedAnswer })
      if (currentIndex === questions.length - 1 || this.data.timeLeft === 0) {
        await this.submitPaper()
      } else {
        this.setData({ currentIndex: currentIndex + 1, selectedAnswer: '' })
      }
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    } finally {
      this.setData({ savingAnswer: false })
    }
  },

  async submitPaper() {
    if (this.data.finishing) return
    clearInterval(this.timer)
    this.setData({ finishing: true, submitPending: true })
    wx.showLoading({ title: '交卷中...' })
    try {
      const { score, usedTime } = await quizApi('submitPaper', { matchId: this.data.matchId })
      wx.disableAlertBeforeUnload()
      wx.redirectTo({
        url: `/pages/result/index?score=${score}&total=${this.data.questions.length}&usedTime=${usedTime || 0}`
      })
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
      this.setData({ finishing: false })
    } finally {
      wx.hideLoading()
    }
  }
})
