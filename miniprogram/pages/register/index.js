const quizApi = require('../../quiz-api')

Page({
  data: {
    nickname: '',
    submitting: false,
    stars: []
  },

  onLoad() {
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
      await quizApi('register', { nickname: nickname.trim() })
      wx.redirectTo({ url: '/pages/waiting/index' })
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
      this.setData({ submitting: false })
    } finally {
      wx.hideLoading()
    }
  }
})
