'use strict';

const client = createArenaClient('screenLogin');
const element = id => document.getElementById(id);
const scenes = {
  waiting: 'waiting',
  countdown: 'countdown',
  ongoing: 'playing',
  submitted: 'submitted',
  ended: 'ranking',
  lottery: 'lottery',
};
const tints = [
  'rgba(99,102,241,.5)', 'rgba(14,165,233,.45)', 'rgba(168,85,247,.48)',
  'rgba(236,72,153,.42)', 'rgba(16,185,129,.42)', 'rgba(245,158,11,.45)',
];
let signedIn = false;
let session = 0;
let pollTimer;
let clockTimer;
let match = null;
let clockOffset = 0;
let currentScene = 'waiting';
let renderedItems = '';
let pollingSession = null;
let pollFailures = 0;
let lastDetailsAt = 0;
let cachedParticipants = [];
let cachedRanking = [];
let rankingLoaded = false;

function node(tag, name, text) {
  const result = document.createElement(tag);
  result.className = name;
  if (text != null) result.textContent = text;
  return result;
}

function nameOf(person) {
  return person.nickname || '参赛者';
}

function appendName(container, className, person) {
  container.append(node('div', className, nameOf(person)));
  if (person.participantNo) container.append(node('span', 'participant-no', person.participantNo));
}

function face(person, size, state = '', style = '') {
  const element = node('div', ['face', size, state].filter(Boolean).join(' '));
  element.append(node('span', 'face-txt', [...nameOf(person).trim()][0] || '？'));
  if (style) element.style.boxShadow = style;
  return element;
}

element('screen-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  if (button.disabled) return;
  const input = element('screen-password');
  const password = input.value;
  input.value = '';
  button.disabled = true;
  element('screen-error').textContent = '';
  try {
    await client.login(password);
    session += 1;
    signedIn = true;
    pollFailures = 0;
    lastDetailsAt = 0;
    element('screen-gate').hidden = true;
    element('screen-exit').hidden = false;
    poll(session);
    clockTimer = setInterval(updateClock, 200);
  } catch (error) {
    element('screen-error').textContent = error.message;
    input.focus();
  } finally {
    button.disabled = false;
  }
});

element('screen-exit').addEventListener('click', () => signOut());

function signOut(message = '', revoke = true) {
  const logout = client.logout(revoke);
  const logoutSession = ++session;
  signedIn = false;
  clearTimeout(pollTimer);
  clearInterval(clockTimer);
  element('screen-exit').hidden = true;
  element('screen-gate').hidden = false;
  element('screen-error').textContent = message;
  element('screen-status').textContent = '';
  element('screen-password').focus();
  match = null;
  cachedParticipants = [];
  cachedRanking = [];
  rankingLoaded = false;
  renderedItems = '';
  for (const id of ['bubble-stage', 'play-grid', 'sub-grid', 'podium-stage', 'lot-winners']) {
    element(id).replaceChildren();
  }
  element('live-count').textContent = '0';
  showScene('waiting');
  Promise.resolve(logout).catch(() => {
    if (session === logoutSession) {
      element('screen-error').textContent = '已退出当前页面，暂时无法确认服务器会话注销。';
    }
  });
}

async function poll(sessionAtStart) {
  if (pollingSession === sessionAtStart || document.hidden || session !== sessionAtStart || !signedIn) return;
  pollingSession = sessionAtStart;
  const includeDetails = !lastDetailsAt || Date.now() - lastDetailsAt >= 6500;
  try {
    const data = await client.request('getScreenState', { includeDetails });
    if (session !== sessionAtStart) return;
    pollFailures = 0;
    if (includeDetails) lastDetailsAt = Date.now();
    render(data);
    element('screen-status').textContent = '';
  } catch (error) {
    if (session !== sessionAtStart) return;
    if (String(error.code) === '401') {
      signOut('会话已过期，请重新登录', false);
      return;
    }
    pollFailures += 1;
    element('screen-status').textContent = '大屏停留在上次同步的赛事状态，正在重试。';
  } finally {
    if (pollingSession === sessionAtStart) pollingSession = null;
    if (signedIn && session === sessionAtStart && !document.hidden) {
      const delay = Math.min(20000, 1700 * 2 ** Math.min(pollFailures, 4));
      pollTimer = setTimeout(() => poll(sessionAtStart), delay);
    }
  }
}

