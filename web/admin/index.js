'use strict';

const client = createArenaClient('login');
const element = id => document.getElementById(id);
const contestButtons = ['create', 'start', 'end', 'reveal', 'lottery', 'reset'];
const phases = {
  none: ['未创建比赛', 'idle', ['create']],
  waiting: ['等待开始', 'idle', ['start', 'reset']],
  countdown: ['倒计时中', 'idle', ['reset']],
  ongoing: ['进行中', 'running', ['end']],
  submitted: ['等待揭晓', 'ended', ['reveal', 'reset']],
  ended: ['已揭晓', 'ended', ['lottery', 'reset']],
  lottery: ['已抽奖', 'ended', ['reset']],
};
const sheetHeaders = [
  ['题目', '题目内容', '问题'],
  ['选项A', 'A'],
  ['选项B', 'B'],
  ['选项C', 'C'],
  ['选项D', 'D'],
  ['正确答案', '答案', '正确选项'],
];
let match;
let session = 0;
let signedIn = false;
let statsTimer;
let clockTimer;
let toastTimer;
let busy = false;
let clockOffset = 0;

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
    element('login-screen').style.display = 'none';
    element('main-screen').style.display = 'block';
    startDashboard();
  } catch (error) {
    element('login-error').textContent = error.message;
    passwordInput.focus();
  } finally {
    button.disabled = false;
  }
});

function doLogout(message = '') {
  client.logout();
  session += 1;
  signedIn = false;
  clearTimeout(statsTimer);
  clearInterval(clockTimer);
  clearTimeout(toastTimer);
  element('main-screen').style.display = 'none';
  element('login-screen').style.display = 'flex';
  element('login-error').textContent = message;
  element('pwd-input').focus();
  element('toast').classList.remove('show');
  element('lottery-result').replaceChildren();
  element('import-status').textContent = '';
  element('stat-questions').textContent = '—';
  renderDashboard({ match: null, totalUsers: 0, submittedCount: 0, participants: [], ranking: [] });
}

function switchTab(name) {
  const names = ['control', 'monitor', 'ranking', 'questions'];
  document.querySelectorAll('.tab-btn').forEach((button, index) => {
    button.classList.toggle('active', names[index] === name);
  });
  document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));
  element('tab-' + name).classList.add('active');
  if (name === 'questions') loadQuestionCount();
}

async function request(action, details) {
  const requestSession = session;
  try {
    const result = await client.request(action, details);
    if (requestSession !== session) throw new Error('会话已结束');
    return result;
  } catch (error) {
    if (requestSession === session && String(error.code) === '401') doLogout('会话已过期，请重新登录');
    throw error;
  }
}

function startDashboard() {
  const loginSession = session;
  function update() {
    fetchDashboard(false).finally(() => {
      if (signedIn && session === loginSession) statsTimer = setTimeout(update, 3000);
    });
  }
  update();
  clockTimer = setInterval(updateClock, 250);
}

async function fetchDashboard(showErrors) {
  if (!signedIn || busy) return;
  try {
    const data = await request('getDashboard');
    if (busy) return;
    renderDashboard(data);
    if (match?.pendingStartConfirmation) {
      busy = true;
      updateButtons();
      try {
        await request('confirmStart', { matchId: match._id });
      } finally {
        busy = false;
        updateButtons();
      }
    }
  } catch (error) {
    if (showErrors && signedIn) showToast(error.message);
  }
}

function refreshStats() { return fetchDashboard(true); }
function loadRanking() { return fetchDashboard(true); }

