/* UdhaarDesk — kirana udhaar khata. The khata lives on the server (backend/data/udhaardesk.db). */
(() => {
  'use strict';

  const OLD_KEY = 'udhaardesk.v1'; // where the khata lived in the browser before the server existed
  const LATE = 30; // days after which udhaar turns red / goes in reminders
  // Entries can be dated today or up to 6 days back (7 days in all). Older dates would
  // distort the "days pending" count and push customers into reminders unfairly.
  const BACK_DAYS = 6;

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const app = $('#app');
  const tabs = $('#tabs');

  /* ---------------- storage: the server ----------------
     `db` is this screen's copy of the khata, loaded from GET /api/data after login.
     Every change goes to the server first; the screen changes only once the server has saved it. */
  const fresh = () => ({ shop: { name: '', upi: '', hasLogo: false }, customers: [], entries: [] });
  let db = fresh();
  let pub = null;        // public shop info (name, logo, captcha key) for the login page
  let ready = false;     // true once logged in and the khata is loaded
  const api = (method, path, body, opts) => window.UDAPI.call(method, path, body, opts);
  async function reload() { db = await api('GET', '/api/data'); }
  async function markReminded(c) {
    const t = today();
    if (await persist(() => api('PATCH', `/api/customers/${c.id}`, { reminded: t }))) c.reminded = t;
  }

  /** Run a server write. On failure tells the owner why and returns false; nothing on screen changes. */
  async function persist(fn) {
    try { await fn(); return true; } catch (e) {
      if (e.status === 401) return false; // session ended: the login page is taking over
      toast(e.offline ? 'Server se connect nahi ho pa raha. Save nahi hua.' : (e.data.message || 'Save nahi hua.'), 4500);
      return false;
    }
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  /* ---------------- helpers ---------------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymd(new Date());
  const parseD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return ymd(d); };
  const daysSince = (s) => Math.max(0, Math.round((parseD(today()) - parseD(s)) / 86400000));
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const WD_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  // "Saturday, 28 Nov 2026"
  function dateLabel(s) {
    const d = parseD(s);
    return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }
  const fmtD = (s) => { const d = parseD(s); return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ' ' + String(d.getFullYear()).slice(2) : ''}`; };
  const r2 = (n) => Math.round(n * 100) / 100;
  const rupee = (n) => '₹' + Number(r2(n)).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const ago = (s) => { const n = daysSince(s); return n === 0 ? 'aaj' : n === 1 ? 'kal' : `${n} din pehle`; };
  const dinLabel = (n) => (n === 0 ? 'aaj ka' : `${n} din`);

  function phoneForWa(p) {
    const d = String(p || '').replace(/\D/g, '');
    if (d.length === 10) return '91' + d;
    if (d.length === 11 && d[0] === '0') return '91' + d.slice(1);
    if (d.length === 12 && d.startsWith('91')) return d;
    return '';
  }
  const validPhone = (p) => !p || /^[6-9]\d{9}$/.test(String(p).replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''));

  const customer = (id) => db.customers.find((c) => c.id === id);

  /* Running khata for one customer. Payments settle the oldest udhaar first,
     so "days pending" = age of the oldest udhaar that is still unpaid. */
  function summarize(cid) {
    const es = db.entries.filter((e) => e.cid === cid)
      .sort((a, b) => a.date.localeCompare(b.date) || a.ts - b.ts);
    let given = 0, paid = 0;
    for (const e of es) e.type === 'u' ? (given += e.amount) : (paid += e.amount);
    let pool = paid, oldest = null;
    for (const e of es) {
      if (e.type !== 'u') continue;
      if (pool >= e.amount - 0.001) pool -= e.amount;
      else { oldest = e.date; break; }
    }
    const due = r2(given - paid);
    const days = due > 0 && oldest ? daysSince(oldest) : 0;
    const lastJama = [...es].reverse().find((e) => e.type === 'j');
    return { due, days, oldest, late: due > 0 && days >= LATE, entries: es, last: es[es.length - 1], lastJama };
  }
  const allSummaries = () => db.customers.map((c) => ({ c, ...summarize(c.id) }));

  /* ---------------- links ---------------- */
  const encUpi = (s) => encodeURIComponent(s).replace(/%40/g, '@');
  function upiLink(amount, note, shop = db.shop) {
    if (!shop.upi) return '';
    const parts = [`pa=${encUpi(shop.upi.trim())}`, `pn=${encUpi(shop.name || 'Dukaan')}`];
    if (amount > 0) parts.push(`am=${r2(amount).toFixed(2)}`);
    parts.push('cu=INR');
    if (note) parts.push(`tn=${encUpi(note.slice(0, 40))}`);
    return 'upi://pay?' + parts.join('&');
  }
  const waLink = (phone, text) => `https://wa.me/${phoneForWa(phone)}?text=${encodeURIComponent(text)}`;
  function openWa(phone, text) {
    // Not 'noopener': with it window.open always returns null and the app tab would navigate away too.
    const w = window.open(waLink(phone, text), '_blank');
    if (w) w.opener = null;
    else location.href = waLink(phone, text);
  }

  // Customer-facing khata page travels inside the link itself (no server needed).
  function b64u(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64u(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  }
  function khataPayload(cid) {
    const c = customer(cid);
    const s = summarize(cid);
    const keep = s.entries.slice(-40);
    const opening = r2(s.entries.slice(0, s.entries.length - keep.length)
      .reduce((t, e) => t + (e.type === 'u' ? e.amount : -e.amount), 0));
    return b64u(JSON.stringify({
      v: 1, s: db.shop.name, p: db.shop.upi, n: c.name, t: today(), b: opening, d: s.due, o: s.oldest,
      e: keep.map((e) => [e.type, e.amount, e.date, e.items || '']),
    }));
  }
  const isHosted = () => /^https?:$/.test(location.protocol) && !/^(localhost|127\.|\[::1\])/.test(location.hostname);
  const khataUrl = (cid) => `${location.origin}${location.pathname}#/k/${khataPayload(cid)}`;

  /* ---------------- messages (Hinglish) ----------------
     No emoji: WhatsApp on Windows breaks them (shows "�") when the text comes through a wa.me link.
     No raw upi:// link: it is not clickable in WhatsApp. Payment goes by the QR in the bill photo. */
  function payLines(due, c) {
    const lines = [];
    if (due > 0 && db.shop.upi) lines.push('Pay karne ke liye photo wala QR kisi bhi UPI app se scan karein. Rakam apne aap bhar jayegi.');
    if (isHosted()) lines.push(`Apna khata dekhein: ${khataUrl(c.id)}`);
    return lines.length ? ['', ...lines] : [];
  }
  function billMessage(entry, c) {
    const s = summarize(c.id);
    const shop = db.shop.name || 'Dukaan';
    const lines = [`Namaste ${c.name} ji,`];
    if (entry.type === 'u') {
      lines.push(`${shop} se aapka bill (${fmtD(entry.date)})`);
      if (entry.items) lines.push(`Saamaan: ${entry.items}`);
      lines.push(`Is baar ka udhaar: ${rupee(entry.amount)}`);
    } else {
      lines.push(`${shop} ko aapke ${rupee(entry.amount)} mil gaye (${fmtD(entry.date)}).`);
    }
    lines.push(s.due > 0 ? `Kul baaki: *${rupee(s.due)}*` : 'Aapka hisaab saaf hai.');
    lines.push(...payLines(s.due, c), '', 'Dhanyavaad');
    return lines.join('\n');
  }
  function reminderMessage(c) {
    const s = summarize(c.id);
    const shop = db.shop.name || 'Dukaan';
    return [
      `Namaste ${c.name} ji,`,
      `${shop} mein aapka *${rupee(s.due)}* udhaar ${s.days} din se baaki hai.`,
      'Jab ho sake, pay kar dijiye.',
      ...payLines(s.due, c),
      '',
      'Dhanyavaad',
    ].join('\n');
  }

  /* ---------------- UI bits ---------------- */
  const ICON = {
    back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="M14 6l4 4"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    tick: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    wa: '<svg class="fill" viewBox="0 0 24 24"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.3c0-.1-.2-.2-.5-.3Z"/></svg>',
    upi: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18M7 15h3"/></svg>',
    phone: '<svg viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2Z"/><path d="M10 21h4"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    cal: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
  };

  let toastTimer;
  function toast(msg, ms = 2200) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  function downloadBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ---------------- bill photo with the shop's UPI QR ---------------- */
  // A ledger-page card: red cover band, customer's due, and a QR of the shop's UPI ID
  // with the amount already filled in, so the customer just scans and pays.
  async function billCard(c, due) {
    // Canvas only uses fonts that are already loaded; load every weight the card draws with.
    try {
      await Promise.all(['400 20px Hind', '500 20px Hind', '600 20px Hind', '700 20px "Baloo 2"', '800 20px "Baloo 2"']
        .map((f) => document.fonts.load(f)));
    } catch (_) { /* offline: system font is fine */ }
    const qr = window.UDQR.encode(upiLink(due, `Udhaar ${c.name}`));
    const W = 720, H = 1080, L = 64;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const head = '"Baloo 2", "Hind", sans-serif', body = '"Hind", sans-serif';
    const fit = (text, x, y, maxW, weight, size, family) => {
      let s = size;
      do { g.font = `${weight} ${s}px ${family}`; s -= 2; } while (g.measureText(text).width > maxW && s > 14);
      g.fillText(text, x, y);
    };

    // ruled paper + margin line
    g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#D5E0EE'; g.lineWidth = 2;
    for (let y = 178; y < H; y += 48) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    g.strokeStyle = '#E8A3A3'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(40, 130); g.lineTo(40, H); g.stroke();

    // cover band with shop name
    g.fillStyle = '#9E1B32'; g.fillRect(0, 0, W, 120);
    g.fillStyle = '#E3A72F'; g.fillRect(0, 120, W, 10);
    g.fillStyle = '#FFFFFF'; g.textBaseline = 'middle';
    fit(db.shop.name || 'Dukaan', L, 62, W - 2 * L, 700, 46, head);

    // who and how much
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#55608A';
    fit(`${c.name} ji, aapka kul baaki`, L, 214, W - 2 * L, 500, 30, body);
    g.fillStyle = '#C2272D';
    const amt = rupee(due);
    fit(amt, L, 318, W - 2 * L, 800, 96, head);
    const aw = Math.min(g.measureText(amt).width, W - 2 * L);
    g.fillRect(L, 338, aw, 4); g.fillRect(L, 348, aw, 4); // accountant's double underline

    // QR panel
    const qs = 460, qx = (W - qs) / 2, qy = 396;
    g.fillStyle = '#FFFFFF'; g.strokeStyle = '#1E2A5E'; g.lineWidth = 4;
    g.beginPath();
    if (g.roundRect) g.roundRect(qx - 20, qy - 20, qs + 40, qs + 40, 24); else g.rect(qx - 20, qy - 20, qs + 40, qs + 40);
    g.fill(); g.stroke();
    const n = qr.size + 8; // 4-module quiet zone each side
    const cell = Math.floor(qs / n);
    const off = qx + Math.floor((qs - cell * n) / 2) + 4 * cell;
    const offY = qy + Math.floor((qs - cell * n) / 2) + 4 * cell;
    g.fillStyle = '#000000';
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.get(x, y)) g.fillRect(off + x * cell, offY + y * cell, cell, cell);

    // how to pay
    g.textAlign = 'center';
    g.fillStyle = '#1E2A5E';
    fit('Kisi bhi UPI app se scan karke pay karein', W / 2, qy + qs + 82, W - 2 * L, 600, 30, body);
    g.fillStyle = '#55608A';
    fit('GPay, PhonePe, Paytm ya BHIM', W / 2, qy + qs + 122, W - 2 * L, 500, 24, body);
    fit(`UPI: ${db.shop.upi}`, W / 2, qy + qs + 172, W - 2 * L, 500, 22, body);
    fit(`${fmtD(today())} ${new Date().getFullYear()} tak ka hisaab`, W / 2, qy + qs + 204, W - 2 * L, 400, 20, body);

    return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('canvas'))), 'image/png'));
  }

  /* Send a WhatsApp message with the bill photo.
     wa.me links can only carry text, so: on a phone the share sheet sends photo + text together;
     on a computer the photo is copied, the customer's chat opens with the text, and the owner pastes.
     Resolves true if something was sent, false if the owner closed it. */
  async function sendWa(c, text, due, title) {
    if (!(due > 0) || !db.shop.upi || !window.UDQR) { openWa(c.phone, text); return true; }
    let blob;
    try { blob = await billCard(c, due); } catch (_) { openWa(c.phone, text); return true; }
    const file = new File([blob], `bill-${c.name.replace(/\W+/g, '-').toLowerCase()}-${today()}.png`, { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const canShare = touch && !!navigator.canShare && navigator.canShare({ files: [file] });

    return new Promise((resolve) => {
      let sent = false;
      openDialog(`
        <h3>${esc(title)}: ${esc(c.name)}</h3>
        <img class="bill-preview" src="${url}" alt="${esc(c.name)} ka bill, baaki ${rupee(due)}, dukaan ke UPI QR ke saath">
        ${canShare ? '<p>Share mein WhatsApp chunein, phir grahak.</p>'
          : '<p>Photo copy hogi aur grahak ki chat khulegi. Chat mein <b>Ctrl+V</b> dabakar photo bhi bhejein.</p>'}
        <button class="btn btn-xl btn-wa btn-block" data-x="send">${ICON.wa} ${canShare ? 'WhatsApp pe bhejo' : 'Photo copy karo, chat kholo'}</button>
        <button class="btn btn-ghost btn-block" data-x="text">Sirf message bhejo</button>
        <button class="btn btn-quiet btn-block" data-x="close">Band karo</button>`, (d) => {
        d.addEventListener('close', () => { URL.revokeObjectURL(url); resolve(sent); });
        d.onclick = async (e) => {
          const x = e.target.closest('[data-x]')?.dataset.x;
          if (x === 'close') d.close();
          if (x === 'text') { sent = true; openWa(c.phone, text); d.close(); }
          if (x !== 'send') return;
          if (canShare) {
            try { await navigator.share({ files: [file], text }); sent = true; d.close(); return; }
            catch (err) { if (err.name === 'AbortError') return; /* else fall back to copy + chat */ }
          }
          let copied = false;
          try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); copied = true; } catch (_) { /* no clipboard */ }
          if (!copied) downloadBlob(blob, file.name);
          openWa(c.phone, text);
          sent = true;
          d.close();
          toast(copied ? 'Photo copy ho gayi. Chat mein Ctrl+V dabao.' : 'Photo download ho gayi. Chat mein attach karo.', 5000);
        };
      });
    });
  }

  /* ---------------- motion (only in answer to the owner's actions) ---------------- */
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Count an amount from its old value to its new one.
  function tickTo(el, from, to, dur = 650) {
    if (!el) return;
    if (reduceMotion() || from === to || document.hidden) { el.textContent = rupee(to); return; }
    // Animation frames pause in a background tab; the real amount must land regardless.
    setTimeout(() => { el.textContent = rupee(to); }, dur + 100);
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = p < 1 ? rupee(Math.round(from + (to - from) * e)) : rupee(to);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // When we just opened WhatsApp, hold the animation until the owner comes back,
  // otherwise it plays unseen. Falls back to playing if the page never got hidden.
  function playWhenBack(fn, expectLeave) {
    if (!expectLeave && !document.hidden) return fn();
    let left = document.hidden;
    const cleanup = () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); };
    const onVis = () => {
      if (document.hidden) left = true;
      else if (left) { cleanup(); setTimeout(fn, 200); }
    };
    const timer = setTimeout(() => { if (!left && !document.hidden) { cleanup(); fn(); } }, 1200);
    document.addEventListener('visibilitychange', onVis);
  }

  // Screen-reader announcement without showing the toast.
  const announce = (msg) => { $('#toast').textContent = msg; };

  function openDialog(html, bind) {
    const d = document.createElement('dialog');
    d.className = 'sheet-dialog';
    d.innerHTML = `<div class="dlg">${html}</div>`;
    document.body.append(d);
    d.addEventListener('close', () => d.remove());
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    bind && bind(d);
    d.showModal();
    return d;
  }
  function confirmDlg(title, text, okLabel, danger = true) {
    return new Promise((resolve) => {
      openDialog(`
        <h3>${esc(title)}</h3>
        ${text ? `<p>${esc(text)}</p>` : ''}
        <button class="btn btn-block ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(okLabel)}</button>
        <button class="btn btn-block btn-quiet" data-no>Rehne do</button>`, (d) => {
        let answer = false;
        $('[data-ok]', d).onclick = () => { answer = true; d.close(); };
        $('[data-no]', d).onclick = () => d.close();
        d.addEventListener('close', () => resolve(answer));
      });
    });
  }

  /* Calendar sheet: tap a day, no typing, so no impossible dates.
     Only today and the BACK_DAYS before it can be picked; the rest is greyed out. */
  const earliestDate = () => addDays(today(), -BACK_DAYS);
  function pickDate(current, onPick) {
    const max = today();
    const min = earliestDate();
    const view = parseD(current || max);
    view.setDate(1);
    const monthKey = (d) => d.getFullYear() * 12 + d.getMonth();

    const d = openDialog(`<div class="cal" id="cal"></div>
      <button class="btn btn-quiet btn-block" data-x="close">Band karo</button>`, (dlg) => {
      const draw = () => {
        const y = view.getFullYear(), m = view.getMonth();
        const lead = new Date(y, m, 1).getDay();
        const days = new Date(y, m + 1, 0).getDate();
        const cells = WD_SHORT.map((w, i) => `<span class="cal-wd${i === 0 ? ' sun' : ''}" aria-hidden="true">${w}</span>`);
        for (let i = 0; i < lead; i++) cells.push('<span></span>');
        for (let day = 1; day <= days; day++) {
          const dt = new Date(y, m, day);
          const s = ymd(dt);
          const off = s > max || s < min;
          cells.push(`<button type="button" class="cal-day${s === max ? ' today' : ''}${dt.getDay() === 0 ? ' sun' : ''}" data-d="${s}"
            aria-pressed="${s === current}" aria-label="${WEEKDAYS[dt.getDay()]}, ${day} ${MONTHS_FULL[m]} ${y}" ${off ? 'disabled' : ''}>${day}</button>`);
        }
        $('#cal', dlg).innerHTML = `
          <div class="cal-head">
            <button type="button" class="cal-nav" data-nav="-1" aria-label="Pichhla mahina" ${monthKey(view) <= monthKey(parseD(min)) ? 'disabled' : ''}>${ICON.back}</button>
            <h3 aria-live="polite">${MONTHS_FULL[m]} ${y}</h3>
            <button type="button" class="cal-nav" data-nav="1" aria-label="Agla mahina" ${monthKey(view) >= monthKey(parseD(max)) ? 'disabled' : ''}>${ICON.next}</button>
          </div>
          <div class="cal-grid">${cells.join('')}</div>
          <p class="small muted" style="text-align:center">Sirf pichhle 7 din ki tareekh chun sakte ho.</p>`;
      };
      dlg.onclick = (e) => {
        const nav = e.target.closest('[data-nav]');
        if (nav && !nav.disabled) { view.setMonth(view.getMonth() + Number(nav.dataset.nav)); draw(); return; }
        const day = e.target.closest('[data-d]');
        if (day && !day.disabled) { onPick(day.dataset.d); dlg.close(); return; }
        if (e.target.closest('[data-x="close"]')) dlg.close();
      };
      draw();
    });
    ($('.cal-day[aria-pressed="true"]', d) || $('.cal-day.today', d))?.focus();
  }

  function cover(title, sub, { back, right } = {}) {
    return `<header class="cover">
      ${back ? `<a class="icon-btn" href="${back}" aria-label="Wapas">${ICON.back}</a>` : ''}
      <h1>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      ${right || ''}
    </header>`;
  }

  function setTab(name, showNav = true) {
    tabs.classList.toggle('hidden', !showNav);
    app.classList.toggle('no-nav', !showNav);
    $$('a', tabs).forEach((a) => (a.dataset.tab === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  }

  /* ---------------- router ---------------- */
  function route() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [path, qs] = raw.split('?');
    const parts = path.split('/').filter(Boolean);
    const q = new URLSearchParams(qs || '');
    app.classList.remove('has-fab');
    app.onclick = app.onchange = null;
    window.scrollTo(0, 0);

    if (parts[0] === 'k') return viewShared(parts[1], q); // customer's page: no login needed
    if (!ready) return;                                     // login screen / loading is showing

    switch (parts[0]) {
      case undefined: return viewList();
      case 'add': return viewAdd(q);
      case 'remind': return viewRemind();
      case 'report': return viewReport();
      case 'c': return customer(parts[1]) ? viewKhata(parts[1]) : (location.hash = '#/');
      case 'settings': return viewSettings();
      default: location.hash = '#/';
    }
  }
  window.addEventListener('hashchange', route);

  /* ================= 1. Udhaar list ================= */
  let listSort = 'old';
  let showSettled = false;
  let lastListTotal = null; // so the list total can tick when it changed since last visit
  let justSaved = null;     // set by Likho, consumed by the khata page for the stamp

  function viewList() {
    setTab('list');
    const all = allSummaries();
    const owing = all.filter((x) => x.due > 0);
    const total = owing.reduce((t, x) => t + x.due, 0);
    const late = owing.filter((x) => x.late);

    if (!db.customers.length) {
      app.innerHTML = `${cover(db.shop.name, 'Udhaar khata', { right: `<a class="icon-btn" href="#/settings" aria-label="Settings">${ICON.gear}</a>` })}
        <section class="sheet"><p class="sheet-label">Kul baaki</p><div class="total zero">${rupee(0)}</div>
        <p class="sheet-note">Abhi kisi pe udhaar nahi hai.</p></section>
        <div class="empty">
          <h2>Pehla udhaar likho</h2>
          <p>Grahak ka naam, rakam aur saamaan likho. Bill WhatsApp pe chala jayega.</p>
          <div class="btn-stack">
            <a class="btn btn-xl btn-primary btn-block" href="#/add">${ICON.plus} Udhaar likho</a>
            <button class="btn btn-ghost btn-block" data-act="demo">Demo khata bharo</button>
          </div>
        </div>`;
      lastListTotal = 0;
      app.onclick = (e) => {
        if (e.target.closest('[data-act="demo"]')) loadDemo();
      };
      return;
    }

    app.classList.add('has-fab');
    app.innerHTML = `${cover(db.shop.name, 'Udhaar khata', { right: `<a class="icon-btn" href="#/settings" aria-label="Settings">${ICON.gear}</a>` })}
      <section class="sheet" aria-label="Kul baaki">
        <p class="sheet-label">Kul baaki</p>
        <div class="total ${total > 0 ? '' : 'zero'}" id="ltotal">${rupee(lastListTotal ?? total)}</div>
        <p class="sheet-note">${owing.length} grahak pe udhaar</p>
        ${late.length ? `<p class="sheet-note"><b>${late.length} ka ${LATE} din se zyada purana (${rupee(late.reduce((t, x) => t + x.due, 0))})</b></p>
          <a class="btn btn-wa btn-block" style="margin-top:8px" href="#/remind">${ICON.bell} Inko yaad dilao</a>` : ''}
      </section>
      <div class="section">
        <label class="search">${ICON.search}<input id="q" type="search" placeholder="Naam ya phone dhoondo" autocomplete="off" aria-label="Grahak dhoondo"></label>
      </div>
      <div class="chips" role="group" aria-label="Kaise lagayein">
        ${[['old', 'Purana pehle'], ['big', 'Zyada baaki'], ['name', 'Naam se']].map(([k, l]) =>
          `<button class="chip" data-sort="${k}" aria-pressed="${listSort === k}">${l}</button>`).join('')}
      </div>
      <div id="rows"></div>
      <a class="btn btn-xl btn-primary fab" href="#/add">${ICON.plus} Udhaar likho</a>`;

    const drawRows = () => {
      const term = $('#q').value.trim().toLowerCase();
      const match = (x) => !term || x.c.name.toLowerCase().includes(term) || (x.c.phone || '').includes(term);
      const sorters = {
        old: (a, b) => b.days - a.days || b.due - a.due,
        big: (a, b) => b.due - a.due,
        name: (a, b) => a.c.name.localeCompare(b.c.name),
      };
      const due = all.filter((x) => x.due > 0 && match(x)).sort(sorters[listSort]);
      const settled = all.filter((x) => x.due <= 0 && match(x)).sort((a, b) => a.c.name.localeCompare(b.c.name));
      const row = (x) => `<li><a class="row" href="#/c/${x.c.id}">
          <span class="avatar ${x.late ? 'late' : ''}" aria-hidden="true">${esc(initials(x.c.name))}</span>
          <span class="row-main">
            <span class="row-name">${esc(x.c.name)}</span>
            <span class="row-sub">${x.last ? (x.last.type === 'j' ? `${rupee(x.last.amount)} jama, ${ago(x.last.date)}` : `Aakhri udhaar ${ago(x.last.date)}`) : 'Koi entry nahi'}</span>
          </span>
          <span class="row-end">
            ${x.due > 0
              ? `<span class="amt u">${rupee(x.due)}</span><br><span class="days ${x.late ? 'late' : ''}">${dinLabel(x.days)}</span>`
              : `<span class="amt j">${x.due < 0 ? rupee(-x.due) + ' advance' : 'Saaf'}</span>`}
          </span>
        </a></li>`;
      $('#rows').innerHTML = `
        ${due.length ? `<ul class="rows">${due.map(row).join('')}</ul>` : `<p class="empty muted">${term ? 'Is naam se koi udhaar nahi mila.' : 'Sabka hisaab saaf hai.'}</p>`}
        ${settled.length ? `<div class="settled-toggle"><button class="btn btn-ghost btn-block" data-act="settled">${showSettled ? 'Hisaab saaf wale chhupao' : `Hisaab saaf wale dikhao (${settled.length})`}</button></div>
          ${showSettled || term ? `<ul class="rows">${settled.map(row).join('')}</ul>` : ''}` : ''}`;
    };
    $('#q').addEventListener('input', drawRows);
    app.onclick = (e) => {
      const s = e.target.closest('[data-sort]');
      if (s) { listSort = s.dataset.sort; $$('[data-sort]').forEach((b) => b.setAttribute('aria-pressed', b === s)); drawRows(); }
      if (e.target.closest('[data-act="settled"]')) { showSettled = !showSettled; drawRows(); }
    };
    drawRows();
    const from = lastListTotal;
    lastListTotal = total;
    if (from !== null && from !== total) setTimeout(() => tickTo($('#ltotal'), from, total), 150);
  }

  /* ================= 2. Add entry ================= */
  function viewAdd(q) {
    setTab('add');
    const pre = q.get('c') && customer(q.get('c')) ? q.get('c') : '';
    const st = {
      type: q.get('t') === 'j' ? 'j' : 'u',
      cid: pre, name: '', phone: '',
      amount: '', items: '', date: today(),
    };

    const render = () => {
      const c = st.cid && customer(st.cid);
      const s = c ? summarize(c.id) : null;
      const isU = st.type === 'u';
      app.innerHTML = `${cover(isU ? 'Udhaar likho' : 'Paisa mila', c ? `${c.name}${s.due > 0 ? `, abhi baaki ${rupee(s.due)}` : ''}` : 'Naya entry', { back: c && pre ? `#/c/${c.id}` : '#/' })}
        <form class="form" id="f" novalidate>
          <div class="seg" role="group" aria-label="Entry kis cheez ki">
            <button type="button" class="u" data-type="u" aria-pressed="${isU}">Udhaar diya</button>
            <button type="button" class="j" data-type="j" aria-pressed="${!isU}">Paisa mila</button>
          </div>

          <div class="field">
            <span class="label" id="lbl-c">Grahak</span>
            ${c ? `<div class="picked" aria-labelledby="lbl-c">
                <span class="avatar" aria-hidden="true">${esc(initials(c.name))}</span>
                <span class="row-main">${esc(c.name)}${c.phone ? `<br><span class="small muted">${esc(c.phone)}</span>` : ''}</span>
                <button type="button" class="btn btn-quiet" data-act="unpick">Badlo</button>
              </div>`
            : `<input class="input" id="name" placeholder="Naam likho, jaise Ramesh" autocomplete="off" value="${esc(st.name)}" aria-labelledby="lbl-c">
               <div class="suggest" id="suggest"></div>
               <div class="field" id="newc" hidden>
                 <label for="phone">Mobile number <span class="muted small">(WhatsApp ke liye, zaroori nahi)</span></label>
                 <input class="input" id="phone" type="tel" inputmode="numeric" maxlength="14" placeholder="98XXXXXXXX" value="${esc(st.phone)}">
                 <span class="hint">Naya grahak ban jayega.</span>
               </div>`}
            <span class="hint err" id="err-c" hidden></span>
          </div>

          <div class="field">
            <label for="amt">Rakam</label>
            <div class="amt-wrap"><input class="input input-amt" id="amt" type="number" inputmode="decimal" min="1" step="any" placeholder="0" value="${esc(st.amount)}"></div>
            <div class="quick">${[10, 50, 100, 500].map((n) => `<button type="button" class="chip" data-add="${n}">+${n}</button>`).join('')}</div>
            <span class="hint err" id="err-a" hidden></span>
          </div>

          <div class="field">
            <label for="items">${isU ? 'Saamaan' : 'Note'} <span class="muted small">(zaroori nahi)</span></label>
            <textarea class="textarea" id="items" placeholder="${isU ? '2 kg aata, 1 L tel, 6 ande' : 'Jaise: UPI se, cash'}">${esc(st.items)}</textarea>
          </div>

          <div class="field">
            <span class="label" id="lbl-d">Tareekh</span>
            <button type="button" class="date-btn" id="date" aria-labelledby="lbl-d date-text" aria-haspopup="dialog">
              ${ICON.cal}<span id="date-text">${dateLabel(st.date)}</span><span class="date-change">Badlo</span>
            </button>
            <span class="hint err" id="err-d" hidden></span>
          </div>

          <button class="btn btn-xl btn-block ${isU ? 'btn-primary' : 'btn-jama'}" type="submit" id="save">${isU ? 'Udhaar likho' : 'Jama likho'}</button>
        </form>`;
      bind();
    };

    const drawSuggest = () => {
      const box = $('#suggest');
      if (!box) return;
      const term = st.name.trim().toLowerCase();
      const list = allSummaries()
        .filter((x) => !term || x.c.name.toLowerCase().includes(term) || (x.c.phone || '').includes(term))
        .sort((a, b) => (b.last?.ts || 0) - (a.last?.ts || 0))
        .slice(0, 6);
      box.innerHTML = list.map((x) => `<button type="button" class="chip" data-pick="${x.c.id}">${esc(x.c.name)}${x.due > 0 ? ` <span class="muted">${rupee(x.due)}</span>` : ''}</button>`).join('');
      const exact = db.customers.some((c) => c.name.trim().toLowerCase() === term);
      $('#newc').hidden = !term || exact;
    };

    const bind = () => {
      const f = $('#f');
      const name = $('#name');
      if (name) {
        name.addEventListener('input', () => { st.name = name.value; drawSuggest(); });
        $('#phone').addEventListener('input', (e) => { st.phone = e.target.value; });
        drawSuggest();
      }
      name?.addEventListener('input', () => { $('#err-c').hidden = true; });
      $('#amt').addEventListener('input', (e) => { st.amount = e.target.value; $('#err-a').hidden = true; });
      $('#items').addEventListener('input', (e) => { st.items = e.target.value; });
      const setDate = (s) => {
        st.date = s;
        $('#err-d').hidden = true;
        $('#date-text').textContent = dateLabel(s);
      };
      $('#date').addEventListener('click', () => pickDate(st.date, setDate));

      f.onclick = (e) => {
        const t = e.target.closest('[data-type]');
        if (t && t.dataset.type !== st.type) { st.type = t.dataset.type; render(); return; }
        const p = e.target.closest('[data-pick]');
        if (p) { st.cid = p.dataset.pick; st.name = ''; render(); $('#amt').focus(); return; }
        if (e.target.closest('[data-act="unpick"]')) { st.cid = ''; render(); $('#name').focus(); return; }
        const a = e.target.closest('[data-add]');
        if (a) { st.amount = String(r2((parseFloat(st.amount) || 0) + Number(a.dataset.add))); $('#amt').value = st.amount; }
      };

      f.onsubmit = async (e) => {
        e.preventDefault();
        const errC = $('#err-c'), errA = $('#err-a');
        errC.hidden = errA.hidden = true;
        let c = st.cid && customer(st.cid);
        const amount = r2(parseFloat(st.amount));
        let bad = false;

        if (!c) {
          const nm = st.name.trim().replace(/\s+/g, ' ');
          if (!nm) { errC.textContent = 'Grahak ka naam likho ya upar se chuno.'; errC.hidden = false; bad = true; }
          else if (st.phone && !validPhone(st.phone)) { errC.textContent = 'Mobile number 10 ank ka hona chahiye.'; errC.hidden = false; bad = true; }
        }
        if (!(amount > 0)) { errA.textContent = 'Rakam likho (0 se zyada).'; errA.hidden = false; bad = true; }
        const errD = $('#err-d');
        errD.hidden = true;
        if (!st.date || st.date > today() || st.date < earliestDate()) {
          errD.textContent = 'Tareekh aaj se 7 din pehle tak ki hi ho sakti hai. Dobara chuno.';
          errD.hidden = false;
          if (!bad) $('#date').focus();
          bad = true;
        }
        if (bad) { if (errD.hidden) (errC.hidden ? $('#amt') : ($('#name') || $('#amt'))).focus(); return; }

        // Pressing save again after "Server se connect nahi ho pa raha" may retry a save that DID reach
        // the server (only the reply was lost). Same form → same ids, so the server saves it only once.
        const nm = st.name.trim().replace(/\s+/g, ' ');
        const key = JSON.stringify([st.cid || nm.toLowerCase(), st.phone, st.type, amount, st.items.trim(), st.date]);
        if (!st.attempt || st.attempt.key !== key) st.attempt = { key, entryId: uid(), customerId: uid(), ts: Date.now() };

        let newCustomer = null;
        if (!c) {
          c = db.customers.find((x) => x.name.toLowerCase() === nm.toLowerCase());
          if (!c) c = newCustomer = { id: st.attempt.customerId, name: nm, phone: st.phone.replace(/\D/g, '').slice(-10), reminded: null, created: today() };
        }
        const prevDue = newCustomer ? 0 : summarize(c.id).due;
        const entry = { id: st.attempt.entryId, cid: c.id, type: st.type, amount, items: st.items.trim(), date: st.date, ts: st.attempt.ts };

        // Save on the server first. If that fails the form keeps everything the owner typed.
        const btn = $('#save');
        btn.disabled = true;
        const saved = await persist(() => api('POST', '/api/entries', newCustomer ? { entry, customer: newCustomer } : { entry }));
        btn.disabled = false;
        if (!saved) return;
        if (newCustomer) db.customers.push(newCustomer);
        db.entries.push(entry);
        justSaved = { cid: c.id, entryId: entry.id, type: st.type, amount, date: st.date, prevDue };
        announce(st.type === 'u' ? `${rupee(amount)} udhaar likh liya` : `${rupee(amount)} jama likh liya`);
        location.hash = `#/c/${c.id}`;
      };
    };

    render();
    if (!pre) $('#name')?.focus();
  }

  /* ================= 3. Reminders ================= */
  let queue = null; // { ids: [...], i: 0 }

  function viewRemind() {
    setTab('remind');
    const late = allSummaries().filter((x) => x.late).sort((a, b) => b.days - a.days);
    const total = late.reduce((t, x) => t + x.due, 0);

    if (!late.length) {
      queue = null;
      app.innerHTML = `${cover('Yaad dilao', `${LATE} din se purana udhaar`)}
        <div class="empty"><h2>Kisi ka udhaar ${LATE} din se purana nahi</h2>
        <p>Jab kisi ka udhaar ${LATE} din paar karega, woh yahan dikhega.</p>
        <a class="btn btn-ghost btn-block" href="#/">Khata dekho</a></div>`;
      return;
    }

    const sentToday = (c) => c.reminded === today();
    const selected = new Set(queue ? queue.ids : late.filter((x) => !sentToday(x.c)).map((x) => x.c.id));
    if (!queue && !selected.size) late.forEach((x) => selected.add(x.c.id));

    const draw = () => {
      const pickedTotal = late.filter((x) => selected.has(x.c.id)).reduce((t, x) => t + x.due, 0);
      app.innerHTML = `${cover('Yaad dilao', `${late.length} grahak, ${LATE}+ din se baaki`)}
        <section class="sheet">
          <p class="sheet-label">Inse aana hai</p>
          <div class="total">${rupee(total)}</div>
          ${!db.shop.upi ? `<p class="sheet-note"><b>UPI ID nahi daali.</b> <a href="#/settings">Settings mein daalo</a> taaki message mein pay link jaye.</p>` : `<p class="sheet-note">Har message mein rakam aur UPI pay link jayega.</p>`}
        </section>
        ${queue ? '' : `<div class="chips"><button class="chip" data-act="all">Sab chuno</button><button class="chip" data-act="none">Koi nahi</button></div>`}
        <ul class="rows">${late.map((x) => `<li>
          <label class="pick-row">
            <input type="checkbox" value="${x.c.id}" ${selected.has(x.c.id) ? 'checked' : ''} ${queue ? 'disabled' : ''}>
            <span class="box">${ICON.tick}</span>
            <span class="row-main">
              <span class="row-name">${esc(x.c.name)}</span>
              <span class="row-sub">${x.c.reminded ? (sentToday(x.c) ? `<span class="sent${x.c.id === popId ? ' pop-wait' : ''}" data-sent="${x.c.id}">✓ Aaj message bheja</span>` : `Pichhla message ${ago(x.c.reminded)}`) : (x.c.phone ? esc(x.c.phone) : 'Number nahi, contact chunna hoga')}</span>
            </span>
            <span class="row-end"><span class="amt u">${rupee(x.due)}</span><br><span class="days late">${x.days} din</span></span>
          </label></li>`).join('')}
        </ul>
        <div style="height:150px"></div>
        <div class="sticky-foot">
          ${queue ? queueCard(late) : `<button class="btn btn-xl btn-wa btn-block" data-act="start" ${selected.size ? '' : 'disabled'}>${ICON.wa} WhatsApp pe bhejo (${selected.size})</button>
          ${selected.size ? `<p class="small muted" style="text-align:center;margin:6px 0 0">${rupee(pickedTotal)} ke liye message, ek-ek karke khulega</p>` : ''}`}
        </div>`;
    };

    const queueCard = () => {
      const { ids, i } = queue;
      if (i >= ids.length) {
        return `<div class="queue"><p><b>Sabko message chala gaya (${ids.length}).</b></p>
          <button class="btn btn-ghost btn-block" data-act="done">Theek hai</button></div>`;
      }
      const c = customer(ids[i]);
      const s = summarize(c.id);
      return `<div class="queue">
        <p>${i} / ${ids.length} bhej diye. Agla: <b>${esc(c.name)}</b>, ${rupee(s.due)}</p>
        <button class="btn btn-xl btn-wa btn-block" data-act="next">${ICON.wa} ${esc(c.name.split(' ')[0])} ko bhejo</button>
        <div class="btn-row"><button class="btn btn-ghost" data-act="skip">Chhodo</button><button class="btn btn-quiet" data-act="stop">Band karo</button></div>
      </div>`;
    };

    let popId = null; // customer whose "sent" tick should pop on return from WhatsApp
    const sendCurrent = async () => {
      const c = customer(queue.ids[queue.i]);
      if (!(await sendWa(c, reminderMessage(c), summarize(c.id).due, 'Yaad dilao'))) return; // owner closed it
      await markReminded(c);
      queue.i++;
      popId = c.id;
    };

    app.onchange = (e) => {
      if (e.target.matches('input[type=checkbox]')) {
        e.target.checked ? selected.add(e.target.value) : selected.delete(e.target.value);
        draw();
      }
    };
    app.onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'all') late.forEach((x) => selected.add(x.c.id));
      if (act === 'none') selected.clear();
      if (act === 'start') { queue = { ids: late.filter((x) => selected.has(x.c.id)).map((x) => x.c.id), i: 0 }; draw(); await sendCurrent(); }
      if (act === 'next') await sendCurrent();
      if (act === 'skip') queue.i++;
      if (act === 'stop' || act === 'done') { queue = null; selected.clear(); late.filter((x) => !sentToday(x.c)).forEach((x) => selected.add(x.c.id)); }
      draw();
      if (popId) {
        const id = popId;
        popId = null;
        playWhenBack(() => $(`[data-sent="${id}"]`)?.classList.add('pop'), true);
      }
    };
    draw();
  }

  /* ================= 4. Customer khata (owner side) ================= */
  function ledgerRows(entries, opening = 0, readonly = false) {
    let bal = opening;
    const withBal = entries.map((e) => { bal = r2(bal + (e.type === 'u' ? e.amount : -e.amount)); return { e, bal }; });
    return withBal.reverse().map(({ e, bal }) => {
      const tag = readonly ? 'div' : 'button';
      const d = parseD(e.date);
      return `<${tag} class="entry ${readonly ? 'readonly' : ''}" ${readonly ? '' : `type="button" data-entry="${e.id}"`}>
        <span class="e-date"><b>${d.getDate()}</b>${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ' ' + String(d.getFullYear()).slice(2) : ''}</span>
        <span class="e-what">
          <span class="e-kind">${e.type === 'u' ? 'Udhaar' : 'Jama'}</span>
          ${e.items ? `<span class="e-items">${esc(e.items)}</span>` : ''}
        </span>
        <span class="e-amt">
          <span class="amt ${e.type}">${e.type === 'u' ? '+' : '−'}${rupee(e.amount)}</span>
          <span class="e-bal">Baaki ${rupee(bal)}</span>
        </span>
      </${tag}>`;
    }).join('');
  }

  function viewKhata(cid) {
    setTab('list');
    const c = customer(cid);
    const s = summarize(cid);
    const fx = justSaved && justSaved.cid === cid ? justSaved : null;
    justSaved = null;

    // Bill on WhatsApp: right after saving it is the next step (big, on top);
    // otherwise a smaller button sends the most recently written entry.
    const billEntry = (fx && db.entries.find((e) => e.id === fx.entryId)) || [...s.entries].sort((a, b) => b.ts - a.ts)[0];
    const billWord = billEntry?.type === 'j' ? 'Raseed' : 'Bill';
    const billBtn = !billEntry ? ''
      : fx ? `<button class="btn btn-xl btn-wa btn-block" data-act="bill">${ICON.wa} ${billWord} WhatsApp pe bhejo</button>`
      : `<button class="btn btn-ghost btn-block" data-act="bill">${ICON.wa} Aakhri ${billWord.toLowerCase()} bhejo (${rupee(billEntry.amount)}, ${fmtD(billEntry.date)})</button>`;

    app.innerHTML = `${cover(c.name, c.phone || 'Number nahi hai', { back: '#/', right: `<button class="icon-btn" data-act="edit" aria-label="Grahak badlo">${ICON.edit}</button>` })}
      <section class="sheet" id="ksheet">
        ${fx ? `<div class="stamp ${fx.type}" id="stamp" aria-hidden="true"><b>${fx.type === 'u' ? 'Likh liya' : 'Jama ho gaya'}</b><span>${rupee(fx.amount)}, ${fmtD(fx.date)}</span></div>` : ''}
        <p class="sheet-label">${s.due < 0 ? 'Advance jama' : 'Baaki'}</p>
        <div class="total ${s.due > 0 ? '' : 'zero'}" id="ktotal">${rupee(Math.abs(fx ? fx.prevDue : s.due))}</div>
        <p class="sheet-note">${s.due > 0
          ? (s.late ? `<b>${s.days} din se baaki</b> (${fmtD(s.oldest)} se)` : s.days === 0 ? 'Aaj ka udhaar' : `${s.days} din purana, ${fmtD(s.oldest)} se`)
          : 'Hisaab saaf hai'}</p>
        ${s.lastJama ? `<p class="sheet-note muted">Aakhri jama ${rupee(s.lastJama.amount)}, ${ago(s.lastJama.date)}</p>` : ''}
      </section>

      <div class="khata-actions">
        ${fx ? billBtn : ''}
        <div class="btn-row">
          <a class="btn btn-xl btn-primary" href="#/add?c=${c.id}">Udhaar likho</a>
          <a class="btn btn-xl btn-jama" href="#/add?c=${c.id}&t=j">Paisa mila</a>
        </div>
        ${s.due > 0 ? `<button class="btn ${fx ? 'btn-ghost' : 'btn-wa'} btn-block" data-act="remind">${ICON.wa} WhatsApp pe yaad dilao</button>` : ''}
        ${fx ? '' : billBtn}
        <a class="btn btn-ghost btn-block" href="#/k/${khataPayload(cid)}?o=${c.id}">${ICON.eye} Grahak ka khata page dekho</a>
        ${isHosted() ? `<button class="btn btn-ghost btn-block" data-act="share">${ICON.wa} Khata link bhejo</button>` : ''}
      </div>
      ${phoneForWa(c.phone) ? `<div class="contact"><a class="btn btn-ghost" href="tel:+${phoneForWa(c.phone)}">${ICON.phone} Call karo</a></div>` : ''}

      <h2 class="h2">Hisaab</h2>
      ${s.entries.length ? `<div class="ledger">
        <div class="ledger-head"><span>Tareekh</span><span>Kya</span><span>Rakam</span></div>
        ${ledgerRows(s.entries)}
      </div><p class="small muted" style="margin:8px 16px">Galat entry hatane ke liye us pe tap karo.</p>` : '<p class="empty muted">Abhi koi entry nahi.</p>'}`;

    // The one signature moment: the stamp lands on the page, then the total moves to its new value.
    if (fx) {
      playWhenBack(() => {
        $('#stamp')?.classList.add('go');
        $('#ksheet')?.classList.add('thud');
        setTimeout(() => tickTo($('#ktotal'), Math.abs(fx.prevDue), Math.abs(s.due)), reduceMotion() ? 0 : 260);
      }, false);
    }

    app.onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'remind' && await sendWa(c, reminderMessage(c), s.due, 'Yaad dilao')) await markReminded(c);
      if (act === 'bill') sendWa(c, billMessage(billEntry, c), s.due, `${billWord} bhejo`);
      if (act === 'share') openWa(c.phone, `Namaste ${c.name} ji, ${db.shop.name} mein aapka khata yahan dekhein: ${khataUrl(c.id)}`);
      if (act === 'edit') editCustomer(c);
      const en = e.target.closest('[data-entry]');
      if (en) entryDialog(db.entries.find((x) => x.id === en.dataset.entry), c);
    };
  }

  function entryDialog(entry, c) {
    openDialog(`
      <h3>${entry.type === 'u' ? 'Udhaar' : 'Jama'} ${rupee(entry.amount)}</h3>
      <p>${fmtD(entry.date)}${entry.items ? `<br>${esc(entry.items)}` : ''}</p>
      <button class="btn btn-wa btn-block" data-x="wa">${ICON.wa} Ye bill WhatsApp pe bhejo</button>
      <button class="btn btn-danger btn-block" data-x="del">Entry hatao</button>
      <button class="btn btn-quiet btn-block" data-x="close">Band karo</button>`, (d) => {
      d.onclick = async (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (x === 'close') d.close();
        if (x === 'wa') { d.close(); sendWa(c, billMessage(entry, c), summarize(c.id).due, 'Bill bhejo'); }
        if (x === 'del') {
          d.close();
          if (await confirmDlg('Ye entry hatayein?', `${entry.type === 'u' ? 'Udhaar' : 'Jama'} ${rupee(entry.amount)}, ${fmtD(entry.date)}. Wapas nahi aayegi.`, 'Haan, hatao')) {
            if (!(await persist(() => api('DELETE', `/api/entries/${entry.id}`)))) return;
            db.entries = db.entries.filter((y) => y.id !== entry.id);
            toast('Entry hata di'); route();
          }
        }
      };
    });
  }

  function editCustomer(c) {
    openDialog(`
      <h3>Grahak ki jaankari</h3>
      <div class="field"><label for="en">Naam</label><input class="input" id="en" value="${esc(c.name)}"></div>
      <div class="field"><label for="ep">Mobile number</label><input class="input" id="ep" type="tel" inputmode="numeric" value="${esc(c.phone || '')}" placeholder="98XXXXXXXX"></div>
      <span class="hint err" id="ee" hidden></span>
      <button class="btn btn-primary btn-block" data-x="save">Badlav save karo</button>
      <button class="btn btn-danger btn-block" data-x="del">Grahak aur uska khata hatao</button>
      <button class="btn btn-quiet btn-block" data-x="close">Band karo</button>`, (d) => {
      d.onclick = async (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (x === 'close') d.close();
        if (x === 'save') {
          const nm = $('#en', d).value.trim().replace(/\s+/g, ' ');
          const ph = $('#ep', d).value.trim();
          const err = $('#ee', d);
          if (!nm) { err.textContent = 'Naam khaali nahi ho sakta.'; err.hidden = false; return; }
          if (!validPhone(ph)) { err.textContent = 'Mobile number 10 ank ka hona chahiye.'; err.hidden = false; return; }
          const phone = ph.replace(/\D/g, '').slice(-10);
          if (!(await persist(() => api('PATCH', `/api/customers/${c.id}`, { name: nm, phone })))) return;
          c.name = nm; c.phone = phone;
          d.close(); toast('Save ho gaya'); route();
        }
        if (x === 'del') {
          d.close();
          const s = summarize(c.id);
          if (await confirmDlg(`${c.name} ko hatayein?`, `Unki ${s.entries.length} entries bhi hat jayengi${s.due > 0 ? `, aur ${rupee(s.due)} baaki ka record bhi` : ''}. Wapas nahi aayega.`, 'Haan, hatao')) {
            if (!(await persist(() => api('DELETE', `/api/customers/${c.id}`)))) return;
            db.customers = db.customers.filter((y) => y.id !== c.id);
            db.entries = db.entries.filter((y) => y.cid !== c.id);
            toast('Grahak hata diya'); location.hash = '#/';
          }
        }
      };
    });
  }

  /* ---------- 4b. Customer's own khata (opened from the shared link) ---------- */
  function viewShared(payload, q) {
    setTab('', false);
    let k;
    try { k = JSON.parse(unb64u(payload || '')); } catch (_) { k = null; }
    if (!k || k.v !== 1) {
      app.innerHTML = `${cover('UdhaarDesk', '')}<div class="empty"><h2>Ye link sahi nahi hai</h2><p>Dukaan wale se naya khata link maangiye.</p></div>`;
      return;
    }
    const entries = k.e.map(([type, amount, date, items], i) => ({ id: 'k' + i, type, amount, date, items }));
    const due = k.d;
    const upi = upiLink(due, `Udhaar ${k.n}`, { name: k.s, upi: k.p });
    const ownerOf = q.get('o') && customer(q.get('o')) ? q.get('o') : '';

    app.innerHTML = `${ownerOf ? '<p class="preview-note">Grahak ko ye page aise dikhega</p>' : ''}
      ${cover(k.s || 'Dukaan', `${k.n} ji ka khata`, ownerOf ? { back: `#/c/${ownerOf}` } : {})}
      <section class="sheet">
        <p class="sheet-label">${due < 0 ? 'Aapka advance' : 'Aapka baaki'}</p>
        <div class="total ${due > 0 ? '' : 'zero'}">${rupee(Math.abs(due))}</div>
        <p class="sheet-note">${due > 0 && k.o ? `${fmtD(k.o)} se baaki` : 'Hisaab saaf hai, dhanyavaad'}</p>
        <p class="sheet-note muted small">${fmtD(k.t)} tak ka hisaab</p>
      </section>
      ${due > 0 ? `<div class="shared-pay">
        ${upi ? `<a class="btn btn-xl btn-jama btn-block" href="${esc(upi)}">${ICON.upi} Pay by UPI, ${rupee(due)}</a>
          <p class="upi-id">UPI ID: <b>${esc(k.p)}</b></p>
          <button class="btn btn-ghost btn-block" data-act="copy">${ICON.copy} UPI ID copy karo</button>
          <p class="small muted" style="text-align:center;margin:0">Phone pe GPay, PhonePe ya Paytm khulega. Pay karke dukaan pe bata dein.</p>`
        : '<p class="muted" style="text-align:center">Pay karne ke liye dukaan pe sampark karein.</p>'}
      </div>` : ''}
      <h2 class="h2">Aapka hisaab</h2>
      <div class="ledger">
        <div class="ledger-head"><span>Tareekh</span><span>Kya</span><span>Rakam</span></div>
        ${ledgerRows(entries, k.b || 0, true)}
        ${k.b ? `<div class="entry readonly"><span class="e-date">Pehle ka</span><span class="e-what muted small">Purana baaki</span><span class="e-amt"><span class="amt">${rupee(k.b)}</span></span></div>` : ''}
      </div>`;

    app.onclick = async (e) => {
      if (e.target.closest('[data-act="copy"]')) {
        try { await navigator.clipboard.writeText(k.p); toast('UPI ID copy ho gayi'); }
        catch (_) { toast(k.p); }
      }
    };
  }

  /* ================= 5. Owner report ================= */
  function viewReport() {
    setTab('report');
    const t = today();
    const dow = (parseD(t).getDay() + 6) % 7; // Monday = 0
    const weekStart = addDays(t, -dow);
    const lastWeekStart = addDays(weekStart, -7);
    const jama = db.entries.filter((e) => e.type === 'j');
    const thisWeek = jama.filter((e) => e.date >= weekStart && e.date <= t).sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
    const recovered = thisWeek.reduce((s, e) => s + e.amount, 0);
    const lastWeek = jama.filter((e) => e.date >= lastWeekStart && e.date < weekStart).reduce((s, e) => s + e.amount, 0);
    const givenWeek = db.entries.filter((e) => e.type === 'u' && e.date >= weekStart && e.date <= t).reduce((s, e) => s + e.amount, 0);

    const all = allSummaries().filter((x) => x.due > 0);
    const totalDue = all.reduce((s, x) => s + x.due, 0);
    const late = all.filter((x) => x.late);
    const oldest = [...all].sort((a, b) => b.days - a.days).slice(0, 5);

    const diff = recovered - lastWeek;
    app.innerHTML = `${cover('Report', `Is hafta: ${fmtD(weekStart)} se aaj tak`)}
      <section class="sheet">
        <p class="sheet-label">Is hafte wapas aaya</p>
        <div class="total zero">${rupee(recovered)}</div>
        <p class="sheet-note">${thisWeek.length} baar paisa mila${lastWeek || recovered ? `, pichhle hafte se ${diff >= 0 ? rupee(diff) + ' zyada' : rupee(-diff) + ' kam'}` : ''}</p>
        <p class="sheet-note muted">Is hafte naya udhaar diya: ${rupee(givenWeek)}</p>
      </section>

      <div class="stat-grid">
        <div class="stat"><div class="v" style="color:var(--udhaar)">${rupee(totalDue)}</div><div class="k">Kul baaki, ${all.length} grahak</div></div>
        <div class="stat"><div class="v" style="color:var(--udhaar)">${rupee(late.reduce((s, x) => s + x.due, 0))}</div><div class="k">${LATE}+ din purana, ${late.length} grahak</div></div>
      </div>

      <h2 class="h2">Sabse purana udhaar</h2>
      ${oldest.length ? `<ul class="rows">${oldest.map((x) => `<li><a class="row" href="#/c/${x.c.id}">
          <span class="avatar ${x.late ? 'late' : ''}" aria-hidden="true">${esc(initials(x.c.name))}</span>
          <span class="row-main"><span class="row-name">${esc(x.c.name)}</span><span class="row-sub">${fmtD(x.oldest)} se</span></span>
          <span class="row-end"><span class="amt u">${rupee(x.due)}</span><br><span class="days ${x.late ? 'late' : ''}">${dinLabel(x.days)}</span></span>
        </a></li>`).join('')}</ul>
        ${late.length ? `<div class="section" style="margin-top:12px"><a class="btn btn-wa btn-block" href="#/remind">${ICON.bell} ${late.length} grahak ko yaad dilao</a></div>` : ''}`
        : '<p class="empty muted">Kisi pe udhaar baaki nahi.</p>'}

      <h2 class="h2">Is hafte kisne diya</h2>
      ${thisWeek.length ? `<ul class="rows">${thisWeek.map((e) => {
          const c = customer(e.cid);
          return `<li><a class="row" href="#/c/${e.cid}">
            <span class="row-main"><span class="row-name">${esc(c?.name || 'Hataya gaya grahak')}</span><span class="row-sub">${fmtD(e.date)}${e.items ? `, ${esc(e.items)}` : ''}</span></span>
            <span class="row-end"><span class="amt j">${rupee(e.amount)}</span></span></a></li>`;
        }).join('')}</ul>`
        : '<p class="empty muted">Is hafte abhi tak koi jama nahi.</p>'}`;
  }

  /* ================= Settings ================= */
  const EVENT_LABEL = {
    login_ok: ['Login hua', 'j'], otp_sent: ['OTP bheja', ''], login_fail: ['Galat koshish', 'u'], blocked: ['IP block hua', 'u'],
  };

  function viewSettings() {
    setTab('');
    const logo = db.shop.hasLogo;
    app.innerHTML = `${cover('Dukaan ki settings', '', { back: '#/' })}
      <form class="form" id="sf" novalidate>
        <div class="field"><label for="sn">Dukaan ka naam</label>
          <input class="input" id="sn" required placeholder="Jaise: Sharma Kirana Store" value="${esc(db.shop.name)}"></div>
        <div class="field"><label for="su">UPI ID</label>
          <input class="input" id="su" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="jaise 98XXXXXXXX@ybl" value="${esc(db.shop.upi)}">
          <span class="hint">GPay, PhonePe ya Paytm mein milegi. Isi pe grahak paisa bhejenge.</span></div>
        <span class="hint err" id="se" hidden></span>
        <button class="btn btn-xl btn-primary btn-block" type="submit">Save karo</button>
      </form>

      <h2 class="h2">Dukaan ka logo</h2>
      <div class="section btn-stack">
        <p class="small muted" style="margin:0">Login page ke peeche dikhta hai. PNG, JPG ya WebP, 300 KB tak.</p>
        ${logo ? `<img class="settings-logo" src="/api/public/logo?v=${Date.now()}" alt="Dukaan ka logo">` : ''}
        <label class="btn btn-ghost btn-block">${logo ? 'Logo badlo' : 'Logo lagao'}<input type="file" accept="image/png,image/jpeg,image/webp" id="logo" hidden></label>
        ${logo ? '<button class="btn btn-quiet btn-block" data-act="nologo">Logo hatao</button>' : ''}
      </div>

      <h2 class="h2">Login</h2>
      <div class="section btn-stack">
        <button class="btn btn-ghost btn-block" data-act="logout">Logout</button>
        <button class="btn btn-ghost btn-block" data-act="logout-all">Sab devices se logout</button>
        <p class="small muted" style="margin:0">Phone kho jaaye, ya lage ki kisi aur ne login kiya hai, to "Sab devices se logout" dabao.</p>
      </div>

      <h2 class="h2">Pichhle logins</h2>
      <div class="section" id="events"><p class="small muted">Load ho raha hai…</p></div>

      <h2 class="h2">Backup</h2>
      <div class="section btn-stack">
        <p class="small muted" style="margin:0">Khata server ki database file mein hai. Fir bhi kabhi-kabhi backup file bana ke alag rakho.</p>
        <button class="btn btn-ghost btn-block" data-act="export">Backup file banao</button>
        <label class="btn btn-ghost btn-block">Backup se wapas lao<input type="file" accept="application/json,.json" id="imp" hidden></label>
        ${db.customers.length ? '' : '<button class="btn btn-ghost btn-block" data-act="demo">Demo khata bharo</button>'}
        <button class="btn btn-danger btn-block" data-act="wipe">Saara data mitao</button>
      </div>`;

    api('GET', '/api/login-events').then((list) => {
      const box = $('#events');
      if (!box) return;
      box.innerHTML = list.length ? `<ul class="rows" style="margin:0">${list.map((ev) => {
        const [label, cls] = EVENT_LABEL[ev.event] || [ev.event, ''];
        const d = new Date(ev.ts);
        return `<li><div class="row" style="min-height:56px">
          <span class="row-main"><span class="row-name ${cls ? `amt ${cls}` : ''}" style="font-size:16px">${esc(label)}</span>
          <span class="row-sub">${d.getDate()} ${MONTHS[d.getMonth()]}, ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} · IP ${esc(ev.ip || '?')}</span></span></div></li>`;
      }).join('')}</ul>` : '<p class="small muted">Abhi koi login nahi.</p>';
    }).catch(() => { const box = $('#events'); if (box) box.innerHTML = '<p class="small muted">Load nahi ho paya.</p>'; });

    $('#sf').onsubmit = async (e) => {
      e.preventDefault();
      const name = $('#sn').value.trim();
      const upi = $('#su').value.trim().replace(/\s+/g, '');
      const err = $('#se');
      if (!name) { err.textContent = 'Dukaan ka naam likho.'; err.hidden = false; $('#sn').focus(); return; }
      if (upi && !/^[\w.\-]{2,}@[a-zA-Z][\w.\-]*$/.test(upi)) { err.textContent = 'UPI ID aisi dikhni chahiye: naam@bank'; err.hidden = false; $('#su').focus(); return; }
      if (!(await persist(() => api('PUT', '/api/shop', { name, upi })))) return;
      db.shop.name = name; db.shop.upi = upi;
      toast('Save ho gaya');
      location.hash = '#/';
    };

    $('#logo').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { toast('Sirf PNG, JPG ya WebP photo chalegi'); return; }
      if (file.size > 300 * 1024) { toast('Photo 300 KB se chhoti honi chahiye'); return; }
      if (!(await persist(() => api('PUT', '/api/shop/logo', file, { type: file.type })))) return;
      db.shop.hasLogo = true;
      toast('Logo lag gaya'); route();
    });

    $('#imp').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      let d;
      try {
        d = JSON.parse(await file.text());
        if (!Array.isArray(d.customers) || !Array.isArray(d.entries)) throw new Error('bad');
      } catch (_) { toast('Ye UdhaarDesk ki backup file nahi hai'); return; }
      if (!(await confirmDlg('Backup se wapas laayein?', `Abhi ka hisaab hat kar backup wala aa jayega (${d.customers.length} grahak, ${d.entries.length} entries).`, 'Haan, wapas lao'))) return;
      if (!(await persist(async () => {
        await api('POST', '/api/import', { replace: true, customers: d.customers, entries: d.entries, shop: d.shop });
        await reload();
      }))) return;
      toast('Backup wapas aa gaya'); location.hash = '#/';
    });

    app.onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'demo') loadDemo();
      if (act === 'nologo' && await persist(() => api('DELETE', '/api/shop/logo'))) { db.shop.hasLogo = false; route(); }
      if (act === 'logout' && await persist(() => api('POST', '/api/auth/logout'))) { location.hash = '#/'; location.reload(); }
      if (act === 'logout-all' && await confirmDlg('Sab devices se logout karein?', 'Is phone samet har jagah se logout ho jayega. Dobara login ke liye email OTP lagega.', 'Haan, sab se logout')
        && await persist(() => api('POST', '/api/auth/logout-all'))) { location.hash = '#/'; location.reload(); }
      if (act === 'export') {
        try { downloadBlob(new Blob([JSON.stringify(await api('GET', '/api/backup'), null, 1)], { type: 'application/json' }), `udhaardesk-backup-${today()}.json`); }
        catch (err) { toast(err.offline ? 'Server se connect nahi ho pa raha.' : 'Backup nahi ban paya.'); }
      }
      if (act === 'wipe' && await confirmDlg('Saara data mitayein?', `${db.customers.length} grahak aur ${db.entries.length} entries hamesha ke liye hat jayengi. Pehle backup bana lo.`, 'Haan, sab mitao')
        && await persist(async () => { await api('DELETE', '/api/data'); await reload(); })) {
        toast('Sab mita diya'); location.hash = '#/'; route();
      }
    };
  }

  /* ---------------- demo data ---------------- */
  function demoData() {
    const t = today();
    const people = [
      ['Ramesh Yadav', [['u', 1240, 52, 'Aata 10kg, chini 2kg, chai patti'], ['j', 500, 40], ['u', 860, 33, 'Sarson tel 1L, dal 2kg'], ['u', 320, 12, 'Doodh, bread, ande']]],
      ['Sunita Devi', [['u', 2150, 46, 'Mahine ka raashan'], ['u', 410, 21, 'Sabun, surf, maggi'], ['j', 1000, 4]]],
      ['Pappu Chai Wale', [['u', 680, 38, 'Chini 5kg, doodh powder'], ['u', 540, 31, 'Chini 4kg, biscuit'], ['j', 300, 6]]],
      ['Meena Sharma', [['u', 940, 18, 'Chawal 5kg, haldi, mirch'], ['u', 260, 5, 'Namkeen, cold drink']]],
      ['Imran Khan', [['u', 1500, 64, 'Raashan'], ['j', 700, 50], ['j', 300, 2]]],
      ['Lakshmi Iyer', [['u', 720, 9, 'Rava, urad dal, nariyal tel'], ['j', 720, 3]]],
      ['Gurpreet Singh', [['u', 380, 3, 'Ghee 500g, paneer']]],
      ['Anil Kumar', [['u', 1890, 35, 'Raashan, gas lighter'], ['j', 400, 1]]],
    ];
    const customers = [], entries = [];
    let ts = Date.now() - 1e8, n = 0;
    const id = () => `${uid()}${(n++).toString(36)}`; // unique even when made in the same millisecond
    for (const [name, list] of people) {
      const c = { id: id(), name, phone: '', reminded: null, created: addDays(t, -list[0][2]) };
      customers.push(c);
      for (const [type, amount, ago, items] of list) {
        entries.push({ id: id(), cid: c.id, type, amount, items: items || (type === 'j' ? 'Cash' : ''), date: addDays(t, -ago), ts: ts++ });
      }
    }
    return { customers, entries };
  }

  async function loadDemo() {
    if (!(await persist(async () => { await api('POST', '/api/import', demoData()); await reload(); }))) return;
    toast('Demo khata bhar diya');
    location.hash = '#/';
    route();
  }

  /* ---------------- boot: login first, then the khata ---------------- */
  function showServerDown() {
    tabs.classList.add('hidden');
    app.classList.add('no-nav');
    app.innerHTML = `${cover('UdhaarDesk', 'Udhaar khata')}
      <div class="empty"><h2>Server se connect nahi ho pa raha</h2>
      <p>Dukaan wale computer pe <b>npm start</b> chal raha hai, ye check karo.</p>
      <button class="btn btn-primary btn-block" data-act="retry">Dobara try karo</button></div>`;
    app.onclick = (e) => { if (e.target.closest('[data-act="retry"]')) boot(); };
  }

  /** The browser still holds the khata from before the server existed? Offer to move it over once. */
  async function offerImport() {
    let old = null;
    try { old = JSON.parse(localStorage.getItem(OLD_KEY)); } catch (_) { /* unreadable → nothing to offer */ }
    if (!old || !Array.isArray(old.customers) || !old.customers.length || !Array.isArray(old.entries) || db.customers.length) return;
    const yes = await confirmDlg('Purana khata mila',
      `Is browser mein pehle ka khata hai: ${old.customers.length} grahak, ${old.entries.length} entries. Server ke khate mein le aayein?`,
      'Haan, import karo', false);
    if (!yes) return;
    const ok = await persist(async () => {
      await api('POST', '/api/import', { customers: old.customers, entries: old.entries, shop: old.shop });
      await reload();
    });
    if (!ok) return;
    localStorage.setItem(`${OLD_KEY}.imported`, localStorage.getItem(OLD_KEY)); // kept, not deleted
    localStorage.removeItem(OLD_KEY);
    toast(`${old.customers.length} grahak import ho gaye`);
  }

  async function afterLogin() {
    try { await reload(); } catch (e) { if (e.offline) showServerDown(); else boot(); return; }
    ready = true;
    route();
    await offerImport();
    route();
  }

  async function boot() {
    ready = false;
    if (/^#\/?k\//.test(location.hash)) { route(); return; } // customer's own khata page: public
    try { pub = await api('GET', '/api/public/shop'); } catch (_) { showServerDown(); return; }
    try { await api('GET', '/api/auth/me'); } catch (e) {
      if (e.offline) { showServerDown(); return; }
      window.UDLogin.show(pub, afterLogin);
      return;
    }
    await afterLogin();
  }

  // Session ended while the app was open (expired, or "Sab devices se logout" elsewhere).
  window.addEventListener('ud:logged-out', () => {
    if (!ready) return;
    $$('dialog[open]').forEach((d) => d.close());
    db = fresh();
    toast('Login khatam ho gaya. Dobara login karo.', 4000);
    boot();
  });

  boot();
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
