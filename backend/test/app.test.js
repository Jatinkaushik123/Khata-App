const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, TEST_SITE_KEY } = require('./helpers');
const { todayIST, toPaise, toRupees, addDaysStr } = require('../util');

test('serves the frontend', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const r = await s.call('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.text, /<title>UdhaarDesk<\/title>/);
});

test('sets security headers', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const r = await s.call('GET', '/');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy'), /https:\/\/www\.google\.com\/recaptcha\//);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('public shop on empty db', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const r = await s.call('GET', '/api/public/shop');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { name: '', hasLogo: false, needsSetup: true, siteKey: TEST_SITE_KEY, testKeys: true, blockedSec: 0 });
});

test('public shop tells a blocked visitor how long they must wait', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  s.db.prepare('INSERT INTO ip_attempts (ip, failures, blocked_until, updated_at) VALUES (?, 5, ?, ?)')
    .run('127.0.0.1', s.clock.t + 120000, s.clock.t);
  const r = await s.call('GET', '/api/public/shop');
  assert.equal(r.data.blockedSec, 120);
});

test('todayIST uses India time', () => {
  assert.equal(todayIST(Date.UTC(2026, 10, 28, 18, 45)), '2026-11-29'); // 00:15 IST
  assert.equal(todayIST(Date.UTC(2026, 10, 28, 18, 29)), '2026-11-28'); // 23:59 IST
  assert.equal(addDaysStr('2026-11-28', -6), '2026-11-22');
  assert.equal(addDaysStr('2026-03-01', -1), '2026-02-28');
});

test('paise round-trip', () => {
  assert.equal(toPaise(12.3), 1230);
  assert.equal(toRupees(1230), 12.3);
  assert.equal(toPaise(0.1 + 0.2), 30);
});
