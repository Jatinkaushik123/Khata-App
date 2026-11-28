const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, loginOwner } = require('./helpers');

// Clock in helpers starts at 28 Nov 2026, 12:00 IST.
const TODAY = '2026-11-28';
const cust = (id, name = 'Ramesh Yadav', phone = '') => ({ id, name, phone, created: TODAY });
const entry = (id, cid, over = {}) => ({ id, cid, type: 'u', amount: 450, items: 'Aata 10kg', date: TODAY, ts: 1, ...over });

async function owner(t, opts) {
  const s = await startTestServer(opts);
  t.after(s.close);
  await loginOwner(s);
  return s;
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

test('every data route refuses without a session', async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const routes = [
    ['GET', '/api/data'], ['POST', '/api/entries'], ['DELETE', '/api/entries/e1'],
    ['PATCH', '/api/customers/c1'], ['DELETE', '/api/customers/c1'],
    ['PUT', '/api/shop'], ['PUT', '/api/shop/logo'], ['DELETE', '/api/shop/logo'],
    ['POST', '/api/import'], ['DELETE', '/api/data'], ['GET', '/api/backup'], ['GET', '/api/login-events'],
  ];
  for (const [m, p] of routes) {
    const r = await s.call(m, p, m === 'GET' ? undefined : {});
    assert.equal(r.status, 401, `${m} ${p}`);
  }
});

test('add an entry with a new customer, then load it back', async (t) => {
  const s = await owner(t);
  const r = await s.call('POST', '/api/entries', { entry: entry('e1', 'c1', { amount: 450.5 }), customer: cust('c1', 'Ramesh Yadav', '9876543210') });
  assert.equal(r.status, 201);
  const d = await s.call('GET', '/api/data');
  assert.deepEqual(d.data.shop, { name: 'Test Dukan', upi: 'test@upi', hasLogo: false });
  assert.deepEqual(d.data.customers, [{ id: 'c1', name: 'Ramesh Yadav', phone: '9876543210', reminded: null, created: TODAY }]);
  assert.deepEqual(d.data.entries, [{ id: 'e1', cid: 'c1', type: 'u', amount: 450.5, items: 'Aata 10kg', date: TODAY, ts: 1 }]);
  assert.equal(s.db.prepare('SELECT amount_paise FROM entries').get().amount_paise, 45050);
});

test('sending the same entry twice saves it once', async (t) => {
  const s = await owner(t);
  const body = { entry: entry('e1', 'c1'), customer: cust('c1') };
  assert.equal((await s.call('POST', '/api/entries', body)).status, 201);
  assert.equal((await s.call('POST', '/api/entries', body)).status, 200);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 1);
});

test('entry dates: 6 days back ok, 7 days back and future refused', async (t) => {
  const s = await owner(t);
  await s.call('POST', '/api/entries', { entry: entry('e1', 'c1'), customer: cust('c1') });
  assert.equal((await s.call('POST', '/api/entries', { entry: entry('e2', 'c1', { date: '2026-11-22' }) })).status, 201);
  const old = await s.call('POST', '/api/entries', { entry: entry('e3', 'c1', { date: '2026-11-21' }) });
  assert.equal(old.status, 400);
  assert.equal(old.data.message, 'Tareekh aaj se 7 din pehle tak ki hi ho sakti hai.');
  assert.equal((await s.call('POST', '/api/entries', { entry: entry('e4', 'c1', { date: '2026-11-29' }) })).status, 400);
});

test('near midnight India time, "today" is the Indian date', async (t) => {
  const s = await owner(t, { startAt: Date.UTC(2026, 10, 28, 18, 29) }); // 23:59 IST on 28 Nov
  assert.equal((await s.call('POST', '/api/entries', { entry: entry('e1', 'c1', { date: '2026-11-28' }), customer: cust('c1') })).status, 201);
  assert.equal((await s.call('POST', '/api/entries', { entry: entry('e2', 'c1', { date: '2026-11-29' }) })).status, 400);
});

test('bad amounts and phone numbers are refused', async (t) => {
  const s = await owner(t);
  for (const amount of [0, -5, 1.234, '12', 10000001]) {
    const r = await s.call('POST', '/api/entries', { entry: entry('e1', 'c1', { amount }), customer: cust('c1') });
    assert.equal(r.status, 400, `amount ${amount}`);
  }
  const r = await s.call('POST', '/api/entries', { entry: entry('e1', 'c1'), customer: cust('c1', 'X', '12345') });
  assert.equal(r.status, 400);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
});

