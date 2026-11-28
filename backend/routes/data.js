// Khata API: customers, entries, shop settings, logo, import/backup/wipe.
// Everything here needs the owner to be logged in, except the shop logo (shown on the login page).
const express = require('express');
const { transaction } = require('../db');
const { todayIST, toPaise, toRupees } = require('../util');
const { requireSession } = require('../sessions');
const { validCustomer, validEntry, isRealDate, UPI_RE } = require('../validate');

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAX = '300kb';

/** Check the file really is the image type it claims (first bytes). */
function looksLikeImage(buf, type) {
  if (type === 'image/png') return buf.subarray(0, 4).toString('hex') === '89504e47';
  if (type === 'image/jpeg') return buf.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (type === 'image/webp') return buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
  return false;
}

function dataRoutes({ db, now, sessions }) {
  const r = express.Router();
  const today = () => todayIST(now());
  const bad = (res, message, status = 400) => res.status(status).json({ error: 'invalid', message });

  const q = {
    shop: db.prepare('SELECT name, upi, logo IS NOT NULL AS has_logo FROM shop WHERE id = 1'),
    customers: db.prepare('SELECT id, name, phone, reminded, created FROM customers ORDER BY rowid'),
    entries: db.prepare('SELECT id, customer_id, type, amount_paise, items, date, ts FROM entries ORDER BY rowid'),
    customer: db.prepare('SELECT id, name, phone, reminded, created FROM customers WHERE id = ?'),
    entryExists: db.prepare('SELECT 1 FROM entries WHERE id = ?'),
    insertCustomer: db.prepare('INSERT INTO customers (id, name, phone, reminded, created) VALUES (?, ?, ?, ?, ?)'),
    insertEntry: db.prepare('INSERT INTO entries (id, customer_id, type, amount_paise, items, date, ts) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    countCustomers: db.prepare('SELECT COUNT(*) AS n FROM customers'),
  };

  const customerOut = (c) => ({ id: c.id, name: c.name, phone: c.phone || '', reminded: c.reminded || null, created: c.created || null });
  const entryOut = (e) => ({ id: e.id, cid: e.customer_id, type: e.type, amount: toRupees(e.amount_paise), items: e.items, date: e.date, ts: e.ts });
  function snapshot() {
    const s = q.shop.get();
    return {
      shop: { name: s.name, upi: s.upi, hasLogo: !!s.has_logo },
      customers: q.customers.all().map(customerOut),
      entries: q.entries.all().map(entryOut),
    };
  }
  const addCustomer = (c) => q.insertCustomer.run(c.id, c.name.trim().replace(/\s+/g, ' '), c.phone || '', c.reminded || null, c.created || null);
  const addEntry = (e) => q.insertEntry.run(e.id, e.cid, e.type, toPaise(e.amount), (e.items || '').trim(), e.date, Math.trunc(e.ts));

  // Public: the login page shows the logo before anyone logs in.
  r.get('/public/logo', (req, res) => {
    const row = db.prepare('SELECT logo, logo_type FROM shop WHERE id = 1').get();
    if (!row.logo) return res.status(404).json({ error: 'not_found', message: 'Logo nahi hai.' });
    res.set({ 'Content-Type': row.logo_type, 'Cache-Control': 'no-cache' }).send(Buffer.from(row.logo));
  });

  r.use(requireSession(sessions));

  r.get('/data', (req, res) => res.json(snapshot()));

  r.post('/entries', (req, res) => {
    const { entry, customer } = req.body || {};
    if (customer) { const err = validCustomer(customer); if (err) return bad(res, err); }
    const err = validEntry(entry, today());
    if (err) return bad(res, err);
    if (q.entryExists.get(entry.id)) return res.status(200).json({ ok: true, existed: true }); // same entry sent twice
    const result = transaction(db, () => {
      if (customer && !q.customer.get(customer.id)) addCustomer(customer);
      if (!q.customer.get(entry.cid)) return 'no_customer';
      addEntry(entry);
      return 'ok';
    });
    if (result === 'no_customer') return bad(res, 'Ye grahak nahi mila.');
    res.status(201).json({ ok: true });
  });

  r.delete('/entries/:id', (req, res) => {
    const out = db.prepare('DELETE FROM entries WHERE id = ?').run(req.params.id);
    if (!out.changes) return res.status(404).json({ error: 'not_found', message: 'Ye entry nahi mili.' });
    res.status(204).end();
  });

  r.patch('/customers/:id', (req, res) => {
    const cur = q.customer.get(req.params.id);
    if (!cur) return res.status(404).json({ error: 'not_found', message: 'Ye grahak nahi mila.' });
    const b = req.body || {};
    const next = { ...cur };
    if ('name' in b) next.name = b.name;
    if ('phone' in b) next.phone = typeof b.phone === 'string' ? b.phone.replace(/\D/g, '').slice(-10) : b.phone;
    if ('reminded' in b) next.reminded = b.reminded;
    const err = validCustomer(next);
    if (err) return bad(res, err);
    if (next.reminded && next.reminded > today()) return bad(res, 'Tareekh galat hai.');
    db.prepare('UPDATE customers SET name = ?, phone = ?, reminded = ? WHERE id = ?')
      .run(next.name.trim().replace(/\s+/g, ' '), next.phone || '', next.reminded || null, cur.id);
    res.json({ ok: true });
  });

  r.delete('/customers/:id', (req, res) => {
    const out = db.prepare('DELETE FROM customers WHERE id = ?').run(req.params.id); // entries go too (cascade)
    if (!out.changes) return res.status(404).json({ error: 'not_found', message: 'Ye grahak nahi mila.' });
    res.status(204).end();
  });

  r.put('/shop', (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim().replace(/\s+/g, ' ');
    const upi = String(b.upi || '').trim().replace(/\s+/g, '');
    if (!name || name.length > 60) return bad(res, 'Dukaan ka naam likho.');
    if (upi && !UPI_RE.test(upi)) return bad(res, 'UPI ID aisi dikhni chahiye: naam@bank');
    db.prepare('UPDATE shop SET name = ?, upi = ? WHERE id = 1').run(name, upi);
    res.json({ ok: true });
  });

  r.put('/shop/logo', express.raw({ type: LOGO_TYPES, limit: LOGO_MAX }), (req, res) => {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim();
    if (!Buffer.isBuffer(req.body) || !req.body.length || !LOGO_TYPES.includes(type) || !looksLikeImage(req.body, type)) {
      return bad(res, 'Sirf PNG, JPG ya WebP photo chalegi (300 KB tak).');
    }
    db.prepare('UPDATE shop SET logo = ?, logo_type = ? WHERE id = 1').run(req.body, type);
    res.json({ ok: true });
  });

  r.delete('/shop/logo', (req, res) => {
    db.prepare('UPDATE shop SET logo = NULL, logo_type = NULL WHERE id = 1').run();
    res.status(204).end();
  });

  // replace: true → "Backup se wapas lao": the current khata is swapped for the backup in one transaction,
  // so a bad backup file can never leave the shop with an empty khata.
  r.post('/import', (req, res) => {
    const b = req.body || {};
    const replace = b.replace === true;
    if (!replace && q.countCustomers.get().n > 0) {
      return res.status(409).json({ error: 'not_empty', message: 'Khata khaali nahi hai. Import sirf khaali khate mein hota hai.' });
    }
    if (!Array.isArray(b.customers) || !Array.isArray(b.entries)) return bad(res, 'Ye UdhaarDesk ka khata/backup nahi hai.');
    // The old browser app had no length limits: trim long names/notes instead of refusing the whole khata.
    const clip = (v, n) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, n).trim() : v);
    const customers = b.customers.map((c) => (c && typeof c === 'object' ? { ...c, name: clip(c.name, 60) } : c));
    const entries = b.entries.map((e) => (e && typeof e === 'object' ? { ...e, items: clip(e.items ?? '', 500) } : e));
    const nameOf = new Map(customers.filter((c) => c && c.id).map((c) => [c.id, c.name]));
    const ids = new Set();
    for (const c of customers) {
      const err = validCustomer(c);
      if (err) return bad(res, `${c && c.name ? c.name : 'Ek grahak'}: ${err}`);
      if (ids.has(c.id)) return bad(res, 'Ek grahak do baar hai.');
      ids.add(c.id);
    }
    const entryIds = new Set();
    for (const e of entries) {
      const err = validEntry(e, today(), { anyDate: true });
      if (err) {
        const who = e && nameOf.get(e.cid) ? `${nameOf.get(e.cid)} ki entry` : 'Ek entry';
        return bad(res, `${who}${e && e.date ? ` (${e.date})` : ''}: ${err}`);
      }
      if (!ids.has(e.cid)) return bad(res, 'Ek entry ka grahak nahi mila.');
      if (entryIds.has(e.id)) return bad(res, 'Ek entry do baar hai.');
      entryIds.add(e.id);
    }
    transaction(db, () => {
      if (replace) db.exec('DELETE FROM entries; DELETE FROM customers;');
      customers.forEach(addCustomer);
      entries.forEach(addEntry);
      const upi = b.shop && typeof b.shop.upi === 'string' ? b.shop.upi.trim() : '';
      if (upi && UPI_RE.test(upi)) db.prepare("UPDATE shop SET upi = ? WHERE id = 1 AND upi = ''").run(upi);
    });
    res.status(201).json({ customers: customers.length, entries: entries.length });
  });

  r.delete('/data', (req, res) => {
    transaction(db, () => { db.exec('DELETE FROM entries; DELETE FROM customers;'); });
    res.status(204).end();
  });

  r.get('/backup', (req, res) => {
    const snap = snapshot();
    const body = { shop: { name: snap.shop.name, upi: snap.shop.upi }, customers: snap.customers, entries: snap.entries };
    res.set('Content-Disposition', `attachment; filename="udhaardesk-backup-${today()}.json"`).json(body);
  });

  r.get('/login-events', (req, res) => {
    res.json(db.prepare('SELECT ts, ip, event FROM login_events ORDER BY id DESC LIMIT 20').all().map((e) => ({ ...e })));
  });

  return r;
}

module.exports = { dataRoutes, isRealDate };
