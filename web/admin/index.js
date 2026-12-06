'use strict';

const client = createArenaClient('login');
const element = id => document.getElementById(id);
const contestButtons = ['create', 'start', 'end', 'reveal', 'lottery', 'reset'];
const phases = {
  none: ['未创建比赛', 'idle', ['create']],
  waiting: ['等待开始', 'idle', ['start', 'reset']],
  countdown: ['倒计时中', 'idle', []],
  ongoing: ['进行中', 'running', ['end']],
  submitted: ['等待揭晓', 'ended', ['reveal']],
  ended: ['已揭晓', 'ended', ['create', 'lottery', 'reset']],
  lottery: ['已抽奖', 'ended', ['create', 'reset']],
};
const sheetHeaders = [
  ['题目', '题目内容', '问题'],
  ['选项A', 'A'],
  ['选项B', 'B'],
  ['选项C', 'C'],
  ['选项D', 'D'],
  ['正确答案', '答案', '正确选项'],
];
const maxQuestionRows = 500;
const maxQuestionBytes = 512 * 1024;
let match;
let session = 0;
let signedIn = false;
let statsTimer;
let clockTimer;
let toastTimer;
let busy = false;
let clockOffset = 0;
let selectedTab = 'control';
let latestDashboardRequest = 0;
let dashboardReady = false;
let pollFailures = 0;

element('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  if (button.disabled) return;
  const passwordInput = element('pwd-input');
  const password = passwordInput.value;
  passwordInput.value = '';
  button.disabled = true;
  element('login-error').textContent = '';
  try {
    await client.login(password);
    signedIn = true;
    session += 1;
    dashboardReady = false;
    pollFailures = 0;
    element('login-screen').style.display = 'none';
    element('main-screen').style.display = 'block';
    updateButtons();
    startDashboard();
  } catch (error) {
    element('login-error').textContent = error.message;
    passwordInput.focus();
  } finally {
    button.disabled = false;
  }
});

function doLogout(message = '', revoke = true) {
  const logout = client.logout(revoke);
  const logoutSession = ++session;
  signedIn = false;
  busy = false;
  dashboardReady = false;
  clearTimeout(statsTimer);
  clearInterval(clockTimer);
  clearTimeout(toastTimer);
  element('main-screen').style.display = 'none';
  element('login-screen').style.display = 'flex';
  element('login-error').textContent = message;
  element('dashboard-status').textContent = '';
  element('pwd-input').focus();
  element('toast').classList.remove('show');
  element('lottery-result').replaceChildren();
  element('import-status').textContent = '';
  element('stat-questions').textContent = '—';
  renderDashboard({ match: null, totalUsers: 0, submittedCount: 0, participants: [], ranking: [] });
  Promise.resolve(logout).catch(() => {
    if (session === logoutSession) {
      element('login-error').textContent = '已退出当前页面，暂时无法确认服务器会话注销。';
    }
  });
}

function switchTab(name) {
  const names = ['control', 'monitor', 'ranking', 'questions'];
  selectedTab = name;
  document.querySelectorAll('.tab-btn').forEach((button, index) => {
    button.classList.toggle('active', names[index] === name);
  });
  document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));
  element('tab-' + name).classList.add('active');
  if (name === 'questions') loadQuestionCount();
  if (name === 'monitor' || name === 'ranking') fetchDashboard(true);
}

async function request(action, details) {
  const requestSession = session;
  try {
    const result = await client.request(action, details);
    if (requestSession !== session) throw new Error('会话已结束');
    return result;
  } catch (error) {
    if (requestSession === session && String(error.code) === '401') doLogout('会话已过期，请重新登录', false);
    throw error;
  }
}

function startDashboard() {
  const loginSession = session;
  function update() {
    const refresh = document.hidden ? Promise.resolve() : fetchDashboard(false);
    refresh.finally(() => {
      if (signedIn && session === loginSession) {
        const delay = Math.min(20000, 3000 * 2 ** Math.min(pollFailures, 3));
        statsTimer = setTimeout(update, delay + Math.floor(Math.random() * 500));
      }
    });
  }
  update();
  clockTimer = setInterval(updateClock, 250);
}

