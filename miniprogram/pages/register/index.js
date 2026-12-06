const quizApi = require('../../quiz-api')
const { contestKey, navigate } = require('../../contest')

Page({
  data: {
    nickname: '',
    submitting: false,
    stars: []
  },

  onLoad(options) {
    this.contest = contestKey(options)
    this.generateStars()
  },

  generateStars() {
    const R = (a, b) => +(Math.random() * (b - a) + a).toFixed(1)
    const stars = []

    for (let i = 0; i < 15; i++) {
      stars.push({
        x: R(2, 96),
        y: R(2, 94),
        sz: R(0.8, 1.8),
        dur: R(2.5, 5),
        del: R(0, 5),
        glow: false
      })
    }

    for (let i = 0; i < 8; i++) {
      stars.push({
        x: R(2, 96),
        y: R(2, 94),
        sz: R(1.2, 2.4),
        dur: R(2, 4),
        del: R(0, 5),
        glow: true
      })
    }

    this.setData({ stars })
  },

  onNicknameInput(e) {
    this.setData({
      nickname: e.detail.value
    })
  },

  async onSubmit() {
    const { nickname, submitting } = this.data
    if (submitting) return
    if (!nickname.trim()) {
      wx.showToast({ title: '请填写昵称', icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    wx.showLoading({ title: '登记中...' })
    try {
      if (!this.contest.matchId) {
        const { match } = await quizApi('getMyStatus')
        if (!match) throw new Error('请等待主持人创建赛事')
        this.contest = contestKey(match)
      }
      await quizApi('register', { ...this.contest, nickname: nickname.trim() })
      await navigate('waiting', this.contest, 'redirectTo')
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    } finally {
      this.setData({ submitting: false })
      wx.hideLoading()
    }
  }
})
