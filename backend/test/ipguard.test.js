const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../db');
const { createIpGuard, logEvent, MAX_FAILURES, BLOCK_MS, FORGET_MS } = require('../ipguard');

function setup() {
  const db = openDb(':memory:');
  const clock = { t: Date.UTC(2026, 10, 28, 6, 30) };
  const guard = createIpGuard(db, () => clock.t);
  return { db, clock, guard };
}

test('limits are 5 failures, 10 minute block, forget after 1 hour', () => {
  assert.equal(MAX_FAILURES, 5);
  assert.equal(BLOCK_MS, 600000);
  assert.equal(FORGET_MS, 3600000);
});

test('4 failures not blocked, triesLeft 1', () => {
  const { guard } = setup();
  let r;
  for (let i = 0; i < 4; i++) r = guard.fail('1.1.1.1');
  assert.equal(r.blocked, false);
  assert.equal(r.triesLeft, 1);
  assert.equal(guard.check('1.1.1.1').blocked, false);
});

test('5th failure blocks for 600 s', () => {
  const { guard } = setup();
  let r;
  for (let i = 0; i < 5; i++) r = guard.fail('1.1.1.1');
  assert.deepEqual({ blocked: r.blocked, retryAfterSec: r.retryAfterSec }, { blocked: true, retryAfterSec: 600 });
  assert.deepEqual(guard.check('1.1.1.1'), { blocked: true, retryAfterSec: 600 });
});

test('retryAfterSec counts down while blocked', () => {
  const { guard, clock } = setup();
  for (let i = 0; i < 5; i++) guard.fail('1.1.1.1');
  clock.t += 4 * 60000 + 30000; // 4.5 minutes later
  assert.equal(guard.check('1.1.1.1').retryAfterSec, 330);
});

test('block lifts after 10 min and gives 5 fresh tries', () => {
  const { guard, clock } = setup();
  for (let i = 0; i < 5; i++) guard.fail('1.1.1.1');
  clock.t += 600001;
  assert.equal(guard.check('1.1.1.1').blocked, false);
  for (let i = 0; i < 4; i++) assert.equal(guard.fail('1.1.1.1').blocked, false);
  assert.equal(guard.fail('1.1.1.1').blocked, true);
});

test('success resets the count', () => {
  const { guard } = setup();
  for (let i = 0; i < 3; i++) guard.fail('1.1.1.1');
  guard.reset('1.1.1.1');
  let r;
  for (let i = 0; i < 4; i++) r = guard.fail('1.1.1.1');
  assert.equal(r.blocked, false);
});

test('idle count forgotten after 1 hour', () => {
  const { guard, clock } = setup();
  for (let i = 0; i < 4; i++) guard.fail('1.1.1.1');
  clock.t += 3600001;
  assert.equal(guard.fail('1.1.1.1').triesLeft, 4);
});

test('block persists across reopening the database', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ud-ipguard-'));
  const file = path.join(dir, 'test.db');
  const now = () => Date.UTC(2026, 10, 28, 6, 30);
  const db1 = openDb(file);
  const g1 = createIpGuard(db1, now);
  for (let i = 0; i < 5; i++) g1.fail('1.1.1.1');
  db1.close();
  const db2 = openDb(file);
  // Windows keeps the file locked while open: close before deleting the folder.
  t.after(() => { db2.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.equal(createIpGuard(db2, now).check('1.1.1.1').blocked, true);
});

test('IPs are independent', () => {
  const { guard } = setup();
  for (let i = 0; i < 5; i++) guard.fail('1.1.1.1');
  assert.equal(guard.check('2.2.2.2').blocked, false);
});

test('logEvent records login events and keeps the newest 500', () => {
  const { db } = setup();
  for (let i = 0; i < 505; i++) logEvent(db, 1000 + i, '1.1.1.1', 'login_fail');
  const rows = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS oldest FROM login_events').get();
  assert.equal(rows.n, 500);
  assert.equal(rows.oldest, 1005);
});