async function fetchDashboard(showErrors) {
  if (!signedIn || busy) return;
  const requestId = ++latestDashboardRequest;
  const requestSession = session;
  const includeDetails = selectedTab === 'monitor' || selectedTab === 'ranking';
  try {
    const data = await request('getDashboard', { includeDetails });
    if (busy || requestId !== latestDashboardRequest || requestSession !== session) return;
    pollFailures = 0;
    dashboardReady = true;
    element('dashboard-status').textContent = '';
    renderDashboard(data);
  } catch (error) {
    if (!signedIn || requestId !== latestDashboardRequest || requestSession !== session) return;
    pollFailures += 1;
    dashboardReady = false;
    element('dashboard-status').textContent = '暂时无法更新赛事状态。活动操作暂停，页面将自动重试。';
    updateButtons();
    if (showErrors) showToast(error.message);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !signedIn) return;
  dashboardReady = false;
  updateButtons();
  fetchDashboard(false);
});

function refreshStats() { return fetchDashboard(true); }
function loadRanking() { return fetchDashboard(true); }

function renderDashboard(data) {
  const serverTime = arenaTimestamp(data.serverTime);
  if (serverTime) clockOffset = serverTime - Date.now();
  const roundChanged = match?._id !== data.match?._id || match?.roundId !== data.match?.roundId;
  match = data.match;
  const [label, badge] = phases[match?.phase] || phases.none;
  element('match-badge').textContent = label;
  element('match-badge').className = 'badge badge-' + badge;
  element('match-id-display').textContent = match?._id?.slice(-8) || '——';
  element('duration-display').textContent = match ? (match.duration || 120) + ' 秒' : '——';
  updateButtons();
  updateClock();

  const total = data.totalUsers || 0;
  const submitted = data.submittedCount || 0;
  const progress = total ? Math.min(100, Math.round(submitted / total * 100)) : 0;
  element('stat-registered').textContent = total;
  element('stat-submitted').textContent = submitted;
  element('submit-progress').style.width = progress + '%';
  element('progress-text').textContent = total
    ? `${submitted} / ${total} 人已交卷（${progress}%）`
    : '等待登记';

  if (roundChanged || Array.isArray(data.participants)) {
    renderRows('users-tbody', (data.participants || []).map((user, index) => [
      index + 1, arenaParticipantLabel(user), user.submitted ? '已交卷' : '已登记',
    ]), 3, '暂无登记用户');
  }
  if (roundChanged || Array.isArray(data.ranking)) {
    renderRows('ranking-tbody', (data.ranking || []).map((score, index) => [
      score.rank || index + 1,
      arenaParticipantLabel(score),
      score.score ?? '—',
      score.usedTime == null ? '—' : (score.usedTime / 1000).toFixed(2),
    ]), 4, '暂无成绩数据');
  }
  renderWinners(match?.phase === 'lottery' ? match.lotteryResult : []);
}

function renderWinners(winners = []) {
  const field = element('lottery-result');
  const labels = winners.map(arenaParticipantLabel);
  if (field.dataset.list === JSON.stringify(labels)) return;
  field.dataset.list = JSON.stringify(labels);
  field.replaceChildren(...labels.map(label => {
    const chip = document.createElement('span');
    chip.className = 'winner-chip';
    chip.textContent = '🎁 ' + label;
    return chip;
  }));
}

function renderRows(id, values, columns, emptyLabel) {
  const rows = values.map((cells, index) => {
    const row = document.createElement('tr');
    if (id === 'ranking-tbody' && index < 3) row.className = 'rank-' + (index + 1);
    cells.forEach(value => {
      const cell = row.insertCell();
      cell.textContent = value;
    });
    return row;
  });
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = row.insertCell();
    cell.className = 'empty';
    cell.colSpan = columns;
    cell.textContent = emptyLabel;
    rows.push(row);
  }
  element(id).replaceChildren(...rows);
}

