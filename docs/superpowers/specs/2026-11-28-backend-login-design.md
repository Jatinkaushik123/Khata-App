# UdhaarDesk: backend, database and owner-only login — design

Date: 2026-11-28 · Status: draft for approval

## 1. Intent

Today UdhaarDesk is a browser-only app: the khata lives in the browser's `localStorage` on one device,
anyone who opens the page can read and change it, and there is no backup except a manual file.

The owner wants:
- a real **backend** and a real **database** they can see and back up,
- a **login** so that only the shop owner can open the khata,
- login protected by **Google reCAPTCHA** and an **email OTP**,
- someone who keeps failing to log in gets their **IP blocked for a while** (5–6 tries → blocked 5–10 min → 5–6 more tries),
- the **shop's name or logo** in the background of the login page.

Why: the khata is money owed to the shop. A stranger (or a customer holding the owner's phone)
must not be able to read or change it, and the data must survive a cleared browser or a lost phone.

## 2. Goals, non-goals, anti-goals

Goals
- One server that serves the app and an API, backed by one SQLite database file.
- Only one person, the owner (identified by email), can log in.
- Login = reCAPTCHA checkbox + 6-digit OTP sent to the owner's email.
- Failed attempts are counted per IP; 5 failures → that IP is blocked for 10 minutes, then gets 5 more tries.
- Branded login page (shop name, optional logo).
- The owner's existing browser khata is imported into the database once, nothing lost.
- Every screen built so far keeps working the same way after login.

Non-goals (this round)
- Helpers / multiple users or roles.
- SMS or WhatsApp OTP (email only; SMS can plug in later).
- Offline saving with a sync queue.
- Hosting/deployment (it runs on the owner's computer first; built so it can be hosted later).
- Customer-facing logins (the customer khata page stays a link with no login).

Anti-goals (failures even if it "works")
- The owner gets locked out of their own shop for long, or loses data during the switch.
- Secrets (reCAPTCHA secret, Gmail app password) end up in the frontend, in chat, or in backups.
- An attacker can tell whether a guessed email is the owner's, or flood the owner's inbox with OTPs.
- An entry the owner "saved" silently didn't reach the database.

## 3. Constraints

- Node.js v24 is installed; Python too. Windows 11 dev machine.
- The current khata data sits in Chrome under the address **`http://localhost:5173`**.
  Browser storage is per address, so the import must run on that same address →
  **the new server must run on port 5173**.
- reCAPTCHA: owner already created keys (v2 "I'm not a robot" checkbox, `localhost` allowed).
  Google's public test keys are the fallback. Free tier: 10,000 checks/month.
- Email: Gmail SMTP with an app password, which the owner creates in their Google account.
- No account creation or secret handling by the assistant: the owner pastes secrets into `backend/.env` themselves.
- **Logging in needs internet** (the server asks Google to check the captcha and sends the OTP by email).
  Once logged in, using the khata only needs the shop computer running the server.
- Dates follow **India time** (`TZ=Asia/Kolkata`), so "today" and the 7-day rule don't shift if the server is ever hosted abroad.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Node.js + Express + SQLite (built into Node) + nodemailer** | Same language as the app; one command starts everything; database is one visible file. Needs 2 npm packages. |
| B | Python + Flask + SQLite | Python has SQLite + SMTP built in, but two languages to maintain and Flask still needs installing. |
| C | Hosted service (Supabase / Firebase) | No server to run, but no reCAPTCHA option on Supabase, data sits with a third party, and no own backend/database, which is what the owner asked for. |

Picked A: the owner didn't choose between A and B and the assistant went with its recommendation.

## 5. Decided by the owner

- Email OTP (not SMS).
- Google reCAPTCHA v2 checkbox (keys created).
- IP blocking stays, accepting the rare shared-mobile-IP case.
- Node.js + SQLite (assistant's pick, owner didn't object).

## 6. Design

### 6.1 Folder layout

```
KhataApp/
├── frontend/                (existing app, served by the backend)
│   └── js/ … + new login screen
├── backend/
│   ├── server.js            starts Express, serves frontend/ and /api
│   ├── db.js                opens SQLite, creates tables, all SQL lives here
│   ├── auth.js              captcha check, OTP, sessions, IP blocking
│   ├── mailer.js            sends the OTP email (or prints it in dev mode)
│   ├── routes/              api endpoints: auth, data, shop
│   ├── test/                automated tests (node:test)
│   ├── .env.example         list of settings, no secrets
│   ├── .env                 the owner's real keys (never shared or backed up)
│   └── data/udhaardesk.db   THE DATABASE (created on first start)
├── package.json             npm start / npm test
└── README.md
```

Start: `npm start` (runs `node --env-file=backend/.env backend/server.js`) → http://localhost:5173.

### 6.2 Database (SQLite, `backend/data/udhaardesk.db`)

| Table | Columns | Notes |
|---|---|---|
| `shop` | id=1, name, upi, owner_email, logo (small image, optional), created_at | single row |
| `customers` | id, name, phone, reminded (date), created (date) | |
| `entries` | id, customer_id → customers, type (`u`/`j`), amount_paise (integer), items, date, ts | money stored as whole paise to avoid rounding errors |
| `otps` | id, email, code_hash, expires_at, attempts, created_at, ip | OTP stored only as a hash |
| `sessions` | token_hash, created_at, expires_at, last_seen, ip, user_agent | cookie holds the raw token, DB only the hash |
| `ip_attempts` | ip, failures, blocked_until, updated_at | drives IP blocking; survives server restart |
| `login_events` | ts, ip, event (`otp_sent`, `login_ok`, `login_fail`, `blocked`) | small audit trail, shown in Settings |

Deleting a customer deletes their entries (`ON DELETE CASCADE`). IDs stay the short string ids the app uses today, so imported data keeps its links.

### 6.3 First-time setup (when the database has no owner)

1. Server starts with an empty database and prints a **6-digit setup code** in its own window.
2. The browser shows **"Dukaan setup"**: shop name, UPI ID, owner email, setup code, and the reCAPTCHA checkbox.
3. An OTP is emailed to that address; entering it creates the owner and logs them in.
4. If this browser has an old khata in `localStorage`, the app then offers **"Purana khata import karo (N grahak, M entries)"**.

The setup code stops a stranger from claiming the shop first if the server is ever reachable from outside.

**Recovery** (owner lost access to their email): on the shop computer run `npm run reset-owner`.
It removes the owner email and all sessions (khata data stays) and prints a new setup code, so the
owner can run setup again with a new email. It only works on the computer that has the database file.

### 6.4 Login flow

```
┌──────────────────────────────┐
│  (shop logo or big shop name │   ← faded in the background, red bahi-khata cover style
│   watermark behind the card) │
│  ┌────────────────────────┐  │
│  │ Sharma Kirana Store    │  │
│  │ Login karo             │  │
│  │ Email  [____________]  │  │
│  │ [✓] I'm not a robot    │  │
│  │ [   OTP bhejo   ]      │  │
│  └────────────────────────┘  │
└──────────────────────────────┘
        ↓ OTP bhejo
  "Agar ye email dukaan ka hai, to OTP bhej diya gaya hai."
  OTP [_ _ _ _ _ _]   [ Login karo ]   "OTP dobara bhejo (0:59)"
        ↓ correct OTP
  khata opens; session cookie lasts 30 days
```

Rules:
- **Step 1 (OTP bhejo):** server verifies the reCAPTCHA token with Google (`siteverify` + secret key).
  Captcha fail → counts as a failure. Email ≠ owner email → counts as a failure, **but the reply is the same
  as success** ("Agar ye email dukaan ka hai…"), so an attacker can't learn the owner's email.
- **OTP:** 6 digits, valid **5 minutes**, stored hashed, **one active OTP** at a time (a new one cancels the old).
  At most **3 wrong entries per OTP** before it's cancelled. Resend allowed after **60 seconds**.
- **Owner inbox protection:** at most **5 OTP emails per hour** to the owner, whatever the IP.
- **Step 2 (Login karo):** OTP checked; wrong/expired → counts as a failure. Correct → session created,
  that IP's failure count reset.
- **Session:** random 32-byte token in an `HttpOnly`, `SameSite=Strict` cookie (`Secure` when served over HTTPS),
  **30 days**, refreshed on use. Settings gets **"Logout"** and **"Sab devices se logout"**.

### 6.5 IP blocking

- Every failure on the login endpoints adds 1 to that IP's count: bad captcha, wrong email, wrong/expired OTP, wrong setup code.
- A block applies to the login *actions* (`/api/auth/*` POSTs). The login page itself and `/api/public/shop`
  still load, so the blocked person sees the message and countdown instead of a broken page.
- At **5 failures → blocked for 10 minutes**. While blocked, every login request gets
  "Bahut zyada galat koshish. **9 minute** baad dobara try karo." with a live countdown on the page.
- When the block ends the count starts at 0 → **5 fresh tries**, exactly as asked.
- A successful login clears the count. Counts older than 1 hour with no block are forgotten.
- Stored in the database, so restarting the server doesn't lift a block.
- The IP is the direct connection's address. If the app is later hosted behind a proxy, a setting
  `TRUST_PROXY=1` makes it read the forwarded address instead (off by default, so the header can't be faked).
- Known limit (accepted by the owner): people sharing one mobile-network IP share one count.

### 6.6 API (all JSON; everything except `/api/public/*` and `/api/auth/*` needs a valid session)

| Method & path | Purpose |
|---|---|
| `GET /api/public/shop` | shop name, logo URL, reCAPTCHA site key, whether setup is needed |
| `GET /api/public/logo` | the logo image |
| `POST /api/auth/setup` | first-time owner creation (setup code + captcha + then OTP) |
| `POST /api/auth/request-otp` | captcha + email → maybe sends OTP |
| `POST /api/auth/verify-otp` | OTP → session cookie |
| `POST /api/auth/logout`, `POST /api/auth/logout-all` | end session(s) |
| `GET /api/auth/me` | am I logged in? |
| `GET /api/data` | shop + all customers + all entries (the app keeps working from this in memory) |
| `POST /api/customers`, `PATCH /api/customers/:id`, `DELETE /api/customers/:id` | customers |
| `POST /api/entries`, `DELETE /api/entries/:id` | entries (customer can be created in the same request) |
| `PUT /api/shop`, `PUT /api/shop/logo`, `DELETE /api/shop/logo` | settings |
| `POST /api/import` | one-time import of the old browser khata / a backup file; also used by "Demo khata bharo" |
| `DELETE /api/data` | "Saara data mitao": deletes customers + entries, keeps shop settings and the owner login |
| `GET /api/backup` | download everything as JSON (same format as today's backup file) |
| `GET /api/login-events` | last 20 login events for Settings |

All SQL uses parameters (no string-built queries). Request bodies are size-limited and validated
(amount > 0, date within the 7-day rule, phone 10 digits, name not empty). The server enforces the same
**7-day date rule** the calendar does.

Security headers on every response: a Content-Security-Policy allowing only this site, Google reCAPTCHA
and Google Fonts; `X-Frame-Options: DENY`; `Referrer-Policy: same-origin`.

### 6.7 Frontend changes

- New **login / setup screen** shown whenever `/api/auth/me` says "not logged in" (including when the session expires mid-use).
  Background: the shop logo if uploaded, otherwise the shop name as a large faded watermark on the red bahi-khata cover.
- `localStorage` is no longer the store. On start the app loads `GET /api/data` into the same in-memory
  `db` object the screens already use, so the screens barely change.
- Each of today's 11 `save()` places becomes the matching API call. **The screen only updates after the server says
  saved**; if the server can't be reached the owner sees "Server se connect nahi ho pa raha. Entry save nahi hui."
  and the form keeps what they typed.
- Settings gains: logo upload, Logout, "Sab devices se logout", recent logins list. "Backup file banao"
  downloads from `/api/backup`; "Backup se wapas lao" uses `/api/import`.
- The customer khata page (`#/k/…`) stays public and works without login, as today.
- Service worker keeps caching the app files only, never `/api/` responses.

### 6.8 Moving the existing khata over

- After the first login on `http://localhost:5173`, if `localStorage['udhaardesk.v1']` has data and the database
  has no customers, show "Purana khata mila: N grahak, M entries. Import karo?".
- Import sends it to `/api/import` in one database transaction (all or nothing).
  It brings customers, entries and reminder dates. The shop name and UPI entered at setup win;
  the browser's UPI ID is used only if setup left it blank. The app works in rupees, the database in
  paise; the API converts both ways.
- On success the browser copy is **renamed** to `udhaardesk.v1.imported` (kept, not deleted), so nothing can be lost.

### 6.9 Settings (`backend/.env`, template in `.env.example`)

```
PORT=5173
RECAPTCHA_SITE_KEY=        # blank → Google test keys + a loud warning in the console
RECAPTCHA_SECRET_KEY=
GMAIL_USER=                # blank → "dev mode": OTP printed in the server window, warning shown
GMAIL_APP_PASSWORD=
TRUST_PROXY=0
TZ=Asia/Kolkata
```
`.env` and `backend/data/` are listed in `.gitignore`.

## 7. Testing

- Automated (`npm test`, Node's built-in test runner, a fresh temporary database per test, Google's captcha
  check replaced by a stub):
  OTP expiry, OTP attempt limit, one-active-OTP, resend wait, 5-per-hour cap, wrong email gives the same reply,
  **5 failures → blocked 10 min → unblocked → 5 more tries**, block survives restart, success resets count,
  session expiry/logout/logout-all, every data endpoint refuses without a session, validation and the 7-day rule,
  import is all-or-nothing.
- In the browser: every existing screen after login, import of the demo khata, logout, blocked-page countdown.
- **The assistant will not click the reCAPTCHA checkbox itself.** The owner does the final real login once
  (captcha + real OTP email) to confirm the live keys and Gmail work.

## 8. Left to the builder

Exact file split inside `routes/`, error-message wording beyond what's above, logo size limit
(proposed: 300 KB, PNG/JPEG/WebP), how the countdown is drawn.

## 9. Calls made by the assistant (owner please check)

1. Approach A (Node + SQLite), since no pick was made between A and B.
2. **5 tries → 10-minute block** (owner said 5–6 tries and 5–10 minutes).
3. OTP: 6 digits, 5 minutes, 3 wrong tries per OTP, resend after 60 s, max 5 OTP emails/hour.
4. Wrong email gets the same reply as the right one (hides the owner's email).
5. One-time **setup code** in the server window for first-time setup.
6. Stay logged in **30 days** per device, with "logout from all devices".
7. Saving needs the server; no offline saving this round.
8. Old browser khata is kept (renamed) after import, not deleted.
9. Login page: logo if uploaded, else the shop name as a watermark.
10. Lost-email recovery via `npm run reset-owner` on the shop computer only.
11. India time for all dates; setup's shop name/UPI win over the imported browser copy.
12. Two npm packages get installed: `express` and `nodemailer` (both widely used, from the npm registry).
