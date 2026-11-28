// IP blocking: 5 failed login steps from one IP → that IP is blocked for 10 minutes,
// then it gets 5 fresh tries. Kept in the database, so a server restart doesn't lift a block.
const MAX_FAILURES = 5;
const BLOCK_MS = 10 * 60 * 1000;
const FORGET_MS = 60 * 60 * 1000; // a few stray failures an hour ago don't count any more
const KEEP_EVENTS = 500;

function createIpGuard(db, now) {
  const get = db.prepare('SELECT failures, blocked_until, updated_at FROM ip_attempts WHERE ip = ?');
  const put = db.prepare(`INSERT INTO ip_attempts (ip, failures, blocked_until, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(ip) DO UPDATE SET failures = excluded.failures, blocked_until = excluded.blocked_until, updated_at = excluded.updated_at`);
  const del = db.prepare('DELETE FROM ip_attempts WHERE ip = ?');
  const secs = (ms) => Math.ceil(ms / 1000);

  /** Is this IP blocked right now? */
  function check(ip) {
    const row = get.get(ip);
    const t = now();
    if (row && row.blocked_until > t) return { blocked: true, retryAfterSec: secs(row.blocked_until - t) };
    return { blocked: false, retryAfterSec: 0 };
  }

  /** Count one failure; blocks the IP on the 5th. */
  function fail(ip) {
    const t = now();
    const row = get.get(ip);
    if (row && row.blocked_until > t) return { blocked: true, retryAfterSec: secs(row.blocked_until - t), triesLeft: 0 };
    const fresh = !row || row.blocked_until > 0 || t - row.updated_at > FORGET_MS; // block over, or old count
    const failures = (fresh ? 0 : row.failures) + 1;
    if (failures >= MAX_FAILURES) {
      put.run(ip, failures, t + BLOCK_MS, t);
      return { blocked: true, retryAfterSec: secs(BLOCK_MS), triesLeft: 0 };
    }
    put.run(ip, failures, 0, t);
    return { blocked: false, retryAfterSec: 0, triesLeft: MAX_FAILURES - failures };
  }

  /** A successful login clears the count. */
  function reset(ip) { del.run(ip); }

  return { check, fail, reset };
}

/** Small audit trail for Settings → "Pichhle logins". */
function logEvent(db, nowMs, ip, event) {
  db.prepare('INSERT INTO login_events (ts, ip, event) VALUES (?, ?, ?)').run(nowMs, ip, event);
  db.prepare(`DELETE FROM login_events WHERE id <= (SELECT id FROM login_events ORDER BY id DESC LIMIT 1 OFFSET ?)`).run(KEEP_EVENTS);
}

module.exports = { createIpGuard, logEvent, MAX_FAILURES, BLOCK_MS, FORGET_MS };
