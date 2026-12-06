const quizApi = require('../../quiz-api')
const { contestKey, navigate } = require('../../contest')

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
  visible: false,
  epoch: 0,
  navigating: false,
  clockOffset: 0,

  onLoad(options) {
    this.contest = contestKey(options)
    this.generateStars()
  },

  onShow() {
    this.visible = true
    this.navigating = false
    this.pollOnce(++this.epoch)
  },

  onHide() {
    this.visible = false
    this.epoch += 1
    clearTimeout(this.pollTimer)
    this.stopCountdown()
  },

  onUnload() {
    this.onHide()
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

  async pollOnce(epoch) {
    let delay = 1800 + Math.floor(Math.random() * 500)
    try {
      const includeUserCount = !this.lastCountAt || Date.now() - this.lastCountAt >= 10000
      const { match, registered, userCount, serverTime } = await quizApi('getWaiting', {
        ...this.contest, includeUserCount
      })
      if (epoch !== this.epoch) return
      this.failedPolls = 0
      if (!match) throw new Error('请等待主持人创建赛事')
      this.contest = contestKey(match)
      this.clockOffset = serverTime - Date.now()
      const data = { matchPhase: match.phase, statusMessage: '' }
      if (Number.isFinite(userCount)) {
        this.lastCountAt = Date.now()
        data.userCount = userCount
      }
      this.setData(data)

      if (match.phase === 'countdown') {
        this.countdownEndTime = match.countdownEndTime
        this.startCountdown()
        return
      }

      this.stopCountdown()
      if (match.phase === 'ongoing' && registered) {
        await navigate('quiz', this.contest, 'redirectTo')
        this.navigating = true
      } else if (!registered) {
        this.setData({ statusMessage: '请返回登记本场赛事。' })
      } else if (match.phase === 'submitted') {
        delay = 6000
      } else if (['ended', 'lottery'].includes(match.phase)) {
        this.navigating = true
      }
    } catch (error) {
      if (epoch !== this.epoch) return
      this.failedPolls = (this.failedPolls || 0) + 1
      if (error.reason === 'stale-round') this.navigating = true
      this.setData({ statusMessage: error.message })
      delay = Math.min(15000, delay * 2 ** Math.min(this.failedPolls, 3))
    } finally {
      if (this.visible && epoch === this.epoch && !this.navigating) {
        this.pollTimer = setTimeout(() => this.pollOnce(epoch), delay)
      }
    }
  },

  startCountdown() {
    if (this.countdownTimer) return
    const update = () => {
      if (!this.countdownEndTime) {
        this.setData({ countdownText: '比赛即将开始' })
        return
      }
      const left = Math.ceil((this.countdownEndTime - (Date.now() + this.clockOffset)) / 1000)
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

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' })
  },

  stopCountdown() {
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer)
      this.countdownTimer = null
    }
  }
})
