# UdhaarDesk Backend + Owner Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the khata from browser storage to a Node.js + SQLite backend, behind an owner-only login (reCAPTCHA + email OTP + IP blocking) with a branded login page.

**Architecture:** One Express app (`backend/app.js`, built by `createApp(options)` so tests can inject a temp database, a fake clock, a captcha stub and a mail stub) serves `frontend/` and a JSON API. All SQL lives in small modules that take the `DatabaseSync` handle. The frontend keeps its in-memory `db` object; it is filled from `GET /api/data` and every write goes through the API before the screen changes.

**Tech Stack:** Node.js v24 (`node:sqlite`, `node:test`, `node:crypto`, built-in `fetch`), Express 5, nodemailer. No other packages.

**Spec:** `docs/superpowers/specs/2026-11-28-backend-login-design.md`

## Global Constraints

- Port **5173** by default (old browser khata lives at `http://localhost:5173`); `--port N` CLI flag overrides it (used for testing on 5180).
- Database file `backend/data/udhaardesk.db` by default; `--db <file>` overrides it. The assistant's browser testing always runs `--port 5180 --db backend/data/test-5180.db`, never the owner's database.
- **The assistant never solves or submits a reCAPTCHA.** Browser checks that need a logged-in state use a scratchpad-only script that inserts a session/ip_attempts row into the *test* database; nothing like it ships in the app.
- Start command: `npm start` → `node --env-file-if-exists=backend/.env --disable-warning=ExperimentalWarning backend/server.js`.
- Dates in **India time**: `TZ=Asia/Kolkata`; server's "today" is `YYYY-MM-DD` in that zone. Entry dates must be today or up to **6 days** back.
- Money: API speaks **rupees** (number, max 2 decimals), database stores **integer paise**.
- IP block: **5 failures → 10 minutes**; counts with no block forgotten after **1 hour**; success resets.
- OTP: **6 digits**, **5 min** TTL, **3** wrong tries, resend after **60 s**, max **5** OTP emails/hour to the owner, stored as SHA-256 hash.
- Session: 32 random bytes, cookie `ud_session`, `HttpOnly; SameSite=Strict; Path=/`, `Secure` when request is HTTPS, **30 days**, refreshed on use; DB stores only SHA-256 of the token.
- Wrong email on request-otp returns the **same 200 body** as the right one (and counts as a failure).
- reCAPTCHA test keys when unset: site `6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI`, secret `6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe`; console warning on start.
- Gmail unset → dev mode: OTP printed in the server window with a warning.
- Secrets only in `backend/.env` (git-ignored). Never logged except the dev-mode OTP.
- All SQL parameterised. JSON body limit 1 MB (import), logo ≤ 300 KB PNG/JPEG/WebP.
- Hinglish UI copy, sentence case, as in the existing app.
- Not a git repo: no commit steps. Each task ends green on `npm test`.

## Review Focus

1. **Server stops mid-use** → a save shows "Server se connect nahi ho pa raha. Entry save nahi hui.", the form keeps its values, nothing is half-saved. (Task 7 test: stop server, submit, form still filled.)
2. **Session expires while the app is open** → the next API call returns 401 and the app shows the login screen instead of a broken page. (Task 5: expired cookie → 401; Task 7: 401 handler routes to login.)
3. **Import clicked twice / page reloaded during import** → no duplicate customers. Import only runs into an empty khata, else 409. (Task 5 test.)
4. **Client and server disagree on "today" near midnight** → server rejects with a readable 400 ("Tareekh aaj se 7 din pehle tak ki hi ho sakti hai"), no silent re-dating. (Task 5 test with a fake clock at 23:59 IST.)
5. **reCAPTCHA or Google unreachable** → request-otp fails closed (counts as captcha failure, message "Captcha check nahi ho paya, internet check karo"), login page shows the message if the widget script fails to load. (Task 3 test: verifier fetch throws → false.)

---

### Task 1: Backend skeleton, database, static serving

**Files:**
- Create: `package.json`, `.gitignore`, `backend/.env.example`, `backend/db.js`, `backend/app.js`, `backend/server.js`, `backend/util.js`
- Test: `backend/test/app.test.js`, `backend/test/helpers.js`

