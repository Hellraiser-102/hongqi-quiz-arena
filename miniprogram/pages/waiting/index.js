const quizApi = require('../../quiz-api')

Page({
  data: {
    userCount: 0,
    matchPhase: 'waiting',
    countdownText: '',
    statusMessage: '',
    stars: []
  },

  pollTimer: null,
  countdownTimer: null,
  active: false,
  polling: false,
  clockOffset: 0,

  onLoad() {
    this.generateStars()
    this.active = true
    this.startPolling()
  },

  onUnload() {
    this.active = false
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.countdownTimer) clearInterval(this.countdownTimer)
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

  startPolling() {
    this.pollOnce()
    this.pollTimer = setInterval(() => this.pollOnce(), 2000)
  },

  async pollOnce() {
    if (this.polling || !this.active) return
    this.polling = true
    try {
      const { match, registered, userCount, serverTime } = await quizApi('getWaiting')
      if (!this.active) return
      this.clockOffset = serverTime - Date.now()
      this.setData({ userCount, matchPhase: match.phase, statusMessage: '' })

      if (match.phase === 'countdown') {
        this.startCountdown(match.countdownEndTime)
        return
      }

      this.stopCountdown()
      if (match.phase === 'ongoing' && registered) {
        clearInterval(this.pollTimer)
        this.active = false
        wx.redirectTo({ url: '/pages/quiz/index' })
      } else if (!registered) {
        this.setData({ statusMessage: '请返回登记本场赛事。' })
      }
    } catch (error) {
      if (this.active) this.setData({ statusMessage: error.message })
    } finally {
      this.polling = false
    }
  },

  startCountdown(countdownEndTime) {
    // 已经在倒计时就不重复启动
    if (this.countdownTimer) return
    const update = () => {
      if (!countdownEndTime) {
        this.setData({ countdownText: '比赛即将开始' })
        return
      }
      const left = Math.ceil((countdownEndTime - (Date.now() + this.clockOffset)) / 1000)
      if (left > 0) {
        this.setData({ countdownText: `${left}` })
      } else {
        this.setData({ countdownText: '即将进入答题' })
        this.stopCountdown()
      }
    }
    this.countdownTimer = setInterval(update, 200)
    update()
  },

  stopCountdown() {
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer)
      this.countdownTimer = null
    }
  }
})
