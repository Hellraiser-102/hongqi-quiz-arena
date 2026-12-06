function contestKey(match = {}) {
  const matchId = match.matchId || match._id
  const { roundId } = match
  return matchId && roundId ? { matchId, roundId } : {}
}

function navigate(page, contest, mode = 'navigateTo') {
  const query = Object.entries(contestKey(contest))
    .map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&')
  const url = '/pages/' + page + '/index' + (query ? '?' + query : '')
  return new Promise((resolve, reject) => {
    wx[mode]({
      url,
      success: resolve,
      fail: () => reject(new Error('页面打开失败，请重试'))
    })
  })
}

module.exports = { contestKey, navigate }
