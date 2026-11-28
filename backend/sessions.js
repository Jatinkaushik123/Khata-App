// Login sessions: a random token in an HttpOnly cookie, 30 days, renewed whenever it's used.
// The database keeps only a hash of the token, so a copied database can't be used to log in.
const { sha256, randomToken } = require('./util');

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE = 'ud_session';

function createSessions(db, now) {
  const insert = db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at, last_seen, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)');
  const find = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?');
  const touch = db.prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE token_hash = ?');
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const ownerEmail = db.prepare('SELECT owner_email FROM shop WHERE id = 1 AND owner_verified = 1');

  function create(ip, userAgent) {
    const token = randomToken(32);
    const t = now();
    insert.run(sha256(token), t, t + SESSION_MS, t, ip || null, String(userAgent || '').slice(0, 200));
    return token;
  }

  /** The logged-in owner for this token, or null (missing, expired, or no owner any more). */
  function get(token) {
    if (!token) return null;
    const h = sha256(token);
    const row = find.get(h);
    const t = now();
    if (!row) return null;
    if (row.expires_at <= t) { remove.run(h); return null; }
    const owner = ownerEmail.get();
    if (!owner) return null;
    touch.run(t, t + SESSION_MS, h);
    return { email: owner.owner_email };
  }

  const destroy = (token) => { if (token) remove.run(sha256(token)); };
  const destroyAll = () => db.prepare('DELETE FROM sessions').run();

  return { create, get, destroy, destroyAll };
}

/** Read the session token from the Cookie header. */
function tokenFrom(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})`).exec(req.headers.cookie || '');
  return m ? m[1] : null;
}

function sessionCookie(token, secure) {
  return `${COOKIE}=${token}; Max-Age=${SESSION_MS / 1000}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}
const clearCookie = (secure) => `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;

/** Express middleware: 401 unless logged in. Renews the cookie on every use. */
function requireSession(sessions) {
  return (req, res, next) => {
    const token = tokenFrom(req);
    const s = sessions.get(token);
    if (!s) return res.status(401).json({ error: 'login_required', message: 'Login karo.' });
    req.session = { ...s, token };
    res.setHeader('Set-Cookie', sessionCookie(token, req.secure));
    next();
  };
}

module.exports = { createSessions, requireSession, tokenFrom, sessionCookie, clearCookie, SESSION_MS, COOKIE };