test('entry for an unknown customer is refused', async (t) => {
  const s = await owner(t);
  const r = await s.call('POST', '/api/entries', { entry: entry('e1', 'nobody') });
  assert.equal(r.status, 400);
});

test('edit customer and mark reminded', async (t) => {
  const s = await owner(t);
  await s.call('POST', '/api/entries', { entry: entry('e1', 'c1'), customer: cust('c1') });
  assert.equal((await s.call('PATCH', '/api/customers/c1', { name: 'Ramesh Y', phone: '9000012345' })).status, 200);
  assert.equal((await s.call('PATCH', '/api/customers/c1', { reminded: TODAY })).status, 200);
  assert.equal((await s.call('PATCH', '/api/customers/c1', { phone: '123' })).status, 400);
  assert.equal((await s.call('PATCH', '/api/customers/zz', { name: 'X' })).status, 404);
  const c = (await s.call('GET', '/api/data')).data.customers[0];
  assert.deepEqual({ name: c.name, phone: c.phone, reminded: c.reminded }, { name: 'Ramesh Y', phone: '9000012345', reminded: TODAY });
});

test('delete an entry; deleting a customer removes their entries', async (t) => {
  const s = await owner(t);
  await s.call('POST', '/api/entries', { entry: entry('e1', 'c1'), customer: cust('c1') });
  await s.call('POST', '/api/entries', { entry: entry('e2', 'c1') });
  assert.equal((await s.call('DELETE', '/api/entries/e1')).status, 204);
  assert.equal((await s.call('DELETE', '/api/entries/e1')).status, 404);
  assert.equal((await s.call('DELETE', '/api/customers/c1')).status, 204);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 0);
});

test('shop settings save', async (t) => {
  const s = await owner(t);
  assert.equal((await s.call('PUT', '/api/shop', { name: 'Sharma Kirana', upi: 'sharma@ybl' })).status, 200);
  assert.equal((await s.call('PUT', '/api/shop', { name: '', upi: '' })).status, 400);
  assert.equal((await s.call('PUT', '/api/shop', { name: 'X', upi: 'not-a-upi' })).status, 400);
  assert.equal((await s.call('GET', '/api/public/shop')).data.name, 'Sharma Kirana');
});

test('import into an empty khata, second import refused (no duplicates)', async (t) => {
  const s = await owner(t);
  const body = {
    customers: [cust('c1'), cust('c2', 'Sunita Devi')],
    entries: [entry('e1', 'c1', { date: '2026-09-25' }), entry('e2', 'c2', { type: 'j', amount: 100 })],
    shop: { name: 'Browser Name', upi: 'browser@upi' },
  };
  const r = await s.call('POST', '/api/import', body);
  assert.equal(r.status, 201);
  assert.deepEqual(r.data, { customers: 2, entries: 2 });
  const again = await s.call('POST', '/api/import', body);
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'not_empty');
  const d = (await s.call('GET', '/api/data')).data;
  assert.equal(d.customers.length, 2);
  assert.equal(d.shop.name, 'Test Dukan'); // setup's name wins
  assert.equal(d.shop.upi, 'test@upi'); // setup had a UPI, so it stays
});

test('import uses the browser UPI only when setup left it blank', async (t) => {
  const s = await owner(t);
  await s.call('PUT', '/api/shop', { name: 'Test Dukan', upi: '' });
  await s.call('POST', '/api/import', { customers: [cust('c1')], entries: [], shop: { upi: 'browser@upi' } });
  assert.equal((await s.call('GET', '/api/data')).data.shop.upi, 'browser@upi');
});

test('review #6: import accepts old browser data with very long names and notes (trimmed, not refused)', async (t) => {
  const s = await owner(t);
  const longName = 'Bahut Lamba Naam '.repeat(6);   // ~100 characters
  const longItems = 'aata, chawal, dal, '.repeat(40); // ~760 characters
  const r = await s.call('POST', '/api/import', {
    customers: [{ ...cust('c1'), name: longName }],
    entries: [entry('e1', 'c1', { items: longItems, date: '2026-03-01' })],
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const d = (await s.call('GET', '/api/data')).data;
  assert.ok(d.customers[0].name.length <= 60 && longName.startsWith(d.customers[0].name));
  assert.ok(d.entries[0].items.length <= 500 && d.entries[0].items.length > 480);
  assert.ok(longItems.startsWith(d.entries[0].items));
});

test('review #6: an import error names the customer it is about', async (t) => {
  const s = await owner(t);
  const r = await s.call('POST', '/api/import', {
    customers: [cust('c1', 'Ramesh Yadav')],
    entries: [entry('e1', 'c1', { amount: -1, date: '2026-10-12' })],
  });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /Ramesh Yadav/);
  assert.match(r.data.message, /2026-10-12|12 Oct/);
});

test('import is all-or-nothing', async (t) => {
  const s = await owner(t);
  const r = await s.call('POST', '/api/import', {
    customers: [cust('c1')],
    entries: [entry('e1', 'c1'), entry('e2', 'c1', { amount: -1 })],
  });
  assert.equal(r.status, 400);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 0);
});

