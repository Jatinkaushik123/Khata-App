// Checks for data coming from the app. Each returns a Hinglish message, or null when it's fine.
const { addDaysStr } = require('./util');

const BACK_DAYS = 6; // same rule as the calendar: today + 6 days back
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[a-z0-9]{1,40}$/;
const PHONE_RE = /^[6-9]\d{9}$/;
const UPI_RE = /^[\w.-]{2,}@[a-zA-Z][\w.-]*$/;
const MAX_AMOUNT = 10000000; // ₹1 crore

function isRealDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function validCustomer(c) {
  if (!c || typeof c !== 'object') return 'Grahak ki jaankari galat hai.';
  if (!ID_RE.test(String(c.id))) return 'Grahak ID galat hai.';
  const name = typeof c.name === 'string' ? c.name.trim() : '';
  if (!name || name.length > 60) return 'Grahak ka naam likho (60 akshar tak).';
  if (c.phone && !(typeof c.phone === 'string' && PHONE_RE.test(c.phone))) return 'Mobile number 10 ank ka hona chahiye.';
  for (const k of ['created', 'reminded']) {
    if (c[k] != null && c[k] !== '' && !isRealDate(c[k])) return 'Tareekh galat hai.';
  }
  return null;
}

/** anyDate: skip the 7-day window (used for importing old khata data). */
function validEntry(e, todayStr, { anyDate = false } = {}) {
  if (!e || typeof e !== 'object') return 'Entry ki jaankari galat hai.';
  if (!ID_RE.test(String(e.id)) || !ID_RE.test(String(e.cid))) return 'Entry ID galat hai.';
  if (e.type !== 'u' && e.type !== 'j') return 'Entry udhaar ya jama honi chahiye.';
  const a = e.amount;
  if (typeof a !== 'number' || !Number.isFinite(a) || a <= 0 || a > MAX_AMOUNT) return 'Rakam 0 se zyada aur ₹1 crore tak honi chahiye.';
  if (Math.abs(Math.round(a * 100) - a * 100) > 1e-6) return 'Rakam mein paise 2 ank tak hi.';
  if (!isRealDate(e.date)) return 'Tareekh galat hai.';
  if (!anyDate && (e.date > todayStr || e.date < addDaysStr(todayStr, -BACK_DAYS))) return 'Tareekh aaj se 7 din pehle tak ki hi ho sakti hai.';
  if (e.items != null && (typeof e.items !== 'string' || e.items.length > 500)) return 'Saamaan ka text bahut lamba hai.';
  if (!Number.isFinite(e.ts) || e.ts < 0) return 'Entry ka time galat hai.';
  return null;
}

module.exports = { validCustomer, validEntry, isRealDate, UPI_RE, BACK_DAYS };
