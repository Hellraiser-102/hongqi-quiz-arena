const quizApi = require('../../quiz-api')
const { contestKey } = require('../../contest')

Page({
  data: {
    receipt: null,
    loading: true,
    error: '',
    stars: []
  },

  onLoad(options) {
    this.contest = contestKey(options)
    this.generateStars()
    this.loadReceipt()
  },

  async loadReceipt() {
    if (this.requesting) return
    this.requesting = true
    this.setData({ loading: true, error: '' })
    try {
      if (!this.contest.matchId) throw new Error('缺少赛事标识，请从首页进入')
      const { receipt } = await quizApi('getMyStatus', this.contest)
      if (!receipt) throw new Error('暂未找到已保存的成绩，请重试')
      const { usedTime } = receipt
      this.setData({
        receipt,
        usedTime: Number.isFinite(usedTime) ? (usedTime / 1000).toFixed(2) : ''
      })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.requesting = false
      this.setData({ loading: false })
    }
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
  }
})