test('backup round-trips through wipe and import', async (t) => {
  const s = await owner(t);
  await s.call('POST', '/api/entries', { entry: entry('e1', 'c1', { amount: 99.99 }), customer: cust('c1', 'Ramesh', '9876543210') });
  await s.call('PATCH', '/api/customers/c1', { reminded: TODAY });
  const before = (await s.call('GET', '/api/data')).data;
  const backup = await s.call('GET', '/api/backup');
  assert.match(backup.headers.get('content-disposition'), /udhaardesk-backup-2026-11-28\.json/);
  assert.equal((await s.call('DELETE', '/api/data')).status, 204);
  assert.equal((await s.call('GET', '/api/data')).data.customers.length, 0);
  assert.equal((await s.call('POST', '/api/import', backup.data)).status, 201);
  assert.deepEqual((await s.call('GET', '/api/data')).data, before);
});

test('restore with replace swaps the khata in one go', async (t) => {
  const s = await owner(t);
  await s.call('POST', '/api/entries', { entry: entry('e1', 'c1'), customer: cust('c1', 'Old Customer') });
  const r = await s.call('POST', '/api/import', { replace: true, customers: [cust('c9', 'From Backup')], entries: [entry('e9', 'c9', { date: '2026-01-05' })] });
  assert.equal(r.status, 201);
  const d = (await s.call('GET', '/api/data')).data;
  assert.deepEqual(d.customers.map((c) => c.name), ['From Backup']);
  assert.deepEqual(d.entries.map((e) => e.id), ['e9']);
});

test('a bad backup with replace leaves the current khata untouched', async (t) => {
  const s = await owner(t);
  await s.call('POST', '/api/entries', { entry: entry('e1', 'c1'), customer: cust('c1', 'Keep Me') });
  const r = await s.call('POST', '/api/import', { replace: true, customers: [cust('c9')], entries: [entry('e9', 'c9', { amount: -5 })] });
  assert.equal(r.status, 400);
  assert.deepEqual((await s.call('GET', '/api/data')).data.customers.map((c) => c.name), ['Keep Me']);
});

test('wipe keeps the shop and the owner login', async (t) => {
  const s = await owner(t);
  await s.call('POST', '/api/entries', { entry: entry('e1', 'c1'), customer: cust('c1') });
  assert.equal((await s.call('DELETE', '/api/data')).status, 204);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
  assert.equal((await s.call('GET', '/api/auth/me')).status, 200);
  assert.equal((await s.call('GET', '/api/public/shop')).data.name, 'Test Dukan');
});

test('logo: rejects big files and non-images, accepts PNG, served publicly', async (t) => {
  const s = await owner(t);
  const big = await s.call('PUT', '/api/shop/logo', undefined, { raw: Buffer.alloc(400 * 1024), headers: { 'content-type': 'image/png' } });
  assert.equal(big.status, 413);
  const txt = await s.call('PUT', '/api/shop/logo', undefined, { raw: 'hello', headers: { 'content-type': 'text/plain' } });
  assert.equal(txt.status, 400);
  const ok = await s.call('PUT', '/api/shop/logo', undefined, { raw: PNG, headers: { 'content-type': 'image/png' } });
  assert.equal(ok.status, 200);
  const pub = await s.call('GET', '/api/public/logo', undefined, { noCookie: true });
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get('content-type'), 'image/png');
  assert.equal((await s.call('GET', '/api/public/shop')).data.hasLogo, true);
  assert.equal((await s.call('DELETE', '/api/shop/logo')).status, 204);
  assert.equal((await s.call('GET', '/api/public/logo', undefined, { noCookie: true })).status, 404);
});

test('recent login events, newest first, at most 20', async (t) => {
  const s = await owner(t);
  for (let i = 0; i < 25; i++) s.db.prepare("INSERT INTO login_events (ts, ip, event) VALUES (?, '1.1.1.1', 'login_fail')").run(10 + i);
  const r = await s.call('GET', '/api/login-events');
  assert.equal(r.data.length, 20);
  assert.ok(r.data[0].ts > r.data[19].ts);
  assert.deepEqual(Object.keys(r.data[0]).sort(), ['event', 'ip', 'ts']);
});
