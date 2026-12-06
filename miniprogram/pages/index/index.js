const quizApi = require('../../quiz-api')
const { navigate } = require('../../contest')

Page({
  data: {
    stars: [],
    entering: false
  },

  onLoad() {
    this.generateStars()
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

  async enterContest() {
    if (this.data.entering) return
    this.setData({ entering: true })
    try {
      const { match, registered, receipt, paperExists } = await quizApi('getMyStatus')
      if (!match) throw new Error('请等待主持人创建赛事')
      if (receipt) return await navigate('result', match)
      if (registered) {
        const canContinue = match.phase === 'ongoing' || (match.phase === 'submitted' && paperExists)
        return await navigate(canContinue ? 'quiz' : 'waiting', match)
      }
      if (['waiting', 'countdown'].includes(match.phase)) return await navigate('register', match)
      throw new Error('本场赛事已停止登记')
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    } finally {
      this.setData({ entering: false })
    }
  }
})
