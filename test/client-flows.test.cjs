const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');

const root = resolve(__dirname, '..');
const source = file => readFileSync(resolve(root, file), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const clock = 1700000000000;
const contest = { _id: 'test-match', roundId: 'test-round', phase: 'ongoing', deadline: clock + 120000 };
const identity = { matchId: contest._id, roundId: contest.roundId };
const receipt = { score: 1, total: 2, usedTime: 5000 };

function stubNavigation(state) {
  return options => {
    state.push(options.url);
    options.success();
  };
}

function miniPage(name, api) {
  const destinations = [];
  const navigation = stubNavigation(destinations);
  const wx = {
    navigateTo: navigation, redirectTo: navigation, reLaunch: navigation,
    showToast() {}, showLoading() {}, hideLoading() {},
    enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}
  };
  const modules = { wx, Date: { now: () => clock } };
  const helpers = { exports: {} };
  vm.runInNewContext(source('miniprogram/contest.js'), { ...modules, module: helpers });

  let page;
  vm.runInNewContext(source('miniprogram/pages/' + name + '/index.js'), {
    ...modules,
    require: id => id === '../../contest' ? helpers.exports : api,
    Page: definition => { page = definition; },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 2, clearInterval() {}
  });
  page.setData = data => Object.assign(page.data, data);
  return { page, destinations };
}

test('cold re-entry uses the existing registration and pins the current round', async () => {
  const actions = [];
  const { page, destinations } = miniPage('index', async action => {
    actions.push(action);
    return { match: contest, registered: true };
  });
  await page.enterContest();
  assert.deepEqual(actions, ['getMyStatus']);
  assert.deepEqual(destinations, ['/pages/quiz/index?matchId=test-match&roundId=test-round']);
});

test('a resumed quiz recognizes early close and submits the pinned round immediately', async () => {
  const submissions = [];
  const { page, destinations } = miniPage('quiz', async (action, details) => {
    if (action === 'getMyStatus') {
      const match = details.lightweight ? { ...contest, phase: 'submitted', deadline: clock, closeAt: clock + 60000 } : contest;
      return { match, serverTime: clock };
    }
    if (action === 'drawQuestions') {
      return { paper: { questions: [{ _id: 'one' }, { _id: 'two' }], answered: ['one'] } };
    }
    assert.equal(action, 'submitPaper');
    submissions.push({ ...details });
    return receipt;
  });
  page.onLoad(identity);
  page.onShow();
  await settle();
  assert.equal(page.data.currentIndex, 1);
  assert.equal(page.data.timeLeft, 120);
  await page.pollStatus(page.epoch);
  assert.deepEqual(submissions, [identity]);
  assert.deepEqual(destinations, ['/pages/result/index?matchId=test-match&roundId=test-round']);
});

test('an answer with a lost acknowledgment is retried unchanged', async () => {
  const saves = [];
  const { page } = miniPage('quiz', async (action, details) => {
    if (action === 'getMyStatus') return { match: contest, serverTime: clock };
    if (action === 'drawQuestions') return { paper: { questions: [{ _id: 'one' }, { _id: 'two' }], answered: [] } };
    assert.equal(action, 'submitAnswer');
    saves.push({ ...details });
    if (saves.length === 1) throw Object.assign(new Error('temporary connection loss'), { retryable: true });
    return { answer: 'C' };
  });
  page.onLoad(identity);
  page.onShow();
  await settle();
  page.onSelectAnswer({ currentTarget: { dataset: { answer: 'C' } } });
  await page.onNext();
  assert.equal(page.data.pendingSave, true);
  page.onSelectAnswer({ currentTarget: { dataset: { answer: 'A' } } });
  await page.onNext();
  const expected = { ...identity, questionId: 'one', answer: 'C' };
  assert.deepEqual(saves, [expected, expected]);
  assert.equal(page.data.currentIndex, 1);
});

