const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helpers');

const OWNER = 'owner@example.com';
const DAY = 24 * 3600 * 1000;
const GENERIC = { ok: true, message: 'Agar ye email dukaan ka hai, to OTP bhej diya gaya hai.' };

async function setupOwner(s) {
  const r1 = await s.call('POST', '/api/auth/setup', { shopName: 'Test Dukan', upi: 'test@upi', email: OWNER, setupCode: '123456', captcha: 'tok' });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  const code = s.mails.at(-1).code;
  const r2 = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  return r2;
}

async function loggedOutOwner() {
  const s = await startTestServer();
  try {
    await setupOwner(s);
    await s.call('POST', '/api/auth/logout');
    s.cookie = '';
    return s;
  } catch (e) {
    await s.close(); // don't leave a server open when setup fails
    throw e;
  }
}

test('setup → otp → logged in with a secure session cookie', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const r = await setupOwner(s);
  const set = r.headers.get('set-cookie');
  assert.match(set, /ud_session=[0-9a-f]{64}/);
  assert.match(set, /HttpOnly/i);
  assert.match(set, /SameSite=Strict/i);
  assert.match(set, /Max-Age=2592000/);
  assert.equal(s.mails[0].to, OWNER);
  assert.equal(s.mails[0].shopName, 'Test Dukan');
  assert.match(s.mails[0].code, /^\d{6}$/);
  const me = await s.call('GET', '/api/auth/me');
  assert.deepEqual(me.data, { loggedIn: true, email: OWNER });
  const pub = await s.call('GET', '/api/public/shop');
  assert.equal(pub.data.needsSetup, false);
  assert.equal(pub.data.name, 'Test Dukan');
});

test('setup refused with wrong setup code, and the failure counts', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const r = await s.call('POST', '/api/auth/setup', { shopName: 'X', upi: '', email: OWNER, setupCode: '000000', captcha: 'tok' });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'setup_code');
  assert.equal(r.data.triesLeft, 4);
  assert.equal(s.mails.length, 0);
});

test('setup refused once an owner exists', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  await setupOwner(s);
  const r = await s.call('POST', '/api/auth/setup', { shopName: 'Hacker', upi: '', email: 'x@evil.com', setupCode: '123456', captcha: 'tok' });
  assert.equal(r.status, 409);
});

test('wrong email gets the same reply and sends nothing', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  const before = s.mails.length;
  const wrong = await s.call('POST', '/api/auth/request-otp', { email: 'guess@example.com', captcha: 'tok' });
  const right = await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  assert.equal(wrong.status, 200);
  assert.deepEqual(wrong.data, GENERIC);
  assert.deepEqual(right.data, GENERIC);
  assert.equal(s.mails.length, before + 1);
  assert.equal(s.mails.at(-1).to, OWNER);
});

test('email match ignores case and spaces', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  const before = s.mails.length;
  await s.call('POST', '/api/auth/request-otp', { email: '  Owner@Example.COM ', captcha: 'tok' });
  assert.equal(s.mails.length, before + 1);
});

test('5 requests with a wrong email → blocked for 600 s', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  let r;
  for (let i = 0; i < 5; i++) r = await s.call('POST', '/api/auth/request-otp', { email: 'guess@example.com', captcha: 'tok' });
  assert.equal(r.status, 429);
  assert.equal(r.data.error, 'blocked');
  assert.equal(r.data.retryAfterSec, 600);
  assert.match(r.data.message, /10 minute baad dobara try karo/);
});

test('5 requests with the right email block the same way (no way to tell emails apart)', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  const statuses = [];
  for (let i = 0; i < 5; i++) {
    statuses.push((await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' })).status);
    s.clock.advance(61000);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 429]);
});

test('captcha fail → 400 and counts', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  s.captcha.pass = false;
  const before = s.mails.length;
  const r = await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'captcha');
  assert.equal(r.data.triesLeft, 4);
  assert.equal(s.mails.length, before);
});

