const { envId } = require('./cloud-env')

App({
  onLaunch() {
    if (!wx.cloud) {
      wx.showModal({
        title: '需要微信云开发',
        content: '请升级微信基础库并重新打开小程序。',
        showCancel: false
      })
      return
    }
    if (!envId || envId === 'YOUR_CLOUDBASE_ENV_ID') {
      wx.showModal({
        title: '请配置云环境',
        content: '请在 miniprogram/cloud-env.js 中填入自己的 CloudBase 环境 ID。',
        showCancel: false
      })
      return
    }
    wx.cloud.init({ env: envId })
    this.globalData.cloudReady = true
  },

  globalData: { cloudReady: false }
})
