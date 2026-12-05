'use strict';

window.createArenaClient = function createArenaClient(loginAction) {
  let cloud;
  let auth;
  let token = '';

  async function call(type, details = {}) {
    const response = await cloud.callFunction({
      name: 'admin',
      data: { ...details, type, ...(token ? { token } : {}) },
      parse: true,
    });
    const result = response.result;
    if (!result || result.code !== 0) {
      const error = new Error(result?.msg || response.message || '请求失败');
      error.code = result?.code || response.code;
      throw error;
    }
    return result;
  }

  return {
    async login(password) {
      if (!window.isSecureContext) throw new Error('请使用 HTTPS 或本机预览地址打开页面');
      const { cloudEnv, cloudRegion } = window.HONGQI_CONFIG || {};
      if (!cloudEnv) throw new Error('请先复制 web/config.example.js 为 web/config.js 并填写环境 ID');
      if (!window.cloudbase) throw new Error('缺少 CloudBase SDK，请先运行 sh web/prepare-assets.sh');
      if (!cloud) {
        cloud = window.cloudbase.init({ env: cloudEnv, ...(cloudRegion ? { region: cloudRegion } : {}) });
        auth = cloud.auth({ persistence: 'session' });
      }
      if (!await auth.hasLoginState()) await auth.signInAnonymously();
      const result = await call(loginAction, { password });
      if (typeof result.token !== 'string' || !result.token) throw new Error('云函数没有返回登录会话');
      token = result.token;
    },
    request(type, details) {
      if (!token) throw new Error('请先登录');
      return call(type, details);
    },
    logout() {
      token = '';
    },
  };
};

window.arenaTimestamp = function arenaTimestamp(value) {
  if (typeof value === 'number') return value;
  return value ? Date.parse(value) || 0 : 0;
};

window.arenaClock = function arenaClock(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  return minutes + ':' + String(seconds % 60).padStart(2, '0');
};
