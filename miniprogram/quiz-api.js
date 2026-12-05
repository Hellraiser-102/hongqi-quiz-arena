module.exports = async (type, data = {}) => {
  if (!getApp().globalData.cloudReady) throw new Error('请先配置云环境')
  let response
  try {
    response = await wx.cloud.callFunction({ name: 'quiz', data: { ...data, type } })
  } catch {
    throw new Error('云端暂不可用，请稍后重试')
  }
  const result = response.result || {}
  if (result.code !== 0) throw new Error(result.msg || '操作失败')
  return result
}