function updateButtons() {
  const allowed = (phases[match?.phase] || phases.none)[2];
  contestButtons.forEach(name => {
    const waitingToReveal = name === 'reveal' && Date.now() + clockOffset < arenaTimestamp(match?.revealAt);
    element('btn-' + name).disabled = !signedIn || busy || !dashboardReady || waitingToReveal || !allowed.includes(name);
  });
  element('lottery-count').disabled = element('btn-lottery').disabled;
}

function updateClock() {
  const el = element('countdown-display');
  const now = Date.now() + clockOffset;
  if (match?.phase === 'countdown') {
    el.textContent = Math.ceil(Math.max(0, arenaTimestamp(match.countdownEndTime) - now) / 1000) || 'GO';
  } else if (match?.phase === 'ongoing') {
    const start = arenaTimestamp(match.startTime);
    const end = arenaTimestamp(match.deadline) || start + (match.duration || 120) * 1000;
    el.textContent = end ? arenaClock(end - now) : '——';
  } else if (match?.phase === 'submitted') {
    const remaining = arenaTimestamp(match.revealAt) - now;
    el.textContent = remaining > 0 ? '收卷确认中 ' + arenaClock(remaining) : '待揭晓';
    updateButtons();
  } else if (match?.phase === 'ended' || match?.phase === 'lottery') {
    el.textContent = '已结束';
  } else {
    el.textContent = '——';
  }
}

async function perform(action, data, message) {
  if (busy || !signedIn || !dashboardReady) return;
  const operationSession = session;
  latestDashboardRequest += 1;
  busy = true;
  updateButtons();
  try {
    const result = await request(action, data);
    showToast(message);
    return result;
  } catch (error) {
    if (signedIn && session === operationSession) showToast('操作失败：' + error.message);
  } finally {
    if (session === operationSession) {
      busy = false;
      dashboardReady = false;
      updateButtons();
      await fetchDashboard(false);
    }
  }
}

function matchKey() {
  return match ? { matchId: match._id, roundId: match.roundId } : {};
}

function performMatch(action, confirmation, message) {
  if (!match?._id || !confirm(confirmation)) return;
  return perform(action, matchKey(), message);
}

function createMatch() {
  const duration = Number(element('duration-input').value);
  if (!Number.isInteger(duration) || duration < 10 || duration > 3600) return showToast('答题时间须为 10 至 3600 秒');
  if (match && !confirm('创建新比赛并切换当前场次？原场次记录会保留。')) return;
  return perform('createMatch', { ...matchKey(), duration }, '比赛已创建');
}
function startMatch() {
  return performMatch('startMatch', '确定开始倒计时？', '倒计时开始');
}
function endMatch() {
  return performMatch('endMatch', '确定结束答题？大屏将进入等待揭晓状态。', '答题已结束');
}
function revealRanking() {
  return performMatch('revealRanking', '确定向大屏揭晓排名？', '排名已揭晓');
}
function resetMatch() {
  return performMatch('resetMatch', '确定重跑本场？将沿用报名名单和本场的题库版本，旧轮次记录会保留。', '已开启本场的新一轮');
}

async function runLottery() {
  if (!match?._id || element('btn-lottery').disabled) return;
  const count = Number(element('lottery-count').value);
  if (!Number.isInteger(count) || count < 1 || count > 100) return showToast('抽奖人数须为 1 至 100');
  await perform('getLottery', { ...matchKey(), count }, '抽奖完成');
}

async function exportScores() {
  if (!match?._id || !signedIn) return;
  try {
    if (!window.XLSX) throw new Error('缺少 SheetJS，请先运行 sh web/prepare-assets.sh');
    const { rows: scores = [] } = await request('exportScores', matchKey());
    if (!scores.length) return showToast('暂无成绩数据');
    const rows = [['排名', '昵称', '参赛编号', '得分', '用时(秒)', '提交时间']];
    for (const score of scores) {
      rows.push([score.rank, score.nickname || '', score.participantNo || '', score.score ?? '', score.usedTime ?? '', score.submitTime || '']);
    }
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), '成绩');
    XLSX.writeFile(workbook, '鸿琪竞技场-成绩.xlsx');
  } catch (error) {
    if (signedIn) showToast('导出失败：' + error.message);
  }
}

