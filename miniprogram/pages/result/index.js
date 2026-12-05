// pages/result/index.js
Page({
  data: {
    score: 0,
    total: 10,
    usedTime: '',
    stars: []
  },

  onLoad(options) {
    this.generateStars()
    const score = parseInt(options.score) || 0
    const total = parseInt(options.total) || 10
    const usedTimeMs = parseInt(options.usedTime) || 0
    const usedTimeSec = usedTimeMs > 0 ? (usedTimeMs / 1000).toFixed(2) : null
    this.setData({ score, total, usedTime: usedTimeSec })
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