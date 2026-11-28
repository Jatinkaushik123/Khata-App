// Builds the web app: security headers, the API, and the frontend files.
// Everything it needs is passed in, so tests can use a temporary database and fake Google/Gmail.
const path = require('node:path');
const express = require('express');
const { createIpGuard } = require('./ipguard');
const { createOtpStore } = require('./otp');
const { createSessions } = require('./sessions');
const { authRoutes } = require('./routes/auth');
const { dataRoutes } = require('./routes/data');
const { clientIp } = require('./util');

const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/",
  'frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/',
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

/**
 * @param {object} opts
 * @param {import('node:sqlite').DatabaseSync} opts.db
 * @param {() => number} [opts.now]
 * @param {(token: string, ip: string) => Promise<boolean>} opts.verifyCaptcha
 * @param {{ devMode: boolean, sendOtp: (to: string, code: string, shopName: string) => Promise<void> }} opts.mailer
 * @param {string} opts.siteKey
 * @param {boolean} [opts.usingTestKeys]
 * @param {boolean} [opts.trustProxy]
 * @param {string} [opts.setupCode]
 */
function createApp(opts) {
  const { db, siteKey, usingTestKeys = false } = opts;
  const now = opts.now || Date.now;
  const guard = createIpGuard(db, now);
  const otps = createOtpStore(db, now);
  const sessions = createSessions(db, now);
  const app = express();
  app.locals.sessions = sessions;
  app.disable('x-powered-by');
  if (opts.trustProxy) app.set('trust proxy', 1); // exactly one proxy in front (for req.secure / https)

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });

  const shopRow = () => db.prepare('SELECT name, upi, owner_email, owner_verified, logo IS NOT NULL AS has_logo FROM shop WHERE id = 1').get();

  app.get('/api/public/shop', (req, res) => {
    const s = shopRow();
    res.json({
      name: s.name,
      hasLogo: !!s.has_logo,
      needsSetup: s.owner_verified !== 1,
      siteKey,
      testKeys: !!usingTestKeys,
      blockedSec: guard.check(clientIp(req, !!opts.trustProxy)).retryAfterSec, // so a blocked visitor sees the countdown at once
    });
  });

  app.use('/api', express.json({ limit: '10mb' })); // big enough to import years of khata
  app.use('/api/auth', authRoutes({
    db, now, guard, otps, sessions,
    verifyCaptcha: opts.verifyCaptcha,
    mailer: opts.mailer,
    setupCode: opts.setupCode,
    trustProxy: !!opts.trustProxy,
  }));
  app.use('/api', dataRoutes({ db, now, sessions }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found', message: 'Ye API nahi mili.' }));
  app.use(express.static(FRONTEND_DIR, { index: 'index.html' }));

  // Errors from the API come back as JSON in Hinglish, never as an HTML stack trace.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: 'Galat data bheja gaya.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', message: 'Data bahut bada hai.' });
    console.error(err);
    res.status(500).json({ error: 'server_error', message: 'Server mein gadbad hui. Dobara try karo.' });
  });
  return app;
}

module.exports = { createApp, FRONTEND_DIR };
