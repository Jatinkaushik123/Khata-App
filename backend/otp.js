// One-time passwords for login: 6 digits, valid 5 minutes, 3 wrong tries,
// a new one only after 60 s, at most 5 emails an hour. Only a hash is stored.
const crypto = require('node:crypto');
const { sha256 } = require('./util');

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_WRONG = 3;
const RESEND_MS = 60 * 1000;
const HOURLY_MAX = 5;
const HOUR_MS = 60 * 60 * 1000;

const hashCode = (email, code) => sha256(`${email}:${code}`);

function createOtpStore(db, now) {
  const active = db.prepare('SELECT id, code_hash, expires_at, attempts, created_at FROM otps WHERE email = ? AND active = 1 ORDER BY id DESC LIMIT 1');
  const inLastHour = db.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS first FROM otps WHERE email = ? AND created_at > ?');
  const deactivateAll = db.prepare('UPDATE otps SET active = 0 WHERE email = ?');
  const deactivate = db.prepare('UPDATE otps SET active = 0 WHERE id = ?');
  const insert = db.prepare('INSERT INTO otps (email, code_hash, expires_at, created_at, ip) VALUES (?, ?, ?, ?, ?)');
  const bump = db.prepare('UPDATE otps SET attempts = attempts + 1 WHERE id = ?');

  /** Create a new OTP for email (cancels the old one). Throws {code:'RESEND_WAIT'|'HOURLY_CAP', retryAfterSec}. */
  function issue(email, ip) {
    const t = now();
    const cur = active.get(email);
    if (cur && t - cur.created_at < RESEND_MS) {
      throw { code: 'RESEND_WAIT', retryAfterSec: Math.ceil((cur.created_at + RESEND_MS - t) / 1000) };
    }
    const hour = inLastHour.get(email, t - HOUR_MS);
    if (hour.n >= HOURLY_MAX) {
      throw { code: 'HOURLY_CAP', retryAfterSec: Math.ceil((hour.first + HOUR_MS - t) / 1000) };
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    deactivateAll.run(email);
    insert.run(email, hashCode(email, code), t + OTP_TTL_MS, t, ip || null);
    return code;
  }

  /** Check a code: 'ok' | 'wrong' | 'expired' | 'none'. 'ok' and the 3rd 'wrong' cancel the OTP. */
  function verify(email, code) {
    const cur = active.get(email);
    if (!cur) return 'none';
    if (now() > cur.expires_at) { deactivate.run(cur.id); return 'expired'; }
    const given = hashCode(email, String(code || '').trim());
    const ok = crypto.timingSafeEqual(Buffer.from(given), Buffer.from(cur.code_hash));
    if (ok) { deactivate.run(cur.id); return 'ok'; }
    bump.run(cur.id);
    if (cur.attempts + 1 >= MAX_WRONG) deactivate.run(cur.id);
    return 'wrong';
  }

  return { issue, verify };
}

module.exports = { createOtpStore, OTP_TTL_MS, MAX_WRONG, RESEND_MS, HOURLY_MAX };