test('correct otp logs in and resets the count', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  for (let i = 0; i < 3; i++) await s.call('POST', '/api/auth/request-otp', { email: 'guess@example.com', captcha: 'tok' });
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  const ok = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: s.mails.at(-1).code });
  assert.equal(ok.status, 200);
  await s.call('POST', '/api/auth/logout');
  const r = await s.call('POST', '/api/auth/request-otp', { email: 'guess@example.com', captcha: 'tok' });
  assert.equal(r.status, 200); // would be the 5th failure (blocked) without the reset
});

test('otp expires after 5 minutes', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  s.clock.advance(5 * 60000 + 1);
  const r = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: s.mails.at(-1).code });
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'otp_invalid');
});

test('3 wrong codes cancel the otp', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  const code = s.mails.at(-1).code;
  const bad = code === '000000' ? '111111' : '000000';
  const errs = [];
  for (let i = 0; i < 3; i++) errs.push((await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: bad })).data.error);
  assert.deepEqual(errs, ['otp_invalid', 'otp_invalid', 'otp_invalid']);
  const r = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code });
  assert.equal(r.status, 429); // 1 request + 3 wrong + this = 5 tries → blocked
});

test('the 4th try with the right code after 3 wrong is refused', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  const code = s.mails.at(-1).code;
  const bad = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 3; i++) await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: bad });
  // lift the IP block so only the OTP rule decides
  s.db.prepare('DELETE FROM ip_attempts').run();
  const r = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code });
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'otp_invalid');
});

test('resend within 60 s sends no second email but replies the same', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  const n = s.mails.length;
  s.clock.advance(30000);
  const r = await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  assert.deepEqual(r.data, GENERIC);
  assert.equal(s.mails.length, n);
});

test('at most 5 otp emails an hour to the owner', async (t) => {
  const s = await loggedOutOwner(); // setup already sent 1
  t.after(s.close);
  for (let i = 0; i < 6; i++) {
    s.clock.advance(61000);
    s.db.prepare('DELETE FROM ip_attempts').run(); // spread over many IPs in real life
    await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  }
  assert.equal(s.mails.length, 5);
});

test('a new otp cancels the old one', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  const first = s.mails.at(-1).code;
  s.clock.advance(61000);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  const second = s.mails.at(-1).code;
  if (first !== second) {
    const r = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: first });
    assert.equal(r.status, 401);
  }
  const ok = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: second });
  assert.equal(ok.status, 200);
});

test('otps are stored only as hashes', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  const code = s.mails.at(-1).code;
  const rows = s.db.prepare('SELECT code_hash FROM otps').all();
  assert.ok(rows.every((r) => r.code_hash !== code && r.code_hash.length === 64));
});

test('session lasts 30 days, refreshed on use; expired → 401', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  await setupOwner(s);
  s.clock.advance(29 * DAY);
  assert.equal((await s.call('GET', '/api/auth/me')).status, 200);
  s.clock.advance(29 * DAY);
  assert.equal((await s.call('GET', '/api/auth/me')).status, 200);
  s.clock.advance(31 * DAY);
  const r = await s.call('GET', '/api/auth/me');
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'login_required');
});

test('sessions are stored only as hashes', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  await setupOwner(s);
  const token = s.cookie.split('=')[1];
  const row = s.db.prepare('SELECT token_hash FROM sessions').get();
  assert.notEqual(row.token_hash, token);
});

test('logout ends this session', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  await setupOwner(s);
  const token = s.cookie;
  await s.call('POST', '/api/auth/logout');
  s.cookie = token;
  assert.equal((await s.call('GET', '/api/auth/me')).status, 401);
});