function parseQuestionRows(rows) {
  const headers = (rows[0] || []).map(value => String(value ?? '').trim());
  const indexes = sheetHeaders.map(aliases => headers.findIndex(header => aliases.includes(header)));
  if (indexes.includes(-1)) throw new Error('缺少必需的表头，请使用题库导入模板');
  const questions = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] || [];
    const values = indexes.map(index => String(row[index] ?? '').trim());
    if (values.every(value => value === '')) continue;
    const [question, A, B, C, D, answerCell] = values;
    const answer = answerCell.toUpperCase();
    if ([question, A, B, C, D].some(value => value === '') || !/^[ABCD]$/.test(answer)) {
      throw new Error(`第 ${rowIndex + 1} 行缺少题目、选项或有效答案`);
    }
    if ([question, A, B, C, D].some(value => value.length > 2000)) {
      throw new Error(`第 ${rowIndex + 1} 行的题目或选项超过 2000 个字符`);
    }
    questions.push({ question, A, B, C, D, answer });
  }
  if (!questions.length) throw new Error('未读取到题目');
  return questions;
}

async function importQuestions(event) {
  const input = event.currentTarget || event.target;
  const [file] = input.files;
  input.value = '';
  if (!file || !signedIn) return;
  const status = element('import-status');
  if (input.disabled || busy) return;
  const uploadSession = session;
  input.disabled = true;
  status.textContent = '正在校验文件…';
  let importing = false;
  try {
    if (!window.XLSX) throw new Error('缺少 SheetJS，请先运行 sh web/prepare-assets.sh');
    if (file.size > 5 * 1024 * 1024) throw new Error('Excel 文件不能超过 5 MB');
    const workbook = XLSX.read(await file.arrayBuffer());
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!firstSheet) throw new Error('没有第一个工作表');
    const rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, blankrows: true, raw: true });
    const questions = parseQuestionRows(rows);
    if (questions.length > maxQuestionRows) throw new Error('活动题库最多保留 500 道题，请在 Excel 中选定需要保留的题目');
    if (new TextEncoder().encode(JSON.stringify(questions)).byteLength > maxQuestionBytes) {
      throw new Error('题目正文超过 512 KiB，请精简后再导入');
    }
    if (session !== uploadSession || !signedIn) return;
    if (busy || !dashboardReady) throw new Error('赛事状态尚未刷新，请稍后重试');
    if (!confirm(`用这 ${questions.length} 道题替换当前活动题库？`)) {
      status.textContent = '已取消导入';
      return;
    }
    importing = true;
    busy = true;
    latestDashboardRequest += 1;
    updateButtons();
    const { imported } = await request('importQuestions', { questions, bankId: 'default' });
    status.textContent = `已替换活动题库，现有 ${imported ?? questions.length} 道题`;
    await loadQuestionCount();
  } catch (error) {
    if (signedIn && session === uploadSession) status.textContent = '导入失败：' + error.message;
  } finally {
    input.disabled = false;
    if (importing && uploadSession === session) {
      busy = false;
      dashboardReady = false;
      updateButtons();
      await fetchDashboard(false);
    }
  }
}

async function loadQuestionCount() {
  if (!signedIn) return;
  try {
    const { count } = await request('getQuestionCount');
    element('stat-questions').textContent = count ?? 0;
  } catch (error) {
    if (signedIn) showToast('题量读取失败：' + error.message);
  }
}

async function clearQuestions() {
  if (!dashboardReady || busy) return showToast('赛事状态尚未刷新，请稍后重试');
  if (!confirm('撤下当前默认题库？已创建赛事保留其题库版本。')) return;
  const result = await perform('clearQuestions', {}, '当前默认题库已撤下');
  if (result) await loadQuestionCount();
}

function showToast(message) {
  const toast = element('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
}
