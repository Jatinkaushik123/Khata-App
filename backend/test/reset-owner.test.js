const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const { resetOwner } = require('../tools/reset-owner');

test('reset-owner removes the login but keeps the khata', () => {
  const db = openDb(':memory:');
  db.prepare("UPDATE shop SET name = 'Test Dukan', owner_email = 'old@example.com', owner_verified = 1 WHERE id = 1").run();
  db.prepare("INSERT INTO customers (id, name) VALUES ('c1', 'Ramesh')").run();
  db.prepare("INSERT INTO entries (id, customer_id, type, amount_paise, date, ts) VALUES ('e1', 'c1', 'u', 45000, '2026-11-28', 1)").run();
  db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at, last_seen) VALUES ('h', 1, 9e15, 1)").run();
  db.prepare("INSERT INTO otps (email, code_hash, expires_at, created_at) VALUES ('old@example.com', 'x', 9e15, 1)").run();

  resetOwner(db);

  const shop = db.prepare('SELECT name, owner_email, owner_verified FROM shop').get();
  assert.deepEqual({ ...shop }, { name: 'Test Dukan', owner_email: null, owner_verified: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM otps').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 1);
});
