module.exports = async (type, data = {}) => {
  if (!getApp().globalData.cloudReady) throw new Error('请先配置云环境')
  let response
  try {
    response = await wx.cloud.callFunction({ name: 'quiz', data: { ...data, type } })
  } catch {
    const error = new Error('暂时无法连接赛事，请稍后重试')
    error.retryable = true
    throw error
  }
  const result = response.result || {}
  if (result.code !== 0) {
    const error = new Error(result.msg || '操作失败')
    error.code = result.code
    error.reason = result.reason
    throw error
  }
  return result
}