test('logout-all kills every session', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  await setupOwner(s);
  const phone = s.cookie;
  await s.call('POST', '/api/auth/logout');
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' });
  await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: s.mails.at(-1).code });
  const laptop = s.cookie;
  // log the phone back in, then "Sab devices se logout" from the laptop
  s.cookie = phone;
  assert.equal((await s.call('GET', '/api/auth/me')).status, 401); // phone was logged out above
  s.cookie = laptop;
  assert.equal((await s.call('POST', '/api/auth/logout-all')).status, 200);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  s.cookie = laptop;
  assert.equal((await s.call('GET', '/api/auth/me')).status, 401);
});

test('a blocked IP can still load the public shop info', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  for (let i = 0; i < 5; i++) await s.call('POST', '/api/auth/request-otp', { email: 'guess@example.com', captcha: 'tok' });
  const r = await s.call('GET', '/api/public/shop');
  assert.equal(r.status, 200);
  assert.equal(r.data.name, 'Test Dukan');
});

test('blocked IP gets 429 on every login action', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  for (let i = 0; i < 5; i++) await s.call('POST', '/api/auth/request-otp', { email: 'guess@example.com', captcha: 'tok' });
  const r = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: '123456' });
  assert.equal(r.status, 429);
});

test('review #2: verify-otp replies the same for a wrong email and the owner email', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  await s.call('POST', '/api/auth/request-otp', { email: OWNER, captcha: 'tok' }); // owner has a live OTP
  const code = s.mails.at(-1).code;
  const bad = code === '000000' ? '111111' : '000000';
  const wrongEmail = await s.call('POST', '/api/auth/verify-otp', { email: 'guess@example.com', code: bad });
  const rightEmail = await s.call('POST', '/api/auth/verify-otp', { email: OWNER, code: bad });
  assert.equal(wrongEmail.status, rightEmail.status);
  const strip = ({ triesLeft, ...rest }) => rest; // tries left differs only because each call is one more try
  assert.deepEqual(strip(wrongEmail.data), strip(rightEmail.data));
  assert.equal(rightEmail.data.error, 'otp_invalid');
});

test('review #3: request-otp does not wait for the email to be sent', async (t) => {
  const s = await startTestServer({ app: { mailer: { devMode: false, sendOtp: () => new Promise((r) => setTimeout(r, 400)) } } });
  t.after(s.close);
  s.db.prepare("UPDATE shop SET name = 'Test Dukan', owner_email = ?, owner_verified = 1 WHERE id = 1").run(OWNER);
  const time = async (email) => {
    const t0 = performance.now();
    await s.call('POST', '/api/auth/request-otp', { email, captcha: 'tok' });
    return performance.now() - t0;
  };
  const wrong = await time('guess@example.com');
  const right = await time(OWNER);
  assert.ok(right < 200, `owner email reply took ${Math.round(right)} ms (would reveal the owner email)`);
  assert.ok(Math.abs(right - wrong) < 150, `wrong ${Math.round(wrong)} ms vs right ${Math.round(right)} ms`);
});

test('review #4: behind a proxy the real client IP (rightmost) is used, so faking X-Forwarded-For does not reset tries', async (t) => {
  const s = await startTestServer({ app: { trustProxy: true } });
  t.after(s.close);
  await loginOwnerViaProxy(s);
  let r;
  for (let i = 0; i < 5; i++) {
    r = await s.call('POST', '/api/auth/request-otp', { email: 'guess@example.com', captcha: 'tok' }, { headers: { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.7` } });
  }
  assert.equal(r.status, 429);
  const rows = s.db.prepare('SELECT ip FROM ip_attempts').all().map((x) => x.ip);
  assert.deepEqual(rows, ['203.0.113.7']);
});

async function loginOwnerViaProxy(s) {
  s.db.prepare("UPDATE shop SET name = 'Test Dukan', owner_email = ?, owner_verified = 1 WHERE id = 1").run(OWNER);
}

test('login events are recorded', async (t) => {
  const s = await loggedOutOwner();
  t.after(s.close);
  const events = s.db.prepare('SELECT event FROM login_events ORDER BY id').all().map((r) => r.event);
  assert.deepEqual(events, ['otp_sent', 'login_ok']);
});
