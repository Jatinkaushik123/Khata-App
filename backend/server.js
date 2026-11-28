// Starts UdhaarDesk: `npm start` → http://localhost:5173
// Flags: --port <n>  --db <file>   Settings come from backend/.env (see .env.example).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDb } = require('./db');
const { createApp } = require('./app');
const { createCaptchaVerifier, TEST_SITE_KEY, TEST_SECRET } = require('./captcha');
const { createMailer } = require('./mailer');

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const port = Number(arg('port') || process.env.PORT || 5173);
const dbFile = path.resolve(arg('db') || path.join(__dirname, 'data', 'udhaardesk.db'));
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = openDb(dbFile);

const envSite = (process.env.RECAPTCHA_SITE_KEY || '').trim();
const envSecret = (process.env.RECAPTCHA_SECRET_KEY || '').trim();
const usingTestKeys = !envSite || !envSecret;
const warnings = [];
if (usingTestKeys) {
  warnings.push(envSite || envSecret
    ? 'Only one reCAPTCHA key is set in backend/.env. Both are needed, so Google TEST keys are used.'
    : 'reCAPTCHA keys not set: using Google TEST keys (every captcha passes). Add your keys to backend/.env.');
}

const mailer = createMailer({ user: (process.env.GMAIL_USER || '').trim(), pass: (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '') });
if (mailer.devMode) warnings.push('Gmail not set: DEV MODE, the login OTP is printed in this window instead of emailed.');

const needsSetup = db.prepare('SELECT owner_verified FROM shop WHERE id = 1').get().owner_verified !== 1;
const setupCode = needsSetup ? String(crypto.randomInt(0, 1000000)).padStart(6, '0') : null;

const app = createApp({
  db,
  verifyCaptcha: createCaptchaVerifier({ secret: usingTestKeys ? TEST_SECRET : envSecret }),
  mailer,
  siteKey: usingTestKeys ? TEST_SITE_KEY : envSite,
  usingTestKeys,
  trustProxy: process.env.TRUST_PROXY === '1',
  setupCode,
});

const server = app.listen(port, () => {
  const lines = [
    '',
    `UdhaarDesk chal raha hai: http://localhost:${port}`,
    `Database: ${dbFile}`,
    ...warnings.map((w) => `! ${w}`),
  ];
  if (setupCode) {
    lines.push('', '==================================================',
      `  DUKAAN SETUP CODE: ${setupCode}`,
      '  Setup page par ye code daalo. (Har restart par naya code banta hai.)',
      '==================================================');
  }
  console.log(lines.join('\n') + '\n');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`Port ${port} pe pehle se kuch chal raha hai. Use band karo, ya --port se doosra port do.`);
    process.exit(1);
  }
  throw e;
});
