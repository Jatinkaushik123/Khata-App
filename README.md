# UdhaarDesk

Udhaar (credit) khata for a kirana shop owner. Mobile web app with Hinglish labels,
a Node.js backend, a SQLite database, and an owner-only login (Google reCAPTCHA + email OTP).

## What's where

```
KhataApp/
├── README.md
├── package.json             npm start / npm test / npm run reset-owner
├── frontend/                WHAT THE PHONE SHOWS (served by the backend)
│   ├── index.html
│   ├── manifest.json        "Add to Home Screen"
│   ├── sw.js                keeps the app's files opening without internet (never caches khata data)
│   ├── css/styles.css
│   ├── js/api.js            talks to the backend
│   ├── js/login.js          login + first-time setup screen
│   ├── js/app.js            all khata screens
│   ├── js/qr.js             UPI QR code for the bill photo
│   └── assets/icon.svg
├── backend/                 THE SERVER
│   ├── server.js            starts everything (reads backend/.env)
│   ├── app.js               security headers, routes, serves frontend/
│   ├── db.js                THE DATABASE: tables are defined here
│   ├── routes/auth.js       setup, OTP bhejo, login, logout
│   ├── routes/data.js       customers, entries, shop, logo, import/backup
│   ├── ipguard.js           5 galat koshish → IP 10 minute block
│   ├── otp.js, sessions.js  OTP rules, 30-day login sessions
│   ├── captcha.js           asks Google if the reCAPTCHA tick is genuine
│   ├── mailer.js            emails the OTP through Gmail
│   ├── validate.js          checks every entry (amount, 7-day date rule, phone…)
│   ├── tools/reset-owner.js recovery if the owner loses their email
│   ├── test/                automated tests (npm test)
│   ├── .env.example         list of settings
│   ├── .env                 YOUR keys (private, create it yourself)
│   └── data/udhaardesk.db   THE DATABASE FILE (created on first start)
└── docs/superpowers/        design and build plan
```

## The database

One file: **`backend/data/udhaardesk.db`** (SQLite). Copy that file to back up everything.

| Table | What's in it |
|---|---|
| `shop` | shop name, UPI ID, owner email, logo |
| `customers` | name, phone, last reminder date |
| `entries` | udhaar (`u`) / jama (`j`), amount in **paise**, items, date |
| `sessions` | who is logged in (only a hash of each login token) |
| `otps` | login OTPs (only hashes, 5 minutes) |
| `ip_attempts` | wrong tries per IP, block time |
| `login_events` | recent logins / failures (shown in Settings → Pichhle logins) |

To look inside: open the file with [DB Browser for SQLite](https://sqlitebrowser.org/) (close the server first).

## First-time setup

1. **Install** (once): from the `KhataApp` folder
   ```powershell
   npm install
   ```
2. **Create `backend/.env`**: copy `backend/.env.example` to `backend/.env` and fill in:
   - `RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY`: your reCAPTCHA v2 checkbox keys
     ([google.com/recaptcha/admin](https://www.google.com/recaptcha/admin), add `localhost` as a domain).
   - `GMAIL_USER`: the Gmail address that sends OTPs.
   - `GMAIL_APP_PASSWORD`: a Google **app password** for it (Google Account → Security →
     2-Step Verification → App passwords). Not your normal Gmail password.

   Leave them blank to test: Google's test captcha is used and the OTP is printed in the server window.
3. **Start**:
   ```powershell
   npm start
   ```
   Open **http://localhost:5173**. The server window shows a **6-digit setup code**.
4. On the **Dukaan setup** page: shop name, UPI ID, your email, the setup code, tick the captcha →
   OTP comes to your email → enter it → you're in.
5. If this browser had the old khata (from before the backend), the app offers
   **"Purana khata mila… Import karo?"**. Say yes. The old browser copy is kept, not deleted.

## Daily use

- Keep `npm start` running on the shop computer. Phones on the same Wi-Fi can open
  `http://<computer's IP>:5173` (Windows may ask to allow Node through the firewall).
- Login lasts 30 days per device. Settings → **Logout** / **Sab devices se logout**.
- **Logging in needs internet** (Google captcha + OTP email). Using the khata afterwards only needs the server.

## Security rules

- Only the owner's email can log in. A wrong email gets the same reply as the right one.
- Every login step from one IP counts as a try: **5 tries → that IP is blocked for 10 minutes**, then 5 fresh tries.
  A successful login resets it.
- OTP: 6 digits, 5 minutes, 3 wrong tries, new OTP after 60 seconds, max 5 OTP emails an hour.
- Secrets live only in `backend/.env`. Never share that file or paste its contents in chat.

## Lost access to your email?

On the shop computer: stop the server, run
```powershell
npm run reset-owner
```
then `npm start` again. It removes the old owner email and all logins (the khata stays) and the
server prints a new setup code, so you can run setup with a new email.

## Tests

```powershell
npm test
```

## Settings in code

Top of `frontend/js/app.js`: `LATE = 30` (days until udhaar turns red), `BACK_DAYS = 6`
(calendar allows today + 6 days back). The server enforces the same 7-day rule in `backend/validate.js`.
