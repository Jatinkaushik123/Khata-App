// THE DATABASE. Opens the SQLite file and creates the tables on first run.
// File: backend/data/udhaardesk.db (one file = the whole khata; copy it to back up).
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop (
  id             INTEGER PRIMARY KEY CHECK (id = 1),   -- always exactly one row
  name           TEXT    NOT NULL DEFAULT '',
  upi            TEXT    NOT NULL DEFAULT '',
  owner_email    TEXT,
  owner_verified INTEGER NOT NULL DEFAULT 0,           -- 1 once the owner confirmed their email OTP
  logo           BLOB,
  logo_type      TEXT,
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  phone    TEXT NOT NULL DEFAULT '',
  reminded TEXT,                                       -- last reminder date, YYYY-MM-DD
  created  TEXT
);

CREATE TABLE IF NOT EXISTS entries (
  id           TEXT PRIMARY KEY,
  customer_id  TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('u', 'j')), -- u = udhaar given, j = jama (payment)
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  items        TEXT NOT NULL DEFAULT '',
  date         TEXT NOT NULL,                          -- YYYY-MM-DD, India time
  ts           INTEGER NOT NULL                        -- when it was written (ms)
);
CREATE INDEX IF NOT EXISTS entries_customer ON entries(customer_id);

CREATE TABLE IF NOT EXISTS otps (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT    NOT NULL,
  code_hash  TEXT    NOT NULL,                         -- never the code itself
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  ip         TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,                         -- the cookie holds the token, we keep only its hash
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  ip         TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS ip_attempts (
  ip            TEXT PRIMARY KEY,
  failures      INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS login_events (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts    INTEGER NOT NULL,
  ip    TEXT,
  event TEXT NOT NULL                                  -- otp_sent | login_ok | login_fail | blocked
);
`;

/** Open (or create) the database at `file`; ':memory:' for tests. */
function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  db.prepare('INSERT OR IGNORE INTO shop (id, created_at) VALUES (1, ?)').run(Date.now());
  return db;
}

/** Run fn inside one transaction: all of it is saved, or none of it. */
function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, transaction };