function renderDashboard(data) {
  const serverTime = arenaTimestamp(data.serverTime);
  if (serverTime) clockOffset = serverTime - Date.now();
  if (match?._id !== data.match?._id) element('lottery-result').replaceChildren();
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

  renderRows('users-tbody', (data.participants || []).map((user, index) => [
    index + 1, user.nickname || '参赛者', user.submitted ? '已交卷' : '已登记',
  ]), 3, '暂无登记用户');
  renderRows('ranking-tbody', (data.ranking || []).map((score, index) => [
    score.rank || index + 1,
    score.nickname || '参赛者',
    score.score ?? '—',
    score.usedTime == null ? '—' : (score.usedTime / 1000).toFixed(2),
  ]), 4, '暂无成绩数据');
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
    element('btn-' + name).disabled = !signedIn || busy || !allowed.includes(name);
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
    el.textContent = '待揭晓';
  } else if (match?.phase === 'ended' || match?.phase === 'lottery') {
    el.textContent = '已结束';
  } else {
    el.textContent = '——';
  }
}

async function perform(action, data, message) {
  if (busy || !signedIn) return;
  busy = true;
  updateButtons();
  try {
    const result = await request(action, data);
    showToast(message);
    return result;
  } catch (error) {
    if (signedIn) showToast('操作失败：' + error.message);
  } finally {
    busy = false;
    updateButtons();
    await fetchDashboard(false);
  }
}

function performMatch(action, confirmation, message) {
  if (!match?._id || !confirm(confirmation)) return;
  return perform(action, { matchId: match._id }, message);
}

function createMatch() {
  return perform('createMatch', { duration: Number(element('duration-input').value) || 120 }, '比赛已创建');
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
  return performMatch('resetMatch', '确定清除本场的答题、成绩和抽奖记录？', '已重置本场赛事');
}

async function runLottery() {
  if (!match?._id || busy) return;
  const matchId = match._id;
  const count = Number(element('lottery-count').value) || 10;
  busy = true;
  updateButtons();
  try {
    await request('setLotteryCount', { matchId, count });
    const { winners = [] } = await request('getLottery', { matchId });
    const children = winners.map(winner => {
      const chip = document.createElement('span');
      chip.className = 'winner-chip';
      chip.textContent = '🎁 ' + (winner.nickname || '参赛者');
      return chip;
    });
    element('lottery-result').replaceChildren(...children);
    showToast(winners.length ? '抽奖完成' : '没有符合条件的参赛者');
  } catch (error) {
    if (signedIn) showToast('抽奖失败：' + error.message);
  } finally {
    busy = false;
    updateButtons();
    await fetchDashboard(false);
  }
}

async function exportScores() {
  if (!match?._id || !signedIn) return;
  try {
    if (!window.XLSX) throw new Error('缺少 SheetJS，请先运行 sh web/prepare-assets.sh');
    const { rows: scores = [] } = await request('exportScores', { matchId: match._id });
    if (!scores.length) return showToast('暂无成绩数据');
    const rows = [['排名', '昵称', '得分', '用时(秒)', '提交时间']];
    for (const score of scores) {
      rows.push([score.rank, score.nickname || '', score.score ?? '', score.usedTime ?? '', score.submitTime || '']);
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
  if (input.disabled) return;
  input.disabled = true;
  status.textContent = '正在校验文件…';
  try {
    if (!window.XLSX) throw new Error('缺少 SheetJS，请先运行 sh web/prepare-assets.sh');
    if (file.size > 5 * 1024 * 1024) throw new Error('文件超过 5 MB，请拆分后再导入');
    const workbook = XLSX.read(await file.arrayBuffer());
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!firstSheet) throw new Error('没有第一个工作表');
    const rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, blankrows: true, raw: true });
    const questions = parseQuestionRows(rows);
    if (questions.length > 500) throw new Error('单次最多导入 500 题，请拆分文件');
    const { imported } = await request('importQuestions', { questions, bankId: 'default' });
    status.textContent = `成功导入 ${imported ?? questions.length} 道题`;
    await loadQuestionCount();
  } catch (error) {
    if (signedIn) status.textContent = '导入失败：' + error.message;
  } finally {
    input.disabled = false;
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
  if (!confirm('确定清空此部署中的全部题目？')) return;
  const result = await perform('clearQuestions', {}, '题库已清空');
  if (result) await loadQuestionCount();
}

function showToast(message) {
  const toast = element('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
}