document.addEventListener('visibilitychange', () => {
  clearTimeout(pollTimer);
  if (!document.hidden && signedIn) {
    lastDetailsAt = 0;
    poll(session);
  }
});

function render(data) {
  const serverTime = arenaTimestamp(data.serverTime);
  if (serverTime) clockOffset = serverTime - Date.now();
  const roundChanged = match?._id !== data.match?._id || match?.roundId !== data.match?.roundId;
  match = data.match;
  const scene = scenes[match?.phase] || 'waiting';
  const sceneChanged = scene !== currentScene;
  if (sceneChanged) showScene(scene);
  if (roundChanged) {
    cachedParticipants = [];
    cachedRanking = [];
    rankingLoaded = false;
  }
  if (Array.isArray(data.participants)) cachedParticipants = data.participants;
  if (scene === 'ranking' && Array.isArray(data.ranking)) {
    cachedRanking = data.ranking;
    rankingLoaded = true;
  }
  if ((roundChanged || sceneChanged) && !Array.isArray(data.participants) && !Array.isArray(data.ranking)) {
    lastDetailsAt = 0;
  }
  updateClock();

  const total = Number(data.totalUsers) || 0;
  const submitted = Number(data.submittedCount) || 0;
  const progress = total > 0 ? Math.max(0, Math.min(100, Math.round(submitted / total * 100))) : 0;
  element('live-count').textContent = total;
  element('total-count').textContent = total;
  element('submitted-count').textContent = submitted;
  element('play-fill').style.width = progress + '%';
  element('sub-total').textContent = total;
  element('sub-done').textContent = submitted;
  element('sub-fill').style.width = progress + '%';

  const participants = cachedParticipants;
  const rows = scene === 'ranking' ? cachedRanking : scene === 'lottery' ? (match.lotteryResult || []) : participants;
  const fingerprint = JSON.stringify([scene, match?._id, match?.roundId, rankingLoaded, rows.map(({ nickname, participantNo, submitted, score, usedTime, rank }) => (
    [nickname, participantNo, submitted, score, usedTime, rank]
  ))]);
  if (!sceneChanged && fingerprint === renderedItems) return;
  renderedItems = fingerprint;
  if (scene === 'waiting') renderWaiting(participants);
  if (scene === 'playing' || scene === 'submitted') renderParticipants(participants, scene);
  if (scene === 'ranking') renderRanking(rows);
  if (scene === 'lottery') renderLottery(rows);
}

function showScene(scene) {
  currentScene = scene;
  document.querySelectorAll('.scene').forEach(element => {
    element.classList.toggle('active', element.id === 'scene-' + scene);
  });
}

function updateClock() {
  if (!match) return;
  const now = Date.now() + clockOffset;
  if (currentScene === 'countdown') {
    const deadline = arenaTimestamp(match.countdownEndTime);
    const next = String(Math.ceil(Math.max(0, deadline - now) / 1000) || 'GO');
    const label = element('cd-num');
    if (label.textContent !== next) {
      label.style.animation = 'none';
      void label.offsetWidth;
      label.style.animation = '';
      label.textContent = next;
    }
  } else if (currentScene === 'playing') {
    const start = arenaTimestamp(match.startTime);
    const deadline = arenaTimestamp(match.deadline) || start + (match.duration || 120) * 1000;
    const remaining = deadline - now;
    const timer = element('play-timer');
    timer.textContent = arenaClock(remaining);
    timer.classList.toggle('urgent', remaining <= 30_000);
  } else if (currentScene === 'submitted') {
    const remaining = arenaTimestamp(match.revealAt) - now;
    element('sub-stage-hint').textContent = remaining > 0
      ? '正在确认交卷 · ' + arenaClock(remaining)
      : '等待主持人揭晓排名…';
  }
}

function renderWaiting(participants) {
  const children = participants.map((person, index) => {
    const bubble = node('div', 'bubble');
    bubble.style.setProperty('--bf', (3 + index % 5 * 0.4) + 's');
    bubble.style.setProperty('--bd', (index % 4) * 0.25 + 's');
    const tint = tints[index % tints.length];
    bubble.append(face(person, 'f-bubble', '', '0 0 20px ' + tint));
    appendName(bubble, 'b-name', person);
    return bubble;
  });
  element('bubble-stage').replaceChildren(...children);
}

