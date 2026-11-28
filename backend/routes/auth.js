// Login API: first-time setup, "OTP bhejo", "Login karo", logout.
// Every login step from one IP counts toward the 5-tries-then-10-minute-block rule.
const express = require('express');
const { clientIp } = require('../util');
const { logEvent } = require('../ipguard');
const { requireSession, tokenFrom, sessionCookie, clearCookie } = require('../sessions');

const GENERIC = { ok: true, message: 'Agar ye email dukaan ka hai, to OTP bhej diya gaya hai.' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UPI_RE = /^[\w.-]{2,}@[a-zA-Z][\w.-]*$/;
// One reply for every failed OTP (wrong, expired, used up, or not the owner's email),
// so the reply never hints whether a guessed email belongs to the shop.
const OTP_FAIL = { error: 'otp_invalid', message: 'OTP galat hai ya purana ho gaya. Dobara likho, ya naya OTP mangao.' };
const normEmail = (e) => String(e || '').trim().toLowerCase();
const blockedBody = (sec) => ({
  error: 'blocked',
  retryAfterSec: sec,
  message: `Bahut zyada galat koshish. ${Math.ceil(sec / 60)} minute baad dobara try karo.`,
});

function authRoutes({ db, now, guard, otps, sessions, verifyCaptcha, mailer, setupCode, trustProxy }) {
  const r = express.Router();
  const shop = () => db.prepare('SELECT name, owner_email, owner_verified FROM shop WHERE id = 1').get();
  const ipOf = (req) => clientIp(req, trustProxy);

  // Stop blocked IPs before doing anything else.
  const gate = (req, res, next) => {
    const g = guard.check(ipOf(req));
    if (g.blocked) return res.status(429).json(blockedBody(g.retryAfterSec));
    next();
  };

  /** Count one try. Returns a "blocked" reply if that try was the 5th, else null. */
  function countTry(ip) {
    const g = guard.fail(ip);
    if (!g.blocked) return { blocked: false, triesLeft: g.triesLeft };
    logEvent(db, now(), ip, 'blocked');
    return { blocked: true, body: blockedBody(g.retryAfterSec) };
  }
  function failed(res, ip, status, body) {
    logEvent(db, now(), ip, 'login_fail');
    const c = countTry(ip);
    if (c.blocked) return res.status(429).json(c.body);
    return res.status(status).json({ ...body, triesLeft: c.triesLeft });
  }
  const captchaFailed = (res, ip) => failed(res, ip, 400, {
    error: 'captcha', message: 'Captcha check nahi ho paya. "I\'m not a robot" dobara tick karo, ya internet check karo.',
  });

  r.post('/setup', gate, async (req, res) => {
    const ip = ipOf(req);
    if (shop().owner_verified === 1) return res.status(409).json({ error: 'already_setup', message: 'Dukaan pehle se set hai. Login karo.' });
    const b = req.body || {};
    const shopName = String(b.shopName || '').trim().replace(/\s+/g, ' ');
    const email = normEmail(b.email);
    const upi = String(b.upi || '').trim().replace(/\s+/g, '');
    if (!shopName || shopName.length > 60) return res.status(400).json({ error: 'invalid', message: 'Dukaan ka naam likho.' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'invalid', message: 'Sahi email likho.' });
    if (upi && !UPI_RE.test(upi)) return res.status(400).json({ error: 'invalid', message: 'UPI ID aisi dikhni chahiye: naam@bank' });
    if (!(await verifyCaptcha(b.captcha, ip))) return captchaFailed(res, ip);
    if (!setupCode || String(b.setupCode || '').trim() !== setupCode) {
      return failed(res, ip, 400, { error: 'setup_code', message: 'Setup code galat hai. Server wali window mein dekho.' });
    }

    let code;
    try { code = otps.issue(email, ip); } catch (e) {
      if (e && e.retryAfterSec) return res.status(429).json({ error: e.code.toLowerCase(), retryAfterSec: e.retryAfterSec, message: `${e.retryAfterSec} second baad dobara try karo.` });
      throw e;
    }
    db.prepare('UPDATE shop SET name = ?, upi = ?, owner_email = ?, owner_verified = 0 WHERE id = 1').run(shopName, upi, email);
    try { await mailer.sendOtp(email, code, shopName); } catch (e) {
      console.error('OTP email failed:', e.message);
      return res.status(502).json({ error: 'mail_failed', message: 'OTP email nahi ja paya. backend/.env mein Gmail settings check karo.' });
    }
    logEvent(db, now(), ip, 'otp_sent');
    res.json({ ok: true });
  });

  r.post('/request-otp', gate, async (req, res) => {
    const ip = ipOf(req);
    const b = req.body || {};
    if (!(await verifyCaptcha(b.captcha, ip))) return captchaFailed(res, ip);

    // Every request counts as a try, right email or wrong, so the two can't be told apart.
    const c = countTry(ip);
    if (c.blocked) return res.status(429).json(c.body);

    const s = shop();
    const email = normEmail(b.email);
    if (s.owner_verified === 1 && email && email === s.owner_email) {
      let code = null;
      try { code = otps.issue(email, ip); } catch (e) { if (!(e && e.retryAfterSec)) throw e; }
      if (code) {
        // Don't wait for Gmail: a slower reply for the owner's email would give it away.
        Promise.resolve()
          .then(() => mailer.sendOtp(email, code, s.name))
          .then(() => logEvent(db, now(), ip, 'otp_sent'), (e) => console.error('OTP email failed:', e.message));
      }
    }
    res.json(GENERIC);
  });

  r.post('/verify-otp', gate, (req, res) => {
    const ip = ipOf(req);
    const b = req.body || {};
    const s = shop();
    const email = normEmail(b.email);
    const result = email && email === s.owner_email ? otps.verify(email, b.code) : 'none';
    if (result !== 'ok') return failed(res, ip, 401, OTP_FAIL);

    if (s.owner_verified !== 1) db.prepare('UPDATE shop SET owner_verified = 1 WHERE id = 1').run();
    const token = sessions.create(ip, req.headers['user-agent']);
    guard.reset(ip);
    logEvent(db, now(), ip, 'login_ok');
    res.setHeader('Set-Cookie', sessionCookie(token, req.secure));
    res.json({ ok: true });
  });

  r.post('/logout', (req, res) => {
    sessions.destroy(tokenFrom(req));
    res.setHeader('Set-Cookie', clearCookie(req.secure));
    res.json({ ok: true });
  });

  r.post('/logout-all', requireSession(sessions), (req, res) => {
    sessions.destroyAll();
    res.setHeader('Set-Cookie', clearCookie(req.secure));
    res.json({ ok: true });
  });

  r.get('/me', requireSession(sessions), (req, res) => res.json({ loggedIn: true, email: req.session.email }));

  return r;
}

module.exports = { authRoutes, GENERIC };