**Interfaces:**
- Produces:
  - `openDb(file: string) -> DatabaseSync` — `':memory:'` allowed; runs `PRAGMA foreign_keys=ON`, `journal_mode=WAL` (file only), creates all tables from spec §6.2 if missing (add `shop.owner_verified INTEGER DEFAULT 0`, `shop.logo_type TEXT`).
  - `util.js`: `todayIST(nowMs: number) -> 'YYYY-MM-DD'`, `addDaysStr(s, n) -> string`, `toPaise(rupees) -> int`, `toRupees(paise) -> number`, `sha256(str) -> hex`, `randomToken(bytes) -> hex`, `clientIp(req, trustProxy) -> string`.
  - `createApp(opts) -> express.Application` with `opts = { db, now = Date.now, verifyCaptcha, mailer, siteKey, usingTestKeys, trustProxy = false, setupCode }`. Serves `frontend/` statically, sets headers (CSP: `default-src 'self'; script-src 'self' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/; frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `X-Content-Type-Options: nosniff`), and `GET /api/public/shop`.
  - `helpers.js`: `startTestServer(overrides?) -> { base, db, clock, mails, captcha, close() }` — memory DB, fake clock (`clock.now`, `clock.advance(ms)`), `mails` array collecting `{to, code}`, `captcha.pass` boolean toggle.

- [ ] **Step 1: Write failing tests** in `app.test.js`:
  - `serves the frontend` — `GET /` → 200, body contains `<title>UdhaarDesk</title>`.
  - `sets security headers` — `GET /` has `x-frame-options: DENY` and a CSP containing `https://www.google.com/recaptcha/`.
  - `public shop on empty db` — `GET /api/public/shop` → `{ name: '', hasLogo: false, needsSetup: true, siteKey: <test key>, testKeys: true }`.
  - `todayIST` — `todayIST(Date.UTC(2026,10,28,18,45))` → `'2026-11-29'` (00:15 IST next day).
  - `paise round-trip` — `toPaise(12.3) === 1230`, `toRupees(1230) === 12.3`, `toPaise(0.1+0.2) === 30`.
- [ ] **Step 2:** `npm install express@5 nodemailer` then `npm test` → tests FAIL (modules missing).
- [ ] **Step 3: Implement** the files above. `package.json` scripts: `start` (Global Constraints), `test`: `node --disable-warning=ExperimentalWarning --test backend/test/`, `reset-owner`: `node --env-file-if-exists=backend/.env --disable-warning=ExperimentalWarning backend/tools/reset-owner.js`. `server.js` reads env, `--port`, opens `backend/data/udhaardesk.db` (mkdir), prints test-key / dev-mail warnings, generates and prints a 6-digit setup code when `needsSetup`, listens.
- [ ] **Step 4:** `npm test` → all PASS. `npm start -- --port 5180` → `GET http://localhost:5180/` returns the app.

### Task 2: IP guard (blocking) and login events

**Files:**
- Create: `backend/ipguard.js`
- Test: `backend/test/ipguard.test.js`

**Interfaces:**
- Produces: `createIpGuard(db, now) -> { check(ip) -> { blocked: boolean, retryAfterSec: number }, fail(ip) -> { blocked: boolean, retryAfterSec: number, triesLeft: number }, reset(ip) -> void }`, `logEvent(db, nowMs, ip, event: 'otp_sent'|'login_ok'|'login_fail'|'blocked') -> void`. Constants exported: `MAX_FAILURES = 5`, `BLOCK_MS = 600000`, `FORGET_MS = 3600000`.

- [ ] **Step 1: Write failing tests:**
  - `4 failures not blocked, triesLeft 1`.
  - `5th failure blocks for 600 s` — `fail()` #5 → `{ blocked: true, retryAfterSec: 600 }`; `check()` → blocked.
  - `block lifts after 10 min and gives 5 fresh tries` — advance 600 001 ms → `check().blocked === false`; next 4 `fail()` not blocked; 5th blocked again.
  - `success resets` — 3 fails, `reset()`, then 4 fails → not blocked.
  - `idle count forgotten after 1 h` — 4 fails, advance 3 600 001 ms, 1 fail → `triesLeft === 4`.
  - `persists across reopen` — file DB in temp dir: 5 fails, close, `openDb` again, new guard → still blocked.
  - `IPs are independent` — 5 fails on `1.1.1.1` → `2.2.2.2` not blocked.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3: Implement** with one row per IP in `ip_attempts`; `logEvent` inserts into `login_events` and keeps only the newest 500 rows.
- [ ] **Step 4:** `npm test` → PASS.

### Task 3: Captcha verifier and mailer

**Files:**
- Create: `backend/captcha.js`, `backend/mailer.js`
- Test: `backend/test/captcha-mailer.test.js`

**Interfaces:**
- Produces:
  - `TEST_SITE_KEY`, `TEST_SECRET` constants; `createCaptchaVerifier({ secret, fetchImpl = fetch }) -> async (token: string, ip: string) => boolean` — POSTs `secret`, `response`, `remoteip` form-encoded to `https://www.google.com/recaptcha/api/siteverify`; true only if JSON `success === true`; any throw / non-200 / empty token → `false`; 5 s timeout via `AbortSignal.timeout(5000)`.
  - `createMailer({ user, pass, log = console.log, transport? }) -> { devMode: boolean, sendOtp(to: string, code: string, shopName: string) -> Promise<void> }` — dev mode when `user` or `pass` empty: logs a boxed `DEV MODE OTP for <to>: <code>`. Otherwise nodemailer Gmail transport (`service: 'gmail'`). Subject `UdhaarDesk login OTP: <code>`, plain text: `<shopName> ke UdhaarDesk login ka OTP: <code>\nYe 5 minute tak chalega. Agar aapne login nahi kiya, to is email ko ignore karein.`

- [ ] **Step 1: Write failing tests:** verifier true on `{success:true}`, false on `{success:false}`, false when fetch rejects, false on empty token without calling fetch, sends `remoteip`; mailer dev mode logs the code and `devMode === true`; with a fake `transport.sendMail` spy, sends to the right address with the code in subject and text.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** implement. **Step 4:** `npm test` → PASS.

### Task 4: OTP, sessions, auth routes, setup, reset-owner

**Files:**
- Create: `backend/otp.js`, `backend/sessions.js`, `backend/routes/auth.js`, `backend/tools/reset-owner.js`
- Modify: `backend/app.js` (mount auth routes, `requireSession` middleware export)
- Test: `backend/test/auth.test.js`

**Interfaces:**
- Consumes: `createIpGuard`, `logEvent` (Task 2); `verifyCaptcha`, `mailer.sendOtp` (Task 3); `sha256`, `randomToken`, `clientIp` (Task 1).
- Produces:
  - `createOtpStore(db, now) -> { issue(email, ip) -> string /* code */, verify(email, code) -> 'ok'|'wrong'|'expired'|'none' }`; `issue` throws `{ code: 'RESEND_WAIT'|'HOURLY_CAP', retryAfterSec }`. `verify` cancels the OTP on `'ok'` or on the 3rd `'wrong'`.
  - `createSessions(db, now) -> { create(ip, ua) -> token, get(token) -> { email } | null, destroy(token), destroyAll() }`.
  - `requireSession` middleware: 401 `{ error: 'login_required' }` when cookie missing/invalid/expired; sets `req.session`.
  - Routes (bodies JSON; errors `{ error, message, retryAfterSec?, triesLeft? }`; every POST first runs `guard.check` → 429 `{ error: 'blocked', retryAfterSec, message: 'Bahut zyada galat koshish. N minute baad dobara try karo.' }`):
    - `POST /api/auth/setup { shopName, upi, email, setupCode, captcha }` — only when `needsSetup`, else 409. Wrong code or captcha → fail++ , 400. OK → stores shop name/upi/email with `owner_verified = 0`, issues OTP, 200 `{ ok: true }`.
    - `POST /api/auth/request-otp { email, captcha }` — captcha false → fail++, 400 `{ error: 'captcha' }`. Email ≠ verified owner email (case-insensitive, trimmed) → fail++, same 200 body as success, no mail. Match → `issue` (RESEND_WAIT/HOURLY_CAP → 429 with that error, no fail++), mail, `logEvent('otp_sent')`, 200 `{ ok: true, message: 'Agar ye email dukaan ka hai, to OTP bhej diya gaya hai.' }`.
    - `POST /api/auth/verify-otp { email, code }` — `'ok'` → if pending setup set `owner_verified = 1`; create session, set cookie, `guard.reset`, `logEvent('login_ok')`, 200 `{ ok: true }`. Else fail++, `logEvent('login_fail')`, 401 `{ error: 'otp_' + result, triesLeft }`.
    - `POST /api/auth/logout`, `POST /api/auth/logout-all` (session required) → 200, cookie cleared.
    - `GET /api/auth/me` → 200 `{ loggedIn: true, email }` or 401.
  - `reset-owner.js`: clears `owner_email`, `owner_verified`, all sessions and OTPs; prints a new setup code instructions line (`npm start` will print the code).

- [ ] **Step 1: Write failing tests** (each through HTTP via `startTestServer`):
  - `setup → otp → logged in` — setup with right code, mail captured, verify → `Set-Cookie: ud_session=…; HttpOnly; SameSite=Strict`; `/api/auth/me` with cookie → loggedIn.
  - `setup refused with wrong code` (400, fail counted) and `setup refused once owner exists` (409).
  - `wrong email gets same reply and sends nothing` — body deep-equals the right-email body; `mails.length` unchanged.
  - `5 wrong emails → 429 blocked`, `retryAfterSec === 600`.
  - `captcha fail → 400 and counts`.
  - `otp expires after 5 min` → `otp_expired`.
  - `3 wrong codes cancel the otp` → 4th try with the right code gives `otp_none`.
  - `resend within 60 s → 429 resend_wait` and does not count as a failure.
  - `6th otp in an hour → 429 hourly_cap`.
  - `new otp cancels the old one`.
  - `session lasts 30 days, refreshed on use; expired → 401`.
  - `logout-all kills every session`.
  - `blocked ip can still GET /api/public/shop`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** implement. **Step 4:** `npm test` → PASS.

### Task 5: Data API

**Files:**
- Create: `backend/routes/data.js`, `backend/validate.js`
- Modify: `backend/app.js` (mount behind `requireSession`)
- Test: `backend/test/data.test.js`

**Interfaces:**
- Consumes: `requireSession` (Task 4), `todayIST`, `addDaysStr`, `toPaise`, `toRupees` (Task 1).
- Produces (all need a session; JSON shapes use the **frontend's existing names**: `cid`, `type: 'u'|'j'`, `amount` in rupees, `reminded`, `created`, `ts`):
  - `GET /api/data` → `{ shop: { name, upi, hasLogo }, customers: [...], entries: [...] }`.
  - `POST /api/entries { entry, customer? }` → 201; `customer` (new) inserted in the same transaction.
  - `DELETE /api/entries/:id` → 204. `PATCH /api/customers/:id { name?, phone?, reminded? }` → 200. `DELETE /api/customers/:id` → 204 (cascade).
  - `PUT /api/shop { name, upi }` → 200. `PUT /api/shop/logo` (raw body, `Content-Type` image/png|jpeg|webp, ≤ 300 KB) → 200. `DELETE /api/shop/logo` → 204. `GET /api/public/logo` (public) → image or 404.
  - `POST /api/import { customers, entries, shop? }` → 201 `{ customers: n, entries: m }`; 409 `{ error: 'not_empty' }` when any customer exists. One transaction. Skips date-window rule (old data), still validates shape.
  - `DELETE /api/data` → 204 (customers + entries only).
  - `GET /api/backup` → JSON attachment `udhaardesk-backup-YYYY-MM-DD.json` in the existing backup format (`{ shop, customers, entries }`).
  - `GET /api/login-events` → newest 20 `{ ts, ip, event }`.
  - `validate.js`: `validEntry(e, todayStr) -> string|null` (error message), `validCustomer(c) -> string|null`; rules: amount > 0 and ≤ 10 000 000, ≤ 2 decimals; date `YYYY-MM-DD` in `[today−6, today]`; type `u|j`; name 1–60 chars; phone empty or 10 digits starting 6–9; ids 1–40 chars `[a-z0-9]`.

- [ ] **Step 1: Write failing tests:**
  - `every data route → 401 without session` (loop over all routes).
  - `add entry with new customer then GET /api/data returns both` with `amount: 450.5`.
  - `date 7 days back rejected, 6 days back accepted`; `future date rejected`.
  - `near midnight IST` — clock at 2026-11-28 18:29 UTC (23:59 IST): `2026-11-28` accepted, `2026-11-29` rejected.
  - `amount 0 / negative / 3 decimals rejected`; `bad phone rejected`.
  - `delete customer removes their entries`.
  - `import into empty khata, second import → 409, no duplicates`.
  - `import is all-or-nothing` — one bad entry → 400 and zero rows written.
  - `backup round-trips through import` (wipe via `DELETE /api/data`, import backup, `GET /api/data` deep-equals before).
  - `logo upload rejects 400 KB and text/plain; accepts PNG; public logo served`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** implement. **Step 4:** `npm test` → PASS.

### Task 6: Login and setup screens (frontend)

**Files:**
- Create: `frontend/js/api.js`, `frontend/js/login.js`
- Modify: `frontend/index.html` (load `api.js`, `login.js` before `app.js`), `frontend/css/styles.css` (login styles)

**Interfaces:**
- Produces:
  - `window.UDAPI = { call(method, path, body?) -> Promise<any> }` — sends JSON with `credentials: 'same-origin'`; throws `ApiError { status, data, offline: boolean }` (`offline` true when fetch itself fails); on 401 from a non-auth path dispatches `window` event `ud:logged-out`.
  - `window.UDLogin = { show(publicShop, onLoggedIn: () => void) }` — renders into `#app`, hides the tab bar.
- Behaviour (copy from spec §6.4): branded background (logo `<img>` from `/api/public/logo` when `hasLogo`, else the shop name as a large faded watermark repeated diagonally on the red cover); card with email field, reCAPTCHA v2 checkbox (`https://www.google.com/recaptcha/api.js?render=explicit&hl=hi`, `grecaptcha.render(el, { sitekey })`), "OTP bhejo"; then 6-digit OTP field (`inputmode="numeric" autocomplete="one-time-code"`), "Login karo", resend link with 60 s countdown; blocked state shows the message with a live minute:second countdown and disables the form; setup mode shows shop name, UPI ID, email, setup code fields above the captcha; test-keys banner "Test captcha chal raha hai" when `testKeys`; if the reCAPTCHA script fails to load: "Captcha load nahi hua. Internet check karke page reload karo."

- [ ] **Step 1:** Implement; reuse existing tokens/classes (`.cover`, `.btn`, `.input`, `.field`, `.hint.err`).
- [ ] **Step 2: Verify in browser** (5180 + test DB): page shows branded background and setup form; captcha widget renders but is **not ticked**. Blocked countdown: insert a blocked `ip_attempts` row for `::1`/`127.0.0.1` via the scratchpad script, reload → countdown shown, form disabled. OTP step rendering: call the page's own `showOtpStep()` from the console. Screenshot at 375×812. The real setup → OTP → login path is covered by Task 4's automated tests and by the owner in Task 8.

### Task 7: Switch the app to the API, settings, import

**Files:**
- Modify: `frontend/js/app.js` (storage section, the 11 `save()` sites, Settings view, boot), `frontend/sw.js` (never cache `/api/`, bump cache to `udhaardesk-v4`), `.claude/launch.json` (`node … backend/server.js --port 5180 --db backend/data/test-5180.db`), `README.md` (backend + database sections, setup steps for `.env`, Gmail app password, reCAPTCHA keys, `npm start`, `npm run reset-owner`)

**Interfaces:**
- Consumes: `UDAPI.call`, `UDLogin.show` (Task 6); routes from Tasks 4–5.
- Produces: boot sequence `GET /api/public/shop` → (setup/login via `UDLogin.show`) → `GET /api/data` → fill `db` → offer import → `route()`. Helper `persist(promiseFactory, { onOk }) -> Promise<boolean>` used by every write: shows toast `Server se connect nahi ho pa raha. Entry save nahi hui.` on `offline`, the server's `message` on 4xx, and only then mutates `db`/re-renders.

- [ ] **Step 1:** Replace `load/save/localStorage` with API boot; convert each write site (add entry + new customer, reminded ×2, delete entry, edit customer, delete customer, shop settings, restore backup → `/api/import` after `DELETE /api/data` with confirm, demo seed → `/api/import`, wipe → `DELETE /api/data`) to `persist(...)`. Backup download → `GET /api/backup`.
- [ ] **Step 2:** Settings: logo upload (`<input type=file accept="image/png,image/jpeg,image/webp">`, size check), "Logout", "Sab devices se logout", "Pichhle logins" list from `/api/login-events`.
- [ ] **Step 3:** Import offer (spec §6.8): after first data load, if `localStorage['udhaardesk.v1']` has customers and `db.customers.length === 0` → dialog "Purana khata mila: N grahak, M entries. Import karo?" → `/api/import` → rename key to `udhaardesk.v1.imported`.
- [ ] **Step 4:** `ud:logged-out` listener → `UDLogin.show(...)`.
- [ ] **Step 5: Verify in browser** (5180 + test DB): owner row + session inserted by the scratchpad script, token put in the pane with `document.cookie = 'ud_session=<token>; path=/'` — every screen works, add/delete/edit persists across reload, Review Focus #1 (stop server → save shows the error and keeps form values), #2 (delete session row → next action shows login), demo import, wipe, backup download, logo shows on login page after logout.
- [ ] **Step 6:** `npm test` → PASS (all backend tests still green).

### Task 8: Hand-over check

- [ ] **Step 1:** Fresh start from an empty `backend/data/`: `npm start` prints setup code + warnings; `.env.example` lists every setting; `.gitignore` covers `backend/.env`, `backend/data/`, `node_modules/`.
- [ ] **Step 2:** Owner does the one real login on `http://localhost:5173` with their reCAPTCHA keys and Gmail app password (assistant does not tick the captcha), then imports the old browser khata.