function renderParticipants(participants, scene) {
  const awaitingRanking = scene === 'submitted';
  const nodes = participants.map(person => {
    const card = node('div', awaitingRanking ? 'sub-item' : 'play-item');
    const state = person.submitted ? 'done' : awaitingRanking ? 'pending' : '';
    card.append(face(person, awaitingRanking ? 'f-sub' : 'f-play', state));
    appendName(card, awaitingRanking ? 'sub-name' : 'play-name', person);
    if (awaitingRanking) {
      card.append(node('div', person.submitted ? 'sub-tag' : 'sub-tag pending', person.submitted ? '✓ 已交卷' : '未交卷'));
    }
    return card;
  });
  element(awaitingRanking ? 'sub-grid' : 'play-grid').replaceChildren(...nodes);
}

function renderRanking(scores) {
  const cards = scores.slice(0, 3).map((score, index) => {
    const rank = index + 1;
    const column = node('div', 'podium-col pc-' + rank);
    const avatar = node('div', 'p-avatar pa-' + rank);
    avatar.append(node('span', 'face-txt', [...nameOf(score).trim()][0] || '？'));
    const timeLabel = score.usedTime == null ? '' : '⏱ ' + (score.usedTime / 1000).toFixed(2) + '秒';
    column.append(
      node('div', index === 0 ? 'p-crown' : 'p-crown-ph', '👑'),
      avatar,
      node('div', 'p-badge pb-' + rank, score.rank || rank),
    );
    appendName(column, 'p-name', score);
    column.append(
      node('div', 'p-score ps-' + rank, score.score ?? '—'),
      node('div', 'p-time', timeLabel),
      node('div', 'p-base pb' + rank),
    );
    return column;
  });
  const emptyLabel = rankingLoaded ? '暂无已提交成绩' : '正在同步最终排名…';
  element('podium-stage').replaceChildren(...(cards.length ? cards : [node('p', 'sub-hint', emptyLabel)]));
}

function renderLottery(winners) {
  const box = element('lot-winners');
  box.classList.toggle('compact', winners.length > 10);
  const emojis = ['🎁', '🎊', '🎉', '🎈', '⭐', '🌟', '✨', '🍀'];
  const cards = winners.map((winner, index) => {
    const card = node('div', 'winner-card');
    card.style.animationDelay = index * 0.12 + 's';
    card.append(
      node('div', 'winner-emoji', emojis[index % emojis.length]),
      face(winner, 'f-winner'),
    );
    appendName(card, 'winner-name', winner);
    return card;
  });
  box.replaceChildren(...(cards.length ? cards : [node('p', 'sub-hint', '暂无中奖结果')]));
}

function setupQr() {
  const configured = window.HONGQI_CONFIG?.signupQrUrl;
  if (!configured) return;
  try {
    const url = new URL(configured, location.href);
    if (url.protocol !== 'https:' && url.origin !== location.origin) return;
    const img = element('qr-img');
    img.addEventListener('load', () => { element('qr-box').hidden = false; });
    img.addEventListener('error', () => { element('qr-box').hidden = true; });
    img.referrerPolicy = 'no-referrer';
    img.src = url.href;
  } catch (error) {
    element('qr-box').hidden = true;
  }
}

function makeStars() {
  const stars = element('stars');
  const random = (min, max) => Math.random() * (max - min) + min;
  for (const [count, kind, min, max] of [[130, 'dim', 0.4, 1.8], [45, 'glow', 1, 2.2], [8, 'bright', 1.8, 2.6]]) {
    for (let index = 0; index < count; index += 1) {
      const star = node('div', 'star st-' + kind);
      const size = random(min, max).toFixed(1) + 'px';
      star.style.width = size;
      star.style.height = size;
      star.style.left = random(0, 100).toFixed(1) + '%';
      star.style.top = random(0, 100).toFixed(1) + '%';
      star.style.setProperty('--mn', random(0, 0.2).toFixed(2));
      star.style.setProperty('--mx', random(0.6, 1).toFixed(2));
      star.style.setProperty('--d', random(2, 6).toFixed(1) + 's');
      star.style.setProperty('--dl', random(0, 5).toFixed(1) + 's');
      stars.append(star);
    }
  }
}

setupQr();
makeStars();