test('the result page reads the score and question count from the pinned server receipt', async () => {
  const { page } = miniPage('result', async (action, details) => {
    assert.equal(action, 'getMyStatus');
    assert.deepEqual({ ...details }, identity);
    return { receipt };
  });
  page.onLoad(identity);
  await settle();
  assert.equal(page.data.receipt.score, 1);
  assert.equal(page.data.receipt.total, 2);
  assert.equal(page.data.usedTime, '5.00');
});

function element() {
  const listeners = new Map();
  return {
    textContent: '', children: [], style: { setProperty() {} }, dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener: (type, listener) => listeners.set(type, listener),
    emit(type, event) { return listeners.get(type)?.(event); },
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
    insertCell() { const cell = element(); this.append(cell); return cell; },
    focus() {}
  };
}

function webContext(client) {
  const fields = new Map();
  const get = id => {
    if (!fields.has(id)) fields.set(id, element());
    return fields.get(id);
  };
  const document = {
    hidden: false,
    getElementById: get,
    createElement: element,
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const context = vm.createContext({
    document, window: {}, createArenaClient: () => client, arenaTimestamp: value => Number(value) || 0,
    arenaClock: () => '00:00', arenaParticipantLabel: person => [person.nickname, person.participantNo].filter(Boolean).join(' · '),
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 2, clearInterval() {}
  });
  return { get, context };
}

function deferred() {
  let resolve;
  const promise = new Promise(fulfill => { resolve = fulfill; });
  return { promise, resolve };
}

test('admin dashboard keeps the newest response, restores winners and permits a new contest', async () => {
  const firstResponse = deferred();
  const secondResponse = deferred();
  const requests = [firstResponse, secondResponse];
  const { get, context } = webContext({ request: () => requests.shift().promise });
  vm.runInContext(source('web/admin/index.js'), context);
  vm.runInContext('signedIn = true', context);
  const first = context.fetchDashboard(false);
  const second = context.fetchDashboard(false);
  const old = { ...contest, phase: 'ended' };
  const fresh = { ...contest, phase: 'lottery', lotteryResult: [{ nickname: 'Demo', participantNo: 'S1' }] };
  secondResponse.resolve({ match: fresh });
  await second;
  firstResponse.resolve({ match: old });
  await first;
  assert.equal(get('match-badge').textContent, '已抽奖');
  assert.equal(get('lottery-result').children[0].textContent, '🎁 Demo · S1');
  assert.equal(get('btn-create').disabled, false);
  assert.equal(get('btn-lottery').disabled, true);
});

test('admin reset confirms that history remains and reloads the fresh round', async () => {
  const requests = [];
  const confirmations = [];
  let allowReset = false;
  const { get, context } = webContext({
    async request(action, details) {
      requests.push({ action, details });
      if (action === 'resetMatch') return { code: 0 };
      return { match: { ...contest, roundId: 'fresh-round', phase: 'waiting' } };
    }
  });
  context.confirm = message => {
    confirmations.push(message);
    return allowReset;
  };
  context.finished = {
    ...contest, phase: 'lottery', lotteryResult: [{ nickname: 'Demo', participantNo: 'S1' }]
  };
  vm.runInContext(source('web/admin/index.js'), context);
  vm.runInContext('signedIn = dashboardReady = true; renderDashboard({ match: finished });', context);
  await context.resetMatch();
  assert.deepEqual(requests, []);
  assert.match(confirmations[0], /沿用报名名单和本场的题库版本.*旧轮次记录会保留/);

  allowReset = true;
  await context.resetMatch();
  assert.equal(requests[0].action, 'resetMatch');
  assert.deepEqual({ ...requests[0].details }, identity);
  assert.equal(requests[1].action, 'getDashboard');
  assert.equal(get('match-badge').textContent, '等待开始');
  assert.equal(get('lottery-result').children.length, 0);
});

test('question imports check file, row and UTF-8 sizes before replacing the active bank', async () => {
  const requests = [];
  const { get, context } = webContext({
    async request(action, details) {
      requests.push({ action, details });
      if (action === 'importQuestions') return { imported: 1 };
      if (action === 'getQuestionCount') return { count: 1 };
      return { match: null };
    }
  });
  const confirmations = [];
  let allowReplacement = false;
  let rows;
  context.TextEncoder = TextEncoder;
  context.confirm = message => {
    confirmations.push(message);
    return allowReplacement;
  };
  context.XLSX = context.window.XLSX = {
    read: () => ({ SheetNames: ['题目'], Sheets: { 题目: {} } }),
    utils: { sheet_to_json: () => rows }
  };
  vm.runInContext(source('web/admin/index.js'), context);
  vm.runInContext('signedIn = dashboardReady = true', context);
  const headers = ['题目', '选项A', '选项B', '选项C', '选项D', '正确答案'];
  const question = ['示例题', '甲', '乙', '丙', '丁', 'b'];
  const upload = (fileSize = 1024) => context.importQuestions({
    currentTarget: { files: [{ size: fileSize, arrayBuffer: async () => new ArrayBuffer(0) }] }
  });

  rows = [headers, question];
  await upload(5 * 1024 * 1024 + 1);
  assert.match(get('import-status').textContent, /不能超过 5 MB/);
  rows = [headers, ...Array.from({ length: 501 }, () => question)];
  await upload();
  assert.match(get('import-status').textContent, /最多保留 500 道题/);
  const longQuestion = ['题'.repeat(2000), ...question.slice(1)];
  rows = [headers, ...Array.from({ length: 90 }, () => longQuestion)];
  await upload();
  assert.match(get('import-status').textContent, /超过 512 KiB/);
  assert.deepEqual(confirmations, []);
  assert.deepEqual(requests, []);

  rows = [headers, question];
  await upload();
  assert.equal(get('import-status').textContent, '已取消导入');
  assert.deepEqual(requests, []);
  allowReplacement = true;
  await upload();
  assert.deepEqual(confirmations, ['用这 1 道题替换当前活动题库？', '用这 1 道题替换当前活动题库？']);
  assert.equal(requests[0].action, 'importQuestions');
  assert.equal(requests[0].details.bankId, 'default');
  assert.deepEqual({ ...requests[0].details.questions[0] }, { question: '示例题', A: '甲', B: '乙', C: '丙', D: '丁', answer: 'B' });
  assert.equal(get('import-status').textContent, '已替换活动题库，现有 1 道题');
  assert.equal(get('stat-questions').textContent, 1);
});

test('screen summary polling retains participant details until the round changes', () => {
  const { get, context } = webContext({});
  vm.runInContext(source('web/screen/index.js'), context);
  const waiting = { ...contest, phase: 'waiting' };
  context.render({ match: waiting, totalUsers: 1, participants: [{ nickname: 'Demo', participantNo: 'S1' }] });
  assert.equal(get('bubble-stage').children.length, 1);
  context.render({ match: waiting, totalUsers: 1 });
  assert.equal(get('bubble-stage').children.length, 1);
  context.render({ match: { ...waiting, roundId: 'new-round' }, totalUsers: 0 });
  assert.equal(get('bubble-stage').children.length, 0);
});

test('screen logout sends the previous role token to the revocation endpoint', async () => {
  const sent = [];
  const transport = {
    auth: () => ({ hasLoginState: async () => true }),
    async callFunction({ data }) {
      sent.push({ ...data });
      return { result: data.type === 'screenLogin' ? { code: 0, token: 'mock-screen-token' } : { code: 0 } };
    }
  };
  const window = {
    isSecureContext: true,
    HONGQI_CONFIG: { cloudEnv: 'synthetic-test' },
    cloudbase: { init: () => transport }
  };
  vm.runInNewContext(source('web/client.js'), { window });
  const client = window.createArenaClient('screenLogin');
  await client.login('synthetic-screen-password');
  await client.logout();
  assert.deepEqual(sent[1], { type: 'screenLogout', token: 'mock-screen-token' });
  assert.throws(() => client.request('getScreenState'), /请先登录/);
});
