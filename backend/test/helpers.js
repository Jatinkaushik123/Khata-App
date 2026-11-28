// Test utilities: a fresh in-memory database, a fake clock, and stubs for Google and Gmail.
const { openDb } = require('../db');
const { createApp } = require('../app');

const TEST_SITE_KEY = '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI';
const START = Date.UTC(2026, 10, 28, 6, 30); // 28 Nov 2026, 12:00 IST

async function startTestServer(overrides = {}) {
  const db = overrides.db || openDb(':memory:');
  const clock = { t: overrides.startAt || START, advance(ms) { this.t += ms; } };
  const mails = [];
  const captcha = { pass: true, calls: 0 };
  const app = createApp({
    db,
    now: () => clock.t,
    verifyCaptcha: async (token) => { captcha.calls++; return captcha.pass && !!token; },
    mailer: { devMode: false, sendOtp: async (to, code, shopName) => { mails.push({ to, code, shopName }); } },
    siteKey: TEST_SITE_KEY,
    usingTestKeys: true,
    setupCode: '123456',
    ...overrides.app,
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Tiny HTTP client that remembers the session cookie like a browser would.
  let cookie = '';
  async function call(method, path, body, { raw, headers = {}, noCookie } = {}) {
    const h = { ...headers };
    if (cookie && !noCookie) h.cookie = cookie;
    let payload;
    if (raw !== undefined) payload = raw;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = /ud_session=([^;]*)/.exec(set);
      if (m) cookie = m[1] ? `ud_session=${m[1]}` : '';
    }
    const text = await res.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch (_) { /* not JSON */ }
    return { status: res.status, headers: res.headers, data, text };
  }

  return {
    base, db, clock, mails, captcha, app, call,
    get cookie() { return cookie; },
    set cookie(v) { cookie = v; },
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}

/** Run first-time setup + OTP so the test client holds an owner session. */
async function loginOwner(s, email = 'owner@example.com') {
  const r1 = await s.call('POST', '/api/auth/setup', { shopName: 'Test Dukan', upi: 'test@upi', email, setupCode: '123456', captcha: 'tok' });
  if (r1.status !== 200) throw new Error(`setup failed: ${r1.status} ${JSON.stringify(r1.data)}`);
  const r2 = await s.call('POST', '/api/auth/verify-otp', { email, code: s.mails.at(-1).code });
  if (r2.status !== 200) throw new Error(`verify failed: ${r2.status} ${JSON.stringify(r2.data)}`);
}

module.exports = { startTestServer, loginOwner, TEST_SITE_KEY, START };
