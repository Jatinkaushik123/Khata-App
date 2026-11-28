// Small shared helpers: India-time dates, rupee/paise conversion, hashing, client IP.
const crypto = require('node:crypto');

const IST_OFFSET_MS = 330 * 60 * 1000; // India has no daylight saving: always UTC+5:30

/** 'YYYY-MM-DD' for the given moment, in India time. */
function todayIST(nowMs) {
  return new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Add n days to a 'YYYY-MM-DD' string. */
function addDaysStr(s, n) {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const toPaise = (rupees) => Math.round(Number(rupees) * 100);
const toRupees = (paise) => paise / 100;

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');

/** The caller's IP. Only trusts X-Forwarded-For when the app is told it sits behind ONE proxy,
 *  and then takes the rightmost address: the one that proxy added. Anything to its left was
 *  written by the client and could be fake. */
function clientIp(req, trustProxy) {
  let ip = '';
  if (trustProxy) ip = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  if (!ip) ip = req.socket.remoteAddress || 'unknown';
  return ip.replace(/^::ffff:/, '');
}

module.exports = { todayIST, addDaysStr, toPaise, toRupees, sha256, randomToken, clientIp, IST_OFFSET_MS };
